const fs = require("node:fs/promises");
const path = require("node:path");
const { instructionTargets } = require("../agent-instructions");

// Only flag clear opposite directives. These are hints, never policy inputs.
const TOPICS = {
  push: /푸시|\bpush\b/i,
  commit: /커밋|\bcommit\b/i,
  test: /테스트|\b(?:run|skip) (?:the )?tests?\b/i,
  deploy: /배포|\bdeploy\b/i,
};
const CONDITIONAL = /\b(?:if|unless|except|when|only|example)\b|경우|예외|예시|예를 들어|때만|없이는|있을 때|[가-힣]면(?:\s|,|$)/i;
const DENY = /\b(?:do not|don't|never|must not|skip)\b|금지|하지\s*(?:마|말|않)|생략(?:한다|하세요)/i;
const REQUIRE = /\b(?:always|must|shall|required)\b|반드시|항상|무조건|필수|(?:실행|수행|푸시|커밋|배포)(?:을|를)?\s*(?:한다|하세요|해요|하라|해야)/i;

function directives(text, visit) {
  let fence = "";
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const marker = raw.match(/^\s*(`{3,}|~{3,})/)?.[1]?.[0];
    if (marker) { if (!fence) fence = marker; else if (marker === fence) fence = ""; continue; }
    if (fence || /^\s*(?:>|#|<!--)/.test(raw)) continue;
    for (const sentence of raw.replace(/`[^`]*`/g, "").split(/[.!?。]/)) {
      if (CONDITIONAL.test(sentence)) continue;
      for (const part of sentence.split(/[,;]|(?:하지만|하되|하고|하고서)\s+|\b(?:but|and then)\b/i)) {
        checkClause(part, index + 1, visit);
      }
    }
  }
}

function checkClause(part, line, visit) {
  if (/승인(?:을)?\s*(?:받은\s*(?:후|뒤)|후에?만|필수)|\b(?:require approval|always ask for approval)\b/i.test(part)) {
    visit("approval", "require", line);
  } else if (/승인\s*없이\s*(?:진행|실행)|\b(?:proceed|run) without approval\b/i.test(part) && !DENY.test(part)) {
    visit("approval", "skip", line);
  }
  if (/(?:답변|응답|대화|reply|respond|answer)/i.test(part) && !DENY.test(part)) {
    const ko = /한국어로|in Korean/i.test(part), en = /영어로|in English/i.test(part);
    if (ko !== en) visit("language", ko ? "ko" : "en", line);
  }
  for (const [topic, pattern] of Object.entries(TOPICS)) {
    const hit = pattern.exec(part);
    if (!hit) continue;
    const clause = part.slice(Math.max(0, hit.index - 38), hit.index + hit[0].length + 33);
    if (DENY.test(clause)) visit(topic, "deny", line);
    else if (REQUIRE.test(clause)) visit(topic, "require", line);
  }
}

function instructionConflicts(sources) {
  const rules = new Map(), conflicts = new Map();
  for (const { text, scope, ref } of sources) {
    directives(text, (topic, value, line) => {
      const previous = rules.get(topic);
      const current = { scope, ref, line, value };
      if (previous && previous.value !== value && !conflicts.has(topic)) {
        conflicts.set(topic, { topic, left: previous, right: current });
      }
      if (!previous) rules.set(topic, current);
    });
  }
  return [...conflicts.values()];
}

function memoryGuides(memoryStore, projectId) {
  const sources = [];
  for (const scope of ["user", ...(projectId ? ["project"] : [])]) {
    const records = memoryStore.list(scope === "user" ? "user" : projectId, { includeArchived: false });
    for (const record of records) {
      if (record.trust === "external" || !["decision", "preference", "procedure"].includes(record.type)) continue;
      sources.push({ scope, ref: record.id.slice(0, 8), text: record.text });
    }
  }
  return sources;
}

async function inspectInstructions(id, { workspace, env, home, guides }) {
  const target = instructionTargets({ env, home }).find(item => item.id === id);
  if (!target) return null;
  const sources = [];
  let incomplete = false;
  async function read(scope, dir) {
    const names = id === "codex" ? ["AGENTS.override.md", "AGENTS.md"] : [path.basename(target.file)];
    for (const ref of names) {
      const file = path.join(dir, ref);
      try {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.size > 512 * 1024) { incomplete = true; return; }
        const text = await fs.readFile(file, "utf8");
        if (!text.trim()) continue;
        sources.push({ scope, ref, text });
        return;
      } catch (error) {
        if (error.code !== "ENOENT") { incomplete = true; return; }
      }
    }
  }
  await read("global", path.dirname(target.file));
  if (workspace) await read("workspace", workspace);
  return { incomplete, conflicts: instructionConflicts([...sources, ...guides]) };
}

module.exports = { instructionConflicts, memoryGuides, inspectInstructions };
