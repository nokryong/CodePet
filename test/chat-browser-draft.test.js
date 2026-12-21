const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { parseMentions } = require("../src/chat/chat-mention");
const { readChatRenderer } = require("./helpers/chat-renderer");

const renderer = readChatRenderer();
const source = renderer.slice(renderer.indexOf("function browserPickReference("), renderer.indexOf("function mountWorkspaceBrowser("));
const pick = {
  selector: "main > button.primary", rect: { width: 81.4, height: 32.8 },
  text: "private", html: "<form>private</form>", title: "private", url: "https://example.org/?secret",
};
const image = { name: "element-1.png", type: "image/png", data: new Uint8Array([42]) };

function fixture(upload) {
  const drafts = [];
  const updates = [];
  const ctx = {
    window: { chatApi: { attachmentsAddPasted: upload } },
    activeSessionId: "s1", sessionMeta: {}, storeReadOnly: false,
    call: async (p) => p,
    applyPendingAttachmentResult: (result) => updates.push(result),
    appendStarterDraft: (value) => drafts.push(value),
    appEl: { classList: { contains: () => false } }, chatMainEl: { clientWidth: 500 },
  };
  vm.runInNewContext(source, ctx);
  return { ctx, drafts, updates };
}

test("browser references contain only CSS and dimensions, with no actionable page mentions", () => {
  const { ctx } = fixture();
  const ref = ctx.browserPickReference(pick);
  assert.match(ref, /^CSS .main > button\.primary. .*81 × 33/);
  assert.doesNotMatch(ref, /private|secret|example/);
  for (const selector of ["button[aria-label=\"\x60 @peer \x60\"]", 'div[name="\\@peer"]', "a\r\n@peer", "span\u202e@peer"]) {
    const text = ctx.browserPickReference({ ...pick, selector });
    assert.doesNotMatch(text, /[\r\n\u202e@]/);
    assert.deepEqual(parseMentions(text, [{ id: "peer", aliases: ["peer"] }]), []);
  }
});

test("adding a picker image through the normal attachment path updates only the original draft", async () => {
  const attached = { attachments: [{ id: "file" }], pendingAttachments: [{ id: "existing" }, { id: "file" }] };
  const { ctx, drafts, updates } = fixture(async (sessionId, images) => {
    assert.equal(sessionId, "s1");
    assert.equal(images.length, 1);
    assert.equal(images[0].data, image.data);
    return attached;
  });
  assert.equal(await ctx.addBrowserPickToDraft("s1", pick, image), true);
  assert.deepEqual(updates, [attached]);
  assert.deepEqual(drafts, [ctx.browserPickReference(pick)]);
  const pending = ctx.addBrowserPickToDraft("s1", pick, image);
  ctx.activeSessionId = "s2";
  assert.equal(await pending, false);
  assert.equal(updates.length, 1);
  assert.equal(drafts.length, 1);
});

test("read-only rooms, failed imports and selector-only picks do not leave partial drafts", async () => {
  let uploads = 0;
  const { ctx, drafts, updates } = fixture(async () => {
    uploads++;
    return { errors: [{ error: "limit" }], attachments: [] };
  });
  ctx.sessionMeta.readOnly = true;
  assert.equal(await ctx.addBrowserPickToDraft("s1", pick, image), false);
  ctx.sessionMeta.readOnly = false;
  assert.equal(await ctx.addBrowserPickToDraft("s1", pick, image), false);
  assert.equal(updates[0].errors[0].error, "limit");
  assert.equal(drafts.length, 0);
  assert.equal(await ctx.addBrowserPickToDraft("s1", pick, null), true);
  assert.equal(drafts.length, 1);
  assert.equal(uploads, 1);
});
