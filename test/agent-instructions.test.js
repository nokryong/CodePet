const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readInstructions, saveInstruction, instructionTargets } = require("../src/agent-instructions");

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-instructions-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { home, env: {} };
}

test("targets follow CLAUDE_CONFIG_DIR and CODEX_HOME overrides", () => {
  const targets = instructionTargets({ home: "/h", env: { CLAUDE_CONFIG_DIR: "/c", CODEX_HOME: "/x" } });
  assert.deepEqual(targets.map((t) => [t.id, t.file]), [
    ["claude", path.join("/c", "CLAUDE.md")],
    ["codex", path.join("/x", "AGENTS.md")],
    ["agy", path.join("/h", ".gemini", "GEMINI.md")],
  ]);
});

test("missing files load empty and are created on save", (t) => {
  const options = fixture(t);
  const items = readInstructions(options);
  assert.ok(items.every((item) => item.exists === false && item.text === ""));
  const saved = saveInstruction({ id: "agy", text: "rule\n", mtimeMs: 0 }, options);
  assert.equal(fs.readFileSync(path.join(options.home, ".gemini", "GEMINI.md"), "utf8"), "rule\n");
  assert.equal(saved.exists, true);
});

test("saving keeps CRLF line endings and refuses stale edits", (t) => {
  const options = fixture(t);
  const file = path.join(options.home, ".codex", "AGENTS.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "﻿a\r\nb\r\n");
  const codex = readInstructions(options).find((item) => item.id === "codex");
  assert.equal(codex.text, "a\nb\n");
  const saved = saveInstruction({ id: "codex", text: "a\nb\nc\n", mtimeMs: codex.mtimeMs }, options);
  assert.equal(fs.readFileSync(file, "utf8"), "a\r\nb\r\nc\r\n");
  assert.throws(() => saveInstruction({ id: "codex", text: "x", mtimeMs: codex.mtimeMs - 1000 }, options), /바뀌었습니다/);
  assert.throws(() => saveInstruction({ id: "other", text: "x", mtimeMs: 0 }, options), /알 수 없는/);
  assert.equal(saved.text, "a\nb\nc\n");
});
