const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readChatRenderer } = require("./helpers/chat-renderer");

// Git checkouts on Windows use CRLF; renderer function markers are logical lines.
const source = readChatRenderer().replace(/\r\n/g, "\n");
function between(first, last) {
  const start = source.indexOf(first);
  const end = source.indexOf(last, start);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}
const composerSource = between("const sessionDrafts = new Map();", 'composerInput.addEventListener("input"');
const panelSource = between("const MAX_DIFF_LINES =", "for (const button of sideTabs) {\n  button.addEventListener");
const stateSource = between("function applyFullState(full)", "// --- 이벤트 구독 ---");
const selectionSource = between("function queueSessionNavigation(action)", "// --- 헤더 ---");

function fixture() {
  const nothing = () => {};
  const calls = [];
  const pending = [];
  const sent = [];
  let hostSession = null;
  const panels = new Map();
  const list = new Map();
  const classList = { add: nothing, remove: nothing, toggle: nothing };
  const element = (id, hidden = false) => ({
    id, hidden, classList, dataset: {}, style: {}, childElementCount: 0,
    setAttribute: nothing, focus: nothing, scrollTop: 0, scrollHeight: 2000, clientHeight: 300,
    replaceChildren(...nodes) {
      this.nodes = nodes;
      this.childElementCount = nodes.length;
      if (!nodes.length && this.scrollNode) this.scrollNode.scrollTop = 0;
    },
    querySelector() { return this.scrollNode; },
  });
  const tabs = ["changes", "files", "terminal", "browser", "memory", "room"];
  for (const tab of tabs) {
    const panel = element("side-tab-" + tab, tab !== "changes");
    panel.scrollNode = element("scroll-" + tab);
    panels.set(panel.id, panel);
    list.set(tab, panel);
  }
  const sidePanel = element("side-panel", true);
  const sideTabs = tabs.map(tab => ({
    dataset: { tab }, classList, setAttribute: nothing,
    getAttribute: () => "side-tab-" + tab,
  }));
  const input = {
    value: "", style: {}, scrollHeight: 20, selectionStart: 0, selectionEnd: 0,
    setSelectionRange(start, end, direction) {
      Object.assign(this, { selectionStart: start, selectionEnd: end, selectionDirection: direction });
    },
    focus: nothing,
  };
  const entries = ["a", "b", "c"].map(id => ({ id }));
  const full = id => ({
    activeSessionId: id, sessions: entries,
    session: { meta: { id, workspace: "/workspace/" + id }, agents: [], messages: [] },
  });
  const ctx = vm.createContext({
    composerInput: input, sendButton: { disabled: false }, pickedSkills: new Map(), pickedSkillIds: () => [],
    closeMentionPopup: nothing, pendingReplyTo: null, pendingAttachments: [],
    clearPendingReply: nothing, renderPendingAttachments: nothing,
    activeSessionId: null, sessionSelectionRequest: 0, sessionSelectionPending: false,
    pendingSessionNavigations: 0, sessionNavigationTail: Promise.resolve(), isRemoteMirror: true,
    sessions: entries, providers: [], diagnostics: [], agents: [], typingAgents: new Set(),
    normalizeTurnState: value => value || {}, turnState: {}, sessionMeta: null, contextUsage: {},
    call: async value => value, renderAllMessages: nothing, renderEmptyThread: nothing,
    renderSessions: nothing, renderHeader: nothing, renderAgents: nothing, renderTyping: nothing,
    renderTurnQueue: nothing, scrollToBottom: nothing, chatScroll: { scrollTop: 0 },
    applyUsageWarningThreshold: nothing, historyScrollTop: 0,
    resetSessionSearchState: nothing, workReview: { close: nothing }, chatImages: { close: nothing },
    remoteMirrorUi: null, narrowLayout: { matches: false },
    sidePanel, sidePanelBody: list.get("changes"), sidePanelButton: element("toggle"), sideTabs,
    sidePanelFullWidth: false, appEl: { classList, style: { getPropertyValue: () => "" } },
    updateSidePanelExpandButton: nothing,
    document: { getElementById: id => panels.get(id), createElement: tag => element(tag) },
    uiText: String, chatArtwork: { characterFor: nothing }, agentById: nothing,
    workspaceControl: (tag, name, text) => ({ tag, name, text, addEventListener: (evt, fn) => { ctx.resume = fn; } }),
    insertAgentMention: nothing, navigateToMessage: nothing, formatRelativeTime: nothing, appendHighlightedText: nothing,
    window: {
      chatAgentRoom: { createState: () => ({ reset: nothing }), mount: () => ({ dispose: nothing }) },
      chatApi: {
        sessionsSelect: id => new Promise(resolve => pending.push({
          id, resolve: result => {
            if (result) hostSession = result.activeSessionId;
            resolve(result);
          },
        })),
        state: async () => hostSession ? full(hostSession) : null,
        send: (id, text) => new Promise(resolve => sent.push({ id, text, resolve })),
        activateWorkspaceTool: async (id, tab) => { calls.push([id, tab]); return { ok: true }; },
      },
    },
    refreshWorkspaceChanges: async () => {},
    mountWorkspaceFiles: async panel => { panel.replaceChildren({}); },
  });
  vm.runInContext(panelSource, ctx);
  vm.runInContext(composerSource, ctx);
  vm.runInContext(stateSource, ctx);
  vm.runInContext(selectionSource, ctx);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { ctx, input, entries, full, calls, pending, sent, sidePanel, list, settle };
}

