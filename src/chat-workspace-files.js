// 채팅 창: 작업 패널 파일 탐색·검색과 명령 탭
function mountWorkspaceFiles(panel, sessionId) {
  const search = workspaceControl("input", "file-search-input");
  search.type = "search";
  search.maxLength = 160;
  const searchBar = workspaceControl("div", "file-search-bar");
  // 켜면 파일 이름 대신 파일 내용을 검색합니다. 원격 PC가 지원하지 않으면 숨깁니다.
  const contentMode = workspaceControl("button", "file-search-mode", uiText("내용"));
  contentMode.type = "button";
  contentMode.title = uiText("파일 내용 검색");
  contentMode.setAttribute("aria-pressed", "false");
  contentMode.hidden = typeof window.chatApi.searchWorkspaceText !== "function";
  searchBar.append(search, contentMode);
  const tree = workspaceControl("ul", "files-tree");
  const results = workspaceControl("ul", "files-tree file-search-results");
  results.hidden = true;
  results.setAttribute("aria-label", uiText("검색"));
  const preview = workspaceControl("div", "file-preview");
  panel.append(searchBar, tree, results, preview);
  let selected;
  let searchingText = false;
  const updatePlaceholder = () => {
    search.placeholder = searchingText ? uiText("파일 내용 검색") : uiText("파일 이름 또는 경로 검색");
    search.setAttribute("aria-label", search.placeholder);
  };
  updatePlaceholder();
  contentMode.addEventListener("click", () => {
    if (searchingText) void window.chatApi.searchWorkspaceText(sessionId, "").catch(() => {});
    else void window.chatApi.searchWorkspaceFiles(sessionId, "").catch(() => {});
    searchingText = !searchingText;
    contentMode.setAttribute("aria-pressed", String(searchingText));
    updatePlaceholder();
    results.hidden = true;
    search.dispatchEvent(new Event("input"));
    search.focus();
  });
  let request = 0;
  let searchRequest = 0;
  let searchTimer;

  async function showFile(entry, button, line = 0) {
    selected?.removeAttribute("aria-pressed");
    selected = button;
    button.setAttribute("aria-pressed", "true");
    const open = workspaceControl("button", "text-button", uiText("외부에서 열기"));
    open.type = "button";
    open.addEventListener("click", () => call(window.chatApi.openWorkspaceFile(sessionId, entry.id)));
    const head = workspaceControl("div", "file-preview-head");
    const name = document.createElement("span");
    name.textContent = entry.path || entry.name;
    name.title = name.textContent;
    head.append(name, open);
    const content = workspaceControl("pre", "file-preview-code", uiText("불러오는 중…"));
    content.tabIndex = 0;
    preview.replaceChildren(head, content);
    const reading = ++request;
    const result = await window.chatApi.workspaceFilePreview(sessionId, entry.id).catch(() => null);
    if (reading !== request || !preview.isConnected) return;
    const truncatedSuffix = result?.ok && result.truncated ? uiText("\n\n[미리보기 한도에 도달했습니다.]") : "";
    content.textContent = result?.ok
      ? result.text + truncatedSuffix
      : result?.error || uiText("미리보기를 불러오지 못했습니다.");
    if (result?.ok && line > 0) revealPreviewLine(content, result.text, line);
    if (result?.ok) {
      void window.chatCodeHighlight?.highlightElement(content, {
        code: result.text,
        path: entry.path || entry.name || "",
        highlightLine: line,
        truncatedSuffix,
        request: window.chatApi?.highlightCode,
        isCurrent: () => reading === request && preview.isConnected,
        onRendered: ({ mark }) => {
          if (mark) scrollPreviewToMark(content, mark);
        },
      });
    }
  }

  function scrollPreviewToMark(content, mark) {
    content.scrollTop += mark.getBoundingClientRect().top - content.getBoundingClientRect().top - content.clientHeight / 2;
    content.scrollLeft = 0;
  }

  // 내용 검색 결과를 누르면 그 줄을 표시하고 미리보기 가운데로 스크롤합니다.
  function revealPreviewLine(content, text, line) {
    let start = 0;
    for (let current = 1; current < line; current += 1) {
      start = text.indexOf("\n", start) + 1;
      if (!start) return;
    }
    const end = text.indexOf("\n", start);
    const stop = end < 0 ? text.length : end;
    const mark = workspaceControl("mark", "file-preview-line");
    mark.textContent = text.slice(start, stop) || " ";
    const rest = content.textContent.slice(stop);
    content.replaceChildren(document.createTextNode(text.slice(0, start)), mark, document.createTextNode(rest));
    scrollPreviewToMark(content, mark);
  }

  function renderTextMatches(list, result) {
    const fragment = document.createDocumentFragment();
    if (!result.entries.length) fragment.append(workspaceControl("li", "changes-empty", uiText("검색 결과 없음")));
    for (const entry of result.entries) {
      const item = document.createElement("li");
      const button = workspaceControl("button", "file-tree-btn file-match-btn");
      button.type = "button";
      button.title = `${entry.path}:${entry.line}`;
      const location = workspaceControl("span", "file-match-path", button.title);
      const snippet = workspaceControl("span", "file-match-text");
      const text = String(entry.text || "");
      const prefix = entry.clippedStart ? "…" : "";
      const suffix = entry.clippedEnd ? "…" : "";
      if (Number.isInteger(entry.column) && entry.length > 0) {
        const hit = workspaceControl("mark", "file-match-hit", text.slice(entry.column, entry.column + entry.length));
        snippet.append(prefix + text.slice(0, entry.column).trimStart(), hit, text.slice(entry.column + entry.length) + suffix);
      } else {
        snippet.textContent = prefix + text.trim() + suffix;
      }
      button.append(location, snippet);
      button.addEventListener("click", () => showFile(entry, button, entry.line));
      const row = workspaceControl("div", "file-item");
      row.append(button);
      item.append(row);
      fragment.append(item);
    }
    if (result.truncated) fragment.append(workspaceControl("li", "changes-empty", uiText("일부 결과만 표시됩니다.")));
    list.replaceChildren(fragment);
  }

  async function populate(list, id = null) {
    list.replaceChildren(workspaceControl("li", "changes-empty", uiText("불러오는 중…")));
    const result = await window.chatApi.workspaceFiles(sessionId, id).catch(() => null);
    if (!list.isConnected) return false;
    if (!result?.ok) {
      list.replaceChildren(workspaceControl("li", "changes-empty", result?.error || uiText("폴더를 열지 못했습니다.")));
      return false;
    }
    renderEntries(list, result, uiText("표시할 항목이 없습니다."));
    return true;
  }

  function renderEntries(list, result, emptyText) {
    const fragment = document.createDocumentFragment();
    if (!result.entries.length) fragment.append(workspaceControl("li", "changes-empty", emptyText));
    for (const entry of result.entries) {
      const item = document.createElement("li");
      const row = workspaceControl("div", "file-item");
      const button = workspaceControl("button", "file-tree-btn");
      button.type = "button";
      button.title = entry.path || entry.name;
      const icon = workspaceControl("span", "file-tree-toggle", entry.directory ? "▸" : "·");
      icon.setAttribute("aria-hidden", "true");
      const name = workspaceControl("span", "file-tree-name", button.title);
      button.append(icon, name);
      row.append(button);
      item.append(row);
      if (entry.directory) {
        const children = workspaceControl("ul", "file-tree-children");
        children.hidden = true;
        button.setAttribute("aria-expanded", "false");
        button.addEventListener("click", async () => {
          const open = children.hidden;
          children.hidden = !open;
          icon.textContent = open ? "▾" : "▸";
          button.setAttribute("aria-expanded", String(open));
          if (open && !children.dataset.loaded) {
            button.disabled = true;
            if (await populate(children, entry.id)) children.dataset.loaded = "true";
            button.disabled = false;
          }
        });
        item.append(children);
      } else {
        button.addEventListener("click", () => showFile(entry, button));
      }
      fragment.append(item);
    }
    if (result.truncated) fragment.append(workspaceControl("li", "changes-empty", uiText("일부 항목만 표시됩니다.")));
    list.replaceChildren(fragment);
  }

  search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    const querying = ++searchRequest;
    const query = search.value.trim();
    if (!query && results.hidden) return;
    selected?.removeAttribute("aria-pressed");
    selected = null;
    request++;
    preview.replaceChildren();
    tree.hidden = Boolean(query);
    results.hidden = !query;
    const textMode = searchingText;
    if (!query) {
      results.replaceChildren();
      void (textMode ? window.chatApi.searchWorkspaceText : window.chatApi.searchWorkspaceFiles)(sessionId, "").catch(() => {});
      return;
    }
    results.replaceChildren(workspaceControl("li", "changes-empty", uiText("검색 중…")));
    searchTimer = setTimeout(async () => {
      if (!results.isConnected) return;
      const result = await (textMode ? window.chatApi.searchWorkspaceText : window.chatApi.searchWorkspaceFiles)(sessionId, query)
        .catch(() => null);
      if (querying !== searchRequest || !results.isConnected) return;
      if (result?.ok && textMode) {
        renderTextMatches(results, result);
      } else if (result?.ok) {
        renderEntries(results, result, uiText("검색 결과 없음"));
      } else {
        results.replaceChildren(workspaceControl("li", "changes-empty", result?.error || uiText("검색하지 못했습니다.")));
      }
    }, textMode ? 300 : 180);
  });
  return populate(tree);
}

