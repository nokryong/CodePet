// 채팅 창: 마크다운·위젯·표 렌더링
// --- 메시지 렌더링 (모든 텍스트는 textContent로만 삽입) ---
function makeLocalLink(token) {
  const anchor = document.createElement("a");
  anchor.href = "#";
  anchor.className = "local-file-link";
  renderTokenContents(anchor, token);
  anchor.title = token.path;
  anchor.addEventListener("click", (event) => {
    event.preventDefault();
    void call(window.chatApi.openLocalLink(token.path));
  });
  anchor.addEventListener("auxclick", (event) => event.preventDefault());
  anchor.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    void call(window.chatApi.showLocalLinkMenu(token.path));
  });
  return anchor;
}

function renderTokenContents(container, token, { preview = false } = {}) {
  if (token.children) renderInlineTokens(container, token.children, { preview });
  else container.textContent = token.text;
}

function renderInlineTokens(container, tokens, { preview = false } = {}) {
  for (const token of tokens) {
    if (token.type === "code") {
      const code = document.createElement("code");
      code.className = "inline-code";
      code.textContent = token.text;
      container.append(code);
    } else if (token.type === "bold") {
      const strong = document.createElement("strong");
      renderTokenContents(strong, token, { preview });
      container.append(strong);
    } else if (token.type === "italic") {
      const emphasis = document.createElement("em");
      renderTokenContents(emphasis, token, { preview });
      container.append(emphasis);
    } else if (token.type === "strike") {
      const deleted = document.createElement("del");
      renderTokenContents(deleted, token, { preview });
      container.append(deleted);
    } else if (preview && (token.type === "local-link" || token.type === "link")) {
      // A streaming link can still change. Do not expose a transient destination.
      if (token.children) renderInlineTokens(container, token.children, { preview });
      else container.append(document.createTextNode(token.text));
    } else if (token.type === "local-link") {
      container.append(makeLocalLink(token));
    } else if (token.type === "link") {
      const anchor = document.createElement("a");
      anchor.href = token.href;
      renderTokenContents(anchor, token);
      anchor.rel = "noreferrer noopener";
      anchor.title = token.href;
      const open = (event) => {
        event.preventDefault();
        void call(window.chatApi.openWebLink(token.href));
      };
      anchor.addEventListener("click", open);
      anchor.addEventListener("auxclick", (event) => { if (event.button === 1) open(event); });
      container.append(anchor);
    } else if (token.type === "mention") {
      const span = document.createElement("span");
      span.className = "mention";
      span.textContent = token.text;
      container.append(span);
    } else {
      container.append(document.createTextNode(token.text));
    }
  }
}

// Interactive widgets: ```widget blocks run as self-contained HTML in a sandboxed,
// network-less iframe (opaque origin, no preload). They load only when scrolled into view.
const WIDGET_LANGS = new Set(["widget", "html-widget", "codepet-widget"]);
const WIDGET_MAX_LIVE = 8;
const WIDGET_MAX_BYTES = 200 * 1024;
const widgetObserver = typeof IntersectionObserver === "function"
  ? new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      widgetObserver.unobserve(entry.target);
      entry.target.codepetStart?.();
    }
  }, { rootMargin: "300px 0px" })
  : null;

function widgetTitle(code) {
  const comment = /^\s*<!--\s*title:\s*([^\n]{1,80}?)\s*-->/i.exec(code)?.[1];
  const tag = /<title>([^<]{1,80})<\/title>/i.exec(code)?.[1];
  return (comment || tag || uiText("인터랙티브 위젯")).trim();
}

