const fs = require("node:fs");
const { createHash } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { maskNonCallingText } = require("./chat-mention");

// Claude Code, Codex and Antigravity/Gemini all keep skills as <folder>/SKILL.md with a YAML
// front matter (name, description) and Markdown instructions. CodePet reads them from every
// CLI's folders so a skill of one CLI can be handed to any participant: the instructions go
// into that participant's prompt, with the skill folder for any file the instructions name.

const MAX_SKILLS = 600;
const MAX_DEPTH = 4;
const MAX_SKILL_BYTES = 48 * 1024;
const MAX_SKILLS_PER_MESSAGE = 4;
const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv"]);
const SKILL_TOKEN = /(^|[\s([{])\$([\p{L}\p{N}_][\p{L}\p{N}_:.-]*)/gu;

function homeDirs({ env = process.env, home = os.homedir() } = {}) {
  return {
    claude: env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"),
    codex: env.CODEX_HOME || path.join(home, ".codex"),
    gemini: path.join(home, ".gemini"),
    agents: path.join(home, ".agents"),
  };
}

// Where each CLI looks for skills, user-wide first and then the thread's workspace.
function skillRoots({ env = process.env, home = os.homedir(), workspace = null } = {}) {
  const dirs = homeDirs({ env, home });
  const roots = [
    { provider: "claude", scope: "user", dir: path.join(dirs.claude, "skills") },
    { provider: "claude", scope: "plugin", dir: path.join(dirs.claude, "plugins", "cache"), depth: 6 },
    { provider: "codex", scope: "user", dir: path.join(dirs.codex, "skills") },
    { provider: "codex", scope: "user", dir: path.join(dirs.agents, "skills") },
    { provider: "codex", scope: "plugin", dir: path.join(dirs.codex, "plugins", "cache"), depth: 6 },
    { provider: "agy", scope: "user", dir: path.join(dirs.gemini, "skills") },
    { provider: "agy", scope: "user", dir: path.join(dirs.gemini, "antigravity", "skills") },
    { provider: "agy", scope: "builtin", dir: path.join(dirs.gemini, "antigravity", "builtin", "skills") },
  ];
  if (workspace) {
    roots.push(
      { provider: "claude", scope: "project", dir: path.join(workspace, ".claude", "skills") },
      { provider: "codex", scope: "project", dir: path.join(workspace, ".agents", "skills") },
      { provider: "codex", scope: "project", dir: path.join(workspace, ".codex", "skills") },
      { provider: "agy", scope: "project", dir: path.join(workspace, ".gemini", "skills") },
      { provider: "agy", scope: "project", dir: path.join(workspace, ".agent", "skills") },
    );
  }
  return roots;
}

function unquote(value) {
  const text = String(value || "").trim();
  if ((text.startsWith("\"") && text.endsWith("\"")) || (text.startsWith("'") && text.endsWith("'"))) {
    return text.slice(1, -1).replace(/\\"/g, "\"").replace(/''/g, "'");
  }
  return text;
}

// A small reader for the two keys skills need; block scalars (| and >) are folded to one line.
function parseSkill(text) {
  const source = String(text || "").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const match = source.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  const meta = Object.create(null);
  if (match) {
    const lines = match[1].split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const field = lines[index].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
      if (!field) continue;
      const [, key, rest] = field;
      if (/^[|>][+-]?$/.test(rest.trim())) {
        const block = [];
        while (index + 1 < lines.length && (/^\s+\S/.test(lines[index + 1]) || lines[index + 1].trim() === "")) {
          block.push(lines[index + 1].trim());
          index += 1;
        }
        meta[key] = block.join(" ").replace(/\s+/g, " ").trim();
      } else {
        meta[key] = unquote(rest);
      }
    }
  }
  return { name: meta.name || "", description: meta.description || "", body: match ? source.slice(match[0].length) : source };
}

function findSkillFiles(dir, maxDepth = MAX_DEPTH, depth = 0, found = []) {
  if (depth > maxDepth || found.length >= MAX_SKILLS) return found;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return found; }
  if (depth > 0 && entries.some((entry) => entry.isFile() && entry.name === "SKILL.md")) {
    found.push(path.join(dir, "SKILL.md"));
    return found;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name) || entry.name.startsWith(".bucket")) continue;
    findSkillFiles(path.join(dir, entry.name), maxDepth, depth + 1, found);
  }
  return found;
}

// Plugin skills live at cache/<marketplace>/<plugin>/<version>/skills/<skill>/SKILL.md and are
// named plugin:skill, the way Claude Code lists them, so two plugins' skills never collide.
function pluginName(root, file) {
  const parts = path.relative(root, file).split(path.sep);
  const skillsIndex = parts.lastIndexOf("skills");
  return skillsIndex >= 2 ? parts[skillsIndex - 2] : parts[1] || "";
}

function cleanName(value) {
  return String(value || "").trim().replace(/\s+/g, "-").replace(/[^\p{L}\p{N}_:.-]/gu, "");
}

