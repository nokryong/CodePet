// 채팅 창: 작업 패널 브라우저 탭과 요소 선택
// Keep page-controlled text, HTML and URLs out of the user's prompt. Encode
// Markdown delimiters and mention markers as equivalent CSS escapes.
function browserPickReference(pick) {
  const selector = pick.selector.replace(/\\?([@\x60\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069])/gu,
    (_, char) => "\\" + char.codePointAt(0).toString(16) + " ");
  const { width, height } = pick.rect;
  return "CSS `" + selector + "` · " + Math.round(width) + " × " + Math.round(height) + " px";
}

async function addBrowserPickToDraft(sessionId, pick, image) {
  const writable = () => activeSessionId === sessionId && !storeReadOnly && !sessionMeta?.readOnly;
  if (!writable()) return false;
  if (image?.data) {
    const result = await call(window.chatApi.attachmentsAddPasted(sessionId, [image]));
    if (!result || !writable()) return false;
    applyPendingAttachmentResult(result);
    if (!result.attachments?.length) return false;
  }
  if (appEl.classList.contains("is-side-panel-full") || chatMainEl.clientWidth < 180) setSidePanelOpen(false);
  appendStarterDraft(browserPickReference(pick));
  return true;
}

function mountWorkspaceBrowser(panel, sessionId) {
  const form = workspaceControl("form", "browser-toolbar");
  const address = workspaceControl("input", "browser-url");
  address.placeholder = "http://localhost:3000";
  address.setAttribute("aria-label", uiText("브라우저 주소"));
  const status = workspaceControl("p", "browser-status");
  status.setAttribute("role", "status");
  const viewport = workspaceControl("div", "browser-viewport");
  const controls = new Map();
  for (const [action, label, icon] of [["back", uiText("뒤로"), "←"], ["forward", uiText("앞으로"), "→"], ["reload", uiText("새로고침"), "↻"]]) {
    const button = workspaceControl("button", "browser-nav-btn", icon);
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.disabled = true;
    button.addEventListener("click", () => call(window.chatApi.workspaceBrowser(sessionId, action)));
    controls.set(action, button);
    form.append(button);
  }
  // 페이지에서 요소를 골라 선택자와 해당 영역 캡처를 얻습니다.
  const pickButton = workspaceControl("button", "browser-nav-btn browser-pick-btn", "⌖");
  pickButton.type = "button";
  pickButton.title = uiText("요소 선택");
  pickButton.setAttribute("aria-label", pickButton.title);
  pickButton.setAttribute("aria-pressed", "false");
  pickButton.disabled = true;
  form.append(pickButton, address, workspaceControl("button", "browser-go", uiText("이동")));
  const pickResult = workspaceControl("div", "browser-pick");
  pickResult.hidden = true;
  panel.append(form, status, pickResult, viewport);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const result = await window.chatApi.workspaceBrowser(sessionId, "navigate", address.value).catch(() => null);
    if (!result?.ok) status.textContent = result?.error || uiText("페이지를 열 수 없습니다.");
  });
  let picking = false;
  let pickImageUrl = "";
  const clearPick = () => {
    if (pickImageUrl) URL.revokeObjectURL(pickImageUrl);
    pickImageUrl = "";
    pickResult.replaceChildren();
    pickResult.hidden = true;
  };
  const setPicking = (active) => {
    picking = active;
    pickButton.setAttribute("aria-pressed", String(active));
    if (active) status.textContent = uiText("페이지에서 요소를 클릭하세요. Esc로 취소해요.");
    else if (status.textContent === uiText("페이지에서 요소를 클릭하세요. Esc로 취소해요.")) status.textContent = "";
  };
  const showPick = ({ pick, image }) => {
    clearPick();
    const head = workspaceControl("div", "browser-pick-head");
    const selector = workspaceControl("code", "browser-pick-selector", pick.selector);
    selector.title = pick.selector;
    const copy = workspaceControl("button", "browser-pick-action", uiText("선택자 복사"));
    copy.type = "button";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(pick.selector);
        flashNotice(uiText("선택자를 복사했어요."), false);
      } catch {
        flashNotice(uiText("선택자를 복사하지 못했어요."));
      }
    });
    const close = workspaceControl("button", "browser-pick-action", "×");
    close.type = "button";
    close.title = uiText("닫기");
    close.setAttribute("aria-label", close.title);
    close.addEventListener("click", () => { clearPick(); resize(); });
    head.append(selector, copy, close);
    pickResult.append(head);
    if (image?.data) {
      pickImageUrl = URL.createObjectURL(new Blob([image.data], { type: image.type || "image/png" }));
      const preview = workspaceControl("img", "browser-pick-image");
      preview.src = pickImageUrl;
      preview.alt = uiText`${pick.tag} 요소 캡처`;
      pickResult.append(preview);
    }
    if (pick.text) pickResult.append(workspaceControl("p", "browser-pick-text", pick.text));
    if (!storeReadOnly && !sessionMeta?.readOnly) {
      const add = workspaceControl("button", "browser-pick-action browser-pick-add",
        image?.data ? uiText("채팅에 추가") : uiText("선택자만 추가"));
      add.type = "button";
      add.addEventListener("click", async () => {
        if (add.disabled) return;
        add.disabled = true;
        const added = await addBrowserPickToDraft(sessionId, pick, image);
        // A later pick may already have replaced this preview.
        if (!add.isConnected) return;
        if (added) { clearPick(); resize(); }
        else add.disabled = false;
      });
      pickResult.append(add);
    }
    pickResult.hidden = false;
    resize();
    // Selection alone is a preview. Only the add button changes the draft.
    window.dispatchEvent(new CustomEvent("codepet:browser-pick", { detail: { sessionId, pick, image } }));
  };
  pickButton.addEventListener("click", async () => {
    if (picking) {
      void window.chatApi.workspaceBrowser(sessionId, "pick-cancel").catch(() => {});
      return;
    }
    setPicking(true);
    const result = await window.chatApi.workspaceBrowser(sessionId, "pick").catch(() => null);
    if (!pickButton.isConnected) return;
    setPicking(false);
    if (!result?.ok) status.textContent = result?.error || uiText("요소를 선택하지 못했어요.");
    else if (result.pick) showPick(result);
  });

  let frame = null;
  let lastBounds = "";
  const overlays = [popoverBackdrop, doctorBackdrop, approvalBackdrop];
  const resize = () => {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!viewport.isConnected || sideTab !== "browser") return;
      const { x, y, width, height } = viewport.getBoundingClientRect();
      const bounds = overlays.some((item) => !item.hidden) ? null : { x: x + 1, y: y + 1, width: width - 2, height: height - 2 };
      const key = JSON.stringify(bounds);
      if (lastBounds === key) return;
      lastBounds = key;
      window.chatApi.workspaceBrowser(sessionId, "bounds", bounds).catch(() => {});
    });
  };
  const sizeObserver = new ResizeObserver(resize);
  sizeObserver.observe(viewport);
  const overlayObserver = new MutationObserver(resize);
  for (const item of overlays) overlayObserver.observe(item, { attributes: true, attributeFilter: ["hidden"] });
  window.addEventListener("resize", resize);
  return {
    resize() { lastBounds = ""; resize(); },
    update(event) {
      if (event.url && document.activeElement !== address) address.value = event.url;
      controls.get("back").disabled = !event.back;
      controls.get("forward").disabled = !event.forward;
      controls.get("reload").disabled = !event.url;
      pickButton.disabled = !event.url;
      if (!picking || event.error) status.textContent = event.error || (event.loading ? uiText("불러오는 중…") : "");
    },
    dispose() {
      if (picking) void window.chatApi.workspaceBrowser(sessionId, "pick-cancel").catch(() => {});
      clearPick();
      sizeObserver.disconnect();
      overlayObserver.disconnect();
      window.removeEventListener("resize", resize);
      if (frame !== null) cancelAnimationFrame(frame);
    },
  };
}
