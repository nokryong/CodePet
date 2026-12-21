(function attachRemoteWorkspace(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteWorkspace = api;
})(globalThis, () => {
  function createRemoteWorkspace(ctx) {
    const { uiText, store, dom, constants } = ctx;
    const { MAX_IMAGE_BYTES, ALLOWED_IMAGE_TYPES } = constants;
    let changesView = null;
    let cameraSession = null;
    let uploading = false;

    // --- Changes Sheet (workspace review) ---
    function changesNotice(message) {
      dom.changesError.textContent = message;
      dom.changesError.hidden = !message;
    }

    async function openChangesSheet() {
      const roomId = store.getState().activeRoomId;
      if (!roomId || !ctx.state.supportsRoomActions) return;
      dom.sheetRoomSettings.hidden = true;
      dom.sheetChanges.hidden = false;
      await loadChanges(roomId);
    }

    async function loadChanges(roomId) {
      const view = changesView = { epoch: ctx.state.connectEpoch, roomId, path: null };
      dom.changesTitle.textContent = uiText("변경 사항");
      dom.changesBackBtn.hidden = true;
      dom.changesDiff.hidden = true;
      dom.changesDiff.replaceChildren();
      dom.changesFileList.hidden = false;
      dom.changesFileList.replaceChildren();
      dom.changesEmpty.hidden = true;
      changesNotice("");
      try {
        const res = await ctx.roomSettings.withRemoteRoom(roomId, () => ctx.state.client.invoke("workspaceChanges", { sessionId: roomId }));
        if (view !== changesView || view.epoch !== ctx.state.connectEpoch) return;
        if (res.isRepo === false) {
          dom.changesEmpty.textContent = uiText("이 작업 폴더는 Git 저장소가 아니에요.");
          dom.changesEmpty.hidden = false;
          return;
        }
        const files = Array.isArray(res.files) ? res.files : [];
        dom.changesEmpty.textContent = uiText("변경된 파일이 없어요.");
        dom.changesEmpty.hidden = files.length > 0;
        dom.changesFileList.replaceChildren(...files.map((file) => {
          const li = document.createElement("li");
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "trace-row-btn change-row-btn";
          const head = document.createElement("span");
          head.className = "trace-row-head";
          const name = document.createElement("strong");
          name.textContent = file.path;
          const stat = document.createElement("small");
          const counts = [Number.isFinite(file.added) ? `+${file.added}` : "", Number.isFinite(file.removed) ? `-${file.removed}` : ""]
            .filter(Boolean).join(" ");
          stat.textContent = [file.status, counts].filter(Boolean).join(" · ");
          head.append(name, stat);
          btn.append(head);
          btn.addEventListener("click", () => void openDiff(view, file.path));
          li.append(btn);
          return li;
        }));
        if (res.truncated) changesNotice(uiText("변경 파일이 많아 일부만 표시했어요."));
      } catch (error) {
        if (view !== changesView || view.epoch !== ctx.state.connectEpoch) return;
        changesNotice(error?.message || uiText("변경 사항을 불러오지 못했어요."));
      }
    }

    async function openDiff(view, path) {
      if (view !== changesView) return;
      view.path = path;
      dom.changesFileList.hidden = true;
      dom.changesEmpty.hidden = true;
      dom.changesBackBtn.hidden = false;
      dom.changesTitle.textContent = path;
      dom.changesDiff.hidden = false;
      dom.changesDiff.setAttribute("aria-busy", "true");
      changesNotice("");
      try {
        const diff = await ctx.roomSettings.withRemoteRoom(view.roomId, () => ctx.state.client.invoke("workspaceDiff", { sessionId: view.roomId, path }));
        if (view !== changesView || view.path !== path || view.epoch !== ctx.state.connectEpoch) return;
        renderDiff(view, diff);
      } catch (error) {
        if (view !== changesView || view.path !== path) return;
        dom.changesDiff.replaceChildren();
        changesNotice(error?.message || uiText("변경 내용을 불러오지 못했어요."));
      } finally {
        if (view === changesView) dom.changesDiff.removeAttribute("aria-busy");
      }
    }

    function diffButton(label, onClick, className = "btn btn-ghost btn-compact") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = className;
      btn.textContent = label;
      btn.addEventListener("click", onClick);
      return btn;
    }

    // Same rules as the desktop diff panel: hunks of the working diff can be staged or reverted with
    // the review token, and changed or context lines take comments with the comment token.
    function renderDiff(view, diff) {
      const scope = diff.kind === "staged" ? "staged" : "working";
      const lines = String(diff.diff || "").split("\n");
      const positions = scope === "working" && diff.review?.token ? diff.review.positions || [] : [];
      const commentToken = diff.commentTokens?.[scope] || "";
      const comments = (Array.isArray(diff.comments) ? diff.comments : []).filter((comment) => comment.scope === scope);
      const nodes = [];
      if (scope === "staged") nodes.push(Object.assign(document.createElement("p"), {
        className: "room-settings-note", textContent: uiText("스테이지된 변경이에요. 코멘트만 남길 수 있어요."),
      }));
      const pre = document.createElement("div");
      pre.className = "diff-lines";
      for (const [row, text] of lines.entries()) {
        const hunk = positions.indexOf(row);
        if (hunk !== -1) {
          const bar = document.createElement("div");
          bar.className = "diff-hunk-bar";
          const label = document.createElement("span");
          label.textContent = uiText`변경 묶음 ${hunk + 1}`;
          bar.append(label,
            diffButton(uiText("스테이지"), () => void applyHunk(view, diff, hunk, "stage")),
            diffButton(uiText("되돌리기"), () => void applyHunk(view, diff, hunk, "revert")));
          pre.append(bar);
        }
        const line = document.createElement("div");
        const kind = text.startsWith("@@") ? "hunk" : /^(diff |index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(text)
          ? "meta" : text.startsWith("+") ? "add" : text.startsWith("-") ? "del" : "ctx";
        line.className = `diff-line is-${kind}`;
        line.textContent = text || " ";
        if (commentToken && ["add", "del", "ctx"].includes(kind) && row < 2500) {
          line.tabIndex = 0;
          line.setAttribute("role", "button");
          line.setAttribute("aria-label", uiText`${row + 1}번째 줄에 코멘트`);
          line.addEventListener("click", () => openCommentForm(view, diff, scope, commentToken, row, line));
        }
        pre.append(line);
        for (const comment of comments.filter((entry) => entry.row === row)) {
          const note = document.createElement("div");
          note.className = "diff-comment";
          const body = document.createElement("span");
          body.textContent = comment.text;
          note.append(body, diffButton(uiText("삭제"), () => void commentAction(view, diff.path || view.path, { removeId: comment.id }), "text-btn"));
          pre.append(note);
        }
      }
      nodes.push(pre);
      if (diff.truncated) nodes.push(Object.assign(document.createElement("p"), {
        className: "room-settings-note", textContent: uiText("변경 내용이 길어 일부만 표시했어요."),
      }));
      dom.changesDiff.replaceChildren(...nodes);
    }

    function openCommentForm(view, diff, scope, token, row, line) {
      if (line.nextElementSibling?.classList.contains("diff-comment-form")) return;
      const form = document.createElement("form");
      form.className = "diff-comment-form";
      const input = document.createElement("textarea");
      input.rows = 2;
      input.maxLength = 2000;
      input.setAttribute("aria-label", uiText("코멘트"));
      const row2 = document.createElement("div");
      row2.className = "memory-edit-actions";
      const save = document.createElement("button");
      save.type = "submit";
      save.className = "btn btn-primary btn-compact";
      save.textContent = uiText("저장");
      row2.append(diffButton(uiText("취소"), () => form.remove()), save);
      form.append(input, row2);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (!input.value.trim()) return;
        save.disabled = true;
        void commentAction(view, diff.path || view.path, { scope, token, row, text: input.value })
          .finally(() => { if (form.isConnected) save.disabled = false; });
      });
      line.after(form);
      input.focus();
    }

    async function commentAction(view, path, comment) {
      if (view !== changesView) return;
      changesNotice("");
      try {
        const res = await ctx.roomSettings.withRemoteRoom(view.roomId, () => ctx.state.client.invoke("commentWorkspaceDiff", { sessionId: view.roomId, path, comment }));
        if (view !== changesView) return;
        if (res?.stale) changesNotice(uiText("파일이 바뀌었어요. 다시 불러왔어요."));
        await openDiff(view, view.path);
      } catch (error) {
        if (view === changesView) changesNotice(error?.message || uiText("코멘트를 저장하지 못했어요."));
      }
    }

    async function applyHunk(view, diff, hunk, action) {
      if (view !== changesView || dom.changesDiff.getAttribute("aria-busy") === "true") return;
      if (action === "revert") {
        const ok = await ctx.remoteConfirm(
          uiText`‘${view.path}’의 변경 묶음 ${hunk + 1}을 되돌릴까요?`,
          { title: uiText("변경 되돌리기"), confirmLabel: uiText("되돌리기"), danger: true },
        );
        if (!ok) return;
      }
      dom.changesDiff.setAttribute("aria-busy", "true");
      for (const button of dom.changesDiff.querySelectorAll("button")) button.disabled = true;
      changesNotice("");
      try {
        const res = await ctx.roomSettings.withRemoteRoom(view.roomId, () => ctx.state.client.invoke("applyWorkspaceHunk", {
          sessionId: view.roomId, path: view.path, token: diff.review.token, hunk, action,
        }));
        if (view !== changesView) return;
        // Staging or reverting can drop the file from the change list, and the PC only serves diffs
        // for files in this device's latest listing, so refresh the list before reopening the file.
        const path = view.path;
        const list = await ctx.roomSettings.withRemoteRoom(view.roomId, () => ctx.state.client.invoke("workspaceChanges", { sessionId: view.roomId }));
        if (view !== changesView) return;
        if ((list?.files || []).some((file) => file.path === path)) await openDiff(view, path);
        else await loadChanges(view.roomId);
        if (res?.stale && view === changesView) changesNotice(uiText("파일이 바뀌었어요. 다시 불러왔어요."));
      } catch (error) {
        if (view !== changesView) return;
        changesNotice(error?.message || uiText("변경 묶음을 반영하지 못했어요."));
        for (const button of dom.changesDiff.querySelectorAll("button")) button.disabled = false;
      } finally {
        if (view === changesView) dom.changesDiff.removeAttribute("aria-busy");
      }
    }

    function goBackChanges() {
      if (changesView) void loadChanges(changesView.roomId);
    }

    // --- Image Attachments & Camera ---
    function readFileAsBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || "");
          const comma = result.indexOf(",");
          resolve({
            dataUrl: result,
            dataBase64: comma !== -1 ? result.slice(comma + 1) : result,
          });
        };
        reader.onerror = () => reject(new Error("read_failed"));
        reader.readAsDataURL(file);
      });
    }

    async function handleImageFiles(files) {
      const epoch = ctx.state.connectEpoch;
      const roomId = store.getState().activeRoomId;
      if (!roomId || !files?.length || uploading) return;
      uploading = true;
      dom.attachImageBtn.disabled = true;
      dom.openCameraBtn.disabled = true;
      ctx.showComposerError("");
      try {
        for (const file of Array.from(files).slice(0, 6)) {
          const mime = String(file.type || "").toLowerCase();
          const textFile = !ALLOWED_IMAGE_TYPES.has(mime);
          if (textFile && !ctx.state.supportsRoomActions) {
            ctx.showComposerError(uiText("PNG, JPEG, WebP, GIF 이미지만 첨부할 수 있어요."));
            continue;
          }
          if (file.size > MAX_IMAGE_BYTES) {
            ctx.showComposerError(uiText`파일이 너무 큽니다. (최대 ${5}MiB)`);
            continue;
          }
          const { dataUrl, dataBase64 } = await readFileAsBase64(file);
          if (epoch !== ctx.state.connectEpoch) return;
          const uploaded = await ctx.state.client.uploadAttachment(roomId, {
            name: file.name || "phone-image",
            textFile,
            mime,
            dataBase64,
          });
          if (epoch !== ctx.state.connectEpoch) return;
          if (uploaded?.attachment) {
            store.addPendingAttachment(roomId, {
              ...uploaded.attachment,
              previewUrl: textFile ? null : dataUrl,
            });
          }
        }
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch) return;
        ctx.showComposerError(error?.message || uiText("이미지를 업로드하지 못했어요."));
      } finally {
        uploading = false;
        dom.attachImageBtn.disabled = false;
        dom.openCameraBtn.disabled = false;
        dom.composerFileInput.value = "";
      }
    }

    function stopPhotoCamera() {
      for (const track of cameraSession?.stream?.getTracks() || []) track.stop();
      cameraSession = null;
      dom.cameraVideo.srcObject = null;
      dom.cameraCaptureBtn.disabled = true;
      dom.cameraModal.hidden = true;
    }

    async function openPhotoCamera() {
      const roomId = store.getState().activeRoomId;
      if (!roomId || cameraSession || uploading) return;
      const current = { roomId, stream: null };
      cameraSession = current;
      dom.cameraModal.hidden = false;
      ctx.showComposerError("");
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1600 }, height: { ideal: 1200 } },
        });
        if (cameraSession !== current) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        current.stream = stream;
        if (document.hidden) {
          stopPhotoCamera();
          return;
        }
        dom.cameraVideo.srcObject = stream;
        await dom.cameraVideo.play();
        if (cameraSession === current) dom.cameraCaptureBtn.disabled = false;
      } catch {
        if (cameraSession !== current) return;
        stopPhotoCamera();
        ctx.showComposerError(uiText("카메라를 열지 못했어요. 카메라 권한을 확인해 주세요."));
      }
    }

    async function capturePhoto() {
      const current = cameraSession;
      const { videoWidth, videoHeight } = dom.cameraVideo;
      if (!current?.stream || !videoWidth || !videoHeight) return;
      dom.cameraCaptureBtn.disabled = true;
      try {
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, 1600 / Math.max(videoWidth, videoHeight));
        canvas.width = Math.round(videoWidth * scale);
        canvas.height = Math.round(videoHeight * scale);
        canvas.getContext("2d").drawImage(dom.cameraVideo, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.86));
        if (cameraSession !== current) return;
        stopPhotoCamera();
        if (current.roomId !== store.getState().activeRoomId) return;
        if (!blob) throw new Error("photo_encoding_failed");
        await handleImageFiles([new File([blob], "photo.jpg", { type: blob.type })]);
      } catch {
        if (cameraSession === current) stopPhotoCamera();
        ctx.showComposerError(uiText("사진을 첨부하지 못했어요."));
      }
    }

    function isUploading() {
      return uploading;
    }

    function hasCameraStream() {
      return Boolean(cameraSession?.stream);
    }

    return {
      changesNotice,
      openChangesSheet,
      loadChanges,
      openDiff,
      diffButton,
      renderDiff,
      openCommentForm,
      commentAction,
      applyHunk,
      goBackChanges,
      readFileAsBase64,
      handleImageFiles,
      stopPhotoCamera,
      openPhotoCamera,
      capturePhoto,
      isUploading,
      hasCameraStream,
    };
  }

  return { createRemoteWorkspace };
});
