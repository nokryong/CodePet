(() => {
  const chat = document.getElementById("chat-workspace");
  const page = document.getElementById("workspace-page");
  const host = document.getElementById("workspace-settings-host");
  const notice = document.getElementById("workspace-page-notice");
  const back = document.getElementById("btn-workspace-back");
  const SETTINGS_SCRIPT_RE = /^\.\/settings(?:-[a-z-]+)?\.js$/;
  const SETTINGS_STYLE_RE = /^\.\/settings(?:-[a-z-]+)?\.css$/;
  let settings;
  let assets;
  let section;

  function loadScript(src) {
    if (document.head.querySelector(`script[src="${src}"]`)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.addEventListener("load", resolve, { once: true });
      script.addEventListener("error", () => {
        script.remove();
        reject(new Error(uiText("설정 화면을 불러오지 못했습니다.")));
      }, { once: true });
      document.head.append(script);
    });
  }

  async function loadSettings() {
    const markup = await window.chatApi.settingsMarkup();
    const parsed = new DOMParser().parseFromString(markup, "text/html");
    const scripts = [...parsed.querySelectorAll("script[src]")]
      .map((el) => el.getAttribute("src"))
      .filter((src) => SETTINGS_SCRIPT_RE.test(src));
    if (!scripts.length) scripts.push("./settings.js");
    for (const src of scripts) {
      await loadScript(src);
    }
    return parsed;
  }

  async function open(next) {
    if (next === "chat") {
      close();
      return;
    }
    section = next;
    chat.hidden = true;
    page.hidden = false;
    document.dispatchEvent(new Event("workspace-page-open"));
    back.focus();
    if (settings) {
      settings.navigate(next);
      return;
    }
    notice.hidden = false;
    notice.textContent = uiText("설정을 불러오는 중…");
    try {
      const parsed = await (assets ||= loadSettings());
      if (page.hidden || section !== next) return;
      if (!settings) {
        const shell = parsed.querySelector(".app-shell");
        if (!shell) throw new Error(uiText("설정 화면을 불러오지 못했습니다."));
        globalThis.codepetI18n.translateMarkup(shell);
        const root = host.shadowRoot || host.attachShadow({ mode: "open" });
        const hrefs = [...parsed.querySelectorAll('link[rel="stylesheet"][href]')]
          .map((el) => el.getAttribute("href"))
          .filter((href) => SETTINGS_STYLE_RE.test(href));
        if (!hrefs.length) hrefs.push("./settings.css");
        const styles = hrefs.map((href) => {
          const style = document.createElement("link");
          style.rel = "stylesheet";
          style.href = href;
          return style;
        });
        root.replaceChildren(...styles, shell);
        settings = window.mountSettings(root, { embedded: true });
      }
      settings.navigate(section);
      notice.hidden = true;
    } catch {
      assets = null;
      if (section === next) notice.textContent = uiText("설정을 불러오지 못했습니다. 채팅으로 돌아간 뒤 다시 열어 주세요.");
    }
  }

  function close() {
    if (page.hidden) return;
    page.hidden = true;
    notice.hidden = true;
    chat.hidden = false;
    document.getElementById("btn-settings").focus();
  }

  back.addEventListener("click", close);
  document.getElementById("btn-workspace-usage").addEventListener("click", () => {
    window.chatApi?.openUsage?.();
  });
  window.chatApi?.onOpenPage?.(open);
  window.workspacePages = { close, isOpen: () => !page.hidden };
})();
