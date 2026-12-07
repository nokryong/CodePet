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

function isWorkspaceEntry(entry) {
  return ![".git", "node_modules"].includes(entry.name.toLowerCase()) && (entry.isFile() || entry.isDirectory());
}

function searchableName(value) {
  return value.normalize("NFC").toLowerCase();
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
  let searchGeneration = 0;

  async function resolve(id, directory = false) {
    const target = id == null && directory ? { file: root, directory: true } : handles.get(id) || searchHandles.get(id);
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

  return { list, search, preview, resolve };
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
