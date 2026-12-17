const { t: uiText } = require("../ui-i18n");
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { startWorkspaceCommand } = require("./chat-workspace-tools");
const { makeStep, finishStep } = require("./chat-run-steps");
const { redactSensitiveText } = require("./chat-run-diagnostics");

const MAX_READ_BYTES = 128 * 1024;
const MAX_READ_LINES = 400;
const MAX_WRITE_BYTES = 512 * 1024;
const MAX_LIST_ENTRIES = 200;
const MAX_SEARCH_MATCHES = 80;
const MAX_SCAN_ENTRIES = 6000;
const MAX_GREP_FILE_BYTES = 256 * 1024;
const MAX_COMMAND_OUTPUT = 32 * 1024;
const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;
const MAX_COMMAND_TIMEOUT_MS = 300_000;
const SKIP_DIRS = new Set([".git", "node_modules"]);

const READ_TOOLS = Object.freeze([
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List files and directories inside the workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative directory path inside workspace (default '.')." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_files",
      description: "Find files in the workspace whose relative path contains a query substring.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Case-insensitive filename or path substring." },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a UTF-8 text file inside the workspace with optional 1-based line range.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative file path inside workspace." },
          start_line: { type: "integer", description: "1-based inclusive start line." },
          end_line: { type: "integer", description: "1-based inclusive end line." },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "grep_text",
      description: "Search for a text substring across text files in the workspace.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Text substring to search for." },
          path: { type: "string", description: "Optional relative subdirectory or file path." },
          case_sensitive: { type: "boolean", description: "Match exact case when true (default false)." },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
]);

const WRITE_TOOLS = Object.freeze([
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or overwrite a UTF-8 text file inside the workspace. Requires user approval unless auto-approved.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative file path inside workspace." },
          content: { type: "string", description: "Full UTF-8 file content to write." },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Replace an exact text target in a UTF-8 file inside the workspace. Requires user approval unless auto-approved.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative file path inside workspace." },
          target: { type: "string", description: "Exact existing text to replace." },
          replacement: { type: "string", description: "Replacement text." },
          replace_all: { type: "boolean", description: "Replace all occurrences when true; otherwise target must appear once." },
        },
        required: ["path", "target", "replacement"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_file",
      description: "Delete a single file inside the workspace. Requires user approval unless auto-approved.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative file path inside workspace." },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description: "Run a shell command inside the workspace directory. Requires user approval unless auto-approved.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command line to execute." },
          cwd: { type: "string", description: "Optional relative working directory inside workspace." },
          timeout_ms: { type: "integer", description: "Optional timeout in milliseconds (max 300000)." },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
]);

const TOOL_STEP_TYPES = Object.freeze({
  list_files: "read",
  search_files: "search",
  read_file: "read",
  grep_text: "search",
  write_file: "write",
  edit_file: "edit",
  delete_file: "delete",
  run_command: "command",
});

function workspaceToolDefinitions(permissionMode, workspace) {
  if (!workspace || permissionMode === "chat") return [];
  if (permissionMode === "workspace-read") return [...READ_TOOLS];
  if (permissionMode === "workspace-write") return [...READ_TOOLS, ...WRITE_TOOLS];
  return [];
}

