(() => {
  const tr = (key) => globalThis.uiText?.(key) ?? key;

  function el(tag, className = "", text = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== "" && text !== null && text !== undefined) node.textContent = String(text);
    return node;
  }

  function row(className = "") {
    return el("div", className ? `host-tools-row ${className}` : "host-tools-row");
  }

  function button(label, onClick, variant = "ghost") {
    const variantClass = variant === "primary"
      ? "btn btn-primary btn-compact"
      : variant === "danger"
        ? "btn btn-danger btn-compact"
        : "btn btn-ghost btn-compact";
    const node = el("button", variantClass, label);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
  }

  function field(hint) {
    const node = el("input", "host-tools-input");
    node.type = "text";
    node.placeholder = hint;
    node.setAttribute("aria-label", hint);
    return node;
  }

  function createSheet(title, { tall = true, extraClass = "" } = {}) {
    const backdrop = el("div", `sheet-backdrop host-tools-backdrop${extraClass ? ` ${extraClass}` : ""}`);
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", title);

    const card = el("div", `sheet-card${tall ? " sheet-tall" : ""} host-tools-sheet`);
    const head = el("div", "sheet-head");
    const titleWrap = el("div", "sheet-head-title");
    titleWrap.append(el("strong", "host-tools-title", title));

    const closeBtn = el("button", "icon-btn", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", tr("닫기"));
    head.append(titleWrap, closeBtn);

    const status = el("p", "sheet-error host-tools-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.hidden = true;

    const body = el("div", "sheet-body host-tools-body");
    card.append(head, status, body);
    backdrop.append(card);
    document.body.append(backdrop);

    let closed = false;
    const onCloseListeners = [];
    const close = () => {
      if (closed) return;
      closed = true;
      document.removeEventListener("keydown", onKeyDown);
      backdrop.remove();
      for (const listener of onCloseListeners) listener();
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      }
    };
    closeBtn.addEventListener("click", close);
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) close();
    });
    document.addEventListener("keydown", onKeyDown);

    const setStatus = (message, { tone = "error" } = {}) => {
      const text = message ? String(message) : "";
      status.textContent = text;
      status.hidden = !text;
      status.classList.toggle("is-info", tone === "info");
    };

    return {
      backdrop,
      card,
      body,
      status,
      setStatus,
      close,
      isClosed: () => closed,
      onClose: (listener) => onCloseListeners.push(listener),
    };
  }

  function askConfirmation(message, { title = tr("확인"), confirmLabel = tr("확인"), danger = false } = {}) {
    if (typeof globalThis.codepetRemoteDialog?.confirm === "function") {
      return globalThis.codepetRemoteDialog.confirm({ title, message, confirmLabel, danger });
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const sheet = createSheet(title, { tall: false, extraClass: "confirm-sheet-backdrop" });
      const copy = el("p", "confirm-sheet-message", message);
      const actions = el("div", "confirm-sheet-actions");
      const cancelBtn = button(tr("취소"), () => {
        finish(false);
        sheet.close();
      }, "ghost");
      const okBtn = button(confirmLabel, () => {
        finish(true);
        sheet.close();
      }, danger ? "danger" : "primary");
      actions.append(cancelBtn, okBtn);
      sheet.body.append(copy, actions);
      sheet.onClose(() => finish(false));
      okBtn.focus();
    });
  }

  function safe(run, setStatus) {
    return async (event) => {
      const node = event?.currentTarget;
      if (node) node.disabled = true;
      setStatus("");
      try {
        await run();
      } catch (error) {
        setStatus(error?.message || tr("요청을 처리하지 못했어요."));
      } finally {
        if (node) node.disabled = false;
      }
    };
  }

  function pickFolder(call, title) {
    const sheet = createSheet(title, { tall: true, extraClass: "host-tools-picker" });
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      sheet.onClose(() => finish(null));

      const pathInput = field(tr("폴더 경로"));
      const nameInput = field(tr("새 폴더"));
      const rows = el("ul", "trace-list host-tools-folder-list");
      const navigate = row("host-tools-inline");
      const controls = row("host-tools-toolbar");
      const pages = row("host-tools-pages");
      const create = row("host-tools-inline");

      let current = null;
      let seq = 0;
      const load = (value, offset = 0, mkdir = false) => safe(async () => {
        const ticket = ++seq;
        const result = await call({
          action: mkdir ? "mkdir" : "browse",
          path: value,
          offset,
          ...(mkdir ? { token: current.token, name: nameInput.value.trim() } : {}),
        });
        if (ticket !== seq || sheet.isClosed()) return;
        current = result;
        pathInput.value = result.path;
        nameInput.value = "";
        rows.replaceChildren();
        const sep = result.path.includes("\\") ? "\\" : "/";
        for (const child of result.names) {
          const li = el("li");
          const item = el("button", "host-tools-folder-row", child);
          item.type = "button";
          item.addEventListener("click", () => {
            void load(result.path + (result.path.endsWith(sep) ? "" : sep) + child);
          });
          li.append(item);
          rows.append(li);
        }
        rows.scrollTop = 0;
        pages.replaceChildren();
        if (offset) pages.append(button("←", () => void load(result.path, offset - 200)));
        if (offset + result.names.length < result.total) pages.append(button("→", () => void load(result.path, offset + 200)));
        controls.replaceChildren(
          button("↑", () => void load(result.parent)),
          button(tr("이 폴더 선택"), () => {
            if (pathInput.value !== result.path) return void load(pathInput.value);
            finish(result.token);
            sheet.close();
          }, "primary"),
        );
      }, sheet.setStatus)();

      navigate.append(pathInput, button(tr("이동"), () => void load(pathInput.value)));
      pathInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") void load(pathInput.value);
      });
      create.append(nameInput, button(tr("새 폴더"), () => current && void load(current.path, 0, true)));
      sheet.body.append(navigate, controls, rows, pages, create);
      void load("");
    });
  }

  let terminalAssets = null;
  function loadTerminal() {
    if (terminalAssets) return terminalAssets;
    const base = location.pathname.startsWith("/chat/") ? "../" : "./";
    terminalAssets = Promise.all(["xterm.css", "xterm.js", "addon-fit.js"].map((file) => new Promise((resolve, reject) => {
      const isCss = file.endsWith(".css");
      const node = document.createElement(isCss ? "link" : "script");
      if (isCss) {
        node.href = base + file;
        node.rel = "stylesheet";
      } else {
        node.src = base + file;
      }
      node.onload = resolve;
      node.onerror = () => reject(new Error(tr("터미널을 시작할 수 없습니다.")));
      document.head.append(node);
    }))).catch((error) => {
      terminalAssets = null;
      throw error;
    });
    return terminalAssets;
  }

  function readTerminalTheme() {
    const styles = typeof getComputedStyle === "function"
      ? getComputedStyle(document.documentElement)
      : null;
    const read = (name) => styles?.getPropertyValue(name)?.trim() || "";
    const background = read("--code-bg");
    const foreground = read("--code-ink") || read("--ink");
    const cursor = read("--accent") || foreground;
    const selectionBackground = read("--fill-strong");
    const theme = {};
    if (background) theme.background = background;
    if (foreground) theme.foreground = foreground;
    if (cursor) theme.cursor = cursor;
    if (selectionBackground) theme.selectionBackground = selectionBackground;
    return theme;
  }

  async function terminal(body, send, setStatus, events) {
    await loadTerminal();
    if (events.closed) return;
    const root = el("div", "host-tools-terminal");
    const tools = row("host-tools-keys");
    body.append(root, tools);
    const term = new globalThis.Terminal({
      fontSize: 13,
      scrollback: 1500,
      cursorBlink: true,
      theme: readTerminalTheme(),
    });
    const fit = new globalThis.FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(root);
    fit.fit();
    events.cleanup = () => term.dispose();
    const size = () => ({ cols: term.cols, rows: term.rows });
    await send("open", size());
    if (events.closed) return;
    let queue = Promise.resolve();
    let sequence = 0;
    let ctrl = false;
    const enqueue = (op, args) => {
      queue = queue
        .then(() => (events.closed ? null : send(op, args)))
        .catch((error) => setStatus(error?.message || tr("터미널 요청에 실패했어요.")));
    };
    const control = button("Ctrl", () => {
      ctrl = !ctrl;
      control.setAttribute("aria-pressed", String(ctrl));
      control.classList.toggle("is-active", ctrl);
      term.focus();
    });
    control.classList.add("host-tools-key-btn");
    control.setAttribute("aria-pressed", "false");
    const write = (text) => {
      let payload = text;
      if (ctrl) {
        ctrl = false;
        control.setAttribute("aria-pressed", "false");
        control.classList.remove("is-active");
        if (/^[a-z]$/i.test(payload)) {
          payload = String.fromCharCode(payload.toUpperCase().charCodeAt(0) - 64);
        }
      }
      enqueue("write", { text: payload });
    };
    tools.append(control);
    for (const [label, key] of Object.entries({
      Esc: "\x1b",
      Tab: "\t",
      "↑": "\x1b[A",
      "↓": "\x1b[B",
      "←": "\x1b[D",
      "→": "\x1b[C",
      "^C": "\x03",
    })) {
      const keyBtn = button(label, () => {
        write(key);
        term.focus();
      });
      keyBtn.classList.add("host-tools-key-btn");
      tools.append(keyBtn);
    }
    term.onData(write);
    const observer = new ResizeObserver(() => {
      if (root.clientWidth) fit.fit();
    });
    observer.observe(root);
    term.onResize(() => enqueue("resize", size()));
    events.cleanup = () => {
      observer.disconnect();
      term.dispose();
    };
    term.focus();
    while (!events.closed) {
      const { output } = await send("poll", { sequence });
      if (events.closed) return;
      if (output?.done) {
        setStatus(`exit ${output.code}`, { tone: "info" });
        events.close();
        return;
      }
      if (output?.text && output.sequence !== sequence) {
        await new Promise((resolve) => term.write(output.text, resolve));
        sequence = output.sequence;
      } else {
        await new Promise((resolve) => setTimeout(resolve, 220));
      }
    }
  }

  async function browser(body, send, setStatus, events) {
    await send("open");
    if (events.closed) return;
    const address = field("http://localhost:3000");
    const image = el("img", "host-tools-browser-img");
    image.alt = tr("브라우저");
    const bar = row("host-tools-inline");
    const actions = row("host-tools-toolbar");
    const entry = row("host-tools-inline");
    const input = field(tr("텍스트 입력"));
    let serial = Promise.resolve();
    const perform = (op, args = {}) => {
      serial = serial.then(async () => {
        if (events.closed) return;
        const before = address.value;
        const result = await send(op, args);
        if (events.closed) return;
        image.src = "data:image/jpeg;base64," + result.image;
        if (address.value === before && result.url) address.value = result.url;
        setStatus("");
      }).catch((error) => setStatus(error?.message || tr("브라우저 요청에 실패했어요.")));
    };
    const go = () => perform("navigate", { url: address.value });
    address.addEventListener("keydown", (event) => {
      if (event.key === "Enter") go();
    });
    bar.append(address, button(tr("이동"), go, "primary"));
    actions.append(
      button("←", () => perform("back")),
      button("↻", () => perform("reload")),
      button(tr("화면 갱신"), () => perform("capture")),
    );
    for (const up of [true, false]) {
      actions.append(button(up ? "↑" : "↓", () => perform("scroll", { x: 0.5, y: 0.5, up })));
    }
    image.addEventListener("click", (event) => {
      if (!image.clientWidth || !image.clientHeight) return;
      perform("click", { x: event.offsetX / image.clientWidth, y: event.offsetY / image.clientHeight });
    });
    const sendText = (enter) => {
      perform("type", { text: input.value, enter });
      input.value = "";
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) sendText(true);
    });
    entry.append(input, button(tr("입력"), () => sendText(false)), button("Enter", () => sendText(true), "primary"));
    body.append(bar, actions, image, entry);
    const interval = setInterval(() => send("keepAlive").catch(() => events.close()), 20000);
    events.cleanup = () => clearInterval(interval);
    address.focus();
  }

  function mount(body, action, sessionId, call) {
    const id = crypto.randomUUID();
    const status = el("p", "sheet-error host-tools-status");
    status.hidden = true;
    const setStatus = (message, { tone = "error" } = {}) => {
      const text = message ? String(message) : "";
      status.textContent = text;
      status.hidden = !text;
      status.classList.toggle("is-info", tone === "info");
    };
    const panel = el("div", "host-tools-embed");
    const content = el("div", "host-tools-embed-content");
    panel.append(status, content);
    body.replaceChildren(panel);
    const send = (op, args) => call({ action, sessionId, id, op, ...args });
    const events = {
      closed: false,
      close() {
        if (events.closed) return;
        events.closed = true;
        events.cleanup?.();
        removeEventListener("pagehide", events.close);
        void call({ action: "close", id }).catch(() => {});
      },
    };
    addEventListener("pagehide", events.close);
    const start = action === "terminal" ? terminal : browser;
    void start(content, send, setStatus, events).catch((error) => {
      setStatus(error?.message || tr("도구를 시작하지 못했어요."));
      events.close();
    });
    return { dispose: events.close, resize() {}, update() {} };
  }

  function save({ fileName, markdown }) {
    if (globalThis.CodePetAndroid?.saveMarkdown) {
      return globalThis.CodePetAndroid.saveMarkdown(fileName, markdown);
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  function buildSwitchRow(labelText, checked, onChange) {
    const label = el("label", "switch-row host-tools-switch");
    const copy = el("span", "host-tools-switch-copy");
    copy.append(el("strong", "", labelText));
    const input = el("input");
    input.type = "checkbox";
    input.checked = Boolean(checked);
    input.addEventListener("change", onChange);
    const track = el("i");
    track.setAttribute("aria-hidden", "true");
    label.append(copy, input, track);
    return { label, input };
  }

  async function open(title, page, sessionId, invoke) {
    const sheet = createSheet(title, { tall: true });
    const call = (args) => invoke("hostTools", args);
    const tabsBar = el("div", "segmented host-tools-tabs");
    tabsBar.setAttribute("role", "tablist");
    const headerRow = el("div", "host-tools-nav");
    headerRow.append(tabsBar);
    let exportBtn = null;
    if (sessionId) {
      exportBtn = button(tr("내보내기"), safe(async () => {
        save(await invoke("sessionExport", { sessionId }));
      }, sheet.setStatus));
      headerRow.append(exportBtn);
    }

    const tabButtons = new Map();
    let activeTab = page || "general";
    let current = null;

    const setActiveTab = (name) => {
      activeTab = name;
      for (const [key, btn] of tabButtons.entries()) {
        const selected = key === name;
        btn.classList.toggle("is-active", selected);
        btn.setAttribute("aria-selected", String(selected));
      }
    };

    const show = (name) => safe(async () => {
      setActiveTab(name);
      current?.dispose();
      current = null;
      const content = el("section", "host-tools-panel");
      sheet.body.replaceChildren(headerRow, content);
      if (name === "terminal" || name === "browser") {
        current = mount(content, name, sessionId, call);
        return;
      }
      if (name === "project") {
        const refresh = async () => {
          const result = await invoke("sessionsSelect", { sessionId });
          const meta = result.session.meta;
          const card = el("section", "settings-card host-tools-card");
          card.append(el("span", "settings-label", tr("프로젝트 연결")));
          const list = el("select", "host-tools-select");
          list.setAttribute("aria-label", tr("프로젝트"));
          list.add(new Option("—", ""));
          for (const p of result.projects || []) list.add(new Option(p.name, p.id));
          list.value = meta.projectId || "";
          const selectRow = row("host-tools-inline");
          const folders = row("host-tools-toolbar");
          const run = (method, args = {}) => safe(async () => {
            await invoke(method, { sessionId, ...args });
            await refresh();
          }, sheet.setStatus);
          selectRow.append(list, button(tr("적용"), () => void run("sessionSetProject", { projectId: list.value || null })(), "primary"));
          const create = button(tr("새 프로젝트"), safe(async () => {
            const folder = await pickFolder(call, title);
            if (!folder) return;
            const { project } = await invoke("projectsCreate", { folder });
            await refresh();
            const refreshedSelect = content.querySelector("select");
            if (refreshedSelect) refreshedSelect.value = project.id;
          }, sheet.setStatus));
          folders.append(create);
          if (!meta.projectId) {
            folders.append(button(tr("폴더 선택"), safe(async () => {
              const folder = await pickFolder(call, title);
              if (folder) await run("workspaceChoose", { folder })();
            }, sheet.setStatus)));
            if (meta.workspace) folders.append(button(tr("연결 해제"), run("workspaceClear")));
          } else {
            const info = await invoke("worktreeAvailability", { sessionId });
            if (info.canCreate || meta.worktree) {
              folders.append(button(
                meta.worktree ? tr("로컬") : "Worktree",
                run("setThreadWorkspace", { mode: meta.worktree ? "local" : "worktree" }),
              ));
            }
          }
          card.append(selectRow, folders);
          if (meta.workspace) card.append(el("p", "host-tools-path", meta.workspace));
          content.replaceChildren(card);
        };
        await refresh();
        return;
      }
      if (name === "accounts") {
        const result = await invoke("accountsList", {});
        const card = el("section", "settings-card host-tools-card");
        card.append(el("span", "settings-label", tr("계정")));
        if (!result.accounts?.length) {
          card.append(el("p", "empty-state", tr("등록된 계정이 없어요.")));
        }
        for (const item of result.accounts || []) {
          const itemRow = row("host-tools-kv");
          const copy = el("div", "host-tools-kv-copy");
          copy.append(el("strong", "", item.label), el("small", "", item.providerId));
          itemRow.append(copy);
          if (sessionId) {
            itemRow.append(button(tr("추가하기"), safe(async () => {
              await invoke("agentAdd", { sessionId, profileKey: item.key, providerId: item.providerId, name: item.label });
              sheet.close();
            }, sheet.setStatus), "primary"));
          }
          card.append(itemRow);
        }
        content.append(card);
        return;
      }
      if (name === "usage") {
        const data = await call({ action: "usage" });
        const card = el("section", "settings-card host-tools-card");
        card.append(
          el("span", "settings-label", tr("사용량")),
          el("p", "host-tools-meta", `${data.from} – ${data.through}`),
        );
        for (const provider of data.providers || []) {
          const itemRow = row("host-tools-kv");
          itemRow.append(
            el("strong", "", provider.id),
            el("span", "host-tools-metric", `${provider.tokens.toLocaleString()} tokens`),
          );
          card.append(itemRow);
        }
        content.append(card);
        return;
      }

      const info = await call({ action: "status" });
      const busyCard = el("section", "settings-card host-tools-card");
      busyCard.append(el("span", "settings-label", tr("작업 중 메시지")));
      for (const [provider, mode] of Object.entries(info.busyMessageMode || {})) {
        const itemRow = row("host-tools-kv");
        const select = el("select", "host-tools-select");
        select.setAttribute("aria-label", provider);
        for (const [value, key] of [["steer", "스티어링으로 보내기"], ["queue", "대기열에 추가"]]) {
          select.add(new Option(tr(key), value));
        }
        select.value = mode;
        select.disabled = !info.canManageHost;
        select.addEventListener("change", safe(async () => {
          try {
            await call({ action: "settings", provider, mode: select.value });
            info.busyMessageMode[provider] = select.value;
          } catch (error) {
            select.value = info.busyMessageMode[provider];
            throw error;
          }
        }, sheet.setStatus));
        itemRow.append(el("span", "host-tools-kv-label", provider), select);
        busyCard.append(itemRow);
      }
      content.append(busyCard);

      if (!info.canManageHost) {
        const hintCard = el("section", "settings-card host-tools-card");
        hintCard.append(el("p", "host-tools-meta", tr("대상 PC의 원격 접속 설정에서 PC 관리 및 터미널을 허용해 주세요.")));
        content.append(hintCard);
        return;
      }

      const hostCard = el("section", "settings-card host-tools-card");
      hostCard.append(el("span", "settings-label", tr("PC 설정 및 업데이트")));
      const sw = buildSwitchRow(tr("작업 완료 알림"), info.notifyOnComplete, safe(async () => {
        try {
          await call({ action: "settings", notifyOnComplete: sw.input.checked });
        } catch (error) {
          sw.input.checked = !sw.input.checked;
          throw error;
        }
      }, sheet.setStatus));
      hostCard.append(sw.label);

      const updateRow = row("host-tools-toolbar");
      updateRow.append(button(tr("업데이트 확인"), safe(async () => {
        const result = await call({ action: "update" });
        sheet.setStatus(`CodePet ${result.currentVersion} · ${result.latestVersion || result.status}`, { tone: "info" });
        updateRow.querySelector("[data-install]")?.remove();
        if (result.status === "available" && result.supported) {
          const install = button(tr("업데이트 설치"), safe(async () => {
            const ok = await askConfirmation(
              `${title} · ${result.latestVersion}\n${tr("업데이트를 설치하고 PC의 CodePet을 다시 시작할까요?")}`,
              { title: tr("업데이트 설치"), confirmLabel: tr("설치") },
            );
            if (!ok) return;
            sheet.setStatus(tr("다시 연결하는 중…"), { tone: "info" });
            await call({ action: "update", install: true, version: result.latestVersion });
          }, sheet.setStatus), "primary");
          install.dataset.install = "true";
          updateRow.append(install);
        }
      }, sheet.setStatus)));
      hostCard.append(updateRow);
      content.append(hostCard);
    }, sheet.setStatus)();

    const tabEntries = {
      general: "설정",
      accounts: "계정",
      usage: "사용량",
      ...(sessionId ? { project: "프로젝트", terminal: "터미널", browser: "브라우저" } : {}),
    };
    for (const [key, label] of Object.entries(tabEntries)) {
      const tabBtn = el("button", "seg-btn", tr(label));
      tabBtn.type = "button";
      tabBtn.setAttribute("role", "tab");
      tabBtn.setAttribute("aria-selected", String(key === activeTab));
      tabBtn.addEventListener("click", () => void show(key));
      tabButtons.set(key, tabBtn);
      tabsBar.append(tabBtn);
    }

    sheet.onClose(() => current?.dispose());
    await show(activeTab);
  }

  globalThis.codepetHostTools = { open, pickFolder, mount, save };
})();
