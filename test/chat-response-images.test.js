const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { captureResponseImages } = require("../src/chat/chat-response-images");
const { readImagePreview } = require("../src/chat/chat-attachments");

test("response imports only verified image references within the current workspace", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-response-images-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "work");
  const attachmentsDir = path.join(root, "attachments");
  fs.mkdirSync(workspace);
  const png = fs.readFileSync(path.join(__dirname, "..", "build", "icon.png"));
  fs.writeFileSync(path.join(workspace, "차트 (1).png"), png);
  fs.writeFileSync(path.join(workspace, "second.png"), Buffer.concat([png, Buffer.from([1])]));
  fs.writeFileSync(path.join(workspace, "imitation.png"), "not an image");
  fs.writeFileSync(path.join(root, "outside.png"), png);
  try { fs.symlinkSync(root, path.join(workspace, "linked"), process.platform === "win32" ? "junction" : "dir"); } catch {}
  const text = [
    "Two results: ![첫 차트](<차트 (1).png>) and ![Second](second.png)",
    "`![inline code](second.png)`",
    "```md", "![fenced](second.png)", "```",
    "![outside](../outside.png) ![linked](linked/outside.png) ![remote](https://example.test/p.png)",
    "![invalid](imitation.png)",
  ].join("\r\n");
  const output = captureResponseImages({ text, workspace, attachmentsDir, sessionBytes: 0, nativeImages: new Set() });
  assert.deepEqual(output.attachments.map(image => image.alt), ["첫 차트", "Second"]);
  assert.equal(output.skipped, 1);
  assert.doesNotMatch(output.text, /\[첫 차트\]|\[Second\]/);
  for (const label of ["inline code", "fenced", "outside", "linked", "remote", "invalid"]) assert.ok(output.text.includes(`[${label}]`));
  const preview = readImagePreview({ attachmentsDir, fileName: output.attachments[0].fileName, raw: true });
  assert.equal(preview.mime, "image/png");
  assert.deepEqual(Buffer.from(preview.bytes), png);
});
