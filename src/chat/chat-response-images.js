const { t: uiText } = require("../ui-i18n");
const fs = require("node:fs");
const path = require("node:path");
const { markdownImages, tokenizePlain } = require("../chat-markdown");
const { parseLocalLinkTarget } = require("../chat-local-path");
const {
  MAX_FILE_BYTES,
  PREVIEW_MAX_BYTES,
  importAttachment,
  sniffImageMime,
} = require("./chat-attachments");

const RASTER_EXTENSION = /\.(?:png|jpe?g|gif|webp|bmp)$/i;
const NATIVE_THREAD_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const RUNTIME_HOME_HASH = /^[0-9a-f]{64}$/i;
const MAX_RESPONSE_IMAGES = 10;

function relativeChild(root, target) {
  const relative = path.relative(root, target);
  return Boolean(relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function pathKey(target) {
  const normalized = path.normalize(target);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function resolveReal(target) {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return null;
  }
}

function ancestorWithinRoot(realRoot, target) {
  let cursor = path.dirname(path.resolve(target));
  for (let depth = 0; depth < 8; depth += 1) {
    const realCursor = resolveReal(cursor);
    if (realCursor) {
      return realCursor === realRoot || relativeChild(realRoot, realCursor);
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return false;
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

function inspectVerifiedImageFile(filePath, { raw = false, metadataOnly = false } = {}) {
  let fd;
  try {
    // Callers retain a verified canonical path. Recheck it at preview time too.
    if (path.relative(filePath, fs.realpathSync.native(filePath)) !== "") return { ok: false, error: uiText("이미지 경로가 바뀌었어요.") };
    const expected = fs.lstatSync(filePath, { bigint: true });
    if (!expected.isFile()) return { ok: false, error: uiText("이미지 파일이 아닙니다.") };
    fd = fs.openSync(filePath, "r");
    const stat = fs.fstatSync(fd, { bigint: true });
    if (stat.dev !== expected.dev || stat.ino !== expected.ino ||
        path.relative(filePath, fs.realpathSync.native(filePath)) !== "") return { ok: false, error: uiText("이미지 경로가 바뀌었어요.") };
    const limit = raw ? MAX_FILE_BYTES : PREVIEW_MAX_BYTES;
    if (stat.size > limit) return { ok: false, error: uiText("미리보기 용량 초과") };
    const size = Number(stat.size);
    const header = Buffer.alloc(12);
    const length = fs.readSync(fd, header, 0, header.length, 0);
    const mime = sniffImageMime(header.subarray(0, length));
    if (!mime) return { ok: false, error: uiText("이미지 형식이 아닙니다.") };
    if (metadataOnly) return { ok: true, mime, size };
    const content = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const read = fs.readSync(fd, content, offset, size - offset, offset);
      if (!read) return { ok: false, error: uiText("이미지 파일이 바뀌었어요.") };
      offset += read;
    }
    if (fs.fstatSync(fd, { bigint: true }).mtimeNs !== stat.mtimeNs || sniffImageMime(content) !== mime) return { ok: false, error: uiText("이미지 파일이 바뀌었어요.") };
    return raw
      ? { ok: true, mime, size, bytes: new Uint8Array(content.buffer, content.byteOffset, content.byteLength) }
      : { ok: true, mime, size, dataUrl: `data:${mime};base64,${content.toString("base64")}` };
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { ok: false, missing: true, error: uiText("원본 이미지가 삭제되었어요.") };
    }
    return { ok: false, error: uiText("이미지를 읽을 수 없습니다.") };
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function readVerifiedImageFile(filePath, { raw = false } = {}) {
  return inspectVerifiedImageFile(filePath, { raw });
}

function matchSessionGeneratedPath(candidate, { codexRuntimeRoot, legacyCodexHomes = [], nativeSessionIds }) {
  if (!nativeSessionIds || nativeSessionIds.size === 0) return null;
  const resolved = path.resolve(candidate);
  const fileName = path.basename(resolved);
  if (!RASTER_EXTENSION.test(fileName)) return null;

  for (const root of [codexRuntimeRoot, ...legacyCodexHomes]) {
    if (!root) continue;
    const realRoot = resolveReal(root);
    if (!realRoot) continue;
    // The CLI may spell its configured root with /var or a Windows 8.3 name.
    const base = relativeChild(root, resolved) ? root : realRoot;
    if (!relativeChild(base, resolved)) continue;
    const parts = path.relative(base, resolved).split(path.sep);
    const tail = root === codexRuntimeRoot ? parts.slice(1) : parts;
    if (root === codexRuntimeRoot && !RUNTIME_HOME_HASH.test(parts[0])) continue;
    if (tail.length === 3 && tail[0].toLowerCase() === "generated_images" &&
        NATIVE_THREAD_ID.test(tail[1]) && nativeSessionIds.has(tail[1].toLowerCase())) {
      return { realRoot, resolved, expected: path.join(realRoot, ...parts), fileName };
    }
  }
  return null;
}

function verifyLegacyCandidate({ target, alt, explicitImage }, options) {
  const { workspace, codexRuntimeRoot, legacyCodexHomes, nativeSessionIds } = options;
  const local = parseLocalLinkTarget(target);
  if (/^(?:[a-z]:|file:|[/\\])/i.test(target) && !local) return null;

  // 1. Codex generated_images/<threadId>/<file> linked to THIS session
  if (local) {
    const matched = matchSessionGeneratedPath(local, { codexRuntimeRoot, legacyCodexHomes, nativeSessionIds });
    if (matched) {
      const realFile = resolveReal(matched.resolved);
      if (realFile) {
        if (path.relative(matched.expected, realFile) !== "") return null;
        const check = inspectVerifiedImageFile(realFile, { raw: true, metadataOnly: true });
        if (!check.ok) return null;
        return {
          status: "ready",
          key: pathKey(realFile),
          filePath: realFile,
          name: path.basename(realFile),
          alt: String(alt || "").trim().slice(0, 240),
          mime: check.mime,
          size: check.size,
        };
      }
      if (!ancestorWithinRoot(matched.realRoot, matched.resolved)) return null;
      return {
        status: "missing",
        key: pathKey(matched.resolved),
        name: matched.fileName,
        alt: String(alt || "").trim().slice(0, 240),
      };
    }
  }

  // 2. Explicit Markdown image syntax ![alt](path) within THIS session's workspace
  if (!explicitImage || !workspace || (!local && /^[\w+.-]+:/.test(target))) return null;
  const candidate = local || path.resolve(workspace, target);
  if (!RASTER_EXTENSION.test(candidate) || !relativeChild(workspace, candidate)) return null;
  const realWorkspace = resolveReal(workspace);
  if (!realWorkspace) return null;
  const realFile = resolveReal(candidate);
  if (realFile) {
    if (!relativeChild(realWorkspace, realFile)) return null;
    const check = inspectVerifiedImageFile(realFile, { raw: true, metadataOnly: true });
    if (!check.ok) return null;
    return {
      status: "ready",
      key: pathKey(realFile),
      filePath: realFile,
      name: path.basename(realFile),
      alt: String(alt || "").trim().slice(0, 240),
      mime: check.mime,
      size: check.size,
    };
  }
  if (!ancestorWithinRoot(realWorkspace, candidate)) return null;
  return {
    status: "missing",
    key: pathKey(candidate),
    name: path.basename(candidate),
    alt: String(alt || "").trim().slice(0, 240),
  };
}

function extractLegacyGeneratedImages({
  text = "",
  workspace = null,
  codexRuntimeRoot = null,
  legacyCodexHomes = [],
  nativeSessionIds = new Set(),
}) {
  if (!text || typeof text !== "string") return [];
  const candidates = [];
  for (const image of markdownImages(text)) {
    candidates.push({ target: image.target, alt: image.alt, explicitImage: true });
  }
  for (const token of tokenizePlain(text)) {
    if (token.type !== "local-link" || !token.path || !RASTER_EXTENSION.test(token.path)) continue;
    const alt = token.text && token.text !== token.path ? token.text : "";
    candidates.push({ target: token.path, alt, explicitImage: false });
  }

  const seen = new Set();
  const resolved = [];
  for (const candidate of candidates) {
    if (resolved.length >= MAX_RESPONSE_IMAGES) break;
    const item = verifyLegacyCandidate(candidate, {
      workspace,
      codexRuntimeRoot,
      legacyCodexHomes,
      nativeSessionIds,
    });
    if (!item || seen.has(item.key)) continue;
    seen.add(item.key);
    resolved.push(item);
  }
  return resolved;
}

module.exports = {
  codexImageFiles,
  captureResponseImages,
  extractLegacyGeneratedImages,
  readVerifiedImageFile,
};