function isInsideRoot(root, candidate) {
  const relative = path.relative(root, candidate);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

function isProtectedPath(relative) {
  const parts = relative.split(path.sep).map(part => part.toLowerCase());
  return parts.includes(".git");
}

function toPosixRelative(root, file) {
  const relative = path.relative(root, file);
  return relative ? relative.split(path.sep).join("/") : ".";
}

function resolveWorkspaceRoot(workspace) {
  if (typeof workspace !== "string" || !workspace.trim()) {
    throw new Error(uiText("작업 폴더가 설정되어 있지 않습니다."));
  }
  const real = fs.realpathSync(workspace);
  const stat = fs.statSync(real);
  if (!stat.isDirectory()) throw new Error(uiText("작업 폴더를 찾을 수 없습니다."));
  return real;
}

function resolveExistingPath(root, requested, { expectDirectory = false, allowRoot = false } = {}) {
  const raw = typeof requested === "string" ? requested.trim() : "";
  if (!raw && !allowRoot) throw new Error(uiText("파일 경로를 입력해 주세요."));
  if (raw.includes("\0")) throw new Error(uiText("유효하지 않은 파일 경로입니다."));
  const candidate = raw ? path.resolve(root, raw) : root;
  if (!isInsideRoot(root, candidate)) {
    throw new Error(uiText("작업 폴더 밖의 경로에는 접근할 수 없습니다."));
  }
  const real = fs.realpathSync(candidate);
  if (!isInsideRoot(root, real)) {
    throw new Error(uiText("작업 폴더 밖을 가리키는 링크에는 접근할 수 없습니다."));
  }
  const relative = path.relative(root, real);
  if (relative && isProtectedPath(relative)) {
    throw new Error(uiText(".git 내부 파일에는 직접 접근할 수 없습니다."));
  }
  const stat = fs.lstatSync(real);
  if (expectDirectory && !stat.isDirectory()) throw new Error(uiText("폴더 경로가 아닙니다."));
  if (!expectDirectory && !allowRoot && !stat.isFile()) throw new Error(uiText("일반 파일이 아닙니다."));
  return { file: real, relative: toPosixRelative(root, real), stat };
}

function resolveWritePath(root, requested) {
  const raw = typeof requested === "string" ? requested.trim() : "";
  if (!raw || raw.includes("\0")) throw new Error(uiText("파일 경로를 입력해 주세요."));
  const candidate = path.resolve(root, raw);
  if (!isInsideRoot(root, candidate) || candidate === root) {
    throw new Error(uiText("작업 폴더 밖의 경로에는 접근할 수 없습니다."));
  }
  const relative = path.relative(root, candidate);
  if (isProtectedPath(relative)) {
    throw new Error(uiText(".git 내부 파일에는 직접 접근할 수 없습니다."));
  }
  // Verify the nearest existing ancestor stays inside workspace (blocks symlink escape).
  let current = candidate;
  const missingSegments = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) throw new Error(uiText("유효하지 않은 파일 경로입니다."));
    missingSegments.unshift(path.basename(current));
    current = parent;
  }
  const realExisting = fs.realpathSync(current);
  if (!isInsideRoot(root, realExisting)) {
    throw new Error(uiText("작업 폴더 밖을 가리키는 링크에는 접근할 수 없습니다."));
  }
  const target = missingSegments.length ? path.join(realExisting, ...missingSegments) : realExisting;
  if (!isInsideRoot(root, target) || target === root) {
    throw new Error(uiText("작업 폴더 밖의 경로에는 접근할 수 없습니다."));
  }
  if (isProtectedPath(path.relative(root, target))) {
    throw new Error(uiText(".git 내부 파일에는 직접 접근할 수 없습니다."));
  }
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) {
    throw new Error(uiText("일반 파일만 수정할 수 있습니다."));
  }
  return { file: target, relative: toPosixRelative(root, target) };
}

// Recheck the exact target after waiting for approval. A concurrent edit must
// not be overwritten with a stale (or truncated) copy of the previous file.
function fileIdentity(file) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error(uiText("일반 파일만 수정할 수 있습니다."));
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join("/");
}

// On Windows, two equal-size writes can share both timestamps. Compare the
// bytes as well, streaming large files without loading them into memory.
async function fileVersion(file, signal) {
  const identity = fileIdentity(file);
  if (identity === null) return null;
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file, { signal: signal ?? undefined })) hash.update(chunk);
  if (fileIdentity(file) !== identity) throw new Error(uiText("승인 대기 중 파일이 변경되어 작업을 중단했어요."));
  return identity + "/" + hash.digest("hex");
}

async function checkVersion(root, file, version, signal) {
  if (resolveWritePath(root, file).file !== file || await fileVersion(file, signal) !== version
      || resolveWritePath(root, file).file !== file) {
    throw new Error(uiText("승인 대기 중 파일이 변경되어 작업을 중단했어요."));
  }
}

