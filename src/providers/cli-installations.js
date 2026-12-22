const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { selectCommandPath } = require("../command-resolution");
const { cliCandidates } = require("./provider-command");

const packages = new Map([["claude", "@anthropic-ai/claude-code"], ["codex", "@openai/codex"]]);

async function pathLookup(id, platform) {
  const windows = platform === "win32";
  const finder = windows ? path.join(process.env.SystemRoot, "System32", "where.exe") : "/usr/bin/which";
  try {
    const { stdout } = await promisify(execFile)(finder, windows ? [id] : ["-a", id],
      { timeout: 3000, windowsHide: true, maxBuffer: 65536 });
    return stdout;
  } catch (error) {
    return error.code === 1 ? "" : null;
  }
}

// Never run an additional binary found on PATH. Read only package version metadata.
async function packageVersion(id, file, platform, api) {
  const name = packages.get(id);
  if (!name) return null;
  const paths = platform === "win32" ? path.win32 : path.posix;
  const dir = paths.dirname(file);
  const base = platform === "win32" ? dir : paths.join(dir, "..", "lib");
  const manifest = paths.join(base, "node_modules", name, "package.json");
  try {
    const stat = await api.lstat(manifest);
    if (!stat.isFile() || stat.size > 128 * 1024) return null;
    const data = JSON.parse(await api.readFile(manifest, "utf8"));
    return data.name === name && typeof data.version === "string" &&
      /^\d+\.\d+\.\d+([+-][\w.-]+)?$/.test(data.version) ? data.version : null;
  } catch { return null; }
}

async function inspectInstallations(record, { platform = process.platform, env = process.env,
  home = os.homedir(), lookup = pathLookup, api = fs } = {}) {
  const id = record.providerId || record.id;
  if (!record.commandPath || !["claude", "codex", "agy"].includes(id)) return null;
  const windows = platform === "win32";
  const paths = windows ? path.win32 : path.posix;
  const output = await lookup(id, platform);
  const found = String(output || "").split(/\r?\n/).map(line => line.trim())
    .filter(file => paths.isAbsolute(file) && selectCommandPath(file, platform)).slice(0, 32);
  const first = selectCommandPath(found.join("\n"), platform);
  const files = new Set([record.commandPath, ...found, ...cliCandidates(id, platform, env, home)]);
  const identity = async file => {
    const real = await api.realpath(file).catch(() => file);
    return windows ? real.toLowerCase() : real;
  };
  const selected = await identity(record.commandPath);
  const seen = new Set([selected]);
  const other = [];
  for (const file of files) {
    if (file === record.commandPath) continue;
    const key = await identity(file);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!(await api.stat(file).catch(() => null))?.isFile()) continue;
    other.push({ file, version: await packageVersion(id, file, platform, api) });
  }
  return { file: record.commandPath, version: record.version || null, other,
    pathStatus: output === null ? "unknown" : !first ? "missing"
      : await identity(first) === selected ? "same" : "different" };
}

module.exports = { inspectInstallations };