function mountWorkspaceCommand(panel, sessionId) {
  const form = workspaceControl("form", "terminal-form");
  const input = workspaceControl("input", "terminal-input");
  input.placeholder = uiText("작업 폴더에서 명령 실행");
  input.setAttribute("aria-label", uiText("실행할 명령"));
  input.maxLength = 8000;
  const run = workspaceControl("button", "terminal-run", uiText("실행"));
  const stop = workspaceControl("button", "terminal-stop", uiText("중지"));
  stop.type = "button";
  stop.disabled = true;
  const status = workspaceControl("p", "terminal-status");
  status.setAttribute("role", "status");
  status.textContent = uiText("대화형 터미널을 사용할 수 없어 명령 실행기를 열었어요.");
  const output = workspaceControl("pre", "terminal-output");
  output.tabIndex = 0;
  form.append(input, run, stop);
  panel.replaceChildren(form, status, output);
  function running(active) {
    run.disabled = active;
    input.disabled = active;
    stop.disabled = !active;
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (run.disabled || !input.value.trim()) return;
    output.textContent = `$ ${input.value}\n`;
    status.textContent = uiText("실행 중…");
    running(true);
    const result = await window.chatApi.runWorkspaceCommand(sessionId, input.value).catch(() => null);
    if (!result?.ok) {
      status.textContent = result?.error || uiText("명령을 실행하지 못했습니다.");
      running(false);
    }
  });
  stop.addEventListener("click", () => call(window.chatApi.stopWorkspaceCommand(sessionId)));
  return (event) => {
    if (event.text) {
      const nearBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 32;
      output.append(document.createTextNode(event.text));
      if (nearBottom) output.scrollTop = output.scrollHeight;
    }
    if (!event.done) return;
    status.textContent = event.error || (event.stopped ? uiText("중지됨") : uiText`종료 코드 ${event.code ?? "—"}`);
    running(false);
  };
}