test("actual state transition saves text, skill selection and caret by session; fresh, cleared and same-session drafts stay isolated", () => {
  const { ctx, input, full } = fixture();
  ctx.applyFullState(full("a"));
  input.value = "  Draft for A\n$skill  ";
  input.setSelectionRange(2, 5, "backward");
  ctx.pickedSkills.set("skill", "a-skill");
  ctx.applyFullState(full("b"));
  assert.equal(input.value, "");
  assert.equal(ctx.pickedSkills.size, 0);
  input.value = "Draft for B";
  ctx.applyFullState(full("b"));
  assert.equal(input.value, "Draft for B", "same-session refresh does not replace unsent text");
  ctx.applyFullState(full("a"));
  assert.equal(input.value, "  Draft for A\n$skill  ");
  assert.deepEqual([input.selectionStart, input.selectionEnd, input.selectionDirection], [2, 5, "backward"]);
  assert.equal(ctx.pickedSkills.get("skill"), "a-skill");
  input.value = "";
  ctx.applyFullState(full("b"));
  assert.equal(input.value, "Draft for B");
  ctx.applyFullState(full("a"));
  assert.equal(input.value, "");
  assert.equal(ctx.pickedSkills.size, 0);
});

test("sending one draft clears only the originating draft, even if send finishes after switching", async () => {
  const { ctx, input, full, sent } = fixture();
  ctx.applyFullState(full("a"));
  input.value = "send A";
  ctx.pendingAttachments = [{ id: "a-file" }];
  const sending = ctx.sendCurrentMessage();
  assert.equal(input.value, "");
  ctx.applyFullState(full("b"));
  ctx.pendingAttachments = [{ id: "b-file" }];
  input.value = "keep B";
  sent[0].resolve({ ok: true });
  await sending;
  assert.deepEqual([sent[0].id, sent[0].text], ["a", "send A"]);
  assert.equal(input.value, "keep B");
  assert.equal(ctx.pendingAttachments[0].id, "b-file");
  ctx.applyFullState(full("a"));
  assert.equal(input.value, "");
  ctx.applyFullState(full("b"));
  assert.equal(input.value, "keep B");
});

test("a send finishing after return to its own thread does not remove a newly attached file or draft", async () => {
  const { ctx, input, full, sent } = fixture();
  ctx.applyFullState(full("a"));
  input.value = "first message";
  ctx.pendingAttachments = [{ id: "old" }];
  const sending = ctx.sendCurrentMessage();
  ctx.applyFullState(full("b"));
  ctx.applyFullState(full("a"));
  ctx.pendingAttachments = [{ id: "new" }];
  input.value = "new draft";
  sent[0].resolve({ ok: true });
  await sending;
  assert.equal(input.value, "new draft");
  assert.equal(ctx.pendingAttachments[0].id, "new");
});

test("A→B→C requests are serialized through the asynchronous host and failed selection keeps the shown draft", async () => {
  const { ctx, input, full, pending, sent, settle } = fixture();
  ctx.applyFullState(full("a"));
  input.value = "A draft";
  const toB = ctx.selectSession("b");
  const toC = ctx.selectSession("c");
  await settle();
  assert.equal(ctx.sessionSelectionPending, true);
  assert.deepEqual(pending.map(({ id }) => id), ["b"], "C must not reach an older host before B has finished");
  await ctx.sendCurrentMessage();
  assert.equal(sent.length, 0);
  pending[0].resolve(full("b"));
  await toB;
  await settle();
  assert.equal(ctx.activeSessionId, "b");
  assert.equal(ctx.sessionSelectionPending, true);
  assert.equal(input.value, "");
  await ctx.sendCurrentMessage();
  assert.equal(sent.length, 0);
  assert.deepEqual(pending.map(({ id }) => id), ["b", "c"]);
  pending[1].resolve(full("c"));
  await toC;
  assert.equal(ctx.activeSessionId, "c");
  assert.equal(ctx.sessionSelectionPending, false);
  input.value = "C draft";
  const failed = ctx.selectSession("b");
  await settle();
  pending[2].resolve(null);
  await failed;
  assert.equal(ctx.activeSessionId, "c");
  assert.equal(input.value, "C draft");
  assert.equal(ctx.sessionSelectionPending, false);
  const toA = ctx.selectSession("a");
  await settle();
  pending[3].resolve(full("a"));
  await toA;
  assert.equal(input.value, "A draft");
});

