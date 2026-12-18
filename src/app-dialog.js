// In-app confirmation dialog for the chat and settings windows. It replaces the
// browser's native confirm(), which ignores the app's theme, fonts and language.
// Styles live in app-theme.css (.app-dialog-*), buttons reuse .button classes.
(function attachAppDialog(root) {
  const t = (text) => (typeof root.uiText === "function" ? root.uiText(text) : text);

  // confirm("Question?\nDetails…", { confirmLabel, danger }) resolves true or false.
  // The first line becomes the title, the rest the body, so existing translated
  // strings can be passed unchanged.
  function confirm(text, { confirmLabel, cancelLabel, danger = false } = {}) {
    const doc = root.document;
    const [title, ...rest] = String(text ?? "").split("\n");
    const body = rest.join("\n").trim();
    return new Promise((resolve) => {
      const previous = doc.activeElement;
      const backdrop = doc.createElement("div");
      backdrop.className = "app-dialog-backdrop";
      const dialog = doc.createElement("section");
      dialog.className = "app-dialog";
      dialog.setAttribute("role", "alertdialog");
      dialog.setAttribute("aria-modal", "true");
      const heading = doc.createElement("h2");
      heading.className = "app-dialog-title";
      heading.id = `app-dialog-title-${Date.now().toString(36)}`;
      heading.textContent = title;
      dialog.setAttribute("aria-labelledby", heading.id);
      dialog.append(heading);
      if (body) {
        const paragraph = doc.createElement("p");
        paragraph.className = "app-dialog-body";
        paragraph.id = `${heading.id}-body`;
        paragraph.textContent = body;
        dialog.setAttribute("aria-describedby", paragraph.id);
        dialog.append(paragraph);
      }
      const actions = doc.createElement("div");
      actions.className = "app-dialog-actions";
      const cancel = doc.createElement("button");
      cancel.type = "button";
      cancel.className = "button";
      cancel.textContent = cancelLabel || t("취소");
      const accept = doc.createElement("button");
      accept.type = "button";
      accept.className = danger ? "button button-danger" : "button button-primary";
      accept.textContent = confirmLabel || t("확인");
      actions.append(cancel, accept);
      dialog.append(actions);
      backdrop.append(dialog);

      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        doc.removeEventListener("keydown", onKey, true);
        backdrop.remove();
        if (previous && typeof previous.focus === "function" && previous.isConnected) previous.focus();
        resolve(value);
      };
      function onKey(event) {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(false); return; }
        if (event.key === "Tab") {
          // Keep focus on the two buttons while the dialog is open.
          event.preventDefault();
          (doc.activeElement === accept ? cancel : accept).focus();
        }
      }
      cancel.addEventListener("click", () => finish(false));
      accept.addEventListener("click", () => finish(true));
      backdrop.addEventListener("mousedown", (event) => { if (event.target === backdrop) finish(false); });
      doc.addEventListener("keydown", onKey, true);
      doc.body.append(backdrop);
      // Destructive actions start on Cancel so Enter does not delete by accident.
      (danger ? cancel : accept).focus();
    });
  }

  root.codepetDialog = { confirm };
})(typeof globalThis !== "undefined" ? globalThis : this);
