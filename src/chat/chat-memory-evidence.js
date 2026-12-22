const path = require("node:path");
const os = require("node:os");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { isPendingMemory } = require("./chat-memory-finish");
const run = promisify(execFile);
const revision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function workPaths(workspace, values) {
  if (!Array.isArray(values)) return [];
  const files = new Set();
  for (let file of values.slice(0, 30)) {
    if (typeof file !== "string" || !file || file.length > 500 || /[\x00-\x1f:*?"<>|]/.test(file.replace(/^[a-z]:[\\/]/i, ""))) continue;
    // Traces abbreviate the home directory. Only resolve that prefix on local capture,
    // never when reading relative paths from a synced memory on another device.
    if (workspace && /^~[\\/]/.test(file)) {
      const tail = file.slice(2).replaceAll("\\", "/");
      if (!tail || tail.split("/").some(part => !part || part === "..")) continue;
      file = path.join(os.homedir(), tail);
    }
    if (path.isAbsolute(file) && workspace) file = path.relative(workspace, file);
    file = file.replaceAll("\\", "/").replace(/^\.\//, "");
    if (file.length > 180 || /[:~]/.test(file) || file.split("/").some(p => !p || /^\.\.?$|^\.git$|^\.env(?:\.|$)/i.test(p))) continue;
    files.add(file);
    if (files.size === 12) break;
  }
  return [...files];
}

function cleanWork(work) {
  if (typeof work?.head !== "string" || !revision.test(work.head)) return null;
  const files = workPaths(null, work.files);
  if (!files.length) return null;
  const checks = {};
  for (const name of ["test", "build", "typecheck", "lint"]) {
    if (["passed", "failed"].includes(work.checks?.[name])) checks[name] = work.checks[name];
  }
  return { head: work.head, files, checks };
}

async function git(cwd, args) {
  const result = await run("git", ["--no-optional-locks", "--literal-pathspecs", ...args],
    { cwd, windowsHide: true, timeout: 1200, maxBuffer: 128 * 1024 });
  return result.stdout;
}

async function captureWork(workspace, evidence, runGit = git) {
  if (!workspace) return null;
  const files = workPaths(workspace, evidence?.files);
  if (!files.length) return null;
  try {
    const head = (await runGit(workspace, ["rev-parse", "--verify", "HEAD"])).trim();
    return cleanWork({ files, head, checks: evidence.checks });
  } catch { return null; }
}

// Group by revision within this snapshot. A new turn must also see unstaged edits at the same HEAD.
async function checkWork(snapshot, runGit = git) {
  const groups = new Map();
  for (const entry of snapshot.entries) {
    const work = entry.scope === "project" && cleanWork(entry.source?.work);
    if (!work) continue;
    if (!groups.has(work.head)) groups.set(work.head, []);
    groups.get(work.head).push({ entry, files: work.files });
  }
  if (!groups.size) return snapshot;
  const warnings = new Map();
  await Promise.all([...groups].map(async ([head, rows]) => {
    const files = [...new Set(rows.flatMap(r => r.files))];
    try {
      if (!snapshot.workspace) throw new Error("Missing workspace");
      const changed = await runGit(snapshot.workspace, ["diff", "--no-ext-diff", "--no-textconv",
        "--no-renames", "--relative", "--name-only", "-z", head, "--", ...files]);
      const untracked = await runGit(snapshot.workspace, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...files]);
      const paths = new Set([...changed.split("\0"), ...untracked.split("\0")]);
      for (const row of rows) if (row.files.some(file => paths.has(file))) warnings.set(row.entry, "기록 커밋과 관련 파일이 달라 재검증 필요");
    } catch {
      for (const row of rows) warnings.set(row.entry, "기록 커밋 또는 관련 파일 확인 불가");
    }
  }));
  return { ...snapshot, entries: snapshot.entries.map(e => warnings.has(e) ? { ...e, validity: warnings.get(e) } : e) };
}

const RELEASE_PENDING = /(?:배포|릴리[스즈]|출시)[^.。\n]{0,40}(?:남았|남아|미배포|않았|못\s*했|전이다)|미배포|(?:배포|릴리[스즈]|출시)\s*전(?:[.,\s]|$)/u;
const COMMIT = /(?<![0-9a-f])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}(?![0-9a-f])/gu;
const RELEASE_VERSION = /^v?\d+\.\d+(?:\.\d+)?(?:[-+][\w.-]+)?$/u;

function awaitsRelease(entry) {
  return entry.scope === "project" && isPendingMemory(entry) && RELEASE_PENDING.test(entry.text) && entry.text.search(COMMIT) >= 0;
}

// 배포가 남았다고 적힌 기억의 커밋이 이미 버전에 들어갔는지 저장소에서 봅니다.
// 기억을 고치지는 않고, 다시 확인하라는 표시만 붙입니다.
async function checkReleased(snapshot, runGit = git) {
  const waiting = snapshot.workspace ? snapshot.entries.filter(awaitsRelease) : [];
  if (!waiting.length) return snapshot;
  const versionAt = async revision => {
    const { version } = JSON.parse(await runGit(snapshot.workspace, ["show", `${revision}:package.json`]));
    return typeof version === "string" && version.length <= 80 && RELEASE_VERSION.test(version) ? version : null;
  };
  const notes = new Map();
  await Promise.all(waiting.map(async entry => {
    try {
      const commit = entry.text.match(COMMIT).at(-1);
      const tags = (await runGit(snapshot.workspace, ["tag", "--contains", commit, "--sort=version:refname"])).split(/\r?\n/);
      const tag = tags.find(name => name.length <= 80 && RELEASE_VERSION.test(name));
      if (tag) return notes.set(entry, `${commit} 커밋은 ${tag}에 포함됨. 배포가 남았다는 내용 재확인 필요`);
      await runGit(snapshot.workspace, ["merge-base", "--is-ancestor", commit, "HEAD"]);
      const [before, current] = await Promise.all([versionAt(commit), versionAt("HEAD")]);
      if (before && current && before !== current) notes.set(entry, `${commit} 커밋 뒤 버전이 ${before}에서 ${current}로 바뀜. 배포가 남았다는 내용 재확인 필요`);
    } catch { /* 이 컴퓨터에 없는 커밋이거나 Git 저장소가 아니면 표시하지 않습니다. */ }
  }));
  if (!notes.size) return snapshot;
  return { ...snapshot, entries: snapshot.entries.map(entry => notes.has(entry)
    ? { ...entry, validity: [entry.validity, notes.get(entry)].filter(Boolean).join(" · ") } : entry) };
}

module.exports = { awaitsRelease, captureWork, checkReleased, checkWork, cleanWork, workPaths };