function readUtf8File(file, maxBytes = MAX_READ_BYTES) {
  const stat = fs.statSync(file);
  if (stat.size > maxBytes) {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(maxBytes);
      const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
      const slice = buf.subarray(0, bytesRead);
      if (slice.includes(0)) throw new Error(uiText("텍스트 파일만 읽을 수 있습니다."));
      return { text: slice.toString("utf8"), truncated: true, totalBytes: stat.size };
    } finally {
      fs.closeSync(fd);
    }
  }
  const buf = fs.readFileSync(file);
  if (buf.includes(0)) throw new Error(uiText("텍스트 파일만 읽을 수 있습니다."));
  return { text: buf.toString("utf8"), truncated: false, totalBytes: buf.length };
}

function listWorkspaceFiles(root, requestedPath) {
  const { file, relative } = resolveExistingPath(root, requestedPath || ".", { expectDirectory: true, allowRoot: true });
  const dirEntries = fs.readdirSync(file, { withFileTypes: true });
  const entries = [];
  let truncated = false;
  for (const entry of dirEntries) {
    if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
    if (!entry.isFile() && !entry.isDirectory()) continue;
    if (entries.length >= MAX_LIST_ENTRIES) {
      truncated = true;
      break;
    }
    entries.push({ name: entry.name, type: entry.isDirectory() ? "directory" : "file" });
  }
  entries.sort((a, b) => Number(b.type === "directory") - Number(a.type === "directory") || a.name.localeCompare(b.name));
  return { ok: true, path: relative, entries, truncated };
}

function walkWorkspaceFiles(root, startDir, onFile) {
  const stack = [startDir];
  let visited = 0;
  let truncated = false;
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      const real = fs.realpathSync(dir);
      if (!isInsideRoot(root, real)) continue;
      entries = fs.readdirSync(real, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (++visited > MAX_SCAN_ENTRIES) {
        truncated = true;
        return { truncated };
      }
      if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        const stop = onFile(full, toPosixRelative(root, full), entry.name);
        if (stop) return { truncated: true };
      }
    }
  }
  return { truncated };
}

function searchWorkspaceFiles(root, query) {
  const needle = typeof query === "string" ? query.trim().replace(/\\/g, "/").toLowerCase() : "";
  if (!needle) throw new Error(uiText("검색어를 입력해 주세요."));
  const matches = [];
  const { truncated } = walkWorkspaceFiles(root, root, (_full, relative, name) => {
    if (relative.toLowerCase().includes(needle)) {
      const base = name.toLowerCase();
      const rank = base === needle ? 0 : base.startsWith(needle) ? 1 : base.includes(needle) ? 2 : 3;
      matches.push({ path: relative, rank });
    }
    return false;
  });
  matches.sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path));
  const clipped = matches.slice(0, MAX_SEARCH_MATCHES).map(item => item.path);
  return { ok: true, matches: clipped, truncated: truncated || matches.length > MAX_SEARCH_MATCHES };
}

function readWorkspaceFile(root, args) {
  const { file, relative } = resolveExistingPath(root, args?.path);
  const { text, truncated: byteTruncated } = readUtf8File(file, MAX_READ_BYTES);
  const allLines = text.split(/\r?\n/);
  const start = Number.isInteger(args?.start_line) && args.start_line > 0 ? args.start_line : 1;
  const requestedEnd = Number.isInteger(args?.end_line) && args.end_line >= start
    ? args.end_line
    : start + MAX_READ_LINES - 1;
  const end = Math.min(allLines.length, start + MAX_READ_LINES - 1, requestedEnd);
  const slice = allLines.slice(start - 1, end);
  const numbered = slice.map((line, index) => `${start + index}: ${line}`).join("\n");
  return {
    ok: true,
    path: relative,
    start_line: start,
    end_line: Math.max(start - 1, end),
    total_lines: allLines.length,
    truncated: byteTruncated || end < allLines.length,
    content: numbered,
  };
}

