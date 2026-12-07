(function attachRemoteMarkdownLite(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteMarkdown = api;
})(globalThis, () => {
  const SAFE_URL = /^https?:\/\/[^\s<>"'`]+$/i;
  const INLINE_TOKEN = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[([^\]\n]+)\]\(([^)\s]+)\))/g;

  function appendInline(parent, text, doc) {
    let last = 0;
    INLINE_TOKEN.lastIndex = 0;
    let match;
    while ((match = INLINE_TOKEN.exec(text)) !== null) {
      if (match.index > last) {
        parent.append(doc.createTextNode(text.slice(last, match.index)));
      }
      const token = match[0];
      if (token.startsWith("`")) {
        const code = doc.createElement("code");
        code.className = "rm-inline-code";
        code.textContent = token.slice(1, -1);
        parent.append(code);
      } else if (token.startsWith("**")) {
        const strong = doc.createElement("strong");
        strong.textContent = token.slice(2, -2);
        parent.append(strong);
      } else {
        const label = match[2];
        const href = match[3];
        if (SAFE_URL.test(href)) {
          const link = doc.createElement("a");
          link.className = "rm-link";
          link.href = href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = label;
          parent.append(link);
        } else {
          parent.append(doc.createTextNode(token));
        }
      }
      last = match.index + token.length;
    }
    if (last < text.length) {
      parent.append(doc.createTextNode(text.slice(last)));
    }
  }

  function renderMarkdownInto(container, markdown, doc = container.ownerDocument || globalThis.document) {
    const text = String(markdown || "").replace(/\r\n/g, "\n");
    const nodes = [];
    const lines = text.split("\n");
    let index = 0;

    while (index < lines.length) {
      const line = lines[index];
      if (line.startsWith("```")) {
        const lang = line.slice(3).trim();
        const codeLines = [];
        index += 1;
        while (index < lines.length && !lines[index].startsWith("```")) {
          codeLines.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) index += 1;
        const pre = doc.createElement("pre");
        pre.className = "rm-code-block";
        if (lang) pre.dataset.lang = lang;
        const code = doc.createElement("code");
        code.textContent = codeLines.join("\n");
        pre.append(code);
        nodes.push(pre);
        continue;
      }

      if (!line.trim()) {
        index += 1;
        continue;
      }

      if (/^[-*]\s+/.test(line)) {
        const ul = doc.createElement("ul");
        ul.className = "rm-list";
        while (index < lines.length && /^[-*]\s+/.test(lines[index])) {
          const li = doc.createElement("li");
          appendInline(li, lines[index].replace(/^[-*]\s+/, ""), doc);
          ul.append(li);
          index += 1;
        }
        nodes.push(ul);
        continue;
      }

      const paraLines = [];
      while (
        index < lines.length &&
        lines[index].trim() &&
        !lines[index].startsWith("```") &&
        !/^[-*]\s+/.test(lines[index])
      ) {
        paraLines.push(lines[index]);
        index += 1;
      }
      const p = doc.createElement("p");
      p.className = "rm-paragraph";
      paraLines.forEach((pLine, idx) => {
        if (idx > 0) p.append(doc.createElement("br"));
        appendInline(p, pLine, doc);
      });
      nodes.push(p);
    }

    container.replaceChildren(...nodes);
  }

  return { renderMarkdownInto };
});
