const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { promisify } = require("node:util");
const { materialize, redacted } = require("./chat-memory-store");
const {
  META_SCOPE,
  INSTRUCTIONS_SCOPE,
  USAGE,
  readMetadata,
  writeMetadata,
  readInstructionsEntries,
  writeInstructionsEntries,
} = require("./chat-memory-sync-metadata");
const { resolveGitHubCli } = require("./chat-memory-github-cli");

const exec = promisify(execFile);
const REPO = "codepet-memory";
const GITHUB_DEVICE_LOGIN_URL = "https://github.com/login/device";
const DESCRIPTION = "CodePet managed private memory sync (v1)";
const BRANCH = "refs/heads/main";
const MAX_BYTES = 8 * 1024 * 1024;
const LOG = /^(user|git-[0-9a-f]{40,64}|shared-[0-9a-f]{32})\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})\.jsonl$/;
// A v1 client accepts Git scope paths only. Reserve a prefix for folder IDs so
// it can preserve the same files even before it supports shared folders.
const SHARED_WIRE_PREFIX = `git-${"0".repeat(31)}1`;
const SHARED_WIRE = new RegExp(`^${SHARED_WIRE_PREFIX}([0-9a-f]{32})/`, "u");
const USERNAME = /^[A-Za-z\d](?:[A-Za-z\d-]{0,37}[A-Za-z\d])?$/;
const NOTICE = "CodePet Memory Sync";

function githubError(message, status) {
  return Object.assign(new Error(message), { status });
}

function ghEnvironment(configDir) {
  const env = { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_NO_EXTENSION_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  for (const name of ["GH_HOST", "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]) delete env[name];
  if (configDir) env.GH_CONFIG_DIR = configDir;
  return env;
}

function remoteGitEnvironment(token) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("GIT_")) delete env[name];
  return { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_ALLOW_PROTOCOL: "https", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
    GIT_AUTHOR_NAME: NOTICE, GIT_COMMITTER_NAME: NOTICE,
    GIT_AUTHOR_EMAIL: "memory-sync@codepet.invalid", GIT_COMMITTER_EMAIL: "memory-sync@codepet.invalid" };
}

function gitInput(cwd, env, args, body) {
  return new Promise((resolve, reject) => {
    const child = execFile("git", args, { cwd, env, windowsHide: true, timeout: 35000, maxBuffer: MAX_BYTES + 4096 },
      (error, stdout) => error ? reject(githubError("The GitHub memory snapshot could not be saved.", 0)) : resolve(stdout.trim()));
    child.stdin.on("error", () => {});
    child.stdin.end(body);
  });
}

function readSnapshot(text) {
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error("The GitHub memory snapshot is too large.");
  const value = JSON.parse(text);
  if (!value || value.format !== NOTICE || value.version !== 1 || !Array.isArray(value.files)) {
    throw new Error("The GitHub repository is not a CodePet memory repository.");
  }
  const files = new Map();
  for (const entry of value.files) {
    const [wireName, content] = Array.isArray(entry) ? entry : [];
    const name = typeof wireName === "string" ? wireName.replace(SHARED_WIRE, "shared-$1/") : "";
    if (!LOG.test(name) || typeof content !== "string" || files.has(name)) throw new Error("The GitHub memory snapshot is invalid.");
    files.set(name, content);
  }
  return files;
}

function snapshotText(files) {
  const wire = [...files].map(([name, content]) => [name.replace(/^shared-/u, SHARED_WIRE_PREFIX), content]);
  const result = JSON.stringify({ format: NOTICE, version: 1, files: wire.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0) });
  if (Buffer.byteLength(result) > MAX_BYTES) throw new Error("The GitHub memory snapshot is too large.");
  return result;
}

