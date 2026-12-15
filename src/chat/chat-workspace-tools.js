const { t: uiText } = require("../ui-i18n");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");
const { killTree } = require("./chat-agent-runner");

const PREVIEW_BYTES = 256 * 1024;
const OUTPUT_BYTES = 256 * 1024;
const LIST_LIMIT = 300;
const HANDLE_LIMIT = 6000;
const SEARCH_RESULT_LIMIT = 80;
const SEARCH_SCAN_LIMIT = 12000;
const TEXT_MATCH_LIMIT = 300;
const TEXT_LINE_CHARS = 240;
const TEXT_FILE_BYTES = 1024 * 1024;
const TEXT_OUTPUT_BYTES = 4 * 1024 * 1024;
const TEXT_TIMEOUT_MS = 15000;

function isWorkspaceEntry(entry) {
  return ![".git", "node_modules"].includes(entry.name.toLowerCase()) && (entry.isFile() || entry.isDirectory());
}

function searchableName(value) {
  return value.normalize("NFC").toLowerCase();
}

// 긴 줄(압축된 코드 등)은 일치 위치 주변만 잘라 보여 줍니다.
function textMatch(relative, line, text, needle) {
  const clean = text.replace(/\r$/, "");
  const found = searchableName(clean).indexOf(needle);
  const start = found > TEXT_LINE_CHARS / 2 && clean.length > TEXT_LINE_CHARS
    ? Math.min(found - 40, clean.length - TEXT_LINE_CHARS) : 0;
  const snippet = clean.slice(start, start + TEXT_LINE_CHARS);
  return {
    path: relative, line, text: snippet, clippedStart: start > 0, clippedEnd: start + TEXT_LINE_CHARS < clean.length,
    ...(found >= 0 && found - start + needle.length <= snippet.length ? { column: found - start, length: needle.length } : {}),
  };
}

