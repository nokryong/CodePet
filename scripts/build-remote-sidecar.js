const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const { promisify } = require("node:util");

const exec = promisify(execFile);
const targetSystems = { win32: "windows", darwin: "darwin", linux: "linux" };
const targetArchitectures = { x64: "amd64", arm64: "arm64" };
const macGoArchives = {
  x64: ["go1.27.4.darwin-amd64.tar.gz", "2b799377704ef12db39bd254995d5c348c9cc8d86562ca817724390e56c38f43"],
  arm64: ["go1.27.4.darwin-arm64.tar.gz", "91a44a2b8a716600ad94a4f143e156116620db8828086a6e3602291be9bd0bb4"],
};

async function findGo(stage) {
  if (process.env.CODEPET_BUILD_GO) return process.env.CODEPET_BUILD_GO;
  try {
    await exec("go", ["version"], { windowsHide: true });
    return "go";
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (process.platform !== "darwin" || process.env.GITHUB_ACTIONS !== "true" || !macGoArchives[process.arch]) {
      throw new Error("Go is required to build the embedded remote connection.", { cause: error });
    }
  }

  // The macOS runner image may omit Go. Keep the verified toolchain in this build's staging directory.
  const [filename, sha256] = macGoArchives[process.arch];
  const response = await fetch(`https://go.dev/dl/${filename}`, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`Could not download Go for the macOS runner (${response.status}).`);
  const contents = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(contents).digest("hex") !== sha256) throw new Error("Go archive checksum mismatch.");
  const directory = path.join(stage, "go-toolchain");
  await fs.mkdir(directory, { recursive: true });
  const archive = path.join(directory, filename);
  await fs.writeFile(archive, contents);
  await exec("tar", ["-xzf", archive, "-C", directory]);
  return path.join(directory, "go", "bin", "go");
}

async function stageRemoteSidecar(projectDir, stage, platform, architectures) {
  const folder = path.join(stage, "codepet-remote");
  const go = await findGo(stage);
  for (const arch of architectures) {
    const system = targetSystems[platform];
    const architecture = targetArchitectures[arch];
    if (!system || !architecture) throw new Error(`Unsupported remote target ${platform}/${arch}.`);
    const outputDir = path.join(folder, `${platform}-${arch}`);
    await fs.mkdir(outputDir, { recursive: true });
    const output = path.join(outputDir, platform === "win32" ? "codepet-remote.exe" : "codepet-remote");
    try {
      await exec(go, ["build", "-mod=readonly", "-tags=ts_omit_logtail", "-trimpath", "-o", output, "./cmd/codepet-remote"], {
        cwd: path.join(projectDir, "native", "remote-tsnet"),
        env: { ...process.env, GOOS: system, GOARCH: architecture, CGO_ENABLED: "0" },
        windowsHide: true,
      });
    } catch (error) {
      if (error.code === "ENOENT") throw new Error("Go is required to build the embedded remote connection.", { cause: error });
      throw error;
    }
  }
  return { from: folder, to: "codepet-remote" };
}

module.exports = { stageRemoteSidecar };
