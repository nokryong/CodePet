// The terminal emulator and its stylesheet are only requested when the tab opens.
const workspaceTerminal = (() => {
  let assets;

  function loadAsset(tag, url) {
    return new Promise((resolve, reject) => {
      const element = document.createElement(tag);
      element.onload = resolve;
      element.onerror = () => {
        element.remove();
        reject(new Error(`터미널 리소스를 불러오지 못했습니다. ${url}`));
      };
      if (tag === "link") {
        element.rel = "stylesheet";
        element.href = url;
      } else element.src = url;
      document.head.append(element);
    });
  }

  function load() {
    assets ||= Promise.all([
      loadAsset("link", "../node_modules/@xterm/xterm/css/xterm.css"),
      loadAsset("script", "../node_modules/@xterm/xterm/lib/xterm.js"),
      loadAsset("script", "../node_modules/@xterm/addon-fit/lib/addon-fit.js"),
    ]);
    return assets;
  }

  function resolveTerminalOptions(appearance) {
    const computed = getComputedStyle(document.documentElement);
    const mono = computed.getPropertyValue("--font-mono").trim()
      || '"Cascadia Code", "D2Coding", Consolas, ui-monospace, monospace';
    if (typeof globalThis.codepetTheme?.resolveTerminalTheme === "function") {
      const resolved = globalThis.codepetTheme.resolveTerminalTheme(appearance);
      return {
        theme: resolved.theme,
        fontSize: resolved.fontSize,
        fontFamily: mono,
      };
    }
    const codeBg = computed.getPropertyValue("--code-bg").trim() || "#1e1e1d";
    const ink = computed.getPropertyValue("--ink").trim() || "#f1f1ef";
    const accent = computed.getPropertyValue("--accent").trim() || ink;
    const size = parseInt(computed.getPropertyValue("--code-font-size"), 10);
    return {
      theme: { background: codeBg, foreground: ink, cursor: accent },
      fontSize: Number.isFinite(size) && size >= 10 && size <= 20 ? size : 12,
      fontFamily: mono,
    };
  }

  function mount(panel, sessionId, fallback, initialAppearance) {
    const status = document.createElement("p");
    status.className = "terminal-status";
    status.setAttribute("role", "status");
    const restart = document.createElement("button");
    restart.className = "terminal-run";
    restart.type = "button";
    restart.textContent = "터미널 다시 열기";
    restart.hidden = true;
    const viewport = document.createElement("div");
    viewport.className = "terminal-viewport";
    panel.replaceChildren(status, restart, viewport);

    const initialStyle = resolveTerminalOptions(initialAppearance);
    const terminal = new window.Terminal({
      scrollback: 1000,
      fontSize: initialStyle.fontSize,
      fontFamily: initialStyle.fontFamily,
      theme: initialStyle.theme,
      allowProposedApi: false,
    });
    const fit = new window.FitAddon.FitAddon();
    terminal.loadAddon(fit);
    terminal.open(viewport);
    terminal.textarea?.setAttribute("aria-label", "터미널 입력");

    let id;
    let opening = false;
    let running = false;
    let disposed = false;
    const call = (action, input) => window.chatApi.workspacePty(sessionId, id, action, input).catch(() => null);
    const observer = new ResizeObserver(() => {
      if (viewport.getBoundingClientRect().width > 0) fit.fit();
    });
    observer.observe(viewport);
    terminal.onResize(({ cols, rows }) => { if (running) void call("resize", { cols, rows }); });
    terminal.onData((text) => {
      if (!running) return;
      // Chunk large pastes without breaking Unicode characters or reordering keys.
      for (const chunk of text.matchAll(/[\s\S]{1,16384}/gu)) void call("write", { text: chunk[0] });
    });

    async function start() {
      if (disposed || running || opening) return;
      opening = true;
      id = crypto.randomUUID();
      restart.hidden = true;
      status.textContent = "터미널 여는 중…";
      terminal.reset();
      fit.fit();
      const { cols, rows } = terminal;
      const result = await call("open", { cols, rows });
      opening = false;
      if (disposed) return;
      if (result?.fallback) {
        dispose();
        fallback();
      } else if (result?.ok) {
        // The shell may have already exited (for example, in its startup file).
        if (!restart.hidden) return;
        if (result.windowsPty) terminal.options.windowsPty = result.windowsPty;
        running = true;
        status.textContent = "";
        void call("resize", { cols: terminal.cols, rows: terminal.rows });
      } else {
        status.textContent = result?.error || "터미널을 열지 못했습니다.";
        restart.hidden = false;
      }
    }

    function dispose() {
      disposed = true;
      running = false;
      observer.disconnect();
      terminal.dispose();
    }

    function applyTheme(appearance) {
      if (disposed) return;
      const next = resolveTerminalOptions(appearance);
      const sizeChanged = terminal.options.fontSize !== next.fontSize;
      terminal.options.theme = next.theme;
      terminal.options.fontSize = next.fontSize;
      terminal.options.fontFamily = next.fontFamily;
      if (sizeChanged && viewport.getBoundingClientRect().width > 0) fit.fit();
    }

    restart.addEventListener("click", () => {
      terminal.focus();
      void start();
    });
    return {
      applyTheme,
      dispose,
      focus: () => terminal.focus(),
      start,
      update(event) {
        if (event.id !== id) return;
        if (event.text) terminal.write(event.text, () => {
          if (!disposed && event.id === id) void call("ack", { sequence: event.sequence });
        });
        if (event.done) {
          running = false;
          status.textContent = `터미널 종료 · 코드 ${event.code ?? "—"}`;
          restart.hidden = false;
        }
      },
    };
  }

  return { load, mount };
})();