function redactDeletedEvents(files, allowed) {
  const buckets = new Map();
  const retained = new Set();
  for (const [name, content] of files) {
    const [, scope, device] = LOG.exec(name);
    if (scope === META_SCOPE || scope === INSTRUCTIONS_SCOPE || !allowed(scope)) continue;
    const parsed = content.split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line));
    if (parsed.some(event => event?.v > 2)) throw new Error("Update CodePet to sync this memory format.");
    if (parsed.some(event => event?.v !== 2 || typeof event.record?.id !== "string" || !Number.isFinite(event.record.rev) ||
      !["active", "superseded", "deleted"].includes(event.record.status))) throw new Error("The GitHub memory log is invalid.");
    if (!buckets.has(scope)) buckets.set(scope, []);
    buckets.get(scope).push({ name, parsed, device });
  }
  for (const logs of buckets.values()) {
    logs.sort((a, b) => a.device < b.device ? -1 : a.device > b.device ? 1 : 0);
    const records = materialize(logs.flatMap(log => log.parsed.map(event => ({ ...event, device: log.device }))));
    for (const record of records) if (record.status !== "deleted") retained.add(record.id);
    const deleted = new Map(records.filter(record => record.status === "deleted").map(record => [record.id, record]));
    for (const log of logs) {
      if (!log.parsed.some(event => deleted.has(event.record.id) && event.record.text)) continue;
      files.set(log.name, log.parsed.map(event => JSON.stringify(deleted.has(event.record.id)
        ? { ...event, record: redacted(event.record, deleted.get(event.record.id)) } : event)).join("\n") + "\n");
    }
  }
  return retained;
}

function scopeFiles(store, allow, device) {
  const files = new Map();
  for (const scope of store.syncableScopes()) {
    const name = `${scope}/${device}.jsonl`;
    if (scope === META_SCOPE || scope === INSTRUCTIONS_SCOPE || !allow(scope) || !LOG.test(name)) continue;
    const file = store.logPath(scope, device);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error("The local memory log cannot be synchronized.");
      files.set(name, fs.readFileSync(file, "utf8"));
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return files;
}

function importFiles(store, files, allow, device, { own = false } = {}) {
  let changed = false;
  for (const [name, text] of files) {
    const [, scope, origin] = LOG.exec(name);
    if (scope === META_SCOPE || scope === INSTRUCTIONS_SCOPE || !allow(scope) || ((origin === device) !== own)) continue;
    const file = store.logPath(scope, origin);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) throw new Error("The local memory log cannot be synchronized.");
      if (own || fs.readFileSync(file, "utf8") === text) continue;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!fs.lstatSync(path.dirname(file)).isDirectory()) throw new Error("The local memory folder is invalid.");
    const temp = `${file}.${randomUUID()}.sync-tmp`;
    try {
      fs.writeFileSync(temp, text, { flag: "wx", mode: 0o600 });
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
    changed = true;
  }
  if (changed) store.reload();
  return changed;
}