test("mismatched session detail cannot be used with another session's draft", () => {
  const { ctx, input, full } = fixture();
  ctx.applyFullState(full("a"));
  input.value = "A draft";
  const inconsistent = full("b");
  inconsistent.session.meta.id = "c";
  inconsistent.session.pendingAttachments = [{ id: "c-file" }];
  assert.equal(ctx.applyFullState(inconsistent), false);
  assert.equal(ctx.activeSessionId, "a");
  assert.equal(input.value, "A draft");
  assert.equal(ctx.pendingAttachments.length, 0);
});

test("state refresh, create-like navigation and selection share the host request queue", async () => {
  const { ctx, input, full, pending, settle } = fixture();
  ctx.applyFullState(full("a"));
  input.value = "A draft";
  let finish;
  const waiting = ctx.queueSessionNavigation(async () => {
    await new Promise(resolve => { finish = resolve; });
    ctx.applyFullState(full("b"));
  });
  const select = ctx.selectSession("c");
  await settle();
  assert.equal(pending.length, 0);
  assert.equal(ctx.sessionSelectionPending, true);
  finish();
  await waiting;
  await settle();
  assert.deepEqual(pending.map(({ id }) => id), ["c"]);
  pending[0].resolve(full("c"));
  await select;
  assert.equal(ctx.activeSessionId, "c");
  assert.equal(input.value, "");
});

test("workspace panels preserve open, selected tab and applicable scroll separately; no cross-session null activation", async () => {
  const { ctx, full, sidePanel, list, calls, settle } = fixture();
  ctx.applyFullState(full("a"));
  ctx.setSidePanelOpen(true);
  await settle();
  await ctx.selectSideTab("files");
  list.get("files").scrollNode.scrollTop = 222;
  ctx.applyFullState(full("b"));
  assert.equal(sidePanel.hidden, true);
  assert.equal(calls.some(([, tab]) => tab === null), false);
  ctx.setSidePanelOpen(true);
  await settle();
  assert.equal(list.get("changes").hidden, false);
  list.get("changes").scrollNode.scrollTop = 400;
  ctx.applyFullState(full("a"));
  await settle();
  assert.equal(sidePanel.hidden, false);
  assert.equal(list.get("files").hidden, false);
  assert.equal(list.get("files").scrollNode.scrollTop, 222);
  ctx.setSidePanelOpen(false);
  ctx.applyFullState(full("b"));
  await settle();
  assert.equal(sidePanel.hidden, false);
  assert.equal(list.get("changes").hidden, false);
  assert.equal(list.get("changes").scrollNode.scrollTop, 400);
  ctx.applyFullState(full("a"));
  assert.equal(sidePanel.hidden, true);
  assert.deepEqual(calls.filter(([, tab]) => tab === null), [["a", null]]);
});

test("restoring a terminal or browser tab never auto-mounts or starts the tool", async () => {
  const { ctx, full, list, calls, sidePanel, settle } = fixture();
  for (const tab of ["terminal", "browser"]) {
    ctx.applyFullState(full("a"));
    ctx.setSidePanelOpen(true);
    await settle();
    let mounts = 0, disposed = 0;
    ctx.window.chatApi.mountHostTool = () => { mounts++; return { dispose: () => disposed++ }; };
    await ctx.selectSideTab(tab);
    assert.equal(mounts, 1);
    ctx.applyFullState(full("b"));
    assert.equal(disposed, 1);
    ctx.applyFullState(full("a"));
    await settle();
    assert.equal(sidePanel.hidden, false);
    assert.equal(list.get(tab).hidden, false);
    assert.equal(mounts, 1);
    assert.equal(calls.some(([, name]) => name === tab), false);
    ctx.resume();
    await settle();
    assert.equal(mounts, 2);
    ctx.setSidePanelOpen(false);
    ctx.applyFullState(full("b"));
  }
});

test("local browser panel restores a retained native view and URL without starting a fresh browser", async () => {
  const { ctx, full, list, sidePanel, calls, settle } = fixture();
  const updates = [];
  let mounted = 0, disposed = 0;
  ctx.isRemoteMirror = false;
  ctx.mountWorkspaceBrowser = (panel, id) => {
    assert.equal(id, "a");
    mounted++;
    panel.replaceChildren({});
    return { resize() {}, update: state => updates.push(state.url), dispose: () => disposed++ };
  };
  ctx.window.chatApi.activateWorkspaceTool = async (id, tab) => {
    calls.push([id, tab]);
    return { ok: true, retained: true, browserState: { url: "https://example.org/" } };
  };
  ctx.applyFullState(full("a"));
  ctx.setSidePanelOpen(true);
  await settle();
  await ctx.selectSideTab("browser");
  assert.equal(mounted, 1);
  ctx.applyFullState(full("b"));
  assert.equal(disposed, 1);
  assert.equal(sidePanel.hidden, true);
  ctx.applyFullState(full("a"));
  await settle();
  assert.equal(list.get("browser").hidden, false);
  assert.equal(mounted, 2, "renderer controls remount, native navigation does not");
  assert.deepEqual(calls.filter(([, tab]) => tab?.startsWith("browser")), [["a", "browser"], ["a", "browser-restore"]]);
  assert.deepEqual(updates, ["https://example.org/", "https://example.org/"]);
});
