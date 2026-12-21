// Run with node scripts/smoke-competition.js. No model, user session or real checkout is involved.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-competition-ui-"));
  const env = { ...process.env, CODEPET_COMPETITION_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const child = require("node:child_process").spawnSync(require("electron"), [__filename], {
      windowsHide: true, stdio: "inherit", env, timeout: 30000,
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
  process.exit(process.exitCode);
}

const { app, BrowserWindow } = require("electron");
const profile = process.env.CODEPET_COMPETITION_PROFILE;
assert.ok(profile, "Launch with node scripts/smoke-competition.js");
app.setPath("userData", path.join(profile, "electron"));
app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});

function fixture() {
  window.q = selector => document.querySelector(selector);
  window.calls = [];
  const rounds = [];
  let adopted;
  const api = {
    pcTarget: { remote: false },
    competition: async (sessionId, action, input) => {
      calls.push({ sessionId, action, input });
      if (action === "list") return { ok: true, rounds };
      if (action === "start") {
        rounds.push({ id: "round", title: input.text, createdAt: Date.now() });
        return { ok: true, id: "round" };
      }
      if (action === "apply") {
        adopted = input.candidateId;
        return { ok: true, applied: adopted };
      }
      const rows = ["one", "two"].map(id => ({
        id, name: id, durationMs: 3500, status: "completed", summary: "<img src=x onerror=alert(1)>",
        checks: { test: id === "one" ? "passed" : "failed" },
        ...(action === "compare" ? {
          token: "review-" + id, conflicts: id === "one" ? [] : ["edit.js"], files: ["edit.js"],
          diff: "diff --git a/edit.js b/edit.js\n--- a/edit.js\n+++ b/edit.js\n@@ -1 +1 @@\n-before\n+after\n",
        } : {}),
      }));
      return {
        ok: true, id: "round", title: rounds[0].title, base: "abcdef123456", rows, adopted,
        comparisons: action === "compare" ? [{ left: "one", right: "two", conflicts: ["edit.js"] }] : [],
      };
    },
  };
  window.chatApi = new Proxy(api, { get: (target, key) => target[key] ||
    (String(key).startsWith("on") ? () => () => {} : async () => ({ ok: false })) });
}

async function run() {
  const src = path.join(__dirname, "../src");
  const html = fs.readFileSync(path.join(src, "chat.html"), "utf8")
    .replace("<head>", '<head><base href="' + pathToFileURL(src + path.sep).href + '">')
    .replace('<script src="./chat-state.js"></script>', "<script>(" + fixture.toString() + ')()</script><script src="./chat-state.js"></script>');
  const file = path.join(profile, "fixture.html");
  fs.writeFileSync(file, html);
  const win = new BrowserWindow({
    show: false, width: 1120, height: 740,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const errors = [];
  win.webContents.on("console-message", event => {
    if (event.level === "error" || event.level === 3) errors.push(event.message);
  });
  try {
    await win.loadFile(file);
    const js = code => win.webContents.executeJavaScript(code);
    const until = async code => {
      for (let i = 0; i < 80; i++) {
        if (await js(code)) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error(code + " timed out " + errors.join("\n"));
    };
    await js('activeSessionId = "fixture"; sessionMeta = {id: activeSessionId, permissionMode:"workspace-write"}; renderHeader()');
    assert.equal(await js("getComputedStyle(competitionButton).display"), "none");
    await js('sessionMeta.workspace = "workspace"; agents = ["one","two","other"].map(id=>({id,name:id,available:true,enabled:true}));' +
      'composerInput.value="change a button"; renderHeader(); competitionButton.click()');
    await until("!!q('.competition-task')");
    assert.equal(await js("q('.competition-task').value"), "change a button");
    assert.deepEqual(await js("calls.map(c=>c.action)"), ["list"]);
    assert.equal(await js("q('[data-competition=start]').disabled"), true);
    await js("q('.competition-choice input').click()");
    assert.equal(await js("q('[data-competition=start]').disabled"), true);
    await js("q('.competition-choice input[value=two]').click(); q('[data-competition=start]').click()");
    await until("!!q('[data-competition=compare]')");
    assert.deepEqual(await js("calls.filter(c=>c.action==='start')"), [{
      sessionId: "fixture", action: "start", input: { text: "change a button", agentIds: ["one", "two"] },
    }]);
    assert.equal(await js("!!q('.competition img, [data-competition=choose]')"), false);
    await js("q('[data-competition=compare]').click()");
    await until("!!q('.competition-file')");
    assert.equal(await js("document.querySelectorAll('[data-competition=choose]').length"), 1);
    assert.equal(await js("!!q('.competition-card:nth-child(2) [data-competition=choose]')"), false);
    await js("q('.competition-file').click(); q('.competition [data-diff-mode=split]').click()");
    await until("!!q('.competition .diff-split-row')");
    assert.equal(await js("!!q('.competition .diff-comment-trigger,.competition .diff-hunk-actions')"), false);
    assert.match(await js("q('.competition .diff-view').textContent"), /after/);
    win.setContentSize(380, 700);
    await until("innerWidth<=380");
    assert.equal(await js("q('.competition').scrollWidth-q('.competition').clientWidth"), 0);
    await js("q('[data-competition=choose]').click()");
    assert.equal(await js("calls.some(c=>c.action==='apply')"), false);
    await js("q('[data-competition=apply]').click()");
    await until("!!q('.competition-card.is-chosen')");
    assert.equal(await js("!!q('[data-competition=choose]')"), false);
    assert.deepEqual(await js("calls.filter(c=>c.action==='apply').map(c=>c.input)"), [
      { id: "round", candidateId: "one", token: "review-one" },
    ]);
    await js("chatCompetition.close(); competitionButton.click()");
    await until("!!q('dialog[open] .competition-card.is-chosen')");
    assert.equal(await js("calls.filter(c=>c.action==='start').length"), 1);
    assert.equal(await js("composerInput.value"), "change a button");
    assert.deepEqual(errors, []);
    console.log("Competition smoke passed. Explicit start, read-only split diff, conflict guard, 380px, adoption and history.");
  } catch (error) {
    console.error(errors);
    throw error;
  } finally {
    win.destroy();
  }
}

app.whenReady().then(run).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => app.exit(process.exitCode || 0));
