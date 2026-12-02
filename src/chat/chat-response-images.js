const fs = require("node:fs");
const path = require("node:path");
const { markdownImages } = require("../chat-markdown");
const { parseLocalLinkTarget } = require("../chat-local-path");
const { importAttachment } = require("./chat-attachments");

const RASTER_EXTENSION = /\.(?:png|jpe?g|gif|webp|bmp)$/i;
const NATIVE_THREAD_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const MAX_RESPONSE_IMAGES = 10;

function relativeChild(root, target) {
  const relative = path.relative(root, target);
  return relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function resolveImage(root, target) {
  if (!RASTER_EXTENSION.test(target) || !relativeChild(root, target)) return null;
  try {
    const realRoot = fs.realpathSync.native(root);
    const realFile = fs.realpathSync.native(target);
    if (relativeChild(realRoot, realFile) && fs.lstatSync(realFile).isFile()) return realFile;
  } catch {} // A removed or inaccessible file stays a reference in the reply.
  return null;
}

function codexImageFiles(home, threadId) {
  if (!home || !NATIVE_THREAD_ID.test(threadId || "")) return new Map();
  const directory = path.join(home, "generated_images", threadId);
  try {
    const realHome = fs.realpathSync.native(home);
    const realDirectory = fs.realpathSync.native(directory);
    if (path.relative(realHome, realDirectory) !== path.join("generated_images", threadId)) return new Map();
    const files = new Map();
    for (const entry of fs.readdirSync(realDirectory, { withFileTypes: true })) {
      if (!entry.isFile() || !RASTER_EXTENSION.test(entry.name)) continue;
      const file = path.join(realDirectory, entry.name);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat?.isFile()) files.set(file, `${stat.size}:${stat.mtimeMs}:${stat.birthtimeMs}`);
    }
    return files;
  } catch { return new Map(); }
}

function imageTarget(source, workspace, nativeImages) {
  const local = parseLocalLinkTarget(source);
  if (/^(?:[a-z]:|file:|[/\\])/i.test(source) && !local) return null;
  if (local && nativeImages.has(path.normalize(local))) return path.normalize(local);
  if (!workspace || (!local && /^[\w+.-]+:/.test(source))) return null;
  return resolveImage(workspace, local || path.resolve(workspace, source));
}

function captureResponseImages({ text = "", workspace, nativeImages, attachmentsDir, sessionBytes }) {
  const attachments = new Map();
  const attempted = new Map();
  let skipped = 0;

  function attach(file, alt = "") {
    if (attempted.has(file)) return attempted.get(file);
    if (attachments.size >= MAX_RESPONSE_IMAGES) {
      attempted.set(file, false);
      skipped += 1;
      return false;
    }
    const result = importAttachment({ sourcePath: file, attachmentsDir, currentSessionBytes: sessionBytes, requireImage: true });
    attempted.set(file, result.ok);
    if (!result.ok) { skipped += 1; return false; }
    sessionBytes += result.addedBytes;
    if (!attachments.has(result.attachment.id)) {
      if (alt.trim()) result.attachment.alt = alt.trim().slice(0, 240);
      attachments.set(result.attachment.id, result.attachment);
    }
    return true;
  }

  let start = 0;
  const segments = [];
  for (const image of markdownImages(text)) {
    const file = imageTarget(image.target, workspace, nativeImages);
    if (!file || !attach(file, image.alt)) continue;
    segments.push(text.slice(start, image.from));
    start = image.to;
  }
  for (const file of nativeImages) attach(file);
  return {
    text: start ? (segments.join("") + text.slice(start)).trim() : text,
    attachments: [...attachments.values()],
    skipped,
  };
}

module.exports = { codexImageFiles, captureResponseImages };
