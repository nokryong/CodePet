(function attachRemoteMarkdownLite(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteMarkdown = api;
})(globalThis, () => {
  const SAFE_URL = /^https?:\/\/[^\s<>"'`]+$/i;
  const INLINE_TOKEN = /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|\[([^\]\n]+)\]\(([^)\s]+)\))/g;
  const TABLE_SEP_LINE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;

  function splitTableRow(line) {
    let trimmed = String(line || "").trim();
    if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
    if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
    return trimmed.split("|").map((cell) => cell.trim());
  }

  function isTableStart(lines, index) {
    if (index + 1 >= lines.length) return false;
    const head = lines[index];
    const sep = lines[index + 1];
    if (!head || !head.includes("|")) return false;
    return TABLE_SEP_LINE.test(sep);
  }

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
      } else if (token.startsWith("~~")) {
        const del = doc.createElement("del");
        del.textContent = token.slice(2, -2);
        parent.append(del);
      } else if (token.startsWith("*")) {
        const em = doc.createElement("em");
        em.textContent = token.slice(1, -1);
        parent.append(em);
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

  function renderMarkdownInto(
    container,
    markdown,
    doc = container.ownerDocument || globalThis.document,
    { copyLabel = "복사" } = {}
  ) {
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
        const rawCode = codeLines.join("\n");
        const pre = doc.createElement("pre");
        pre.className = "rm-code-block";
        if (lang) pre.dataset.lang = lang;

        const head = doc.createElement("div");
        head.className = "rm-code-head";
        const langEl = doc.createElement("span");
        langEl.className = "rm-code-lang";
        langEl.textContent = lang || "code";
        const copyBtn = doc.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "rm-code-copy";
        copyBtn.dataset.copyCode = rawCode;
        copyBtn.textContent = copyLabel;
        head.append(langEl, copyBtn);

        const code = doc.createElement("code");
        code.textContent = rawCode;
        pre.append(head, code);
        nodes.push(pre);
        continue;
      }

      if (!line.trim()) {
        index += 1;
        continue;
      }

      const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const heading = doc.createElement(`h${level}`);
        heading.className = `rm-heading rm-h${level}`;
        appendInline(heading, headingMatch[2].trim(), doc);
        nodes.push(heading);
        index += 1;
        continue;
      }

      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
        const hr = doc.createElement("hr");
        hr.className = "rm-hr";
        nodes.push(hr);
        index += 1;
        continue;
      }

      if (/^>\s?/.test(line)) {
        const quote = doc.createElement("blockquote");
        quote.className = "rm-quote";
        const quoteLines = [];
        while (index < lines.length && /^>\s?/.test(lines[index])) {
          quoteLines.push(lines[index].replace(/^>\s?/, ""));
          index += 1;
        }
        quoteLines.forEach((qLine, idx) => {
          if (idx > 0) quote.append(doc.createElement("br"));
          appendInline(quote, qLine, doc);
        });
        nodes.push(quote);
        continue;
      }

      if (isTableStart(lines, index)) {
        const headerCells = splitTableRow(lines[index]);
        index += 2; // skip header + separator
        const bodyRows = [];
        while (index < lines.length && lines[index].trim() && lines[index].includes("|") && !lines[index].startsWith("```")) {
          bodyRows.push(splitTableRow(lines[index]));
          index += 1;
        }
        const wrap = doc.createElement("div");
        wrap.className = "rm-table-wrap";
        const table = doc.createElement("table");
        table.className = "rm-table";

        const thead = doc.createElement("thead");
        const headTr = doc.createElement("tr");
        for (const cell of headerCells) {
          const th = doc.createElement("th");
          appendInline(th, cell, doc);
          headTr.append(th);
        }
        thead.append(headTr);
        table.append(thead);

        if (bodyRows.length > 0) {
          const tbody = doc.createElement("tbody");
          for (const row of bodyRows) {
            const tr = doc.createElement("tr");
            const colCount = Math.max(headerCells.length, row.length);
            for (let c = 0; c < colCount; c += 1) {
              const td = doc.createElement("td");
              appendInline(td, row[c] || "", doc);
              tr.append(td);
            }
            tbody.append(tr);
          }
          table.append(tbody);
        }

        wrap.append(table);
        nodes.push(wrap);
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

      if (/^\d+\.\s+/.test(line)) {
        const ol = doc.createElement("ol");
        ol.className = "rm-list rm-ol";
        while (index < lines.length && /^\d+\.\s+/.test(lines[index])) {
          const li = doc.createElement("li");
          appendInline(li, lines[index].replace(/^\d+\.\s+/, ""), doc);
          ol.append(li);
          index += 1;
        }
        nodes.push(ol);
        continue;
      }

      const paraLines = [];
      while (
        index < lines.length &&
        lines[index].trim() &&
        !lines[index].startsWith("```") &&
        !/^(#{1,3})\s+/.test(lines[index]) &&
        !/^\s*([-*_])\1{2,}\s*$/.test(lines[index]) &&
        !/^>\s?/.test(lines[index]) &&
        !isTableStart(lines, index) &&
        !/^[-*]\s+/.test(lines[index]) &&
        !/^\d+\.\s+/.test(lines[index])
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
