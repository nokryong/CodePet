const { t: uiText } = require("./ui-i18n");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Global instruction files that each CLI reads on every run.
// CodePet's per-run Codex/Claude homes copy these files from the source home,
// so editing the source file applies to chats as well.
const MAX_BYTES = 512 * 1024;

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

module.exports = { instructionTargets, readInstructions, saveInstruction, MAX_BYTES };
