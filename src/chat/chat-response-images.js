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

function inspectVerifiedImageFile(filePath, { raw = false } = {}) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { ok: false, missing: true, error: "원본 이미지가 삭제되었어요." };
    }
    return { ok: false, error: "이미지를 읽을 수 없습니다." };
  }
  if (!stat.isFile()) return { ok: false, error: "이미지 파일이 아닙니다." };
  const limit = raw ? MAX_FILE_BYTES : PREVIEW_MAX_BYTES;
  if (stat.size > limit) return { ok: false, error: "미리보기 용량 초과" };
  let content;
  try {
    content = fs.readFileSync(filePath);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { ok: false, missing: true, error: "원본 이미지가 삭제되었어요." };
    }
    return { ok: false, error: "이미지를 읽을 수 없습니다." };
  }
  if (content.length > limit) return { ok: false, error: "미리보기 용량 초과" };
  const mime = sniffImageMime(content);
  if (!mime) return { ok: false, error: "이미지 형식이 아닙니다." };
  return {
    ok: true,
    mime,
    size: content.length,
    bytes: raw ? new Uint8Array(content) : undefined,
    dataUrl: raw ? undefined : `data:${mime};base64,${content.toString("base64")}`,
  };
}

function readVerifiedImageFile(filePath, { raw = false } = {}) {
  return inspectVerifiedImageFile(filePath, { raw });
}

function matchSessionGeneratedPath(candidate, { codexRuntimeRoot, legacyCodexHomes = [], nativeSessionIds }) {
  if (!nativeSessionIds || nativeSessionIds.size === 0) return null;
  const resolved = path.resolve(candidate);
  const fileName = path.basename(resolved);
  if (!RASTER_EXTENSION.test(fileName)) return null;

  if (codexRuntimeRoot) {
    const realRoot = resolveReal(codexRuntimeRoot);
    if (realRoot && relativeChild(realRoot, resolved)) {
      const parts = path.relative(realRoot, resolved).split(path.sep);
      if (
        parts.length === 4 &&
        RUNTIME_HOME_HASH.test(parts[0]) &&
        parts[1].toLowerCase() === "generated_images" &&
        NATIVE_THREAD_ID.test(parts[2]) &&
        nativeSessionIds.has(parts[2].toLowerCase()) &&
        parts[3] === fileName
      ) {
        return { realRoot, resolved, expectedDepth: 4, threadId: parts[2].toLowerCase(), homeHash: parts[0].toLowerCase(), fileName };
      }
    }
  }

  for (const home of legacyCodexHomes) {
    if (!home) continue;
    const realHome = resolveReal(home);
    if (!realHome || !relativeChild(realHome, resolved)) continue;
    const parts = path.relative(realHome, resolved).split(path.sep);
    if (
      parts.length === 3 &&
      parts[0].toLowerCase() === "generated_images" &&
      NATIVE_THREAD_ID.test(parts[1]) &&
      nativeSessionIds.has(parts[1].toLowerCase()) &&
      parts[2] === fileName
    ) {
      return { realRoot: realHome, resolved, expectedDepth: 3, threadId: parts[1].toLowerCase(), homeHash: null, fileName };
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
        if (!relativeChild(matched.realRoot, realFile)) return null;
        const realParts = path.relative(matched.realRoot, realFile).split(path.sep);
        const matchesDepth = realParts.length === matched.expectedDepth;
        const matchesThread = matched.expectedDepth === 4
          ? (RUNTIME_HOME_HASH.test(realParts[0]) && realParts[1].toLowerCase() === "generated_images" && realParts[2].toLowerCase() === matched.threadId)
          : (realParts[0].toLowerCase() === "generated_images" && realParts[1].toLowerCase() === matched.threadId);
        if (!matchesDepth || !matchesThread) return null;
        const check = inspectVerifiedImageFile(realFile, { raw: true });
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
    const check = inspectVerifiedImageFile(realFile, { raw: true });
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