function grepWorkspaceText(root, args) {
  const query = typeof args?.query === "string" ? args.query : "";
  if (!query) throw new Error(uiText("검색어를 입력해 주세요."));
  const caseSensitive = args?.case_sensitive === true;
  const needle = caseSensitive ? query : query.toLowerCase();
  const scope = args?.path ? resolveExistingPath(root, args.path, { allowRoot: true }) : { file: root, stat: fs.statSync(root) };
  const matches = [];
  const scanFile = (full, relative) => {
    try {
      const stat = fs.statSync(full);
      if (stat.size > MAX_GREP_FILE_BYTES) return false;
      const buf = fs.readFileSync(full);
      if (buf.includes(0)) return false;
      const lines = buf.toString("utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const hay = caseSensitive ? lines[i] : lines[i].toLowerCase();
        if (hay.includes(needle)) {
          matches.push({ path: relative, line: i + 1, text: lines[i].slice(0, 240) });
          if (matches.length >= MAX_SEARCH_MATCHES) return true;
        }
      }
    } catch {}
    return false;
  };
  let truncated = false;
  if (scope.stat.isFile()) {
    truncated = scanFile(scope.file, toPosixRelative(root, scope.file));
  } else {
    truncated = walkWorkspaceFiles(root, scope.file, scanFile).truncated;
  }
  return { ok: true, matches, truncated };
}

function lineDeltaDetail(before, after) {
  const oldLines = before === null ? 0 : before.split(/\r?\n/).length;
  const newLines = after.split(/\r?\n/).length;
  const added = Math.max(0, newLines - oldLines);
  const removed = Math.max(0, oldLines - newLines);
  if (before === null) return `+${newLines}`;
  if (added || removed) return `+${added} -${removed}`;
  return `${newLines} lines`;
}

function formatWriteApproval(relative, existed, content) {
  const preview = content.slice(0, 600) + (content.length > 600 ? "\n…" : "");
  const header = existed ? uiText`파일 덮어쓰기: ${relative}` : uiText`새 파일 만들기: ${relative}`;
  return {
    summary: uiText("파일 수정 승인이 필요합니다."),
    detail: redactSensitiveText(`${header}\n\n${preview}`),
    retryScope: "command",
  };
}

function formatEditApproval(relative, target, replacement, occurrences) {
  const before = target.slice(0, 300) + (target.length > 300 ? "…" : "");
  const after = replacement.slice(0, 300) + (replacement.length > 300 ? "…" : "");
  const detail = [
    uiText`파일 수정: ${relative} (${occurrences}곳)`,
    `- ${before}`,
    `+ ${after}`,
  ].join("\n");
  return {
    summary: uiText("파일 수정 승인이 필요합니다."),
    detail: redactSensitiveText(detail),
    retryScope: "command",
  };
}

function formatDeleteApproval(relative) {
  return {
    summary: uiText("파일 삭제 승인이 필요합니다."),
    detail: redactSensitiveText(uiText`삭제할 파일: ${relative}`),
    retryScope: "command",
  };
}

function formatCommandApproval(command, relativeCwd) {
  const detail = [command, relativeCwd && relativeCwd !== "." ? uiText`작업 폴더: ${relativeCwd}` : ""].filter(Boolean).join("\n\n");
  return {
    summary: uiText("명령 실행 승인이 필요합니다."),
    detail: redactSensitiveText(detail),
    retryScope: "command",
  };
}

function runCommandTool(cwd, command, { timeoutMs, signal, commandRunner = startWorkspaceCommand } = {}) {
  const limit = Number.isInteger(timeoutMs) && timeoutMs > 0
    ? Math.min(timeoutMs, MAX_COMMAND_TIMEOUT_MS)
    : DEFAULT_COMMAND_TIMEOUT_MS;
  return new Promise((resolve) => {
    let output = "";
    let truncated = false;
    let settled = false;
    let timedOut = false;
    let handle, timer;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(payload);
    };
    const onAbort = () => {
      handle?.stop();
      finish({ ok: false, cancelled: true, error: uiText("명령 실행이 중지되었습니다."), output });
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => {
      timedOut = true;
      handle?.stop();
    }, limit);
    if (typeof timer.unref === "function") timer.unref();
    try {
      handle = commandRunner(cwd, command, (event) => {
        if (event.text) {
          const remaining = MAX_COMMAND_OUTPUT - output.length;
          if (remaining > 0) {
            output += event.text.slice(0, remaining);
            if (event.text.length > remaining) truncated = true;
          } else {
            truncated = true;
          }
        }
        if (event.done) {
          if (timedOut) {
            finish({ ok: false, timedOut: true, error: uiText("명령 실행 시간이 초과되었습니다."), output, truncated });
          } else if (event.error) {
            finish({ ok: false, error: event.error, output, truncated });
          } else {
            finish({
              ok: event.code === 0,
              exitCode: event.code,
              output: redactSensitiveText(output),
              truncated,
            });
          }
        }
      });
    } catch (error) {
      finish({ ok: false, error: error.message });
    }
  });
}

