// Keep xterm's scripts, render caches and buffers in a disposable document.
const workspaceTerminal = (() => {
  const terminalDocument = `<!doctype html><html lang="${globalThis.codepetI18n.locale}"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src file:; style-src file: 'unsafe-inline'">
<link rel="stylesheet" href="../node_modules/@xterm/xterm/css/xterm.css">
<style>html, body { margin: 0; height: 100%; overflow: hidden; }</style>
<script defer src="../node_modules/@xterm/xterm/lib/xterm.js"></script>
<script defer src="../node_modules/@xterm/addon-fit/lib/addon-fit.js"></script>
<script defer src="../node_modules/@xterm/addon-search/lib/addon-search.js"></script>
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

  function mountSearch(terminal, SearchAddon, viewport) {
    const search = new SearchAddon();
    terminal.loadAddon(search);
    const bar = document.createElement("div");
    bar.className = "terminal-search";
    bar.setAttribute("role", "search");
    bar.setAttribute("aria-label", uiText("터미널 검색"));
    const actions = document.createElement("div");
    actions.className = "terminal-bar terminal-search-actions";
    actions.hidden = true;
    const input = document.createElement("input");
    input.type = "search";
    input.placeholder = uiText("터미널 검색");
    input.setAttribute("aria-label", input.placeholder);
    input.spellcheck = false;
    input.autocomplete = "off";
    const result = document.createElement("span");
    result.className = "terminal-search-result";
    result.setAttribute("role", "status");

    function button(text, label, handler) {
      const control = document.createElement("button");
      control.type = "button";
      control.className = "terminal-clear";
      control.textContent = text;
      control.title = label;
      control.setAttribute("aria-label", label);
      control.addEventListener("click", handler);
      return control;
    }

    const shortcut = navigator.platform.startsWith("Mac") ? "⌘F" : "Ctrl+F";
    const open = button(input.placeholder + " · " + shortcut, input.placeholder, show);
    open.classList.add("terminal-search-open");
    open.setAttribute("aria-keyshortcuts", "Control+f Meta+f");
    const previous = button("↑", uiText("이전 검색 결과") + " (Shift+Enter)", () => find(true));
    const next = button("↓", uiText("다음 검색 결과") + " (Enter)", () => find(false));
    const close = button("×", uiText("닫기") + " (Esc)", () => hide(true));
    actions.append(input, result, previous, next, close);
    bar.append(open, actions);
    viewport.before(bar);

    function show() {
      open.hidden = true;
      if (actions.hidden && input.value) find(false, true);
      actions.hidden = false;
      input.focus();
      input.select();
    }

    function hide(restoreFocus) {
      if (actions.hidden) return;
      actions.hidden = true;
      open.hidden = false;
      result.textContent = "";
      search.clearDecorations();
      terminal.clearSelection();
      if (restoreFocus) terminal.focus();
    }

    // Use xterm's normal selection so the terminal can keep proposed APIs off.
    function find(backward, incremental = false) {
      const found = backward ? search.findPrevious(input.value) : search.findNext(input.value, { incremental });
      result.textContent = input.value && !found ? uiText("검색 결과 없음") : "";
      if (!incremental) input.focus();
    }

    function handleKey(event) {
      if (event.type !== "keydown" || event.isComposing) return true;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
        show();
      } else if (event.key === "Escape" && !actions.hidden) {
        hide(true);
      } else if (event.key === "Enter" && event.target === input) {
        find(event.shiftKey);
      } else {
        return true;
      }
      event.preventDefault();
      event.stopPropagation();
      return false;
    }

    input.addEventListener("input", () => find(false, true));
    bar.addEventListener("keydown", handleKey);
    terminal.attachCustomKeyEventHandler(handleKey);
    terminal.onWriteParsed(() => { if (result.textContent) result.textContent = ""; });
    return {
      reset() { hide(false); input.value = ""; },
      dispose() { bar.remove(); },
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
    let searchBar;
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
      if (realm.SearchAddon?.SearchAddon) searchBar = mountSearch(terminal, realm.SearchAddon.SearchAddon, viewport);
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
      searchBar?.reset();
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
      searchBar?.dispose();
      searchBar = null;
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
