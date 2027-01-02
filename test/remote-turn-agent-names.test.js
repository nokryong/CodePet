const test = require("node:test");
const assert = require("node:assert/strict");
const { createRemoteUi } = require("../src/remote-web/app-ui");
const { createRemoteChatRender } = require("../src/remote-web/app-chat-render");

test("remote live status uses exact room participant names, including two presets from the same CLI", t => {
  const node = () => ({
    hidden: true, dataset: {}, classList: { add() {} },
    children: [], textContent: "",
    replaceChildren(...items) { this.children = items; },
    append(...items) { this.children.push(...items); },
    setAttribute() {}, addEventListener() {},
  });
  const prior = global.document;
  global.document = { createElement: node, createTextNode: String };
  t.after(() => { global.document = prior; });
  const dom = new Proxy({}, { get(target, key) { return target[key] ||= node(); } });
  const uiText = (text, ...args) => Array.isArray(text) ? String.raw({ raw: text }, ...args) : text;
  const noop = () => {};
  const ctx = {
    dom, uiText, store: {}, constants: {}, libs: {}, state: {},
    notifyConnectionState: noop,
    rooms: { renderPcSwitcher: noop, renderUsageMiniBar: noop, renderSettingsPcList: noop,
      renderProjectFilters: noop, filteredRooms: s => s.rooms, renderRoomsList: noop },
    roomSettings: { renderRoomSettingsSheet: noop },
  };
  ctx.ui = createRemoteUi(ctx);
  Object.assign(ctx.ui, {
    connectionText: String, renderApprovals: noop, isNearBottom: () => false,
    createAvatarElement: node, buildStepsDetails: (_steps, options) => options,
  });
  const state = {
    connection: "connected", activeRoomId: "a",
    rooms: [
      { id: "a", agents: [
        { id: "codex", providerId: "codex", name: "Atlas" },
        { id: "codex-2", providerId: "codex", name: "Tester" },
      ] },
      { id: "b", agents: [{ id: "codex", providerId: "codex", name: "Other" }] },
    ],
    approvals: [], turnStateByRoom: {}, skillsByRoom: {}, selectedSkillIdsByRoom: {},
    replyToByRoom: {}, pendingAttachmentsByRoom: {}, messagesByRoom: {}, hasMoreByRoom: {},
    turnsByRoom: { a: { codex: "thinking", "codex-2": "working" }, b: { codex: "working", claude: "thinking" } },
    turnLabelsByRoom: { a: { "codex-2": "Indexing" } },
    stepsByRoom: { a: { "codex-2": [{ text: "test" }] } },
  };
  const renderer = createRemoteChatRender(ctx);
  renderer.render(state);
  assert.equal(dom.turnStatusBar.textContent, "Atlas 생각하는 중… · Tester: Indexing");
  assert.equal(dom.liveStepsHost.children[0].title, "Tester · 1단계 진행 중");
  state.activeRoomId = "b";
  renderer.render(state);
  assert.equal(dom.turnStatusBar.textContent, "Other 작업 중… · 클 생각하는 중…");
  assert.equal(dom.liveStepsHost.hidden, true);
});
