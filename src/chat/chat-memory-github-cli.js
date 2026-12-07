const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const exec = promisify(execFile);
const VERSION = "2.101.0";
const RELEASE = `https://github.com/cli/cli/releases/download/v${VERSION}`;
// Digests of the official GitHub release assets used by native builds.
const DIGESTS = {
  "linux_amd64.tar.gz": "9bca2d1c16825f109907a23307628a2f0698fbf99662b73a5cf0b020293072b8",
  "linux_arm64.tar.gz": "b57e8063f18862647c9d22727c32e9da1b963f8bf9db648fe123a6975695640f",
  "macOS_amd64.zip": "a6fd66c88e2f07d6e4e058173db341d07dd74d58cf8f19ae668293d2bb614ca3",
  "macOS_arm64.zip": "e4303e39d8f07141c4bad4b99b01079f05029c59b27076e8fbc825c985ecdd8b",
  "windows_amd64.zip": "bc6c814367b193cd8e713611d61e36013c0ef843b8f516458fe3eda039192794",
  "windows_arm64.zip": "e6cbb2d4afdad3e70f3d38b8d1ebaa3a0870a897cfc0e4cf569826710b96b4fd",
};

function githubCliAsset(platform, arch) {
  const os = { linux: "linux", darwin: "macOS", win32: "windows" }[platform];
  const cpu = { x64: "amd64", arm64: "arm64" }[arch];
  const key = `${os}_${cpu}.${os === "linux" ? "tar.gz" : "zip"}`;
  return DIGESTS[key] ? { name: `gh_${VERSION}_${key}`, digest: DIGESTS[key] } : null;
}

function verify(buffer, asset) {
  if (createHash("sha256").update(buffer).digest("hex") !== asset.digest) throw new Error("GitHub CLI archive checksum mismatch.");
}

async function stageGitHubCli(directory, platform, architectures, fetchRequest = globalThis.fetch) {
  fs.mkdirSync(directory, { recursive: true });
  for (const arch of architectures) {
    const asset = githubCliAsset(platform, arch);
    if (!asset) continue;
    const response = await fetchRequest(`${RELEASE}/${asset.name}`, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`Downloading the official GitHub CLI failed (${response.status}).`);
    const contents = Buffer.from(await response.arrayBuffer());
    verify(contents, asset);
    fs.writeFileSync(path.join(directory, asset.name), contents);
  }
}

async function findExecutable(directory, name) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isFile() && entry.name === name) return file;
    if (entry.isDirectory()) {
      const result = await findExecutable(file, name);
      if (result) return result;
    }
  }
  return null;
}

async function resolveGitHubCli(root, resources = process.resourcesPath) {
  try {
    await exec("gh", ["--version"], { timeout: 5000, windowsHide: true });
    return "gh";
  } catch {}
  const asset = githubCliAsset(process.platform, process.arch);
  const file = resources && asset ? path.join(resources, "github-cli", asset.name) : null;
  if (!file || !fs.existsSync(file)) throw new Error("GitHub sign-in is unavailable in this CodePet build.");
  const executable = process.platform === "win32" ? "gh.exe" : "gh";
  const directory = path.join(root, "runtime", "github-cli", asset.digest);
  const destination = path.join(directory, executable);
  if (fs.existsSync(destination)) return destination;
  verify(fs.readFileSync(file), asset);
  fs.mkdirSync(directory, { recursive: true });
  const staging = fs.mkdtempSync(path.join(directory, ".extract-"));
  try {
    await exec("tar", ["-xf", file, "-C", staging], { timeout: 28000, windowsHide: true });
    const extracted = await findExecutable(staging, executable);
    if (!extracted) throw new Error("The packaged GitHub sign-in executable is missing.");
    const pending = path.join(directory, `${randomUUID()}.tmp`);
    try {
      fs.copyFileSync(extracted, pending);
      fs.chmodSync(pending, 0o700);
      fs.renameSync(pending, destination);
    } finally { fs.rmSync(pending, { force: true }); }
    return destination;
  } finally { fs.rmSync(staging, { recursive: true, force: true, maxRetries: 2 }); }
}

module.exports = { githubCliAsset, resolveGitHubCli, stageGitHubCli };
