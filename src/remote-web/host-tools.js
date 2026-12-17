(() => {
  const tr = key => globalThis.uiText?.(key) ?? key;
  const el = (tag, text = "", style = {}) => {
    const node = document.createElement(tag);
    node.textContent = text;
    Object.assign(node.style, style);
    return node;
  };
  const line = () => el("div", "", { display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center", marginBlock: "8px" });
  const button = (name, onClick) => {
    const node = el("button", name, { color: "inherit", background: "transparent", padding: "7px 10px",
      border: "1px solid #8887", borderRadius: "8px", cursor: "pointer", overflowWrap: "anywhere" });
    node.type = "button";
    node.onclick = onClick;
    return node;
  };
  const field = hint => {
    const node = el("input", "", { flex: "1", minWidth: "96px", background: "transparent", color: "inherit",
      border: "1px solid #8888", padding: "8px", borderRadius: "8px", fontSize: "16px" });
    node.placeholder = hint;
    node.setAttribute("aria-label", hint);
    return node;
  };
  function modal(title) {
    const dlg = el("dialog", "", { colorScheme: "light dark", background: "var(--panel, Canvas)", color: "var(--ink, CanvasText)",
      width: "min(90vw, 640px)", border: "1px solid #8886", borderRadius: "16px", padding: "16px",
      maxHeight: "86dvh", overflow: "auto", boxShadow: "0 16px 60px #0004", margin: "auto" });
    const head = line();
    head.append(el("strong", title, { flex: "1", overflowWrap: "anywhere" }), button(tr("닫기"), () => dlg.close()));
    const body = el("div"), status = el("div", "", { overflowWrap: "anywhere" });
    status.setAttribute("role", "status");
    dlg.append(head, status, body);
    document.body.append(dlg);
    dlg.addEventListener("close", () => dlg.remove(), { once: true });
    dlg.showModal();
    return { dlg, body, status };
  }
  function safe(run, status) {
    return async event => {
      const node = event?.currentTarget;
      if (node) node.disabled = true;
      status.textContent = "";
      try { await run(); } catch (error) { status.textContent = error.message; }
      finally { if (node) node.disabled = false; }
    };
  }
  function pickFolder(call, title) {
    const { dlg, body, status } = modal(title);
    return new Promise(resolve => {
      dlg.addEventListener("close", () => resolve(null), { once: true });
      const path = field(tr("폴더 경로")), name = field(tr("새 폴더"));
      const rows = el("div", "", { maxHeight: "42dvh", overflow: "auto" });
      const controls = line(), navigate = line(), create = line(), pages = line();
      let current, seq = 0;
      const load = (value, offset = 0, mkdir = false) => safe(async () => {
        const ticket = ++seq;
        const result = await call({ action: mkdir ? "mkdir" : "browse", path: value, offset,
          ...(mkdir ? { token: current.token, name: name.value.trim() } : {}) });
        if (ticket !== seq || !dlg.open) return;
        current = result;
        path.value = result.path;
        name.value = "";
        rows.replaceChildren();
        const sep = result.path.includes("\\") ? "\\" : "/";
        for (const child of result.names) {
          const item = button("▸  " + child, () => load(result.path + (result.path.endsWith(sep) ? "" : sep) + child));
          Object.assign(item.style, { display: "block", textAlign: "start", width: "100%", border: "none", borderBottom: "1px solid #8883" });
          rows.append(item);
        }
        rows.scrollTop = 0;
        pages.replaceChildren();
        if (offset) pages.append(button("←", () => load(result.path, offset - 200)));
        if (offset + result.names.length < result.total) pages.append(button("→", () => load(result.path, offset + 200)));
        controls.replaceChildren(button("↑", () => load(result.parent)), button(tr("이 폴더 선택"), () => {
          if (path.value !== result.path) return load(path.value);
          resolve(result.token);
          dlg.close();
        }));
      }, status)();
      navigate.append(path, button(tr("이동"), () => load(path.value)));
      path.onkeydown = e => { if (e.key === "Enter") void load(path.value); };
      create.append(name, button(tr("새 폴더"), () => current && load(current.path, 0, true)));
      body.append(navigate, controls, rows, pages, create);
      void load("");
    });
  }

  let terminalAssets;
  function loadTerminal() {
    if (terminalAssets) return terminalAssets;
    const root = location.pathname.startsWith("/chat/") ? "../" : "./";
    terminalAssets = Promise.all(["xterm.css", "xterm.js", "addon-fit.js"].map(file => new Promise((resolve, reject) => {
      const css = file.endsWith(".css");
      const node = el(css ? "link" : "script");
      if (css) { node.href = root + file; node.rel = "stylesheet"; }
      else node.src = root + file;
      node.onload = resolve;
      node.onerror = () => reject(new Error(tr("터미널을 시작할 수 없습니다.")));
      document.head.append(node);
    }))).catch(error => { terminalAssets = null; throw error; });
    return terminalAssets;
  }
  async function terminal(body, send, status, events) {
    await loadTerminal();
    if (events.closed) return;
    const root = el("div", "", { height: "min(48dvh, 480px)", background: "#16181c", padding: "4px" });
    const tools = line();
    body.append(root, tools);
    const term = new globalThis.Terminal({ fontSize: 13, scrollback: 1500, cursorBlink: true, theme: { background: "#16181c" } });
    const fit = new globalThis.FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(root);
    fit.fit();
    events.cleanup = () => term.dispose();
    const size = () => ({ cols: term.cols, rows: term.rows });
    await send("open", size());
    if (events.closed) return;
    let queue = Promise.resolve(), sequence = 0, ctrl = false;
    const enqueue = (op, args) => {
      queue = queue.then(() => events.closed ? null : send(op, args)).catch(error => { status.textContent = error.message; });
    };
    const write = text => {
      if (ctrl) {
        ctrl = false;
        control.setAttribute("aria-pressed", "false");
        control.style.background = "";
        if (/^[a-z]$/i.test(text)) text = String.fromCharCode(text.toUpperCase().charCodeAt(0) - 64);
      }
      enqueue("write", { text });
    };
    const control = button("Ctrl", () => {
      ctrl = !ctrl;
      control.setAttribute("aria-pressed", String(ctrl));
      control.style.background = ctrl ? "#508bd866" : "";
      term.focus();
    });
    tools.append(control);
    for (const [label, key] of Object.entries({ Esc: "\x1b", Tab: "\t", "↑": "\x1b[A", "↓": "\x1b[B", "←": "\x1b[D", "→": "\x1b[C", "^C": "\x03" })) {
      tools.append(button(label, () => { write(key); term.focus(); }));
    }
    term.onData(write);
    const observer = new ResizeObserver(() => { if (root.clientWidth) fit.fit(); });
    observer.observe(root);
    term.onResize(() => enqueue("resize", size()));
    events.cleanup = () => { observer.disconnect(); term.dispose(); };
    term.focus();
    while (!events.closed) {
      const { output } = await send("poll", { sequence });
      if (events.closed) return;
      if (output?.done) { status.textContent = "exit " + output.code; events.close(); return; }
      if (output?.text && output.sequence !== sequence) {
        await new Promise(resolve => term.write(output.text, resolve));
        sequence = output.sequence;
      } else await new Promise(resolve => setTimeout(resolve, 220));
    }
  }

  async function browser(body, send, status, events) {
    await send("open");
    if (events.closed) return;
    const address = field("http://localhost:3000");
    const image = el("img", "", { width: "100%", cursor: "pointer" });
    image.alt = tr("브라우저");
    const bar = line(), actions = line(), entry = line(), input = field(tr("텍스트 입력"));
    let serial = Promise.resolve();
    const perform = (op, args = {}) => {
      serial = serial.then(async () => {
        if (events.closed) return;
        const before = address.value;
        const result = await send(op, args);
        if (events.closed) return;
        image.src = "data:image/jpeg;base64," + result.image;
        if (address.value === before && result.url) address.value = result.url;
        status.textContent = "";
      }).catch(error => { status.textContent = error.message; });
    };
    const go = () => perform("navigate", { url: address.value });
    address.onkeydown = e => { if (e.key === "Enter") go(); };
    bar.append(address, button(tr("이동"), go));
    actions.append(button("←", () => perform("back")), button("↻", () => perform("reload")),
      button(tr("화면 갱신"), () => perform("capture")));
    for (const up of [true, false]) actions.append(button(up ? "↑" : "↓", () => perform("scroll", { x: .5, y: .5, up })));
    image.onclick = e => perform("click", { x: e.offsetX / image.clientWidth, y: e.offsetY / image.clientHeight });
    const type = enter => { perform("type", { text: input.value, enter }); input.value = ""; };
    input.onkeydown = e => { if (e.key === "Enter" && !e.isComposing) type(true); };
    entry.append(input, button(tr("입력"), () => type(false)), button("Enter", () => type(true)));
    body.append(bar, actions, image, entry);
    const interval = setInterval(() => send("keepAlive").catch(() => events.close()), 20000);
    events.cleanup = () => clearInterval(interval);
    address.focus();
  }

  function mount(body, action, sessionId, call) {
    const id = crypto.randomUUID();
    const status = el("div", "", { padding: "6px", overflowWrap: "anywhere" });
    const panel = el("div", "", { overflow: "auto", maxHeight: "100%", width: "100%" });
    const content = el("div", "", { padding: "6px" });
    panel.append(status, content);
    body.replaceChildren(panel);
    const send = (op, args) => call({ action, sessionId, id, op, ...args });
    const events = { closed: false, close() {
      if (events.closed) return;
      events.closed = true;
      events.cleanup?.();
      removeEventListener("pagehide", events.close);
      void call({ action: "close", id }).catch(() => {});
    } };
    addEventListener("pagehide", events.close);
    const start = action === "terminal" ? terminal : browser;
    void start(content, send, status, events).catch(error => { status.textContent = error.message; events.close(); });
    return { dispose: events.close, resize() {}, update() {} };
  }
  function save({ fileName, markdown }) {
    if (globalThis.CodePetAndroid?.saveMarkdown) return globalThis.CodePetAndroid.saveMarkdown(fileName, markdown);
    const link = el("a");
    link.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  async function open(title, page, sessionId, invoke) {
    const { dlg, body, status } = modal(title);
    const call = args => invoke("hostTools", args);
    const actions = line();
    let current;
    const show = name => safe(async () => {
      current?.dispose();
      current = null;
      const content = el("section");
      body.replaceChildren(actions, content);
      if (name === "terminal" || name === "browser") {
        current = mount(content, name, sessionId, call);
        return;
      }
      if (name === "project") {
        const refresh = async () => {
          const result = await invoke("sessionsSelect", { sessionId });
          const meta = result.session.meta;
          const list = el("select");
          list.setAttribute("aria-label", tr("프로젝트"));
          list.add(new Option("—", ""));
          for (const p of result.projects || []) list.add(new Option(p.name, p.id));
          list.value = meta.projectId || "";
          const row = line(), folders = line();
          const run = (method, args = {}) => safe(async () => {
            await invoke(method, { sessionId, ...args });
            await refresh();
          }, status);
          row.append(list, button(tr("적용"), () => run("sessionSetProject", { projectId: list.value || null })()));
          const create = button(tr("새 프로젝트"), safe(async () => {
            const folder = await pickFolder(call, title);
            if (!folder) return;
            const { project } = await invoke("projectsCreate", { folder });
            await refresh();
            content.querySelector("select").value = project.id;
          }, status));
          folders.append(create);
          if (!meta.projectId) {
            folders.append(button(tr("폴더 선택"), safe(async () => {
              const folder = await pickFolder(call, title);
              if (folder) await run("workspaceChoose", { folder })();
            }, status)));
            if (meta.workspace) folders.append(button(tr("연결 해제"), run("workspaceClear")));
          } else {
            const info = await invoke("worktreeAvailability", { sessionId });
            if (info.canCreate || meta.worktree) {
              folders.append(button(meta.worktree ? tr("로컬") : "Worktree",
                run("setThreadWorkspace", { mode: meta.worktree ? "local" : "worktree" })));
            }
          }
          content.replaceChildren(row, folders, el("p", meta.workspace || "", { overflowWrap: "anywhere" }));
        };
        await refresh();
        return;
      }
      if (name === "accounts") {
        const result = await invoke("accountsList", {});
        for (const item of result.accounts) {
          const row = line();
          row.append(el("span", item.label + " · " + item.providerId));
          if (sessionId) row.append(button(tr("추가하기"), safe(async () => {
            await invoke("agentAdd", { sessionId, profileKey: item.key, providerId: item.providerId, name: item.label });
            dlg.close();
          }, status)));
          content.append(row);
        }
        return;
      }
      if (name === "usage") {
        const data = await call({ action: "usage" });
        content.append(el("p", data.from + " – " + data.through));
        for (const provider of data.providers) content.append(el("p", provider.id + " · " + provider.tokens.toLocaleString() + " tokens"));
        return;
      }
      const info = await call({ action: "status" });
      const choices = el("div");
      content.append(el("strong", tr("작업 중 메시지")), choices);
      for (const [provider, mode] of Object.entries(info.busyMessageMode)) {
        const row = line();
        const select = el("select");
        select.setAttribute("aria-label", provider);
        for (const [value, key] of [["steer", "스티어링으로 보내기"], ["queue", "대기열에 추가"]]) select.add(new Option(tr(key), value));
        select.value = mode;
        select.disabled = !info.canManageHost;
        select.onchange = safe(async () => {
          try { await call({ action: "settings", provider, mode: select.value }); info.busyMessageMode[provider] = select.value; }
          catch (error) { select.value = info.busyMessageMode[provider]; throw error; }
        }, status);
        row.append(el("span", provider, { flex: "1" }), select);
        choices.append(row);
      }
      if (!info.canManageHost) {
        content.append(el("p", tr("대상 PC의 원격 접속 설정에서 PC 관리 및 터미널을 허용해 주세요.")));
        return;
      }
      const notice = el("label"), check = el("input");
      check.type = "checkbox";
      check.checked = info.notifyOnComplete;
      check.onchange = safe(async () => {
        try { await call({ action: "settings", notifyOnComplete: check.checked }); }
        catch (error) { check.checked = !check.checked; throw error; }
      }, status);
      notice.append(check, " " + tr("작업 완료 알림"));
      content.append(notice);
      const update = line();
      update.append(button(tr("업데이트 확인"), safe(async () => {
        const result = await call({ action: "update" });
        status.textContent = "CodePet " + result.currentVersion + " · " + (result.latestVersion || result.status);
        update.querySelector("[data-install]")?.remove();
        if (result.status === "available" && result.supported) {
          const install = button(tr("업데이트 설치"), safe(async () => {
            if (!confirm(title + " · " + result.latestVersion + "\n" + tr("업데이트를 설치하고 PC의 CodePet을 다시 시작할까요?"))) return;
            status.textContent = tr("다시 연결하는 중…");
            await call({ action: "update", install: true, version: result.latestVersion });
          }, status));
          install.dataset.install = "true";
          update.append(install);
        }
      }, status)));
      content.append(update);
    }, status)();
    for (const [key, label] of Object.entries({ general: "설정", accounts: "계정", usage: "사용량", ...(sessionId ? { project: "프로젝트", terminal: "터미널", browser: "브라우저" } : {}) })) {
      actions.append(button(tr(label), () => show(key)));
    }
    if (sessionId) actions.append(button(tr("내보내기"), safe(async () => {
      save(await invoke("sessionExport", { sessionId }));
    }, status)));
    dlg.addEventListener("close", () => current?.dispose(), { once: true });
    await show(page);
  }
  globalThis.codepetHostTools = { open, pickFolder, mount, save };
})();