function isInside(root, file) {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

function createWorkspaceFiles(workspace) {
  // The JS realpath keeps 8.3 short names but resolves links, so it detects a swapped workspace.
  if (path.relative(workspace, fs.realpathSync(workspace))) throw new Error(uiText("작업 폴더가 변경되었습니다. 다시 선택해 주세요."));
  // Entries are compared with fs.promises.realpath (native), which expands 8.3 short names.
  const root = fs.realpathSync.native(workspace);
  const handles = new Map();
  const ids = new Map();
  const searchHandles = new Map();
  const textHandles = new Map();
  let searchGeneration = 0;
  let textGeneration = 0;
  let textChild = null;

  async function resolve(id, directory = false) {
    const target = id == null && directory ? { file: root, directory: true } : handles.get(id) || searchHandles.get(id) || textHandles.get(id);
    if (!target || target.directory !== directory) throw new Error(uiText("목록에서 항목을 선택하세요."));
    const real = await fs.promises.realpath(target.file);
    if (!isInside(root, real) || path.relative(target.file, real)) {
      throw new Error(uiText("작업 폴더 안의 일반 파일과 폴더만 열 수 있습니다."));
    }
    const stat = await fs.promises.lstat(real);
    if (!(directory ? stat.isDirectory() : stat.isFile())) throw new Error(uiText("목록에 표시된 항목이 변경됐습니다."));
    return { file: real, stat };
  }

  async function list(id) {
    const { file } = await resolve(id, true);
    const entries = [];
    let truncated = false;
    const folder = await fs.promises.opendir(file);
    for await (const entry of folder) {
      if (!isWorkspaceEntry(entry)) continue;
      const entryPath = path.join(file, entry.name);
      if (entries.length >= LIST_LIMIT || (!ids.has(entryPath) && handles.size >= HANDLE_LIMIT)) {
        truncated = true;
        break;
      }
      const entryId = ids.get(entryPath) || randomUUID();
      ids.set(entryPath, entryId);
      handles.set(entryId, { file: entryPath, directory: entry.isDirectory() });
      entries.push({ id: entryId, name: entry.name, directory: entry.isDirectory() });
    }
    entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
    return { entries, truncated };
  }

  async function search(query, isActive = () => true) {
    const generation = ++searchGeneration;
    const isCurrent = () => generation === searchGeneration && isActive();
    const empty = { entries: [], truncated: false };
    searchHandles.clear();
    if (typeof query !== "string" || query.length > 160 || !query.trim()) return empty;
    const needle = searchableName(query.trim().replace(/\\/g, "/"));
    const directories = [root];
    const matches = [];
    let visited = 0;
    let truncated = false;
    while (directories.length) {
      if (!isCurrent()) return empty;
      const directory = directories.pop();
      try {
        const real = await fs.promises.realpath(directory);
        if (path.relative(directory, real)) continue;
        const entries = await fs.promises.opendir(real);
        for await (const entry of entries) {
          if (!isCurrent()) return empty;
          if (++visited > SEARCH_SCAN_LIMIT) {
            truncated = true;
            directories.length = 0;
            break;
          }
          if (!isWorkspaceEntry(entry)) continue;
          const file = path.join(real, entry.name);
          if (entry.isDirectory()) {
            directories.push(file);
            continue;
          }
          const relative = path.relative(root, file).split(path.sep).join("/");
          if (!searchableName(relative).includes(needle)) continue;
          const basename = searchableName(entry.name);
          const rank = basename === needle ? 0 : basename.startsWith(needle) ? 1 : basename.includes(needle) ? 2 : 3;
          matches.push({ file, name: entry.name, path: relative, rank });
        }
      } catch (error) {
        if (directory === root || !["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) throw error;
        if (["EACCES", "EPERM"].includes(error.code)) truncated = true;
      }
    }
    if (!isCurrent()) return empty;
    matches.sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path));
    const entries = matches.slice(0, SEARCH_RESULT_LIMIT).map(({ file, name, path: relative }) => {
      const id = randomUUID();
      searchHandles.set(id, { file, directory: false });
      return { id, name, path: relative, directory: false };
    });
    return { entries, truncated: truncated || matches.length > SEARCH_RESULT_LIMIT };
  }

  // Git 저장소면 git grep으로 .gitignore를 따르고, 아니면 직접 훑습니다.
  async function searchText(query, isActive = () => true) {
    const generation = ++textGeneration;
    const isCurrent = () => generation === textGeneration && isActive();
    const empty = { entries: [], truncated: false };
    textChild?.kill();
    textChild = null;
    textHandles.clear();
    if (typeof query !== "string" || query.length > 160 || !query.trim() || query.includes("\0")) return empty;
    const raw = query.trim();
    const needle = searchableName(raw);
    let found = await gitGrep(raw, needle, isCurrent);
    if (found === null && isCurrent()) found = await scanText(needle, isCurrent);
    if (!found || !isCurrent()) return empty;
    const ids = new Map();
    const entries = found.matches.map((match) => {
      const file = path.join(root, ...match.path.split("/"));
      let id = ids.get(file);
      if (!id) {
        id = randomUUID();
        ids.set(file, id);
        textHandles.set(id, { file, directory: false });
      }
      return { id, name: path.basename(file), ...match };
    });
    return { entries, truncated: found.truncated, engine: found.engine };
  }

  function gitGrep(raw, needle, isCurrent) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn("git", [
          "--literal-pathspecs", "-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "--no-optional-locks",
          "grep", "--untracked", "-n", "-I", "-F", "-i", "-z", "--no-color", "-e", raw, "--", ".",
        ], { cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
      } catch {
        resolve(null);
        return;
      }
      textChild = child;
      const decoder = new StringDecoder("utf8");
      const matches = [];
      let pending = "";
      let bytes = 0;
      let truncated = false;
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (textChild === child) textChild = null;
        resolve(value);
      };
      const stop = () => {
        truncated = true;
        child.kill();
      };
      const timer = setTimeout(stop, TEXT_TIMEOUT_MS);
      const take = (record) => {
        const first = record.indexOf("\0");
        const second = first < 0 ? -1 : record.indexOf("\0", first + 1);
        if (second < 0) return;
        const relative = record.slice(0, first);
        const line = Number(record.slice(first + 1, second));
        if (!relative || !Number.isInteger(line) || !isInside(root, path.join(root, relative))) return;
        matches.push(textMatch(relative, line, record.slice(second + 1), needle));
      };
      child.stdout.on("data", (chunk) => {
        if (truncated) return;
        if (!isCurrent()) {
          child.kill();
          return;
        }
        bytes += chunk.length;
        pending += decoder.write(chunk);
        const records = pending.split("\n");
        pending = records.pop();
        for (const record of records) {
          take(record);
          if (matches.length >= TEXT_MATCH_LIMIT) break;
        }
        if (matches.length >= TEXT_MATCH_LIMIT || bytes > TEXT_OUTPUT_BYTES) stop();
      });
      child.once("error", () => finish(null));
      child.once("close", (code) => {
        if (!truncated && pending) take(pending + decoder.end());
        // 0은 일치, 1은 일치 없음입니다. 저장소가 아니거나 git이 실패하면 직접 훑기로 넘어갑니다.
        if (truncated || code === 0 || code === 1) finish({ matches: matches.slice(0, TEXT_MATCH_LIMIT), truncated, engine: "git" });
        else finish(null);
      });
    });
  }

  async function scanText(needle, isCurrent) {
    const directories = [root];
    const matches = [];
    let visited = 0;
    let truncated = false;
    while (directories.length && !truncated) {
      if (!isCurrent()) return null;
      const directory = directories.pop();
      let entries;
      try {
        const real = await fs.promises.realpath(directory);
        if (path.relative(directory, real)) continue;
        entries = await fs.promises.readdir(real, { withFileTypes: true });
      } catch (error) {
        if (directory === root) throw error;
        continue;
      }
      for (const entry of entries) {
        if (++visited > SEARCH_SCAN_LIMIT) {
          truncated = true;
          break;
        }
        if (!isWorkspaceEntry(entry)) continue;
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          directories.push(file);
          continue;
        }
        let buffer;
        try {
          const stat = await fs.promises.stat(file);
          if (stat.size > TEXT_FILE_BYTES) continue;
          buffer = await fs.promises.readFile(file);
        } catch {
          continue;
        }
        if (!isCurrent()) return null;
        if (buffer.subarray(0, 8000).includes(0)) continue;
        const relative = path.relative(root, file).split(path.sep).join("/");
        const lines = buffer.toString("utf8").split("\n");
        for (let index = 0; index < lines.length; index += 1) {
          if (!searchableName(lines[index]).includes(needle)) continue;
          matches.push(textMatch(relative, index + 1, lines[index], needle));
          if (matches.length >= TEXT_MATCH_LIMIT) {
            truncated = true;
            break;
          }
        }
        if (truncated) break;
      }
    }
    matches.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
    return { matches, truncated, engine: "scan" };
  }

  async function preview(id) {
    const { file, stat } = await resolve(id);
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
    const handle = await fs.promises.open(file, flags);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) throw new Error(uiText("파일이 변경됐습니다."));
      const buffer = Buffer.alloc(PREVIEW_BYTES + 1);
      let total = 0;
      while (total < buffer.length) {
        const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
        if (!bytesRead) break;
        total += bytesRead;
      }
      const text = buffer.subarray(0, Math.min(total, PREVIEW_BYTES));
      const truncated = total > PREVIEW_BYTES;
      if (text.includes(0)) throw new Error(uiText("텍스트 파일만 미리 볼 수 있습니다."));
      try {
        const decoder = new TextDecoder("utf-8", { fatal: true });
        return { text: decoder.decode(text, { stream: truncated }), truncated };
      } catch {
        throw new Error(uiText("UTF-8 텍스트 파일만 미리 볼 수 있습니다."));
      }
    } finally {
      await handle.close();
    }
  }

  return { list, search, searchText, preview, resolve };
}

