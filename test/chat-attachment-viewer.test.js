const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = file => fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
const richText = read("chat-rich-text.js");
const pillSource = richText.slice(richText.indexOf("function formatBytes("), richText.indexOf("function formatTime("));

function fixture({ thumbnail, decodeFailure = false, deferredClose = false } = {}) {
  const original = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const originals = [], previews = [], objects = new Map(), revoked = [];
  const scroll = { scrollTop: 351 };
  const closeEvents = [];
  const removals = [];
  class Node {
    constructor(tag) {
      this.tagName = tag;
      this.children = [];
      this.attrs = {};
      this.events = {};
      this.className = "";
      this.classList = { add: name => { this.className += " " + name; } };
    }
    get isConnected() { return this === body || Boolean(this.parent?.isConnected); }
    append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
    replaceChildren(...children) { for (const child of this.children) child.parent = null; this.children = []; this.append(...children); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; }
    setAttribute(name, value) { this.attrs[name] = value; }
    addEventListener(type, fn) { (this.events[type] ||= []).push(fn); }
    removeEventListener(type, fn) { this.events[type] = (this.events[type] || []).filter(f => f !== fn); }
    dispatchEvent(event) { for (const fn of this.events[event.type] || []) fn(event); }
    click() { if (!this.disabled) this.dispatchEvent({ type: "click" }); }
    focus(options) { active = this; if (!options?.preventScroll) scroll.scrollTop = 0; }
    showModal() { this.open = true; }
    close() {
      if (!this.open) return;
      this.open = false;
      const notify = () => this.dispatchEvent({ type: "close" });
      if (deferredClose) closeEvents.push(notify); else notify();
    }
    decode() { return decodeFailure ? Promise.reject(new Error("invalid image")) : Promise.resolve(); }
  }
  const body = new Node("body");
  let active;
  const ctx = vm.createContext({
    document: { createElement: tag => new Node(tag), body },
    activeSessionId: "a", sessionSelectionPending: false, sessionSelectionRequest: 0,
    chatScroll: scroll, pendingAttachments: [], renderPendingAttachments() {},
    call: async result => result,
    uiText: (strings, ...values) => typeof strings === "string" ? strings : strings.reduce((s, part, index) => s + part + (values[index] ?? ""), ""),
    IntersectionObserver: class { observe() {} unobserve() {} },
    Blob, URL: {
      createObjectURL(blob) { const url = "blob:fixture/" + (objects.size + 1); objects.set(url, blob); return url; },
      revokeObjectURL(url) { revoked.push(url); },
    },
    window: { chatApi: {
      attachmentsPreview(sessionId, id) {
        previews.push([sessionId, id]);
        return Promise.resolve(thumbnail || { ok: true, dataUrl: "data:image/png;base64,AA==" });
      },
      attachmentsRemove(sessionId, id) {
        removals.push([sessionId, id]);
        return Promise.resolve({ ok: true, pendingAttachments: [] });
      },
      attachmentImage(sessionId, id) { return new Promise(resolve => originals.push({ sessionId, id, resolve })); },
    } },
  });
  vm.runInContext(read("chat-images.js"), ctx);
  vm.runInContext(pillSource, ctx);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const find = (node, className) => node.className.split(" ").includes(className) ? node
    : node.children.map(child => find(child, className)).find(Boolean);
  const item = (id, kind = "image", removable = false) => {
    const node = ctx.makeAttachmentPill({ id, name: id + ".png", kind, mime: "image/png", size: 123 }, { removable });
    body.append(node); return node;
  };
  return { ctx, body, item, find, settle, scroll, originals, previews, objects, revoked, original, closeEvents, removals, focused: () => active,
    viewer: () => find(body, "message-image-viewer") };
}

test("the attachment pill opens its original image only on click, then returns focus and scroll", async () => {
  const f = fixture();
  const pill = f.item("image-1");
  await f.settle();
  assert.deepEqual(f.previews, [["a", "image-1"]]);
  assert.equal(f.originals.length, 0);
  const trigger = f.find(pill, "attachment-preview-button");
  assert.ok(trigger, "image thumbnail is an actual button");
  assert.equal(trigger.type, "button");
  trigger.click();
  assert.equal(f.originals.length, 1);
  assert.equal(f.originals[0].sessionId, "a");
  assert.equal(f.originals[0].id, "image-1");
  const viewer = f.viewer();
  assert.ok(viewer.open);
  f.originals[0].resolve({ ok: true, mime: "image/png", bytes: f.original });
  await f.settle();
  const image = f.find(viewer, "message-image-frame").children[0];
  assert.equal(image.tagName, "img");
  assert.equal(image.events.contextmenu, undefined, "no agent context actions for user attachments");
  assert.deepEqual(new Uint8Array(await f.objects.get(image.src).arrayBuffer()), f.original);
  assert.deepEqual(f.revoked, [image.src]);
  assert.match(read("chat-content.css"), /message-image-frame img\s*\{[^}]*object-fit:\s*contain/);
  let prevented = false, stopped = false;
  viewer.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  assert.equal(prevented && stopped, true, "Escape closes only the preview");
  assert.equal(f.viewer(), undefined);
  assert.equal(f.focused(), trigger);
  assert.equal(f.scroll.scrollTop, 351);
});

