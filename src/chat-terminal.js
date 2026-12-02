// Keep xterm's scripts, render caches and buffers in a disposable document.
const workspaceTerminal = (() => {
  const terminalDocument = `<!doctype html><html lang="${globalThis.codepetI18n.locale}"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src file:; style-src file: 'unsafe-inline'">
<link rel="stylesheet" href="../node_modules/@xterm/xterm/css/xterm.css">
<style>html, body { margin: 0; height: 100%; overflow: hidden; }</style>
<script defer src="../node_modules/@xterm/xterm/lib/xterm.js"></script>
<script defer src="../node_modules/@xterm/addon-fit/lib/addon-fit.js"></script>
</head><body></body></html>`;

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
    restart.textContent = uiText("터미널 다시 열기");
    restart.hidden = true;
    const viewport = document.createElement("div");
    viewport.className = "terminal-viewport";
    const frame = document.createElement("iframe");
    frame.className = "terminal-emulator";
    frame.title = uiText("터미널");
    frame.srcdoc = terminalDocument;

    let terminal;
    let fit;
    let appearance = initialAppearance;
    let id;
    let opening = false;
    let running = false;
    let disposed = false;
    let attempted = false;
    let focusWhenReady = false;
    let resolveReady;
    const ready = new Promise((resolve) => { resolveReady = resolve; });
    const call = (action, input) => window.chatApi.workspacePty(sessionId, id, action, input).catch(() => null);
    const observer = new ResizeObserver(() => {
      if (viewport.clientWidth) fit?.fit();
    });
    frame.addEventListener("load", () => resolveReady(true), { once: true });
    viewport.append(frame);
    panel.replaceChildren(status, restart, viewport);

    function openEmulator() {
      const realm = frame.contentWindow;
      if (!realm?.Terminal || !realm.FitAddon?.FitAddon) return false;
      const options = resolveTerminalOptions(appearance);
      applyFrameColors(options.theme);
      terminal = new realm.Terminal({ scrollback: 1000, ...options, allowProposedApi: false });
      fit = new realm.FitAddon.FitAddon();
      terminal.loadAddon(fit);
      // The addon needs the computed size of the host element's parent.
      const host = frame.contentDocument.createElement("div");
      host.style.height = "100%";
      frame.contentDocument.body.append(host);
      terminal.open(host);
      terminal.textarea?.setAttribute("aria-label", uiText("터미널 입력"));
      terminal.onResize(({ cols, rows }) => { if (running) void call("resize", { cols, rows }); });
      terminal.onData((text) => {
        if (!running) return;
        // Chunk large pastes without breaking Unicode characters or reordering keys.
        for (const chunk of text.matchAll(/[\s\S]{1,16384}/gu)) void call("write", { text: chunk[0] });
      });
      observer.observe(viewport);
      return true;
    }

    async function start(retry = false) {
      if (disposed || running || opening || (attempted && !retry)) return;
      opening = true;
      status.textContent = uiText("터미널 여는 중…");
      try {
        if (!await ready || disposed || !viewport.clientWidth) return;
        if (!terminal && !openEmulator()) {
          dispose();
          fallback();
          return;
        }
        attempted = true;
        await startShell();
      } catch {
        if (!disposed) {
          dispose();
          fallback();
        }
      } finally { opening = false; }
    }

    async function startShell() {
      id = crypto.randomUUID();
      restart.hidden = true;
      terminal.reset();
      fit.fit();
      if (focusWhenReady) terminal.focus();
      focusWhenReady = false;
      const { cols, rows } = terminal;
      const result = await call("open", { cols, rows });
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
        status.textContent = result?.error || uiText("터미널을 열지 못했습니다.");
        restart.hidden = false;
      }
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      running = false;
      id = null;
      resolveReady(false);
      observer.disconnect();
      restart.removeEventListener("click", restartShell);
      terminal?.dispose();
      terminal = null;
      fit = null;
      frame.remove();
    }

    function applyTheme(nextAppearance) {
      appearance = nextAppearance;
      if (!terminal) return;
      const next = resolveTerminalOptions(appearance);
      applyFrameColors(next.theme);
      const metricsChanged = terminal.options.fontSize !== next.fontSize || terminal.options.fontFamily !== next.fontFamily;
      terminal.options.theme = next.theme;
      terminal.options.fontSize = next.fontSize;
      terminal.options.fontFamily = next.fontFamily;
      if (metricsChanged && viewport.clientWidth) fit.fit();
    }

    function applyFrameColors(theme) {
      const { style } = frame.contentDocument.documentElement;
      style.backgroundColor = theme.background;
      style.colorScheme = document.documentElement.dataset.colorMode === "dark" ? "dark" : "light";
    }

    function focus() {
      if (terminal) terminal.focus();
      else focusWhenReady = true;
    }

    function restartShell() {
      focus();
      void start(true);
    }

    restart.addEventListener("click", restartShell);
    return {
      applyTheme,
      dispose,
      focus,
      start,
      update(event) {
        if (!terminal || event.id !== id) return;
        if (event.text) terminal.write(event.text, () => {
          if (!disposed && event.id === id) void call("ack", { sequence: event.sequence });
        });
        if (event.done) {
          running = false;
          status.textContent = uiText`터미널 종료 · 코드 ${event.code ?? "—"}`;
          restart.hidden = false;
        }
      },
    };
  }

  return { mount };
})();
