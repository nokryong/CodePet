const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const exec = promisify(execFile);
const targetSystems = { win32: "windows", darwin: "darwin", linux: "linux" };
const targetArchitectures = { x64: "amd64", arm64: "arm64" };

async function stageRemoteSidecar(projectDir, stage, platform, architectures) {
  const folder = path.join(stage, "codepet-remote");
  const go = process.env.CODEPET_BUILD_GO || "go";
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
