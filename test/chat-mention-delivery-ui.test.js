const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { readChatRenderer } = require("./helpers/chat-renderer");

const renderer = readChatRenderer();
const css = require("./helpers/chat-css").readChatCss();
const mentionUiSource = renderer.slice(
  renderer.indexOf("function recordPeerInvocation("),
  renderer.indexOf("// --- 첨부 (작성 중) ---")
);

class Element {
  constructor(tag) {
    this.tagName = tag;
    this.className = "";
    this.children = [];
    this.dataset = {};
    this.style = { setProperty: () => {} };
    this.attrs = {};
    this.textContent = "";
  }
  append(...children) {
    for (const child of children) {
      if (typeof child === "string") continue;
      child.parent = this;
      this.children.push(child);
    }
  }
  insertBefore(node, reference) {
    node.parent = this;
    const index = this.children.indexOf(reference);
    if (index >= 0) this.children.splice(index, 0, node);
    else this.children.push(node);
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (!child || typeof child !== "object" || !child.className && !child.tagName) continue;
      const classes = String(child.className || "").split(/\s+/).filter(Boolean);
      if (selector.startsWith(".") && classes.includes(selector.slice(1))) return child;
      if (selector === child.tagName) return child;
      const nested = child.querySelector?.(selector);
      if (nested) return nested;
    }
    return null;
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }
  setAttribute(name, value) {
    this.attrs[name] = value;
  }
}

function makeMessageItem({ id, phase, hasProvenance = false }) {
  const item = new Element("li");
  item.className = phase === "commentary" ? "message is-commentary" : "message";
  item.dataset.messageId = id;
  const body = new Element("div");
  body.className = "body";
  const bubble = new Element("div");
  bubble.className = "bubble";
  body.append(bubble);
  if (hasProvenance) {
    const prov = new Element("span");
    prov.className = "message-invocation";
    body.append(prov);
  }
  item.append(body);
  return { item, body };
}

function textOf(node) {
  if (!node) return "";
  if (typeof node.data === "string") return node.data;
  return (node.children || []).map(textOf).join("") || node.textContent || "";
}

function createFixture() {
  const agents = [
    { id: "codex", name: "짚", mention: "짚", aliases: ["짚", "codex"], color: "#2563eb", available: true, enabled: true },
    { id: "claude", name: "클", mention: "클", aliases: ["클", "claude"], color: "#d97706", available: true, enabled: true },
    { id: "agy", name: "젬", mention: "젬", aliases: ["젬", "agy", "antigravity"], color: "#16a34a", available: true, enabled: true },
  ];
  const items = [];
  const completedPeerCalls = new Map();
  const turnState = { current: null, currentAgents: [], runs: [], queue: [], deferred: [], queuedUserMessages: [] };

  const context = vm.createContext({
    agents,
    completedPeerCalls,
    turnState,
    uiText: require("../src/ui-i18n").t,
    document: {
      createElement: (tag) => new Element(tag),
      createTextNode: (data) => ({ data }),
    },
    messageList: { querySelectorAll: () => items },
    agentById: (id) => agents.find((agent) => agent.id === id) || null,
    agentMention: (agent) => agent?.mention || agent?.id || "",
    makeTurnAgentDot: () => {
      const dot = new Element("span");
      dot.className = "turn-agent-dot";
      return dot;
    },
  });
  vm.runInContext(mentionUiSource, context);
  return { context, items, turnState };
}

test("ties queued and active calls to the original message, even with two callers and a later reply", () => {
  const { context, items, turnState } = createFixture();
  const commentary = makeMessageItem({ id: "m-commentary", phase: "commentary", hasProvenance: true });
  const finalReply = makeMessageItem({ id: "m-final" });
  const other = makeMessageItem({ id: "m-other" });
  items.push(commentary.item, finalReply.item, other.item);
  turnState.runs.push({ agentId: "claude", peerMessageId: "m-commentary" });
  turnState.queue.push({ agentId: "agy", peerMessageId: "m-commentary" },
    { agentId: "claude", peerMessageId: "m-other" });
  context.renderMentionDeliveryStatuses();
  assert.equal(other.body.querySelector(".mention-delivery-chip").dataset.state, "queued");
  const statusBar = commentary.body.querySelector(".mention-delivery-status");
  assert.ok(statusBar);
  assert.equal(commentary.body.children[1], statusBar, "placed before message-invocation");
  assert.deepEqual(
    statusBar.children.map((chip) => ({ id: chip.dataset.agentId, state: chip.dataset.state, text: textOf(chip) })),
    [
      { id: "agy", state: "queued", text: "@젬 전달 대기" },
      { id: "claude", state: "active", text: "@클 전달됨 · 작업 중" },
    ]
  );
  // 같은 runId의 최종 답변에는 중복 전달 상태가 표시되지 않는다.
  assert.equal(finalReply.body.querySelector(".mention-delivery-status"), null);

  // 클이 응답을 완료하고 젬이 실행을 시작하면 상태가 갱신된다.
  turnState.runs.length = 0;
  turnState.queue.length = 0;
  turnState.runs.push({ agentId: "agy", peerMessageId: "m-commentary" });
  context.recordPeerInvocation({
    authorType: "agent",
    author: "claude",
    invocation: { kind: "peer", author: "codex", messageId: "m-commentary" },
  });
  context.renderMentionDeliveryStatuses();

  assert.equal(other.body.querySelector(".mention-delivery-status"), null);
  const updatedBar = commentary.body.querySelector(".mention-delivery-status");
  assert.deepEqual(
    updatedBar.children.map((chip) => ({ id: chip.dataset.agentId, state: chip.dataset.state, text: textOf(chip) })),
    [
      { id: "claude", state: "delivered", text: "@클 전달됨" },
      { id: "agy", state: "active", text: "@젬 전달됨 · 작업 중" },
    ]
  );
});

test("steered reports show delivery on an existing run and after reloading its reply", () => {
  const { context, items, turnState } = createFixture();
  const report = makeMessageItem({ id: "m-report", phase: "commentary" });
  items.push(report.item);
  turnState.runs.push({ agentId: "claude", steeredPeerMessageIds: ["m-report"] });
  context.renderMentionDeliveryStatuses();
  const chip = () => report.body.querySelector(".mention-delivery-chip");
  assert.equal(chip().dataset.state, "active");
  turnState.runs.length = 0;
  context.recordPeerInvocation({ authorType: "agent", author: "claude", invocation: { kind: "user" },
    steeredPeerMessageIds: ["m-report"] });
  context.renderMentionDeliveryStatuses();
  assert.equal(chip().dataset.state, "delivered");
});

test("live run bubbles display peer caller provenance and CSS defines mention delivery styles", () => {
  assert.match(renderer, /payload\.peerMessageId && window\.ChatInvocations\?\.provenance/);
  assert.match(renderer, /liveSource\.classList\.add\("is-live-invocation"\)/);
  assert.match(renderer, /uiText`\$\{agentLabel\} · 호출 전달 대기`/);
  assert.match(css, /\.mention-delivery-status\s*\{/);
  assert.match(css, /\.mention-delivery-chip\.is-active\s*\{/);
  assert.match(css, /\.mention-delivery-chip\.is-queued\s*\{/);
  assert.match(css, /\.mention-delivery-chip\.is-delivered\s*\{/);
});