function createWorkspaceToolExecutor({
  workspace,
  permissionMode = "chat",
  autoApprove = false,
  onCommandApproval = null,
  emitEvent = null,
  signal = null,
  commandRunner = startWorkspaceCommand,
} = {}) {
  const definitions = workspaceToolDefinitions(permissionMode, workspace);
  const allowedNames = new Set(definitions.map(def => def.function.name));
  let resolvedRoot = null;
  let sideEffectsPossible = false;

  const ensureRoot = () => {
    if (!resolvedRoot) resolvedRoot = resolveWorkspaceRoot(workspace);
    return resolvedRoot;
  };

  async function ensureApproved(approval) {
    if (autoApprove) return true;
    if (typeof onCommandApproval !== "function") return false;
    return (await onCommandApproval(approval, signal)) === true && !signal?.aborted;
  }

  async function execute(call) {
    const name = String(call?.name || "");
    const id = String(call?.id || `tool-${Date.now()}`);
    let args = {};
    if (typeof call?.arguments === "string" && call.arguments.trim()) {
      try {
        const parsed = JSON.parse(call.arguments);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed;
      } catch {
        return { ok: false, error: uiText("도구 인자가 올바른 JSON 형식이 아닙니다.") };
      }
    } else if (call?.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)) {
      args = call.arguments;
    }

    const step = makeStep({
      id,
      tool: name,
      type: TOOL_STEP_TYPES[name] || "tool",
      input: args,
      status: "running",
    }, { workspace });
    if (step) emitEvent?.({ kind: "step", step });

    const done = (result, detail = null) => {
      if (step) emitEvent?.({ kind: "step", step: finishStep(step, { ok: Boolean(result?.ok), detail }) });
      return result;
    };

    if (!allowedNames.has(name)) {
      return done({ ok: false, error: uiText`현재 권한 모드(${permissionMode})에서는 ${name} 도구를 사용할 수 없습니다.` });
    }
    if (signal?.aborted) {
      return done({ ok: false, cancelled: true, error: uiText("작업이 취소되었습니다.") });
    }

    try {
      const root = ensureRoot();
      if (name === "list_files") {
        const result = listWorkspaceFiles(root, args.path);
        return done(result, `${result.entries.length}`);
      }
      if (name === "search_files") {
        const result = searchWorkspaceFiles(root, args.query);
        return done(result, `${result.matches.length}`);
      }
      if (name === "read_file") {
        const result = readWorkspaceFile(root, args);
        return done(result, `${result.start_line}-${result.end_line}`);
      }
      if (name === "grep_text") {
        const result = grepWorkspaceText(root, args);
        return done(result, `${result.matches.length}`);
      }

      if (name === "write_file") {
        if (typeof args.content !== "string") return done({ ok: false, error: uiText("파일 내용(content)이 문자열이어야 합니다.") });
        if (Buffer.byteLength(args.content, "utf8") > MAX_WRITE_BYTES) {
          return done({ ok: false, error: uiText("한 번에 쓸 수 있는 파일 크기 한도(512KB)를 초과했습니다.") });
        }
        const { file, relative } = resolveWritePath(root, args.path);
        const version = await fileVersion(file, signal);
        const existed = version !== null;
        const before = existed ? readUtf8File(file, MAX_WRITE_BYTES).text : null;
        if (!(await ensureApproved(formatWriteApproval(relative, existed, args.content)))) {
          return done({ ok: false, denied: true, error: uiText("사용자가 파일 수정 요청을 거부했습니다.") }, uiText("거부됨"));
        }
        await checkVersion(root, file, version, signal);
        sideEffectsPossible = true;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, args.content, { encoding: "utf8", flag: existed ? "w" : "wx" });
        const delta = lineDeltaDetail(before, args.content);
        return done({ ok: true, path: relative, created: !existed, bytes: Buffer.byteLength(args.content, "utf8") }, delta);
      }

      if (name === "edit_file") {
        if (typeof args.target !== "string" || !args.target) {
          return done({ ok: false, error: uiText("교체할 대상 문자열(target)이 비어 있습니다.") });
        }
        if (typeof args.replacement !== "string") {
          return done({ ok: false, error: uiText("교체할 내용(replacement)이 문자열이어야 합니다.") });
        }
        const { file, relative } = resolveExistingPath(root, args.path);
        const version = await fileVersion(file, signal);
        const snapshot = readUtf8File(file, MAX_WRITE_BYTES);
        if (snapshot.truncated) throw new Error(uiText("한 번에 쓸 수 있는 파일 크기 한도(512KB)를 초과했습니다."));
        const before = snapshot.text;
        if (!Buffer.from(before).equals(fs.readFileSync(file))) throw new Error(uiText("텍스트 파일만 읽을 수 있습니다."));
        const parts = before.split(args.target);
        const occurrences = parts.length - 1;
        if (occurrences === 0) {
          return done({ ok: false, error: uiText("파일에서 target 문자열을 찾지 못했습니다.") });
        }
        if (occurrences > 1 && args.replace_all !== true) {
          return done({ ok: false, error: uiText`target 문자열이 ${occurrences}곳에서 발견되었습니다. 더 구체적으로 지정하거나 replace_all: true를 사용하세요.` });
        }
        if (!(await ensureApproved(formatEditApproval(relative, args.target, args.replacement, occurrences)))) {
          return done({ ok: false, denied: true, error: uiText("사용자가 파일 수정 요청을 거부했습니다.") }, uiText("거부됨"));
        }
        const after = args.replace_all === true ? parts.join(args.replacement) : before.replace(args.target, () => args.replacement);
        if (Buffer.byteLength(after, "utf8") > MAX_WRITE_BYTES) {
          return done({ ok: false, error: uiText("수정 후 파일 크기 한도(512KB)를 초과했습니다.") });
        }
        await checkVersion(root, file, version, signal);
        sideEffectsPossible = true;
        fs.writeFileSync(file, after, "utf8");
        const delta = lineDeltaDetail(before, after);
        return done({ ok: true, path: relative, replacements: args.replace_all === true ? occurrences : 1 }, delta);
      }

      if (name === "delete_file") {
        const { file, relative } = resolveExistingPath(root, args.path);
        const version = await fileVersion(file, signal);
        if (!(await ensureApproved(formatDeleteApproval(relative)))) {
          return done({ ok: false, denied: true, error: uiText("사용자가 파일 삭제 요청을 거부했습니다.") }, uiText("거부됨"));
        }
        await checkVersion(root, file, version, signal);
        sideEffectsPossible = true;
        fs.unlinkSync(file);
        return done({ ok: true, path: relative }, uiText("삭제됨"));
      }

      if (name === "run_command") {
        const command = typeof args.command === "string" ? args.command.trim() : "";
        if (!command) return done({ ok: false, error: uiText("실행할 명령을 입력하세요.") });
        const targetDir = args.cwd
          ? resolveExistingPath(root, args.cwd, { expectDirectory: true, allowRoot: true })
          : { file: root, relative: "." };
        if (!(await ensureApproved(formatCommandApproval(command, targetDir.relative)))) {
          return done({ ok: false, denied: true, error: uiText("사용자가 명령 실행 요청을 거부했습니다.") }, uiText("거부됨"));
        }
        if (fs.realpathSync(targetDir.file) !== targetDir.file) throw new Error(uiText("작업 폴더 밖의 경로에는 접근할 수 없습니다."));
        sideEffectsPossible = true;
        const result = await runCommandTool(targetDir.file, command, {
          timeoutMs: args.timeout_ms,
          signal,
          commandRunner,
        });
        const detail = result.exitCode != null ? uiText`종료 코드 ${result.exitCode}` : null;
        return done(result, detail);
      }

      return done({ ok: false, error: uiText`알 수 없는 도구입니다: ${name}` });
    } catch (error) {
      return done({ ok: false, error: redactSensitiveText(error?.message || String(error)) });
    }
  }

  return {
    definitions,
    execute,
    hasSideEffects: () => sideEffectsPossible,
  };
}

module.exports = {
  READ_TOOLS,
  WRITE_TOOLS,
  createWorkspaceToolExecutor,
  resolveExistingPath,
  resolveWritePath,
  workspaceToolDefinitions,
};