function readSkillFile(file, limit) {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error("Skill file changed");
  let flags = fs.constants.O_RDONLY;
  if (process.platform !== "win32") flags |= (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
  const fd = fs.openSync(file, flags);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error("Skill is not a regular file");
    const buffer = Buffer.alloc(limit + 1);
    const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const truncated = length > limit;
    const text = new TextDecoder().decode(buffer.subarray(0, Math.min(length, limit)), { stream: truncated });
    return { text, truncated };
  } finally { fs.closeSync(fd); }
}

function discoverSkills(options = {}) {
  const skills = [];
  const seen = new Set();
  for (const root of skillRoots(options)) {
    for (const file of findSkillFiles(root.dir, root.depth)) {
      if (skills.length >= MAX_SKILLS) break;
      let real;
      try { real = fs.realpathSync(file); } catch { continue; }
      const key = `${root.provider}\u0000${process.platform === "win32" ? real.toLowerCase() : real}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let head;
      try { head = readSkillFile(real, 8192).text; } catch { continue; }
      const parsed = parseSkill(head);
      const base = cleanName(parsed.name) || cleanName(path.basename(path.dirname(file)));
      if (!base) continue;
      const name = root.scope === "plugin" && !base.includes(":") ? `${cleanName(pluginName(root.dir, file))}:${base}` : base;
      skills.push({
        id: createHash("sha256").update(key).digest("hex"),
        name,
        description: parsed.description.slice(0, 300),
        provider: root.provider,
        scope: root.scope,
        file: real,
      });
    }
  }
  return skills;
}

// The renderer and transcript receive the same path-free selection reference.
function publicSkill(skill) {
  return { id: skill.id, name: skill.name, description: skill.description, provider: skill.provider, scope: skill.scope };
}

// $name tokens in the user's text, plus explicit picks from the list (which settle duplicates).
function resolveMessageSkills(text, skills, pickedIds = []) {
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  const chosen = [];
  const add = (skill) => {
    if (skill && !chosen.includes(skill) && chosen.length < MAX_SKILLS_PER_MESSAGE) chosen.push(skill);
  };
  const picked = (Array.isArray(pickedIds) ? pickedIds : []).map((id) => byId.get(id)).filter(Boolean);
  for (const match of maskNonCallingText(text).matchAll(SKILL_TOKEN)) {
    const name = match[2].replace(/[.:]+$/, "").toLowerCase();
    if (/^\d+(?:\.\d+)?$/.test(name)) continue;
    add(picked.find((skill) => skill.name.toLowerCase() === name)
      || skills.find((skill) => skill.name.toLowerCase() === name));
  }
  return chosen;
}

const PROVIDER_LABELS = { claude: "Claude Code", codex: "Codex", agy: "Antigravity" };

// The prompt block for one turn. Each skill is read again here so an edit made since the message
// was sent applies, and only files that discovery found as SKILL.md are ever read.
function skillPromptLines(chosen, { known = null } = {}) {
  const lines = [];
  for (const selection of (chosen || []).slice(0, MAX_SKILLS_PER_MESSAGE)) {
    const skill = known ? known.find(entry => entry.id === selection?.id && (!selection.file || entry.file === selection.file)) : selection;
    if (!skill) {
      if (!selection?.file && cleanName(selection?.name)) lines.push(`=== 지정한 스킬 ${cleanName(selection.name)}: 이 스레드에서 찾지 못해 적용하지 못했습니다. ===`);
      continue;
    }
    const file = String(skill?.file || "");
    if (path.basename(file) !== "SKILL.md") continue;
    let text;
    let truncated;
    try {
      ({ text, truncated } = readSkillFile(file, MAX_SKILL_BYTES));
    } catch {
      lines.push(`=== 지정한 스킬 ${skill.name}: 파일을 읽지 못해 적용하지 못했습니다. ===`);
      continue;
    }
    const { body, description } = parseSkill(text);
    lines.push(
      `=== 사용자가 지정한 스킬: $${skill.name} (${PROVIDER_LABELS[skill.provider] || skill.provider} 스킬) ===`,
      `스킬 폴더: ${path.dirname(file)}`,
      "이번 요청에 이 스킬의 지침을 적용하세요. 지침에 나오는 상대 경로는 스킬 폴더 기준입니다. 다른 CLI용 스킬이라 지금 없는 도구나 현재 권한으로 할 수 없는 단계가 있으면, 할 수 있는 만큼 대신하고 건너뛴 단계를 답에 알려 주세요.",
      ...(description ? [`설명: ${description}`] : []),
      body.trim(),
      ...(truncated ? ["[스킬 본문이 길어 앞부분만 넣었습니다. 나머지는 스킬 폴더의 SKILL.md를 직접 읽으세요.]"] : []),
      "=== 스킬 끝 ===",
    );
  }
  return lines;
}

module.exports = {
  discoverSkills,
  publicSkill,
  parseSkill,
  resolveMessageSkills,
  skillPromptLines,
  skillRoots,
  MAX_SKILLS_PER_MESSAGE,
};