test("draft attachment close does not remove it; non-image pills have no preview button", async () => {
  const f = fixture();
  const draft = f.item("draft", "image", true);
  const file = f.item("note", "text", true);
  assert.ok(f.find(draft, "attachment-remove"));
  assert.ok(f.find(file, "attachment-remove"));
  assert.equal(f.find(file, "attachment-preview-button"), undefined);
  const trigger = f.find(draft, "attachment-preview-button");
  assert.ok(trigger);
  trigger.click();
  assert.equal(f.originals[0].id, "draft");
  const viewer = f.viewer();
  f.originals[0].resolve({ ok: false, error: "Missing attachment" });
  await f.settle();
  assert.equal(f.find(viewer, "message-image-frame").children[0].textContent, "Missing attachment");
  const dismiss = f.find(viewer, "message-image-viewer-bar").children[3];
  dismiss.click();
  assert.ok(draft.isConnected);
  assert.equal(f.viewer(), undefined);
});

test("closing or changing sessions before an original replies discards late image data", async () => {
  const f = fixture();
  const old = f.find(f.item("old"), "attachment-preview-button");
  assert.ok(old);
  old.click();
  const viewer = f.viewer();
  f.ctx.activeSessionId = "b";
  vm.runInContext("chatImages.close()", f.ctx);
  f.scroll.scrollTop = 777;
  old.click();
  assert.equal(f.originals.length, 1, "old thumbnail may not target new session");
  const fresh = f.find(f.item("new"), "attachment-preview-button");
  fresh.click();
  f.originals[0].resolve({ ok: true, mime: "image/png", bytes: f.original });
  await f.settle();
  assert.equal(f.objects.size, 0);
  assert.equal(viewer.isConnected, false);
  assert.deepEqual(f.originals.map(({ sessionId, id }) => [sessionId, id]), [["a", "old"], ["b", "new"]]);
  f.viewer().close();
  f.originals[1].resolve({ ok: true, mime: "image/png", bytes: f.original });
  await f.settle();
  assert.equal(f.objects.size, 0);
  assert.equal(f.scroll.scrollTop, 777);
});

test("legacy thumbnail uses its existing returned base64; non-image URLs do not trigger requests", async () => {
  const legacy = fixture({ thumbnail: { ok: true, mime: "image/png", base64: "AA==" } });
  const thumb = legacy.find(legacy.item("legacy"), "attachment-thumb");
  await legacy.settle();
  assert.equal(thumb.src, "data:image/png;base64,AA==");
  const untrusted = fixture({ thumbnail: { ok: true, dataUrl: "https://untrusted.invalid/image.png" } });
  const bad = untrusted.find(untrusted.item("bad"), "attachment-thumb");
  await untrusted.settle();
  assert.equal(bad.src, undefined);
  assert.equal(untrusted.originals.length, 0);
});

test("invalid original MIME and image decoding errors are safe, with no raw HTML or leaked object URL", async () => {
  const invalid = fixture();
  invalid.find(invalid.item("unsafe"), "attachment-preview-button").click();
  invalid.originals[0].resolve({ ok: true, mime: "image/svg+xml", bytes: invalid.original });
  await invalid.settle();
  assert.equal(invalid.objects.size, 0);
  assert.equal(invalid.find(invalid.viewer(), "message-image-frame").children[0].tagName, "p");
  invalid.viewer().close();
  const corrupt = fixture({ decodeFailure: true });
  corrupt.find(corrupt.item("corrupt"), "attachment-preview-button").click();
  corrupt.originals[0].resolve({ ok: true, mime: "image/png", bytes: corrupt.original });
  await corrupt.settle();
  assert.equal(corrupt.objects.size, 1);
  assert.equal(corrupt.revoked.length, 1);
  assert.equal(corrupt.find(corrupt.viewer(), "message-image-frame").children[0].tagName, "p");
});

test("a deferred close after leaving and returning to a session cannot restore stale scroll", async () => {
  const f = fixture({ deferredClose: true });
  const pill = f.item("draft", "image", true);
  f.find(pill, "attachment-preview-button").click();
  f.ctx.activeSessionId = "b";
  vm.runInContext("chatImages.close()", f.ctx);
  f.ctx.activeSessionId = "a";
  f.scroll.scrollTop = 888;
  f.closeEvents[0]();
  assert.equal(f.scroll.scrollTop, 888);
  await f.settle();
  f.find(pill, "attachment-remove").click();
  await f.settle();
  assert.deepEqual(f.removals, [["a", "draft"]]);
  pill.remove();
  f.find(pill, "attachment-preview-button").click();
  assert.equal(f.originals.length, 1, "a removed thumbnail cannot reopen");
});

test("the existing response gallery still opens and offers its original context menu", async () => {
  const f = fixture();
  const grid = vm.runInContext('chatImages.gallery("a", [{ id: "agent-image", name: "agent.png" }], () => {})', f.ctx);
  f.body.append(grid);
  f.find(grid, "message-image-tile").click();
  f.originals[0].resolve({ ok: true, mime: "image/png", bytes: f.original });
  await f.settle();
  const image = f.find(f.viewer(), "message-image-frame").children[0];
  assert.equal(image.tagName, "img");
  assert.equal(image.events.contextmenu.length, 1);
  f.viewer().close();
});