function createGitHubTransport({ fetchRequest = globalThis.fetch, ghPath = "gh", configDir, onLoginCode = () => {} } = {}) {
  async function request(token, route, { method = "GET", body } = {}) {
    const result = await fetchRequest(`https://api.github.com${route}`, {
      method, redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": NOTICE },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!result.ok) throw githubError(`GitHub returned HTTP ${result.status}.`, result.status);
    return result.status === 204 ? null : result.json();
  }

  async function tokenFor(account, mode) {
    try {
      const args = ["auth", "token", "--hostname", "github.com"];
      if (account) args.push("--user", account);
      const executable = typeof ghPath === "function" ? await ghPath() : ghPath;
      const { stdout } = await exec(executable, args, { env: ghEnvironment(mode === "device" ? configDir : null), windowsHide: true, timeout: 12000 });
      const token = stdout.trim();
      return token || null;
    } catch (error) {
      if (error?.code === "ENOENT") throw new Error("GitHub CLI is required to connect GitHub memory sync.");
      return null;
    }
  }

  async function login(signal) {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const executable = typeof ghPath === "function" ? await ghPath() : ghPath;
    const env = ghEnvironment(configDir);
    delete env.GH_PROMPT_DISABLED;
    for (const name of Object.keys(env)) if (name.startsWith("GIT_")) delete env[name];
    env.GIT_CONFIG_GLOBAL = path.join(configDir, "gitconfig");
    env.GIT_CONFIG_NOSYSTEM = "1";
    return new Promise((resolve, reject) => {
      const child = spawn(executable, ["auth", "login", "--hostname", "github.com", "--web", "--git-protocol", "https", "--scopes", "repo"],
        { cwd: configDir, env, windowsHide: true, signal });
      let output = "";
      let announced = false;
      const collect = chunk => {
        output = (output + chunk).slice(-3000);
        const code = output.match(/\b[A-Z\d]{4}-[A-Z\d]{4}\b/u)?.[0];
        if (code && !announced) {
          announced = true;
          onLoginCode(code);
          if (child.stdin.writable) child.stdin.write("\n");
        }
      };
      child.stdin.on("error", () => {});
      child.stdout.on("data", collect);
      child.stderr.on("data", collect);
      child.on("error", () => reject(new Error("GitHub sign-in could not start or was canceled.")));
      child.on("close", code => code === 0 ? resolve() : reject(new Error("GitHub sign-in did not complete.")));
    });
  }

  function identity(token) {
    return request(token, "/user");
  }

  async function ensureRepository(token, account, { create = false } = {}) {
    if (!USERNAME.test(account.login)) throw new Error("The GitHub account could not be verified.");
    const route = `/repos/${account.login}/${REPO}`;
    let repo;
    try { repo = await request(token, route); }
    catch (error) {
      if (!create || error.status !== 404) throw error;
      try {
        repo = await request(token, "/user/repos", { method: "POST", body: {
          name: REPO, description: DESCRIPTION, private: true, auto_init: false,
          has_issues: false, has_projects: false, has_wiki: false,
        } });
      } catch (creationError) {
        if (creationError.status !== 422) throw creationError;
        repo = await request(token, route);
      }
    }
    if (repo.owner?.id !== account.id || repo.name !== REPO || repo.private !== true || repo.fork || repo.archived || repo.description !== DESCRIPTION) {
      throw new Error("CodePet could not verify that this is its private GitHub memory repository.");
    }
    return repo;
  }

  async function withSnapshot(token, account, update) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-memory-git-"));
    const env = remoteGitEnvironment(token);
    const url = `https://github.com/${account.login}/${REPO}.git`;
    const git = async (...args) => (await exec("git", args, { cwd, env, windowsHide: true, timeout: 35000, maxBuffer: MAX_BYTES + 4096 })).stdout.trim();
    try {
      await git("init", "--quiet", "--template=");
      const refs = (await git("ls-remote", "--refs", url)).split("\n").filter(Boolean);
      if (refs.length > 1 || (refs.length && !/^[a-f0-9]{40}\s+refs\/heads\/main$/u.test(refs[0]))) {
        throw new Error("The GitHub memory repository has unexpected branches or tags.");
      }
      const head = refs[0]?.split(/\s+/u)[0] || "";
      let remote = new Map();
      if (head) {
        await git("fetch", "--quiet", "--depth=1", url, head);
        const commit = await git("cat-file", "commit", head);
        if (/^parent /mu.test(commit) || !commit.includes(`author ${NOTICE} <memory-sync@codepet.invalid>`) || await git("ls-tree", "--name-only", head) !== "memory.json") {
          throw new Error("The GitHub memory repository contains changes outside CodePet.");
        }
        remote = readSnapshot(await git("show", `${head}:memory.json`));
      }
      const updated = await update(remote);
      if (!updated) return;
      const blob = await gitInput(cwd, env, ["hash-object", "-w", "--stdin"], snapshotText(updated));
      const tree = await gitInput(cwd, env, ["mktree"], `100644 blob ${blob}\tmemory.json\n`);
      const revision = await git("commit-tree", tree, "-m", NOTICE);
      try { await git("push", "--quiet", `--force-with-lease=${BRANCH}:${head}`, url, `${revision}:${BRANCH}`); }
      catch { throw githubError("GitHub memory changed during sync. CodePet will retry.", 409); }
    } catch (error) {
      if (Array.isArray(error?.cmd) || typeof error?.cmd === "string" || error?.code === "ENOENT") {
        throw new Error("The GitHub memory repository could not be reached with Git.");
      }
      throw error;
    } finally {
      // Electron's synchronous remover can leave read-only Git objects on Windows.
      await fs.promises.rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }

  async function deleteRepository(token, account, pinnedId) {
    const repo = await ensureRepository(token, account);
    if (repo.id !== pinnedId) throw new Error("The connected GitHub memory repository has changed.");
    await withSnapshot(token, account, () => null);
    return request(token, `/repos/${account.login}/${REPO}`, { method: "DELETE" });
  }

  return { tokenFor, login, identity, ensureRepository, withSnapshot, deleteRepository };
}

function createChatMemorySync({ store, usage, getConfig, setConfig, listProjects = () => [], onStatus = () => {}, onChanged = () => {}, onInstructionsChanged = () => {}, transport, ghPath }) {
  let error = null;
  let loginCode = null;
  let existingAccount = null;
  let existingAccountId = null;
  let connecting = null;
  let authAbort = null;
  let work = null;
  let pending = null;
  let closed = false;
  let rerun = false;
  let metadata = new Map();
  let instructions = new Map();
  let exchangeTail = Promise.resolve();
  let exchanges = 0;
  const config = () => getConfig() || {};
  const set = patch => setConfig({ ...config(), ...patch });
  const status = () => {
    const saved = config();
    const phase = loginCode || (connecting && !saved.enabled) ? "authenticating"
      : work ? "syncing" : error ? "error" : saved.enabled ? "ready" : "disabled";
    return { enabled: saved.enabled === true, connecting: Boolean(connecting), syncing: Boolean(work),
      phase, account: saved.account?.login || null, ghAccount: existingAccount, userCode: loginCode,
      verificationUri: GITHUB_DEVICE_LOGIN_URL, repo: REPO,
      needsAccountChoice: !saved.enabled && Boolean(existingAccount) && !connecting,
      lastSyncAt: saved.lastSyncAt || null, error,
      projects: listProjects().map(project => ({ id: project.id, projectId: project.id, name: project.name,
        sync: !(saved.excludedScopes || []).includes(store.scopeKey(project.id)), syncable: /^(?:git|shared)-/u.test(store.scopeKey(project.id) || "") })),
    };
  };
  const publish = () => onStatus(status());
  let executable;
  const resolveGh = () => {
    executable ||= resolveGitHubCli(store.root).catch(failure => { executable = null; throw failure; });
    return executable;
  };
  const provider = transport || createGitHubTransport({ ghPath: ghPath || resolveGh, configDir: path.join(store.root, "runtime", "memory-github"),
    onLoginCode: code => { loginCode = code; publish(); } });
  const allows = scope => typeof scope === "string" && scope !== META_SCOPE && scope !== INSTRUCTIONS_SCOPE && !SHARED_WIRE.test(`${scope}/`)
    && (scope === "user" || !(config().excludedScopes || []).includes(scope));

  async function authenticate(saved, mode = saved.account?.mode, account = saved.account?.login) {
    const token = await provider.tokenFor(account, mode);
    if (!token) throw new Error("Sign in to GitHub again to sync memories.");
    const identity = await provider.identity(token);
    if (!Number.isSafeInteger(identity?.id) || !USERNAME.test(identity?.login) || (saved.account && saved.account.id !== identity.id)) {
      throw new Error("The GitHub account differs from the account linked to this memory store.");
    }
    return { token, account: { id: identity.id, login: identity.login, mode } };
  }

  function exchange(mutate, { mutateInstructions } = {}) {
    exchanges += 1;
    const request = exchangeTail.then(async () => {
      if (closed || !config().enabled) throw new Error("GitHub memory sync is off.");
      const saved = config();
      const { token, account } = await authenticate(saved);
      const repo = await provider.ensureRepository(token, account);
      if (repo.id !== saved.repoId) throw new Error("The connected GitHub memory repository has changed.");
      const device = store.deviceId();
      for (const project of listProjects()) {
        const scope = store.scopeKey(project.id);
        if (/^(?:git|shared)-/u.test(scope || "") && allows(scope)) store.load(project.id);
      }
      store.load("user");
      for (let attempt = 0; ; attempt += 1) {
        try {
          let committedFiles, committedMetadata, committedInstructions, retainedIds, result;
          await provider.withSnapshot(token, account, remote => {
            if (closed || !config().enabled || config().repoId !== saved.repoId) throw new Error("GitHub memory sync changed.");
            committedFiles = new Map(remote);
            for (const [name, text] of scopeFiles(store, allows, device)) committedFiles.set(name, text);
            retainedIds = redactDeletedEvents(committedFiles, allows);
            committedMetadata = readMetadata(committedFiles);
            committedInstructions = readInstructionsEntries(committedFiles);
            if (usage) {
              const ownKey = `usage/${device}.json`;
              const ownUsage = usage.exportOwn((scope, id) => allows(scope) && retainedIds.has(id));
              if (Object.keys(ownUsage).length) committedMetadata.set(ownKey, ownUsage);
              else committedMetadata.delete(ownKey);
            }
            if (mutate) result = mutate(committedMetadata);
            if (mutateInstructions) result = mutateInstructions(committedInstructions);
            writeMetadata(committedFiles, committedMetadata);
            writeInstructionsEntries(committedFiles, committedInstructions);
            return snapshotText(committedFiles) !== snapshotText(remote) ? committedFiles : null;
          });
          if (closed || !config().enabled || config().repoId !== saved.repoId) throw new Error("GitHub memory sync changed.");
          const changed = importFiles(store, committedFiles, allows, device);
          const ownChanged = importFiles(store, committedFiles, allows, device, { own: true });
          const usageChanged = usage?.importDevices([...committedMetadata].flatMap(([key, value]) => {
            const match = USAGE.exec(key);
            return match ? [[match[1], value]] : [];
          }), id => retainedIds.has(id));
          const sleepChanged = JSON.stringify([...metadata].filter(([id]) => !USAGE.test(id))) !==
            JSON.stringify([...committedMetadata].filter(([id]) => !USAGE.test(id)));
          const instructionsChanged = JSON.stringify([...instructions]) !== JSON.stringify([...committedInstructions]);
          metadata = committedMetadata;
          instructions = committedInstructions;
          set({ account, lastSyncAt: Date.now() });
          error = null;
          if (changed || ownChanged || usageChanged || sleepChanged) onChanged();
          if (instructionsChanged) onInstructionsChanged(new Map(instructions));
          return result;
        } catch (failure) { if (failure.status !== 409 || attempt >= 2) throw failure; }
      }
    }).finally(() => { exchanges -= 1; });
    exchangeTail = request.catch(() => {});
    return request;
  }

  function syncNow() {
    if (closed || !config().enabled) return Promise.resolve(status());
    if (work) { rerun = true; return work; }
    work = exchange().catch(failure => { if (!closed && config().enabled) error = failure.message; }).finally(() => {
      work = null;
      publish();
      if (rerun && !closed && config().enabled) { rerun = false; schedule(); }
    });
    publish();
    return work;
  }

  function schedule() {
    if (closed || !config().enabled || pending) return;
    pending = setTimeout(() => { pending = null; void syncNow(); }, 900);
    pending.unref?.();
  }
  const interval = setInterval(() => { if (config().enabled) void syncNow(); }, 60_000);
  interval.unref?.();
  schedule();

  function getStatus() {
    return status();
  }

  async function enable({ consent = false, useExisting, account: requestedAccount } = {}) {
    if (config().enabled || connecting) return status();
    if (!consent) throw new Error("Confirm GitHub memory sync before connecting an account.");
    const saved = config();
    if (useExisting == null) {
      try {
        const token = await provider.tokenFor(null, "existing");
        const identity = token ? await provider.identity(token) : null;
        existingAccount = identity?.login || null;
        existingAccountId = identity?.id ?? null;
      } catch { existingAccount = null; existingAccountId = null; }
      if (existingAccount) { publish(); return status(); }
    }
    if (connecting || closed || config().enabled) return status();
    if (useExisting && (!existingAccount || !Number.isSafeInteger(existingAccountId) || (requestedAccount && requestedAccount !== existingAccount))) {
      throw new Error("Select the GitHub account shown in CodePet.");
    }
    error = null;
    authAbort = new AbortController();
    const signal = AbortSignal.any([authAbort.signal, AbortSignal.timeout(11 * 60_000)]);
    connecting = (async () => {
      const mode = useExisting ? "existing" : "device";
      if (!useExisting) await provider.login(signal);
      if (signal.aborted || closed) return;
      const { token, account } = await authenticate(saved, mode, useExisting ? existingAccount : null);
      if (useExisting && account.id !== existingAccountId) throw new Error("The selected GitHub account changed. Confirm the account again.");
      if (signal.aborted || closed) return;
      const repo = await provider.ensureRepository(token, account, { create: true });
      if (signal.aborted || closed) return;
      set({ enabled: true, account, repoId: repo.id });
      loginCode = null;
      await syncNow();
    })().catch(failure => { if (!closed && !authAbort?.signal.aborted) error = failure.message; }).finally(() => {
      connecting = null;
      authAbort = null;
      loginCode = null;
      publish();
    });
    publish();
    return status();
  }

  async function disable({ deleteRemote = false } = {}) {
    authAbort?.abort();
    clearTimeout(pending); pending = null;
    const saved = config();
    if (saved.enabled) set({ enabled: false });
    await Promise.all([work, connecting, exchangeTail]);
    metadata = new Map();
    instructions = new Map();
    if (deleteRemote) {
      if (!saved.repoId) throw new Error("No GitHub memory repository is connected.");
      const { token, account } = await authenticate(saved);
      try { await provider.deleteRepository(token, account, saved.repoId); }
      catch (failure) {
        if (failure.status === 403) throw new Error("GitHub repository deletion requires the delete_repo permission. Local sync is off.");
        throw failure;
      }
      set({ repoId: null, lastSyncAt: null });
    }
    error = null;
    publish();
    return status();
  }

  function setProjectSync(projectId, on) {
    if (!listProjects().some(project => project.id === projectId) || typeof on !== "boolean") throw new Error("Unknown project memory scope.");
    const scope = store.scopeKey(projectId);
    if (!/^(?:git|shared)-/u.test(scope || "")) throw new Error("This project does not have a shared Git identity.");
    const excludedScopes = new Set(config().excludedScopes || []);
    if (on) excludedScopes.delete(scope); else excludedScopes.add(scope);
    set({ excludedScopes: [...excludedScopes] });
    schedule();
    publish();
    return status();
  }

  function close() {
    clearInterval(interval);
    clearTimeout(pending);
    const flush = (pending || rerun) && config().enabled;
    pending = null;
    authAbort?.abort();
    if (!exchanges && !work && !connecting && !flush) { closed = true; return null; }
    return (async () => {
      await work;
      if (flush) await syncNow();
      await exchangeTail;
      closed = true;
      await Promise.all([work, connecting]);
    })();
  }

  function updateSleepMetadata(update) {
    return exchange(entries => {
      const sleep = new Map([...entries].filter(([id]) => id.startsWith("sleep/")));
      const result = update(sleep);
      for (const key of entries.keys()) if (key.startsWith("sleep/")) entries.delete(key);
      for (const [key, value] of sleep) entries.set(key, value);
      return result;
    });
  }

  function updateInstructionsMetadata(update) {
    return exchange(null, { mutateInstructions: update });
  }

  return { getStatus, status, enable, disable, setProjectSync, schedule, syncNow, close, allows,
    updateSleepMetadata, sleepMetadata: () => new Map([...metadata].filter(([id]) => id.startsWith("sleep/"))),
    updateInstructionsMetadata, instructionsMetadata: () => new Map(instructions) };
}

module.exports = { GITHUB_DEVICE_LOGIN_URL, createChatMemorySync, createGitHubTransport, importFiles, readSnapshot, redactDeletedEvents, scopeFiles, snapshotText };