function currentWidgetThemePayload() {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const token = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
  const mode = root.dataset.colorMode === "dark" ? "dark" : "light";
  return {
    mode,
    tokens: {
      "--ink": token("--ink", mode === "dark" ? "#f1f1ef" : "#171717"),
      "--ink-soft": token("--ink-soft", mode === "dark" ? "#d8d8d4" : "#2e2e2e"),
      "--muted": token("--muted", mode === "dark" ? "#9b9b96" : "#6b6b6b"),
      "--faint": token("--faint", mode === "dark" ? "#898984" : "#727272"),
      "--page": token("--page", mode === "dark" ? "#181818" : "#ffffff"),
      "--surface": token("--surface", mode === "dark" ? "#212121" : "#ffffff"),
      "--fill": token("--fill", mode === "dark" ? "#2a2a29" : "#f1f1f0"),
      "--code-bg": token("--code-bg", mode === "dark" ? "#1e1e1d" : "#f6f6f5"),
      "--line": token("--line", mode === "dark" ? "#2b2b29" : "#efefee"),
      "--line-strong": token("--line-strong", mode === "dark" ? "#3b3b38" : "#e2e2e0"),
      "--accent": token("--accent", mode === "dark" ? "#f1f1ef" : "#171717"),
      "--accent-contrast": token("--accent-contrast", mode === "dark" ? "#171717" : "#ffffff"),
      "--font-body": token("--user-font", "") || token("--font-body", "system-ui, sans-serif"),
      "--font-mono": token("--font-mono", "ui-monospace, monospace"),
    },
  };
}

function syncWidgetThemes() {
  const frames = document.querySelectorAll("iframe.chat-widget-frame");
  if (!frames.length) return;
  const payload = { type: "codepet-widget-theme", ...currentWidgetThemePayload() };
  for (const frame of frames) {
    frame.contentWindow?.postMessage(payload, "*");
  }
}

function widgetDocument(code) {
  const { mode, tokens } = currentWidgetThemePayload();
  const varsCss = Object.entries(tokens).map(([k, v]) => `${k}:${v}`).join(";");
  const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";
  return `<!doctype html><html data-color-mode="${mode}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>:root{color-scheme:${mode};${varsCss}}
html,body{margin:0;background:transparent;color:var(--ink);font:13px/1.5 var(--font-body)}body{padding:14px 16px}</style>
<script>(()=>{const post=()=>parent.postMessage({type:"codepet-widget-size",height:Math.ceil(document.documentElement.scrollHeight)},"*");addEventListener("load",post);new ResizeObserver(post).observe(document.documentElement);addEventListener("message",(e)=>{if(e.data?.type!=="codepet-widget-theme")return;const r=document.documentElement;if(e.data.mode){r.dataset.colorMode=e.data.mode;r.style.colorScheme=e.data.mode;}for(const[k,v]of Object.entries(e.data.tokens||{}))r.style.setProperty(k,v);});})();</script>
</head><body>${code}</body></html>`;
}

window.addEventListener("message", (event) => {
  if (event.data?.type !== "codepet-widget-size") return;
  for (const frame of document.querySelectorAll("iframe.chat-widget-frame")) {
    if (frame.contentWindow !== event.source) continue;
    const height = Math.max(60, Math.min(1200, Number(event.data.height) || 0));
    frame.style.height = `${height}px`;
    return;
  }
});

function renderWidgetBlock(container, block) {
  const card = document.createElement("div");
  card.className = "chat-widget";
  const bar = document.createElement("div");
  bar.className = "chat-widget-bar";
  const title = document.createElement("strong");
  title.className = "chat-widget-title";
  title.textContent = widgetTitle(block.code);
  const badge = document.createElement("span");
  badge.className = "chat-widget-badge";
  badge.textContent = uiText("실시간 렌더링");
  const codeToggle = document.createElement("button");
  codeToggle.type = "button";
  codeToggle.className = "chat-widget-action";
  codeToggle.textContent = uiText("코드");
  const rerun = document.createElement("button");
  rerun.type = "button";
  rerun.className = "chat-widget-action";
  rerun.textContent = uiText("다시 실행");
  bar.append(title, badge, codeToggle, rerun);
  const stage = document.createElement("div");
  stage.className = "chat-widget-stage";
  const pre = document.createElement("pre");
  pre.className = "chat-widget-code";
  pre.hidden = true;
  const code = document.createElement("code");
  code.textContent = block.code;
  pre.append(code);
  card.append(bar, stage, pre);
  container.append(card);

  let frame = null;
  const start = (force = false) => {
    if (!card.isConnected || frame) return;
    if (new Blob([block.code]).size > WIDGET_MAX_BYTES) {
      stage.textContent = uiText("위젯 코드가 너무 커서 실행하지 않았어요. 코드 보기에서 확인할 수 있어요.");
      stage.classList.add("is-note");
      return;
    }
    if (!force && messageList.querySelectorAll("iframe.chat-widget-frame").length >= WIDGET_MAX_LIVE) {
      // Many widgets in one view stay idle until asked, to keep memory flat.
      const run = document.createElement("button");
      run.type = "button";
      run.className = "chat-widget-run";
      run.textContent = uiText("위젯 실행");
      run.addEventListener("click", () => start(true), { once: true });
      stage.replaceChildren(run);
      return;
    }
    frame = document.createElement("iframe");
    frame.className = "chat-widget-frame";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.setAttribute("title", title.textContent);
    frame.loading = "lazy";
    frame.srcdoc = widgetDocument(block.code);
    stage.replaceChildren(frame);
  };
  card.codepetStart = start;
  codeToggle.addEventListener("click", () => {
    pre.hidden = !pre.hidden;
    codeToggle.textContent = pre.hidden ? uiText("코드") : uiText("코드 숨기기");
  });
  rerun.addEventListener("click", () => {
    if (!frame) return start(true);
    frame.srcdoc = widgetDocument(block.code);
  });
  if (widgetObserver) widgetObserver.observe(card);
  else queueMicrotask(() => start());
}

