const assert = require("node:assert/strict");
const test = require("node:test");
const { createState, firstLine, stepLabel } = require("../src/chat-agent-room");
const scene = require("../src/chat-agent-room-scene");

async function danceScene(choices, missing = () => false) {
  const sprites = [];
  const ctx = new Proxy({
    drawImage(name, sx, sy, width, height) {
      if (/-(dance[23]|amiya)$/.test(name)) {
        assert.equal(width, 200);
        assert.equal(height, 200);
        sprites.push([name, sy / 200 * 8 + sx / 200]);
      }
    },
  }, { get: (obj, key) => obj[key] ?? (() => {}) });
  const room = await scene.create({ getContext: () => ctx }, {
    random: () => choices.shift() ?? 0,
    async load(name) {
      assert.ok(scene.assets.includes(name));
      if (missing(name)) throw Error("Missing sheet");
      return name;
    },
  });
  return { room, sprites };
}

test("all three dancers finish each GIF in sync across greetings, replies and work", async () => {
  const { room, sprites } = await danceScene([0, .5, .9, 0]);
  const events = [{}, { wave: true, elapsed: .1 }, { line: "hello" }, { busy: true },
    { exhausted: true }, { visit: 1, elapsed: .5 }];
  let ms = 0;
  for (const [name, count, delay] of [["dance2", 35, 80], ["dance3", 34, 100], ["amiya", 71, 100]]) {
    for (let frame = 0; frame < count; frame++) {
      const positions = room.draw(ms / 1000, [0, 1, 2].map(i => events[(frame + i) % events.length]));
      for (const [i, key] of ["claude", "zip", "gem"].entries()) {
        const { x, y, action } = positions[i];
        assert.equal(action, "dance");
        assert.deepEqual(sprites[i], [key + "-" + name, frame]);
        assert.deepEqual(room.hit(x, y + 90), [i]);
      }
      // A paused redraw or a click in the same frame cannot advance the clip.
      room.draw(ms / 1000, [{ wave: true }, {}, {}]);
      assert.deepEqual(sprites.slice(3), sprites.slice(0, 3));
      sprites.length = 0;
      ms += delay;
    }
  }
  room.draw(ms / 1000, [{}, {}, {}]);
  assert.deepEqual(sprites[0], ["claude-dance2", 0]);
  assert.deepEqual(room.hit(200, 86), [0, 1, 2]);
});

test("a missing sheet skips just that routine, or falls back to the original room", async () => {
  const { room, sprites } = await danceScene([0], name => name === "gem-dance2");
  room.draw(0, [{}, {}, {}]);
  assert.deepEqual(sprites[0], ["claude-dance3", 0]);
  const fallback = await danceScene([0], name => /-(dance[23]|amiya)$/.test(name));
  assert.equal(fallback.room.draw(0, [{ busy: true }, {}, {}])[0].action, "code");
});

