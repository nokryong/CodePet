const path = require("node:path");
const { build, Platform } = require("electron-builder");
const { buildReleaseArtifacts } = require("./build-artifacts");
const { stageRemoteSidecar } = require("./build-remote-sidecar");
const { stageGitHubCli } = require("../src/chat/chat-memory-github-cli");

const projectDir = path.resolve(__dirname, "..");
const outputDir = path.join(projectDir, "artifacts");

// 기본은 현재 OS용 빌드입니다. `npm run dist -- --win` / `--mac`으로 명시할 수 있습니다.
function resolveTargetPlatform() {
  if (process.argv.includes("--win")) return Platform.WINDOWS;
  if (process.argv.includes("--mac")) return Platform.MAC;
  if (process.argv.includes("--linux")) return Platform.LINUX;
  if (process.platform === "darwin") return Platform.MAC;
  if (process.platform === "linux") return Platform.LINUX;
  return Platform.WINDOWS;
}

async function main() {
  const target = resolveTargetPlatform();
  const platform = target === Platform.MAC ? "darwin" : target === Platform.LINUX ? "linux" : "win32";
  await buildReleaseArtifacts({
    projectDir,
    outputDir,
    build,
    targets: target.createTarget(),
    stagePackages: async (stage) => {
      const folder = path.join(stage, "github-cli");
      const architectures = platform === "darwin" ? ["x64", "arm64"] : [process.arch === "arm64" ? "arm64" : "x64"];
      const [, sidecar] = await Promise.all([
        stageGitHubCli(folder, platform, architectures),
        stageRemoteSidecar(projectDir, stage, platform, architectures),
      ]);
      return [{ from: folder, to: "github-cli" }, sidecar];
    },
    keepLinuxUnpacked: process.env.CODEPET_LINUX_SMOKE_TEST === "1",
    validatePackage: ["win32", "darwin"].includes(process.platform) ? require("./smoke-package").smokePackage : null,
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