function renderTableBlock(container, block, options) {
  const wrap = document.createElement("div");
  wrap.className = "md-table-wrap";
  const table = document.createElement("table");
  table.className = "md-table";
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  block.header.forEach((tokens, column) => {
    const cell = document.createElement("th");
    if (block.align[column]) cell.style.textAlign = block.align[column];
    renderInlineTokens(cell, tokens, options);
    headRow.append(cell);
  });
  head.append(headRow);
  const body = document.createElement("tbody");
  for (const row of block.rows) {
    const tr = document.createElement("tr");
    row.forEach((tokens, column) => {
      const cell = document.createElement("td");
      if (block.align[column]) cell.style.textAlign = block.align[column];
      renderInlineTokens(cell, tokens, options);
      tr.append(cell);
    });
    body.append(tr);
  }
  table.append(head, body);
  wrap.append(table);
  container.append(wrap);
}

function renderRichBlock(container, block, { preview = false } = {}) {
  if (block.type === "plain") {
    const plain = document.createElement("div");
    plain.className = "live-plain";
    plain.textContent = block.text;
    container.append(plain);
  } else if (!preview && block.type === "fence" && WIDGET_LANGS.has(String(block.lang || "").toLowerCase()) && block.code.trim()) {
    renderWidgetBlock(container, block);
  } else if (block.type === "table") {
    renderTableBlock(container, block, { preview });
  } else if (block.type === "fence") {
    const wrap = document.createElement("div");
    wrap.className = "code-block";
    const bar = document.createElement("div");
    bar.className = "code-bar";
    const lang = document.createElement("span");
    lang.textContent = block.lang || "code";
    bar.append(lang);
    if (!preview) {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "code-copy";
      copyBtn.textContent = uiText("복사");
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(block.code);
          copyBtn.textContent = uiText("복사됨");
          setTimeout(() => {
            copyBtn.textContent = uiText("복사");
          }, 1500);
        } catch {}
      });
      bar.append(copyBtn);
    }
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = block.code;
    pre.append(code);
    wrap.append(bar, pre);
    container.append(wrap);
    if (!preview && block.lang) {
      void window.chatCodeHighlight?.highlightElement(code, {
        code: block.code,
        lang: block.lang,
        request: window.chatApi?.highlightCode,
      });
    }
  } else if (block.type === "list") {
    const list = document.createElement(block.ordered ? "ol" : "ul");
    list.className = "md-list";
    for (const itemTokens of block.items) {
      const item = document.createElement("li");
      renderInlineTokens(item, itemTokens, { preview });
      list.append(item);
    }
    container.append(list);
  } else if (block.type === "heading") {
    const level = Math.min(3, Math.max(1, Number(block.level) || 1));
    const heading = document.createElement(`h${level}`);
    heading.className = `md-heading md-heading-${level}`;
    renderInlineTokens(heading, block.tokens, { preview });
    container.append(heading);
  } else if (block.type === "quote") {
    const quote = document.createElement("blockquote");
    quote.className = "md-quote";
    block.lines.forEach((lineTokens, lineIndex) => {
      if (lineIndex > 0) quote.append(document.createElement("br"));
      renderInlineTokens(quote, lineTokens, { preview });
    });
    container.append(quote);
  } else {
    const paragraph = document.createElement("p");
    paragraph.className = "md-paragraph";
    block.lines.forEach((lineTokens, lineIndex) => {
      if (lineIndex > 0) paragraph.append(document.createElement("br"));
      renderInlineTokens(paragraph, lineTokens, { preview });
    });
    container.append(paragraph);
  }
}

