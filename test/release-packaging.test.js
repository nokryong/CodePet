const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const projectDir = path.resolve(__dirname, "..");
const packageJson = JSON.parse(fs.readFileSync(path.join(projectDir, "package.json"), "utf8"));
const buildScript = fs.readFileSync(path.join(projectDir, "scripts", "build.js"), "utf8");
const releaseWorkflow = fs.readFileSync(
  path.join(projectDir, ".github", "workflows", "release.yml"),
  "utf8"
);
const ciWorkflow = fs.readFileSync(
  path.join(projectDir, ".github", "workflows", "ci.yml"),
  "utf8"
);

test("release packaging defines one native package for Windows, Linux, and macOS", () => {
  assert.deepEqual(packageJson.build.win.target, ["portable"]);
  assert.deepEqual(packageJson.build.linux.target, ["AppImage"]);
  assert.deepEqual(packageJson.build.mac.target, [
    { target: "dmg", arch: ["universal"] },
  ]);
  assert.equal(packageJson.build.portable.artifactName, "CodePet-${version}.exe");
  // In the pinned builder this embeds files directly and uses a unique
  // $PLUGINSDIR/app per launch instead of a shared build ID and a 7z copy.
  assert.equal(packageJson.build.portable.useZip, true);
  assert.equal(packageJson.build.portable.unpackDirName, true);
  for (const target of ["win", "mac", "linux"]) {
    // An exclude-only platform file list implicitly adds the whole repository.
    assert.ok(packageJson.build[target].files.includes("package.json"));
  }
  assert.equal(packageJson.build.linux.artifactName, "CodePet-${version}-${arch}.${ext}");
  assert.equal(
    packageJson.build.mac.artifactName,
    "CodePet-${version}-mac-universal.${ext}"
  );
  assert.equal(packageJson.desktopName, "CodePet.desktop");
  assert.equal(packageJson.build.linux.syncDesktopName, true);
});

test("build script selects Linux on Linux and accepts an explicit Linux target", () => {
  assert.match(buildScript, /process\.argv\.includes\("--linux"\).*Platform\.LINUX/);
  assert.match(buildScript, /process\.platform === "linux".*Platform\.LINUX/);
  assert.match(buildScript, /buildReleaseArtifacts/);
});

test("release workflow builds three native runners and uploads all three packages", () => {
  assert.match(releaseWorkflow, /push:[\s\S]*branches:[\s\S]*- main/);
  assert.match(releaseWorkflow, /windows-latest[\s\S]*artifacts\/\*\.exe/);
  assert.match(releaseWorkflow, /ubuntu-latest[\s\S]*artifacts\/\*\.AppImage\*/);
  assert.match(releaseWorkflow, /macos-latest[\s\S]*artifacts\/\*\.dmg/);
  assert.match(releaseWorkflow, /actions\/upload-artifact@v4/);
  assert.match(releaseWorkflow, /actions\/download-artifact@v4/);
  assert.doesNotMatch(releaseWorkflow, /all-platforms/);
  assert.equal((releaseWorkflow.match(/uses: actions\/upload-artifact@/g) || []).length, 1);
  assert.equal((releaseWorkflow.match(/uses: actions\/download-artifact@/g) || []).length, 1);
  assert.match(
    releaseWorkflow,
    /sha256sum CodePet-\*\.exe CodePet-\*\.AppImage CodePet-\*\.AppImage\.zsync CodePet-\*\.dmg/
  );
  assert.match(
    releaseWorkflow,
    /gh-releases-zsync\|nokryong\|CodePet\|latest\|CodePet-\*-x86_64\.AppImage\.zsync/
  );
  assert.match(releaseWorkflow, /appimagetool-x86_64\.AppImage/);
  assert.match(releaseWorkflow, /appimagetool\/releases\/download\/1\.9\.1/);
  assert.match(releaseWorkflow, /ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0/);
  assert.match(releaseWorkflow, /generated_zsync=.*find \./);
  assert.match(releaseWorkflow, /mv "\$generated_zsync" "\$expected_zsync"/);
  assert.match(releaseWorkflow, /--appimage-updateinformation/);
  assert.match(releaseWorkflow, /gh release upload/);
  assert.match(
    releaseWorkflow,
    /gh release upload[^\n]+artifacts\/SHA256SUMS --clobber/
  );
  assert.match(releaseWorkflow, /gh release create[^\n]+--draft/);
  assert.match(releaseWorkflow, /gh release edit[^\n]+--draft=false/);
  assert.match(releaseWorkflow, /chown root:root artifacts\/linux-unpacked\/chrome-sandbox/);
  assert.match(releaseWorkflow, /chmod 4755 artifacts\/linux-unpacked\/chrome-sandbox/);
  assert.match(releaseWorkflow, /xvfb-run -a artifacts\/linux-unpacked\/code-pet/);
  assert.doesNotMatch(releaseWorkflow, /--no-sandbox/);
});

test("release workflow removes Linux validation files before repacking and uploads only native packages", () => {
  const smoke = releaseWorkflow.indexOf("- name: Smoke-test the packaged Linux app");
  const cleanup = releaseWorkflow.indexOf("- name: Remove the Linux smoke-test package");
  const repack = releaseWorkflow.indexOf("- name: Embed AppImage update information");
  assert.ok(smoke >= 0 && cleanup > smoke && repack > cleanup);
  assert.match(releaseWorkflow, /CODEPET_LINUX_SMOKE_TEST:/);
  assert.match(releaseWorkflow, /if: always\(\) && runner.os == 'Linux'\s+run: node scripts\/build-artifacts.js --clean-linux/);
  assert.match(releaseWorkflow, /collect:\s+needs: \[metadata, build\]/);
  assert.match(releaseWorkflow, /Publish the complete three-platform GitHub Release\s+if: needs.metadata.outputs.publish == 'true'/);
});

test("CI는 모든 push와 pull request에서 세 OS 테스트를 실행한다", () => {
  assert.match(ciWorkflow, /push:/);
  assert.match(ciWorkflow, /pull_request:/);
  assert.match(ciWorkflow, /windows-latest/);
  assert.match(ciWorkflow, /ubuntu-latest/);
  assert.match(ciWorkflow, /macos-latest/);
  assert.match(ciWorkflow, /npm ci/);
  assert.match(ciWorkflow, /npm test/);
});
