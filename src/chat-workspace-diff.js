// 채팅 창: 파일 변경사항(diff) 보기와 경쟁 모드 열기
const DIFF_VIEW_MODE_KEY = "codepet.chat.diffViewMode";

function getDiffViewMode() {
  try {
    return localStorage.getItem(DIFF_VIEW_MODE_KEY) === "split" ? "split" : "unified";
  } catch {
    return "unified";
  }
}

function setDiffViewMode(mode) {
  const next = mode === "split" ? "split" : "unified";
  try {
    localStorage.setItem(DIFF_VIEW_MODE_KEY, next);
  } catch {}
  return next;
}

async function showFileDiff(sessionId, path, detail, candidate = null) {
  const request = ++diffRequest;
  const notice = changesNotice(uiText("파일 변경 내용 확인 중…"));
  detail.replaceChildren(notice);
  const result = candidate ? { ok: true, kind: "candidate", diff: candidate.diff, truncated: candidate.truncated }
    : await window.chatApi.workspaceDiff(sessionId, path).catch(() => null);
  if (request !== diffRequest) return;
  if (!result?.ok || !result.diff) {
    notice.textContent = result?.ok ? uiText("표시할 변경 내용이 없어요.") : uiText("파일 변경 내용을 불러오지 못했어요.");
    return;
  }

  const pre = document.createElement("pre");
  pre.className = "diff-view";
  pre.tabIndex = 0;
  pre.setAttribute("aria-label", uiText`${path} 변경 내용`);
  const heading = workspaceControl("div", "diff-heading");
  const scopeTitle = workspaceControl("span", "diff-scope-title", candidate ? path
    : result.kind === "staged" ? uiText("스테이징됨") : uiText("작업 트리"));
  const status = workspaceControl("div", "diff-status");
  status.setAttribute("role", "status");
  status.hidden = true;
  let selector;
  let showStagedState = false;
  let viewMode = getDiffViewMode();
  let renderSeq = 0;
  const writable = !candidate && !storeReadOnly && !sessionMeta?.readOnly;
  let comments = result.comments || [];
  let commentForm;
  const commentLabel = ({ oldLine, newLine }) => newLine == null ? uiText`이전 ${oldLine}행` : uiText`${newLine}행`;
  const openComment = (row, scope, index, location, token, focusTarget = null) => {
    commentForm?.remove();
    const form = workspaceControl("form", "diff-comment-form");
    const input = workspaceControl("textarea", "diff-comment-input");
    input.maxLength = 2000;
    input.rows = 2;
    input.required = true;
    input.setAttribute("aria-label", uiText`${commentLabel(location)} 코멘트`);
    input.placeholder = uiText("코멘트 작성");
    const save = workspaceControl("button", "diff-action", uiText("저장"));
    save.type = "submit";
    const cancel = workspaceControl("button", "diff-action", uiText("취소"));
    cancel.type = "button";
    const restoreFocus = () => (focusTarget || row.querySelector("button"))?.focus();
    cancel.addEventListener("click", () => { form.remove(); restoreFocus(); });
    form.append(input, save, cancel);
    row.after(form);
    commentForm = form;
    input.focus();
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (save.disabled || !input.value.trim()) return;
      save.disabled = true;
      const response = await call(window.chatApi.commentWorkspaceDiff(sessionId, path, { scope, row: index, text: input.value, token }));
      if (request !== diffRequest) return;
      if (response?.comment) comments.push(response.comment);
      if (!form.isConnected) return;
      save.disabled = false;
      if (response?.stale) {
        status.textContent = uiText("재확인 필요 · 변경 내용이 바뀌었어요. 입력한 코멘트는 복사할 수 있어요.");
        status.hidden = false;
      } else if (response?.comment) {
        form.replaceWith(renderComment(response.comment, false));
        restoreFocus();
      }
    });
  };
  const renderComment = (comment, stale) => {
    const card = workspaceControl("div", "diff-comment");
    const label = workspaceControl("strong", "diff-comment-label", `${commentLabel(comment)}${stale ? uiText(" · 이전 변경 내용") : ""}`);
    const body = workspaceControl("p", "diff-comment-text", comment.text);
    const actions = workspaceControl("div", "diff-comment-actions");
    if (writable) {
      const remove = workspaceControl("button", "diff-action", uiText("삭제"));
      remove.type = "button";
      remove.addEventListener("click", async () => {
        remove.disabled = true;
        const response = await call(window.chatApi.commentWorkspaceDiff(sessionId, path, { removeId: comment.id }));
        if (response?.removed) {
          comments = comments.filter(({ id }) => id !== comment.id);
          card.remove();
        } else remove.disabled = false;
      });
      actions.append(remove);
      if (!stale) {
        const insert = workspaceControl("button", "diff-action", uiText("채팅 입력에 추가"));
        insert.type = "button";
        insert.addEventListener("click", () => {
          const destination = comment.newLine == null ? uiText`이전 ${comment.oldLine}행` : uiText`${comment.newLine}행`;
          const context = `${path} (${destination}, ${comment.scope === "staged" ? uiText("스테이징됨") : uiText("작업 트리")})\n> ${comment.line}\n${comment.text}`;
          composerInput.value = [composerInput.value.trimEnd(), context].filter(Boolean).join("\n\n");
          if (appEl.classList.contains("is-side-panel-full") || chatMainEl.clientWidth < 180) setSidePanelOpen(false);
          autoresize();
          composerInput.focus();
        });
        actions.prepend(insert);
      }
    }
    card.append(label, body, actions);
    return card;
  };

  const modeToggle = workspaceControl("div", "diff-mode-toggle");
  modeToggle.setAttribute("role", "group");
  modeToggle.setAttribute("aria-label", uiText("코드 비교 방식"));
  const modeButtons = new Map();
  const updateModeButtons = () => {
    for (const [mode, btn] of modeButtons) {
      const active = mode === viewMode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  };
  for (const [mode, label] of [["unified", uiText("통합")], ["split", uiText("좌우")]]) {
    const btn = workspaceControl("button", "diff-mode-btn", label);
    btn.type = "button";
    btn.dataset.diffMode = mode;
    btn.addEventListener("click", () => {
      if (detail.getAttribute("aria-busy") === "true" || viewMode === mode) return;
      viewMode = setDiffViewMode(mode);
      updateModeButtons();
      render(showStagedState);
    });
    modeButtons.set(mode, btn);
    modeToggle.append(btn);
  }
  updateModeButtons();

  const applyHunk = async (hunk, action) => {
    if (request !== diffRequest || detail.getAttribute("aria-busy") === "true") return;
    if (action === "revert") {
      const confirmed = await globalThis.codepetDialog.confirm(uiText`‘${path}’의 변경 묶음 ${hunk + 1}을 되돌릴까요?`,
        { confirmLabel: uiText("되돌리기"), danger: true });
      if (!confirmed || request !== diffRequest) return;
    }
    const controls = [...pre.querySelectorAll("button"), ...modeButtons.values(), ...(selector ? [selector] : [])];
    for (const button of controls) button.disabled = true;
    detail.setAttribute("aria-busy", "true");
    const applied = await call(window.chatApi.applyWorkspaceHunk(sessionId, path, result.review.token, hunk, action));
    if (request !== diffRequest) return;
    detail.removeAttribute("aria-busy");
    if (applied?.changed) {
      await refreshWorkspaceChanges(path);
      return;
    }
    if (applied?.stale) {
      const reload = workspaceControl("button", "diff-action", uiText("다시 불러오기"));
      reload.type = "button";
      reload.addEventListener("click", () => refreshWorkspaceChanges(path));
      status.replaceChildren(uiText("재확인 필요 · 변경 내용이 바뀌었어요."), reload);
      status.hidden = false;
      reload.focus();
      return;
    }
    for (const button of controls) button.disabled = false;
  };

  const makeHunkControls = (hunk) => {
    const controls = workspaceControl("span", "diff-hunk-actions");
    for (const [action, label] of [["stage", uiText("스테이징")], ["revert", uiText("되돌리기")]]) {
      const button = workspaceControl("button", "diff-action", label);
      button.type = "button";
      button.dataset.hunkAction = action;
      button.setAttribute("aria-label", uiText`변경 묶음 ${hunk + 1} ${label}`);
      button.addEventListener("click", () => applyHunk(hunk, action));
      controls.append(button);
    }
    return controls;
  };

  const applyDiffSyntax = (visibleLines, codeSlots, expectedRenderSeq) => {
    const requestHighlight = window.chatApi?.highlightCode;
    const renderLine = window.chatCodeHighlight?.renderSingleTokenLine;
    const collectSides = parseDiffLines.collectDiffSides;
    if (typeof requestHighlight !== "function" || typeof renderLine !== "function" || typeof collectSides !== "function") return;
    if (!codeSlots.length) return;
    const { oldCode, newCode, oldMap, newMap } = collectSides(visibleLines);
    const oldPromise = oldCode ? requestHighlight({ code: oldCode, path }).catch(() => null) : Promise.resolve(null);
    const newPromise = newCode ? requestHighlight({ code: newCode, path }).catch(() => null) : Promise.resolve(null);
    void Promise.all([oldPromise, newPromise]).then(([oldRes, newRes]) => {
      if (request !== diffRequest || expectedRenderSeq !== renderSeq || !pre.isConnected) return;
      const oldTokens = oldRes?.ok && Array.isArray(oldRes.lines) ? oldRes.lines : null;
      const newTokens = newRes?.ok && Array.isArray(newRes.lines) ? newRes.lines : null;
      if (!oldTokens && !newTokens) return;
      for (const slot of codeSlots) {
        const lineIndex = slot.side === "old" ? oldMap.get(slot.rowIndex) : newMap.get(slot.rowIndex);
        const tokens = slot.side === "old" ? oldTokens?.[lineIndex] : newTokens?.[lineIndex];
        if (tokens) renderLine(document, slot.node, tokens);
      }
    });
  };

  const render = (showStaged = false) => {
    showStagedState = showStaged;
    const currentRender = ++renderSeq;
    const diff = showStaged ? result.stagedDiff : result.diff;
    const lines = diff.split("\n", MAX_DIFF_LINES + 1);
    if (lines.at(-1) === "") lines.pop();
    const visibleLines = lines.slice(0, MAX_DIFF_LINES);
    const truncated = (showStaged ? result.stagedTruncated : result.truncated) || lines.length > MAX_DIFF_LINES;
    const scope = showStaged ? "staged" : result.kind;
    const token = result.commentTokens?.[scope];
    const anchors = parseDiffLines(visibleLines);
    const scopedComments = comments.filter((comment) => comment.scope === scope);
    const appendedComments = new Set();
    const positions = !showStaged && !truncated && !storeReadOnly && !sessionMeta?.readOnly ? result.review?.positions : null;
    const hunks = new Map((positions || []).map((line, hunk) => [line, hunk]));
    const rows = document.createDocumentFragment();
    const codeSlots = [];

    const appendRowComments = (rowIndices) => {
      for (const rowIndex of rowIndices) {
        if (rowIndex == null || !token || !anchors[rowIndex]) continue;
        for (const comment of scopedComments) {
          if (comment.row === rowIndex && comment.token === token && !appendedComments.has(comment.id)) {
            rows.append(renderComment(comment, false));
            appendedComments.add(comment.id);
          }
        }
      }
    };

    pre.classList.toggle("is-split", viewMode === "split");

    if (viewMode === "split" && typeof parseDiffLines.buildSplitDiffRows === "function") {
      const splitRows = parseDiffLines.buildSplitDiffRows(visibleLines, anchors);
      for (const entry of splitRows) {
        if (entry.kind === "hunk" || entry.kind === "meta") {
          if (hunks.has(entry.index)) rows.append(makeHunkControls(hunks.get(entry.index)));
          const row = document.createElement("span");
          row.className = entry.kind === "hunk" ? "diff-line is-hunk" : "diff-line is-meta";
          row.textContent = `${entry.text}\n`;
          rows.append(row);
          continue;
        }
        const splitRow = workspaceControl("span", "diff-split-row");
        const buildCell = (side, cell, allowComment) => {
          const cellEl = workspaceControl("span", "diff-split-cell");
          if (!cell) {
            cellEl.classList.add("is-empty");
            return cellEl;
          }
          if (cell.type === "del") cellEl.classList.add("is-del");
          else if (cell.type === "add") cellEl.classList.add("is-add");
          else cellEl.classList.add("is-ctx");

          const gutter = workspaceControl("span", "diff-line-number", cell.lineNumber == null ? "" : String(cell.lineNumber));
          gutter.setAttribute("aria-hidden", "true");
          cellEl.append(gutter);

          if (allowComment && token && cell.anchor && writable) {
            const button = workspaceControl("button", "diff-comment-trigger", "+");
            button.type = "button";
            button.setAttribute("aria-label", uiText`${commentLabel(cell.anchor)}에 코멘트 추가`);
            button.addEventListener("click", () => openComment(splitRow, scope, cell.index, cell.anchor, token, button));
            cellEl.append(button);
          }
          const sign = workspaceControl("span", "diff-sign", cell.prefix);
          sign.setAttribute("aria-hidden", "true");
          const codeEl = workspaceControl("span", "diff-code-text", cell.code);
          cellEl.append(sign, codeEl);
          codeSlots.push({ node: codeEl, rowIndex: cell.index, side });
          return cellEl;
        };

        const sameContext = entry.left && entry.right && entry.left.index === entry.right.index;
        splitRow.append(
          buildCell("old", entry.left, !sameContext),
          buildCell("new", entry.right, true)
        );
        rows.append(splitRow);
        const indices = sameContext
          ? [entry.right.index]
          : [entry.left?.index, entry.right?.index];
        appendRowComments(indices);
      }
    } else {
      let inHunk = false;
      for (const [index, line] of visibleLines.entries()) {
        if (hunks.has(index)) rows.append(makeHunkControls(hunks.get(index)));
        const row = document.createElement("span");
        row.className = "diff-line";
        if (line.startsWith("diff --")) inHunk = false;
        let lineType = "meta";
        if (line.startsWith("@@")) {
          inHunk = true;
          row.classList.add("is-hunk");
          lineType = "hunk";
        } else if (!inHunk || line.startsWith("\\")) {
          row.classList.add("is-meta");
        } else if (line.startsWith("+")) {
          row.classList.add("is-add");
          lineType = "add";
        } else if (line.startsWith("-")) {
          row.classList.add("is-del");
          lineType = "del";
        } else {
          lineType = "ctx";
        }
        const anchor = token ? anchors[index] : null;
        if (anchor) {
          for (const number of [anchor.oldLine, anchor.newLine]) {
            const gutter = workspaceControl("span", "diff-line-number", number == null ? "" : String(number));
            gutter.setAttribute("aria-hidden", "true");
            row.append(gutter);
          }
          if (writable) {
            const button = workspaceControl("button", "diff-comment-trigger", "+");
            button.type = "button";
            button.setAttribute("aria-label", uiText`${commentLabel(anchor)}에 코멘트 추가`);
            button.addEventListener("click", () => openComment(row, scope, index, anchor, token, button));
            row.append(button);
          }
        }
        if (lineType === "add" || lineType === "del" || lineType === "ctx") {
          const sign = workspaceControl("span", "diff-sign", line.slice(0, 1));
          const codeEl = workspaceControl("span", "diff-code-text", line.slice(1));
          row.append(sign, codeEl, "\n");
          codeSlots.push({ node: codeEl, rowIndex: index, side: lineType === "del" ? "old" : "new" });
        } else {
          row.append(`${line}\n`);
        }
        rows.append(row);
        appendRowComments([index]);
      }
    }

    pre.replaceChildren(rows);
    detail.replaceChildren(heading, status, pre);
    for (const comment of comments) {
      if (appendedComments.has(comment.id) || (comment.scope !== scope && result.commentTokens?.[comment.scope])) continue;
      pre.append(renderComment(comment, true));
    }
    if (truncated) detail.append(changesNotice(uiText("변경 내용이 길어 일부만 표시했어요.")));
    applyDiffSyntax(visibleLines, codeSlots, currentRender);
  };
  if (result.stagedDiff) {
    selector = workspaceControl("select", "diff-action");
    selector.setAttribute("aria-label", uiText("Git 변경 범위"));
    selector.append(new Option(uiText("작업 트리"), "working"), new Option(uiText("스테이징됨"), "staged"));
    selector.addEventListener("change", () => render(selector.value === "staged"));
    heading.replaceChildren(selector, modeToggle);
  } else {
    heading.replaceChildren(scopeTitle, modeToggle);
  }
  render();
}

async function openCompetition() {
  if (sessionMeta?.competitionParent) {
    const parent = sessionMeta.competitionParent;
    await selectSession(parent);
    if (activeSessionId !== parent) return;
  }
  if (!activeSessionId || !sessionMeta?.workspace || window.chatApi.pcTarget?.unsupported?.includes("competition")) return;
  if (sideTab === "browser" && sidePanel && !sidePanel.hidden) setSidePanelOpen(false);
  window.chatCompetition.open({
    sessionId: activeSessionId, agents, draft: composerInput.value,
    writable: !storeReadOnly && !sessionMeta.readOnly && sessionMeta.permissionMode === "workspace-write",
    selectSession, showFileDiff, formatWorkTime, refreshWorkspaceChanges,
  });
}
competitionButton?.addEventListener("click", openCompetition);
