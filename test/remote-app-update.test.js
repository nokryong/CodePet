const test = require("node:test");
const assert = require("node:assert/strict");
const { selectAndroidUpdate } = require("../src/remote-web/app-update");

function release(version, properties = {}) {
  const tag = `v${version}`;
  const name = `CodePet-Remote-${version}.apk`;
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    assets: [{
      name, state: "uploaded", size: 100,
      browser_download_url: `https://github.com/nokryong/CodePet/releases/download/${tag}/${name}`,
    }],
    ...properties,
  };
}

test("Android can upgrade from an RC to stable even when a newer desktop release has no APK", () => {
  const releases = [release("1.9.0", { assets: [] }), release("1.8.0"), release("1.7.1")];
  assert.deepEqual(selectAndroidUpdate("1.8.0-rc.3", releases), { status: "available", version: "1.8.0" });
  assert.deepEqual(selectAndroidUpdate("1.8.0", releases), { status: "up-to-date" });
});

test("Android selects the highest official stable APK and rejects unexpected asset URLs", () => {
  const foreignAsset = release("3.0.0");
  foreignAsset.assets[0].browser_download_url = "https://example.com/CodePet-Remote-3.0.0.apk";
  const releases = [
    release("2.10.0"), foreignAsset, release("2.9.0"), release("4.0.0", { draft: true }),
    release("5.0.0", { prerelease: true }), release("6.0.0-rc.1"),
  ];
  assert.deepEqual(selectAndroidUpdate("1.8.0", releases), { status: "available", version: "2.10.0" });
  assert.deepEqual(selectAndroidUpdate("1.8.0", null), { status: "unavailable" });
});