test("the room opens without a project, and the IPC still requires the active thread and trusted chat window", async t => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { pathToFileURL } = require("node:url");
  const { ChatStore } = require("../src/chat/chat-store");
  const { createChatFeature } = require("../src/chat/chat-ipc");
  // macOS may expose its temp root through /var -> /private/var. The
  // workspace file tool correctly rejects aliased paths, so use a canonical fixture.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "codepet-agent-room-")));
  const store = new ChatStore({ root }).init();
  const session = store.createSession({});
  const other = store.createSession({});
  const handlers = new Map();
  class ChatWindow {
    webContents = { mainFrame: {}, send() {} };
    loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
    isDestroyed() { return false; }
    show() {}
    focus() {}
    setMenuBarVisibility() {}
    on() {}
    once() {}
  }
  const feature = createChatFeature({ store, electron: {
    BrowserWindow: ChatWindow, ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
  } });
  t.after(() => {
    feature.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  feature.registerIpcHandlers();
  const sender = feature.openWindow(session.id).webContents;
  const trusted = { sender, senderFrame: sender.mainFrame };
  const activate = handlers.get("chat:tools:activate");
  const input = { sessionId: session.id, tab: "room" };
  assert.equal((await activate(trusted, input)).ok, true);
  assert.equal((await activate({}, input)).ok, false);
  assert.equal((await activate(trusted, { ...input, sessionId: other.id })).ok, false);
  assert.equal((await activate(trusted, { ...input, tab: "unknown" })).ok, false);
  assert.equal((await activate(null, input, {})).ok, true);
  assert.equal((await activate(null, { ...input, tab: "terminal" }, {})).ok, false);

  const aDir = path.join(root, "a");
  const bDir = path.join(root, "b");
  fs.mkdirSync(aDir);
  fs.mkdirSync(bDir);
  fs.writeFileSync(path.join(aDir, "a.txt"), "a");
  fs.writeFileSync(path.join(bDir, "b.txt"), "b");
  store.updateMeta(session.id, { workspace: aDir });
  store.updateMeta(other.id, { workspace: bDir });
  const files = handlers.get("chat:tools:files");
  assert.equal((await activate(trusted, { sessionId: session.id, tab: "files" })).ok, true);
  assert.equal((await files(trusted, { sessionId: session.id })).ok, true);
  feature.openWindow(other.id);
  assert.equal((await files(trusted, { sessionId: session.id })).ok, false);
  assert.equal((await activate(trusted, { sessionId: other.id, tab: "files" })).ok, true);
  // A delayed outgoing renderer close must not close a new thread's active tool.
  assert.equal((await activate(trusted, { sessionId: session.id, tab: null })).ok, true);
  assert.deepEqual((await files(trusted, { sessionId: other.id })).entries.map(entry => entry.name), ["b.txt"]);
  assert.equal((await activate(trusted, { sessionId: other.id, tab: null })).ok, true);
  assert.equal((await files(trusted, { sessionId: other.id })).ok, false);

  const remote = { activeSessionId: other.id, pendingAttachments: new Map() };
  assert.equal((await activate(null, { sessionId: other.id, tab: "files" }, remote)).ok, true);
  assert.equal((await activate(null, { sessionId: session.id, tab: null }, remote)).ok, true);
  assert.equal((await activate(null, { sessionId: session.id, tab: "room" }, remote)).ok, false);
  assert.deepEqual((await files(null, { sessionId: other.id }, remote)).entries.map(entry => entry.name), ["b.txt"]);
  assert.equal((await activate(null, { sessionId: other.id, tab: null }, remote)).ok, true);
  assert.equal((await files(null, { sessionId: other.id }, remote)).ok, false);
});

function setup() {
  let time = 0;
  const model = createState({
    text: value => value,
    characterFor: (id, provider) => provider || (id === "second" ? "codex" : id),
    now: () => time,
  });
  const stop = model.listen(() => {});
  const get = id => model.snapshot().find(person => person.id === id);
  const run = (kind, fields) => model.run({ kind, agentId: "codex", runId: "a", ...fields });
  return { model, get, run, stop, advance: ms => { time += ms; } };
}

test("the room follows concurrent activity and only shows public step labels", () => {
  const { model, get, run } = setup();
  model.sync(["claude", "codex"]);
  run("run-start");
  run("step", { step: { id: "s", type: "command", target: "npm test --private", status: "running" } });
  run("step", { agentId: "claude", runId: "b", step: { id: "s", type: "read", target: "private.txt", status: "running" } });
  assert.deepEqual(model.snapshot().map(p => p.line), ["파일 확인 중", "테스트 중", ""]);
  run("step", { step: { id: "t", type: "edit", status: "running" } });
  assert.equal(get("codex").line, "파일 수정 중");
  run("step", { step: { id: "t", type: "edit", status: "done" } });
  assert.equal(get("codex").line, "테스트 중");
  run("run-start", { runId: "new" });
  run("step", { step: { id: "s", type: "command", status: "running" } });
  assert.equal(get("codex").line, "작업 중");
  run("status", { runId: "new", label: "검토 중" });
  assert.equal(get("codex").line, "검토 중");
  run("status", { runId: "new", label: "실행: private" });
  assert.equal(get("codex").line, "작업 중");
  model.sync(["claude"]);
  assert.equal(get("codex").busy, false);
  assert.equal(get("claude").busy, true);
  assert.equal(stepLabel({ type: "web" }), "웹 검색 중");
});

test("short-lived replies do not replay on reopen, in another thread, or after reset", () => {
  const { model, get, advance, stop } = setup();
  const message = { authorType: "agent", author: "second", text: "[[CODEPET_EMOTE:하트]]\n**완료!**\n다음 줄" };
  model.message({ ...message, authorType: "user" });
  assert.equal(get("codex").line, "");
  model.message({ ...message, phase: "commentary" });
  assert.equal(get("codex").wave, false);
  model.message(message);
  assert.equal(get("codex").wave, true);
  assert.equal(get("codex").line, "완료!");
  advance(2000);
  assert.equal(get("codex").wave, false);
  advance(4000);
  assert.equal(get("codex").line, "");
  model.message({ ...message, error: true, text: "sensitive diagnostic" });
  assert.equal(get("codex").wave, false);
  assert.equal(get("codex").line, "작업 실패");
  model.reset();
  assert.ok(model.snapshot().every(p => !p.line && !p.busy));
  model.greet(1);
  assert.equal(get("codex").line, "주인님!");
  stop();
  model.message(message);
  model.listen(() => {});
  assert.equal(get("codex").line, "");
  assert.equal(firstLine("## [결과](https://example.org) [[CODEPET_MEMORY:private]]"), "결과");
  assert.equal(Array.from(firstLine("가".repeat(100))).length, 40);
});

test("only a real peer start makes the caller visit the recipient", () => {
  const { model, get, run, advance } = setup();
  model.message({ authorType: "agent", author: "claude", text: "@짚 검토 부탁해" });
  assert.equal(get("claude").visit, undefined);
  model.sync(["codex"]);
  run("run-start", { calledBy: "claude" });
  assert.equal(get("claude").visit, 1);
  assert.equal(get("claude").line, "짚!");
  assert.equal(get("codex").busy, true);
  advance(3600);
  assert.equal(get("claude").visit, undefined);
  run("run-start", { calledBy: "second" });
  assert.equal(get("codex").visit, undefined);
});

test("exhaustion requires known fresh usage, and an active alternate account takes priority", () => {
  const { model, get } = setup();
  model.usage([{ id: "codex", remaining: 0 }, { id: "claude", remaining: 0, stale: true }, { id: "agy", remaining: null }]);
  assert.deepEqual(model.snapshot().map(p => p.exhausted), [false, true, false]);
  model.sync(["second"]);
  assert.equal(get("codex").exhausted, false);
  assert.equal(get("codex").busy, true);
  model.sync([]);
  assert.equal(get("codex").exhausted, true);
  model.usage([{ id: "codex", remaining: 73 }]);
  assert.equal(get("codex").exhausted, false);
});
