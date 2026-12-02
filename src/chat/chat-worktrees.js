const fs = require("node:fs/promises");
const path = require("node:path");
const { runGit } = require("./chat-workspace-git");

const gitOptions = { timeout: 60000 };
const safeGit = (cwd, args) => runGit(cwd, ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], gitOptions);

function targetFor(home, sessionId) {
  if (typeof sessionId !== "string" || !/^s[a-z0-9]+-[a-z0-9]{1,6}$/.test(sessionId)) {
    throw new Error("스레드 ID가 올바르지 않습니다.");
  }
  return {
    path: path.resolve(home, "worktrees", sessionId),
    branch: `codepet/${sessionId.slice(-15)}`,
  };
}

async function worktreeAvailability(workspace) {
  if (!workspace) return { isRepo: false, canCreate: false };
  let root;
  try { root = (await safeGit(workspace, ["rev-parse", "--show-toplevel"])).stdout.trim(); }
  catch { return { isRepo: false, canCreate: false }; }
  try {
    const head = (await safeGit(root, ["rev-parse", "--verify", "HEAD^{commit}"])).stdout.trim();
    return { isRepo: true, canCreate: true, root, head };
  } catch {
    return { isRepo: true, canCreate: false };
  }
}

async function createThreadWorktree(home, sessionId, workspace) {
  const target = targetFor(home, sessionId);
  const { canCreate, root, head } = await worktreeAvailability(workspace);
  if (!canCreate) throw new Error("첫 커밋이 있는 Git 프로젝트에서 Worktree를 만들 수 있습니다.");
  const parent = path.dirname(target.path);
  await fs.mkdir(parent, { recursive: true });
  const relativeParent = path.relative(await fs.realpath(home), await fs.realpath(parent));
  if (relativeParent !== "worktrees") throw new Error("Worktree 저장 폴더를 확인할 수 없습니다.");
  const reuse = await safeGit(root, ["show-ref", "--verify", "--quiet", `refs/heads/${target.branch}`]).then(() => true, () => false);
  const args = reuse ? [target.path, target.branch] : ["-b", target.branch, target.path, head];
  try { await safeGit(root, ["worktree", "add", ...args]); }
  catch { throw new Error("Worktree를 만들지 못했습니다. Git 작업 상태와 대상 폴더를 확인해 주세요."); }
  return { ...target, repo: root };
}

async function removeThreadWorktree(home, sessionId, worktree) {
  try {
    const target = targetFor(home, sessionId);
    if (path.relative(target.path, worktree.path) || target.branch !== worktree.branch) return false;
    let entry;
    try { entry = await fs.lstat(target.path); }
    catch (error) { if (error.code === "ENOENT") return true; throw error; }
    if (!entry.isDirectory()) return false;
    const [source, linked, actualRoot] = await Promise.all([
      safeGit(worktree.repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      safeGit(target.path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      safeGit(target.path, ["rev-parse", "--show-toplevel"]),
    ]);
    if (path.relative(source.stdout.trim(), linked.stdout.trim()) || path.relative(target.path, actualRoot.stdout.trim())) return false;
    const status = await safeGit(target.path, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none"]);
    if (status.truncated || status.stdout) return false;
    // Git checks for outstanding changes again. Preserve the branch and any commits on it.
    await safeGit(worktree.repo, ["worktree", "remove", "--", target.path]);
    return true;
  } catch {
    return false;
  }
}

module.exports = { worktreeAvailability, createThreadWorktree, removeThreadWorktree };