function startWorkspaceCommand(workspace, command, onEvent, { platform = process.platform, env = process.env } = {}) {
  if (typeof command !== "string" || !command.trim() || command.length > 8000 || command.includes("\0")) {
    throw new Error(uiText("실행할 명령을 입력하세요."));
  }
  const windows = platform === "win32";
  const shell = windows ? env.ComSpec || "cmd.exe" : env.SHELL || "/bin/sh";
  const args = windows ? ["/d", "/s", "/c", `"chcp 65001 >nul & ${command}"`] : ["-c", command];
  const child = spawn(shell, args, {
    cwd: workspace, env, windowsHide: true, windowsVerbatimArguments: windows,
    detached: !windows, stdio: ["ignore", "pipe", "pipe"],
  });
  let sentBytes = 0;
  let stopped = false;
  let output = "";
  let flushTimer;
  let finished = false;
  const flush = () => {
    clearTimeout(flushTimer);
    flushTimer = null;
    if (output) onEvent({ text: output });
    output = "";
  };
  const streams = [child.stdout, child.stderr].map((stream) => {
    const decoder = new StringDecoder("utf8");
    stream.on("data", (chunk) => {
      const remaining = OUTPUT_BYTES - sentBytes;
      if (remaining <= 0) return;
      const bytes = chunk.subarray(0, remaining);
      output += decoder.write(bytes);
      sentBytes += bytes.length;
      if (sentBytes >= OUTPUT_BYTES) output += uiText("\n[출력 표시 한도에 도달했습니다.]\n");
      flushTimer ||= setTimeout(flush, 25);
    });
    return decoder;
  });

  const finish = (details) => {
    if (finished) return;
    finished = true;
    if (sentBytes < OUTPUT_BYTES) for (const decoder of streams) output += decoder.end();
    flush();
    onEvent({ done: true, stopped, ...details });
  };
  child.once("error", (error) => finish({ error: error.message }));
  child.once("close", (code) => finish({ code }));

  return {
    stop() {
      if (finished || stopped) return;
      stopped = true;
      if (windows) killTree(child);
      else if (child.pid) {
        // The process group includes subprocesses even after the shell exits.
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
      }
    },
  };
}

module.exports = { createWorkspaceFiles, startWorkspaceCommand };
