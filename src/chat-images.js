const chatImages = (() => {
  let viewer = null;
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      if (entry.target.isConnected) void entry.target.loadImage?.();
      delete entry.target.loadImage;
    }
  }, { rootMargin: "200px 0px" });

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(text, label) {
    const node = element("button", "message-image-control", text);
    node.type = "button";
    if (label) node.setAttribute("aria-label", label);
    return node;
  }

  async function loadImage(image, sessionId, attachment, isCurrent) {
    const reply = await window.chatApi.attachmentImage(sessionId, attachment.id).catch(() => null);
    if (!reply?.ok || !isCurrent()) {
      return { ok: false, missing: reply?.missing === true, error: reply?.error || "" };
    }
    if (!/^image\/(?:png|jpeg|webp|gif|bmp)$/i.test(reply.mime) || !reply.bytes?.byteLength) {
      return { ok: false, error: uiText("이미지 형식이 아닙니다.") };
    }
    const url = URL.createObjectURL(new Blob([reply.bytes], { type: reply.mime }));
    image.src = url;
    try {
      await image.decode();
      return { ok: isCurrent(), error: "" };
    } catch { return { ok: false, error: "" }; }
    finally { URL.revokeObjectURL(url); }
  }

  function open(sessionId, images, attachment, trigger, grid, markMissing, onAttach, attachmentView = false) {
    close();
    const dialog = element("dialog", "message-image-viewer");
    const savedScroll = attachmentView ? chatScroll.scrollTop : null;
    if (attachmentView) dialog.classList.add("is-attachment-preview");
    dialog.setAttribute("aria-label", uiText("이미지 크게 보기"));
    const header = element("header", "message-image-viewer-bar");
    const title = element("p", "message-image-title");
    const previous = button("‹", uiText("이전 이미지"));
    const next = button("›", uiText("다음 이미지"));
    const dismiss = button(uiText("닫기"));
    header.append(previous, next, title, dismiss);
    const feedback = element("p", "message-image-status");
    feedback.setAttribute("role", "status");
    feedback.hidden = true;
    const frame = element("div", "message-image-frame");
    dialog.append(header, feedback, frame);
    document.body.append(dialog);
    viewer = dialog;
    let request = 0;
    let index = images.indexOf(attachment);
    let menuOpen = false;
    let addedAttachments = null;

    function updateControls() {
      title.textContent = images.length > 1 ? `${index + 1} / ${images.length} · ${attachment.alt || attachment.name}` : attachment.alt || attachment.name;
      previous.hidden = next.hidden = images.length < 2;
      previous.disabled = index === 0;
      next.disabled = index === images.length - 1;
    }

    async function show() {
      const seq = ++request;
      attachment = images[index];
      const displayedAttachment = attachment;
      updateControls();
      feedback.hidden = true;
      const image = element("img");
      image.alt = attachment.alt || attachment.name;
      const status = element("p", "message-image-status", uiText("이미지 불러오는 중…"));
      frame.replaceChildren(status);
      const current = () => viewer === dialog && dialog.open && request === seq
        && (!attachmentView || activeSessionId === sessionId);
      const loaded = await loadImage(image, sessionId, attachment, current);
      if (loaded.ok) {
        image.tabIndex = 0;
        if (!attachmentView) image.addEventListener("contextmenu", async (event) => {
          event.preventDefault();
          if (!current() || menuOpen) return;
          menuOpen = true;
          feedback.hidden = true;
          try {
            const { left, top, width, height } = image.getBoundingClientRect();
            const x = Math.floor(event.button === 2 ? event.clientX : left + width / 2);
            const y = Math.floor(event.button === 2 ? event.clientY : top + height / 2);
            const result = await window.chatApi.attachmentImageMenu(sessionId, displayedAttachment.id, x, y);
            if (!current()) return;
            if (!result?.ok) throw new Error(result?.error || uiText("이미지 메뉴를 사용할 수 없어요."));
            if (result.pendingAttachments) {
              addedAttachments = result;
              dialog.close();
            }
          } catch (error) {
            if (current()) {
              feedback.textContent = error.message || uiText("이미지 메뉴를 사용할 수 없어요.");
              feedback.hidden = false;
            }
          } finally { menuOpen = false; }
        });
        frame.replaceChildren(image);
      }
      else if (current()) {
        if (loaded.missing && markMissing) markMissing(attachment, loaded.error);
        else status.textContent = loaded.error || uiText("이미지를 불러오지 못했어요.");
      }
    }

    function updateAvailable() {
      if (!images.length) { dialog.close(); return; }
      const position = images.indexOf(attachment);
      if (position >= 0) { index = position; updateControls(); return; }
      index = Math.min(index, images.length - 1);
      void show();
    }
    grid?.addEventListener("images-changed", updateAvailable);
    function step(delta) {
      if (menuOpen) return;
      const target = index + delta;
      if (target < 0 || target >= images.length) return;
      index = target;
      void show();
    }

    previous.addEventListener("click", () => step(-1));
    next.addEventListener("click", () => step(1));
    dismiss.addEventListener("click", () => dialog.close());
    dialog.addEventListener("keydown", (event) => {
      if (attachmentView && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dialog.close();
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        step(event.key === "ArrowLeft" ? -1 : 1);
      }
    });
    dialog.addEventListener("close", () => {
      grid?.removeEventListener("images-changed", updateAvailable);
      if (viewer === dialog) {
        viewer = null;
        if (addedAttachments) onAttach(sessionId, addedAttachments);
        else if (!attachmentView || activeSessionId === sessionId) {
          if (trigger.isConnected) trigger.focus({ preventScroll: true });
          if (attachmentView) chatScroll.scrollTop = savedScroll;
        }
      }
      dialog.remove();
    }, { once: true });
    dialog.showModal();
    dismiss.focus({ preventScroll: true });
    void show();
  }

  function close() {
    const previous = viewer;
    // Invalidate synchronously: the native close event may run after navigation.
    viewer = null;
    previous?.close();
  }

  function openAttachment(sessionId, attachment, trigger) {
    if (!sessionId || sessionId !== activeSessionId || sessionSelectionPending || !trigger.isConnected
      || attachment.kind !== "image" || !attachment.id) return;
    open(sessionId, [attachment], attachment, trigger, null, null, null, true);
  }

  function gallery(sessionId, images, onAttach) {
    const grid = element("div", "message-image-grid");
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", uiText`응답 이미지 ${images.length}장`);
    if (images.length === 1) grid.classList.add("is-single");
    const viewable = images.filter((attachment) => !attachment.missing);
    const tiles = new Map();

    function markMissing(attachment, error) {
      const index = viewable.indexOf(attachment);
      if (index < 0) return;
      viewable.splice(index, 1);
      const tile = tiles.get(attachment);
      tile.disabled = true;
      tile.classList.add("is-missing");
      tile.replaceChildren(element("span", "message-image-status", error || uiText("이미지를 불러오지 못했어요.")),
        element("span", "message-image-missing-name", attachment.alt || attachment.name));
      grid.dispatchEvent(new Event("images-changed"));
    }
    images.forEach((attachment) => {
      const label = attachment.alt || attachment.name;
      if (attachment.missing) {
        const tile = element("div", "message-image-tile is-missing");
        tile.setAttribute("role", "status");
        tile.title = label;
        const status = element("span", "message-image-status", uiText("원본 이미지가 삭제되었어요."));
        const name = element("span", "message-image-missing-name", label);
        tile.append(status, name);
        grid.append(tile);
        return;
      }
      const tile = element("button", "message-image-tile");
      tiles.set(attachment, tile);
      tile.type = "button";
      tile.title = label;
      tile.setAttribute("aria-label", uiText`${label} 크게 보기`);
      const status = element("span", "message-image-status", uiText("이미지 불러오는 중…"));
      tile.append(status);
      tile.addEventListener("click", () => open(sessionId, viewable, attachment, tile, grid, markMissing, onAttach));
      tile.loadImage = async () => {
        const image = element("img");
        image.alt = label;
        const loaded = await loadImage(image, sessionId, attachment, () => tile.isConnected);
        if (loaded.ok && !tile.disabled) tile.replaceChildren(image);
        else if (tile.isConnected) markMissing(attachment, loaded.error);
      };
      grid.append(tile);
      observer.observe(tile);
    });
    return grid;
  }

  function release(container) {
    for (const tile of container.querySelectorAll(".message-image-tile")) observer.unobserve(tile);
  }

  return { gallery, openAttachment, close, release };
})();