function renderRichText(container, text) {
  const blocks = chatMarkdown.tokenizeBlocks(text);
  if (blocks.length === 0) {
    container.textContent = text;
    return;
  }
  for (const block of blocks) renderRichBlock(container, block);
}

// Re-tokenize the bounded live text, but only replace blocks that changed. A later
// delimiter may change a paragraph into a table or extend a code fence/list.
// Do not instantiate widgets, activate links or request highlighting for previews.
function renderLiveMarkdown(live) {
  const blocks = live.truncated ? [] : chatMarkdown.tokenizeBlocks(live.text, { maxInlineLength: 2048 });
  if (blocks.length === 0 && live.text) blocks.push({ type: "plain", text: live.text });
  const keys = blocks.map(block => JSON.stringify(block));
  let common = 0;
  while (common < keys.length && keys[common] === live.blockKeys[common]) common += 1;
  while (live.textEl.childNodes.length > common) live.textEl.lastChild.remove();
  for (let index = common; index < blocks.length; index += 1) {
    renderRichBlock(live.textEl, blocks[index], { preview: true });
  }
  live.blockKeys = keys;
}

function renderTextWithMentions(container, text) {
  renderInlineTokens(container, chatMarkdown.tokenizePlain(text));
}

function formatBytes(size) {
  if (size < 1024) return `${size}B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)}KB`;
  return `${(size / 1024 / 1024).toFixed(1)}MB`;
}

function makeAttachmentPill(attachment, { removable = false } = {}) {
  const sessionId = activeSessionId;
  const pill = document.createElement("span");
  pill.className = "attachment-pill";
  pill.title = `${attachment.name} · ${attachment.mime} · ${formatBytes(attachment.size)}`;

  if (attachment.kind === "image") {
    const preview = document.createElement("button");
    preview.type = "button";
    preview.className = "attachment-preview-button";
    preview.title = uiText`${attachment.name} 크게 보기`;
    preview.setAttribute("aria-label", preview.title);
    preview.addEventListener("click", () => chatImages.openAttachment(sessionId, attachment, preview));
    const img = document.createElement("img");
    img.className = "attachment-thumb";
    img.alt = attachment.name;
    window.chatApi
      .attachmentsPreview(sessionId, attachment.id)
      .then((result) => {
        if (!result?.ok || sessionId !== activeSessionId || !preview.isConnected) return;
        // Legacy remote hosts provide the same authorized image as base64.
        const dataUrl = result.dataUrl || (result.base64 ? `data:${result.mime};base64,${result.base64}` : "");
        if (/^data:image\/(?:png|jpeg|webp|gif|bmp);base64,/i.test(dataUrl)) img.src = dataUrl;
      })
      .catch(() => {});
    preview.append(img);
    pill.append(preview);
  } else {
    const icon = document.createElement("span");
    icon.className = "attachment-icon";
    icon.textContent = attachment.kind === "text" ? "📄" : "📦";
    pill.append(icon);
  }

  const name = document.createElement("span");
  name.className = "attachment-name";
  name.textContent = attachment.name;
  pill.append(name);

  if (removable) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "attachment-remove";
    remove.textContent = "×";
    remove.title = uiText("첨부 제거");
    remove.addEventListener("click", async () => {
      if (sessionId !== activeSessionId || sessionSelectionPending) return;
      const request = sessionSelectionRequest;
      const result = await call(window.chatApi.attachmentsRemove(sessionId, attachment.id));
      if (result && sessionId === activeSessionId && request === sessionSelectionRequest && !sessionSelectionPending) {
        pendingAttachments = result.pendingAttachments || [];
        renderPendingAttachments();
      }
    });
    pill.append(remove);
  }
  return pill;
}

function formatTime(ts) {
  const date = new Date(ts);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
