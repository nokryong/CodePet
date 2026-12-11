const { t: uiText } = require("./ui-i18n");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Global instruction files that each CLI reads on every run.
// CodePet's per-run Codex/Claude homes copy these files from the source home,
// so editing the source file applies to chats as well.
const MAX_BYTES = 512 * 1024;
const MAX_BACKUPS_PER_AGENT = 20;
const LOCAL_ONLY_START = "<!-- codepet:local-only:start -->";
const LOCAL_ONLY_END = "<!-- codepet:local-only:end -->";

function normalizeNewlines(text) {
  return String(text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function normalizeSharedText(text) {
  const normalized = normalizeNewlines(text).replace(/^\n+|\n+$/g, "");
  return normalized.trim() ? normalized : "";
}

function hashInstructionText(text) {
  return createHash("sha256").update(normalizeSharedText(text), "utf8").digest("hex");
}

// Splits an instruction file into shared content and local-only blocks marked by
// <!-- codepet:local-only:start --> ... <!-- codepet:local-only:end -->.
function splitInstructionContent(text) {
  const normalized = normalizeNewlines(text);
  const lines = normalized ? normalized.split("\n") : [];
  const sharedLines = [];
  const localBlocks = [];
  let inLocal = false;
  let sawShared = false;
  let currentBlock = null;

  for (const line of lines) {
    const trimmed = line.trim();
    const hasStart = line.includes(LOCAL_ONLY_START);
    const hasEnd = line.includes(LOCAL_ONLY_END);
    if ((hasStart && trimmed !== LOCAL_ONLY_START) || (hasEnd && trimmed !== LOCAL_ONLY_END)) {
      throw new Error(uiText("로컬 전용 구역 마커는 한 줄에 단독으로 적어 주세요."));
    }
    if (trimmed === LOCAL_ONLY_START) {
      if (inLocal) throw new Error(uiText("로컬 전용 구역 마커가 중첩되었습니다."));
      inLocal = true;
      currentBlock = { position: sawShared ? "after" : "before", lines: [LOCAL_ONLY_START] };
      continue;
    }
    if (trimmed === LOCAL_ONLY_END) {
      if (!inLocal) throw new Error(uiText("닫는 로컬 전용 구역 마커에 대응하는 시작 마커가 없습니다."));
      currentBlock.lines.push(LOCAL_ONLY_END);
      localBlocks.push({ position: currentBlock.position, text: currentBlock.lines.join("\n") });
      inLocal = false;
      currentBlock = null;
      continue;
    }
    if (inLocal) {
      currentBlock.lines.push(line);
    } else {
      if (trimmed) sawShared = true;
      sharedLines.push(line);
    }
  }
  if (inLocal) {
    throw new Error(uiText("로컬 전용 구역이 닫히지 않았습니다. 끝 마커를 추가해 주세요."));
  }

  const sharedText = normalizeSharedText(sharedLines.join("\n"));
  return {
    sharedText,
    sharedHash: hashInstructionText(sharedText),
    localBlocks,
    hasLocalOnly: localBlocks.length > 0,
  };
}

// Combines a remote shared body with this PC's preserved local-only blocks.
function mergeInstructionContent(remoteSharedText, currentLocalText = "") {
  const remoteShared = normalizeSharedText(remoteSharedText);
  const { localBlocks } = splitInstructionContent(currentLocalText);
  const before = localBlocks.filter((block) => block.position === "before").map((block) => block.text);
  const after = localBlocks.filter((block) => block.position === "after").map((block) => block.text);
  const parts = [...before, remoteShared, ...after].filter((part) => part.length > 0);
  return parts.length ? `${parts.join("\n\n")}\n` : "";
}

function formatBackupStamp(ts) {
  const date = new Date(ts);
  const pad = (value, width = 2) => String(value).padStart(width, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`;
}

function backupInstructionFile({ id, file, backupDir, now = Date.now }) {
  if (!backupDir || !file || !fs.existsSync(file)) return null;
  fs.mkdirSync(backupDir, { recursive: true });
  const prefix = `${id}-`;
  const target = path.join(backupDir, `${prefix}${formatBackupStamp(now())}.md`);
  fs.copyFileSync(file, target);
  try {
    const backups = fs.readdirSync(backupDir)
      .filter((name) => name.startsWith(prefix) && name.endsWith(".md"))
      .sort();
    for (const stale of backups.slice(0, Math.max(0, backups.length - MAX_BACKUPS_PER_AGENT))) {
      fs.rmSync(path.join(backupDir, stale), { force: true });
    }
  } catch {}
  return target;
}

function computeInstructionDiff(localText, remoteText, { maxLines = 160 } = {}) {
  const a = normalizeSharedText(localText) ? normalizeSharedText(localText).split("\n") : [];
  const b = normalizeSharedText(remoteText) ? normalizeSharedText(remoteText).split("\n") : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  const ops = [];
  for (let i = 0; i < start; i += 1) ops.push({ type: "same", text: a[i] });

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length * midB.length <= 250_000) {
    const m = midA.length;
    const n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({ type: "same", text: midA[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: "remove", text: midA[i] });
        i += 1;
      } else {
        ops.push({ type: "add", text: midB[j] });
        j += 1;
      }
    }
    while (i < m) ops.push({ type: "remove", text: midA[i++] });
    while (j < n) ops.push({ type: "add", text: midB[j++] });
  } else {
    for (const line of midA) ops.push({ type: "remove", text: line });
    for (const line of midB) ops.push({ type: "add", text: line });
  }

  for (let i = endA; i < a.length; i += 1) ops.push({ type: "same", text: a[i] });

  const added = ops.filter((entry) => entry.type === "add").length;
  const removed = ops.filter((entry) => entry.type === "remove").length;

  // Compact long runs of unchanged context lines around edits.
  const changedIndices = new Set();
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx].type !== "same") {
      for (let ctx = Math.max(0, idx - 2); ctx <= Math.min(ops.length - 1, idx + 2); ctx += 1) {
        changedIndices.add(ctx);
      }
    }
  }
  const compact = [];
  let skipping = false;
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (changedIndices.size === 0 || changedIndices.has(idx)) {
      compact.push(ops[idx]);
      skipping = false;
    } else if (!skipping) {
      compact.push({ type: "gap", text: "…" });
      skipping = true;
    }
  }

  const truncated = compact.length > maxLines;
  return {
    lines: truncated ? compact.slice(0, maxLines) : compact,
    truncated,
    added,
    removed,
  };
}

function instructionTargets({ env = process.env, home = os.homedir() } = {}) {
  return [
    { id: "claude", label: "Claude Code", file: path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "CLAUDE.md") },
    { id: "codex", label: "Codex", file: path.join(env.CODEX_HOME || path.join(home, ".codex"), "AGENTS.md") },
    { id: "agy", label: "Antigravity", file: path.join(home, ".gemini", "GEMINI.md") },
  ];
}

function targetById(id, options) {
  const target = instructionTargets(options).find((item) => item.id === id);
  if (!target) throw new Error(uiText("알 수 없는 에이전트입니다."));
  return target;
}

function readTarget(target) {
  let stat;
  try {
    stat = fs.statSync(target.file);
  } catch (error) {
    if (error.code === "ENOENT") return { ...target, exists: false, text: "", mtimeMs: 0, eol: "\n" };
    throw error;
  }
  if (!stat.isFile()) throw new Error(uiText`${target.label} 지침 경로가 파일이 아닙니다.`);
  if (stat.size > MAX_BYTES) throw new Error(uiText`${target.label} 지침 파일이 너무 큽니다.`);
  const raw = fs.readFileSync(target.file, "utf8").replace(/^﻿/, "");
  const crlf = (raw.match(/\r\n/g) || []).length;
  const lf = (raw.match(/\n/g) || []).length - crlf;
  return { ...target, exists: true, text: raw.replace(/\r\n/g, "\n"), mtimeMs: stat.mtimeMs, eol: crlf > lf ? "\r\n" : "\n" };
}

function readInstructions(options) {
  return instructionTargets(options).map((target) => {
    try {
      const { id, label, file, exists, text, mtimeMs } = readTarget(target);
      return { id, label, file, exists, text, mtimeMs };
    } catch (error) {
      return { id: target.id, label: target.label, file: target.file, exists: false, text: "", mtimeMs: 0, error: error.message };
    }
  });
}

// Saves only when the file is unchanged since it was loaded, keeping its line endings.
function saveInstruction({ id, text, mtimeMs }, options) {
  if (typeof text !== "string") throw new Error(uiText("지침 내용이 올바르지 않습니다."));
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) throw new Error(uiText("지침이 너무 깁니다."));
  const current = readTarget(targetById(id, options));
  if ((current.mtimeMs || 0) !== (Number(mtimeMs) || 0)) {
    throw new Error(uiText`${current.label} 지침 파일이 다른 곳에서 바뀌었습니다. 다시 불러온 뒤 저장해 주세요.`);
  }
  const content = text.replace(/\r\n/g, "\n").replace(/\n/g, current.eol);
  fs.mkdirSync(path.dirname(current.file), { recursive: true });
  const temp = `${current.file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temp, content, "utf8");
    fs.renameSync(temp, current.file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  const saved = readTarget(current);
  return { id: saved.id, label: saved.label, file: saved.file, exists: true, text: saved.text, mtimeMs: saved.mtimeMs };
}

// Writes a synced instruction file atomically after backing up the previous local file.
function applySyncedInstruction({ id, text, backupDir, now = Date.now }, options) {
  if (typeof text !== "string") throw new Error(uiText("지침 내용이 올바르지 않습니다."));
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) throw new Error(uiText("지침이 너무 깁니다."));
  const current = readTarget(targetById(id, options));
  const backupPath = current.exists ? backupInstructionFile({ id: current.id, file: current.file, backupDir, now }) : null;
  const content = text.replace(/\r\n/g, "\n").replace(/\n/g, current.eol);
  fs.mkdirSync(path.dirname(current.file), { recursive: true });
  const temp = `${current.file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temp, content, "utf8");
    fs.renameSync(temp, current.file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  const saved = readTarget(current);
  return {
    id: saved.id,
    label: saved.label,
    file: saved.file,
    exists: true,
    text: saved.text,
    mtimeMs: saved.mtimeMs,
    backupPath,
  };
}

module.exports = {
  instructionTargets,
  readInstructions,
  saveInstruction,
  applySyncedInstruction,
  backupInstructionFile,
  splitInstructionContent,
  mergeInstructionContent,
  normalizeSharedText,
  hashInstructionText,
  computeInstructionDiff,
  LOCAL_ONLY_START,
  LOCAL_ONLY_END,
  MAX_BYTES,
};
