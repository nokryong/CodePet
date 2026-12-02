const { t: uiText } = require("../ui-i18n");
const fs = require("node:fs/promises");
const path = require("node:path");
const { normalizeLocalPath } = require("../chat-local-path");
const { openWith, isMacFilePackage } = require("./chat-local-open-with");

const VIEWABLE_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg",
  ".html", ".htm", ".md", ".txt", ".pdf", ".json", ".csv", ".tsv", ".log",
  ".mp4", ".webm", ".mov", ".mp3", ".wav",
]);

function localPathForPlatform(value, platform) {
  const normalized = normalizeLocalPath(value);
  if (!normalized || (platform === "win32" ? !/^[A-Z]:\\/.test(normalized) : !normalized.startsWith("/"))) {
    throw new Error(uiText("지원하지 않는 로컬 경로입니다."));
  }
  return normalized;
}

function isViewableFile(filePath, resolvedPath, stat, platform) {
  const extname = platform === "win32" ? path.win32.extname : path.posix.extname;
  return stat.isFile()
    && (platform === "win32" || (stat.mode & 0o111) === 0)
    && VIEWABLE_EXTENSIONS.has(extname(filePath).toLowerCase())
    && VIEWABLE_EXTENSIONS.has(extname(resolvedPath).toLowerCase());
}

function createLocalLinkActions({ shell, Menu, clipboard, reportError, platform = process.platform }) {
  const canChooseApplication = platform === "win32" || platform === "darwin";
  const missing = uiText("파일 또는 폴더를 찾을 수 없습니다.");
  const blocked = uiText("이 파일은 직접 열 수 없습니다. 우클릭하여 폴더에서 볼 수 있습니다.");

  async function inspect(filePath) {
    const normalized = localPathForPlatform(filePath, platform);
    try {
      const resolved = localPathForPlatform(await fs.realpath(normalized), platform);
      const stat = await fs.stat(resolved);
      if (!stat.isFile() && !stat.isDirectory()) return { normalized, error: uiText("일반 파일 또는 폴더만 열 수 있습니다.") };
      const file = isViewableFile(normalized, resolved, stat, platform);
      let folder = stat.isDirectory();
      if (folder && platform === "darwin") {
        // Finder also treats executable bundles as directories on disk.
        folder = !(await isMacFilePackage(resolved).catch(() => true));
      }
      return { normalized, resolved, found: true, file, folder };
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) return { normalized, error: missing };
      return { normalized, error: uiText("로컬 경로에 접근할 수 없습니다.") };
    }
  }

  async function operate(action, filePath, win) {
    const info = await inspect(filePath);
    if (!info.found) throw new Error(info.error);
    if (action === "reveal") {
      shell.showItemInFolder(info.normalized);
    } else if (action === "open") {
      if (!info.file && !info.folder) throw new Error(blocked);
      if (await shell.openPath(info.resolved)) throw new Error(uiText("기본 앱에서 이 경로를 열 수 없습니다."));
    } else if (action === "open-with") {
      if (!canChooseApplication || !info.file) throw new Error(blocked);
      try {
        await openWith(info.resolved, win);
      } catch {
        throw new Error(uiText("연결 프로그램 선택 창을 열 수 없습니다."));
      }
    }
  }

  async function showMenu(filePath, win) {
    const info = await inspect(filePath);
    if (win.isDestroyed()) return;
    const run = (action) => () => operate(action, info.normalized, win).catch((error) => reportError(win, error.message));
    const template = [
      { label: uiText("열기"), enabled: Boolean(info.file || info.folder), click: run("open") },
      {
        label: canChooseApplication ? uiText("연결 프로그램으로 열기") : uiText("연결 프로그램으로 열기 (이 OS에서는 지원하지 않음)"),
        enabled: canChooseApplication && Boolean(info.file),
        click: run("open-with"),
      },
      { label: uiText("폴더에서 보기 (경로 열기)"), enabled: Boolean(info.found), click: run("reveal") },
      { type: "separator" },
      { label: uiText("경로 복사"), click: () => {
        try { clipboard.writeText(info.normalized); }
        catch { reportError(win, uiText("경로를 복사할 수 없습니다.")); }
      } },
    ];
    Menu.buildFromTemplate(template).popup({ window: win });
  }

  return { open: (filePath, win) => operate("open", filePath, win), showMenu };
}

module.exports = { createLocalLinkActions, localPathForPlatform, isViewableFile };
