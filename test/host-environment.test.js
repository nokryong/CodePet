const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { dropCodexDesktopEnvironment } = require("../src/host-environment");

test("Codex Desktop package markers are removed and other settings are kept", () => {
  const env = {
    CODEX_WINDOWS_REGISTERED_CORE: "1", CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY: "OpenAI.Codex_x",
    CODEX_HOME: "C:\codex", PATH: "bin",
  };
  dropCodexDesktopEnvironment(env);
  assert.deepEqual(env, { CODEX_HOME: "C:\codex", PATH: "bin" });
  dropCodexDesktopEnvironment(env);
  assert.deepEqual(env, { CODEX_HOME: "C:\codex", PATH: "bin" });
});

test("the main process cleans its environment before loading anything that can start a CLI", () => {
  const main = fs.readFileSync(path.join(__dirname, "../src/main.js"), "utf8");
  const clean = main.indexOf('require("./host-environment").dropCodexDesktopEnvironment()');
  assert.ok(clean >= 0);
  assert.ok(clean < main.indexOf('require("./linux-window-backend")'));
  assert.ok(clean < main.indexOf("claimInstance("));
});
