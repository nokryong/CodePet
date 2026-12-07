(function attachRemoteMarkdownLite(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteMarkdown = api;
})(globalThis, () => {
  const SAFE_URL = /^https?:\/\/[^\s<>"'`]+$/i;
  const FENCE_OPEN = /^\s*(`{3,}|~{3,})([A-Za-z0-9_+-]*)\s*$/;
  const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
  const HEADING_LINE = /^(#{1,6})\s+(.+?)\s*$/;
  const HR_LINE = /^\s*([-*_])\1{2,}\s*$/;
  const QUOTE_LINE = /^\s{0,3}>\s?(.*)$/;
  const UNORDERED_ITEM = /^\s*[-*]\s+(.*)$/;
  const ORDERED_ITEM = /^\s*\d+[.)]\s+(.*)$/;
  const TABLE_SEP_LINE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const MAX_TABLE_COLUMNS = 20;
  const INLINE_TOKEN = /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|\[([^\]\n]+)\]\(([^)\s]+)\)|(?<![\p{L}\p{N}_.@:/\\-])(https?:\/\/[^\s<>"'`|]+)|(?<![\p{L}\p{N}_.@])(@[\p{L}\p{N}_-]+))/gu;

  function openFence(line) {
    return FENCE_OPEN.exec(String(line || ""));
  }

  function closesFence(line, marker) {
    const candidate = FENCE_CLOSE.exec(String(line || ""))?.[1];
    return Boolean(candidate && candidate[0] === marker[0] && candidate.length >= marker.length);
  }

  function splitTableRow(line) {
    let body = String(line || "").trim();
    if (body.startsWith("|")) body = body.slice(1);
    if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);
    const cells = [];
    let cell = "";
    let inCode = false;
    for (let i = 0; i < body.length; i += 1) {
      const ch = body[i];
      if (ch === "\\" && body[i + 1] === "|") {
        cell += "|";
        i += 1;
        continue;
      }
      if (ch === "`") inCode = !inCode;
      if (ch === "|" && !inCode) {
        cells.push(cell.trim());
        cell = "";
        continue;
      }
      cell += ch;
    }
    cells.push(cell.trim());
    return cells;
  }

  function tableAlignments(dividerLine) {
    return splitTableRow(dividerLine).map((cell) => {
      const left = cell.startsWith(":");
      const right = cell.endsWith(":");
      if (left && right) return "center";
      if (right) return "right";
      if (left) return "left";
      return "";
    });
  }

  function isTableStart(lines, index) {
    if (index + 1 >= lines.length) return false;
    const head = lines[index];
    const sep = lines[index + 1];
    if (!head || !head.includes("|") || !sep || !sep.includes("|") || !TABLE_SEP_LINE.test(sep)) {
      return false;
    }
    const headerCells = splitTableRow(head);
    const dividerCells = splitTableRow(sep);
    return (
      headerCells.length > 0 &&
      headerCells.length <= MAX_TABLE_COLUMNS &&
      headerCells.length === dividerCells.length
    );
  }

  function trimBareUrl(rawUrl) {
    return String(rawUrl || "").replace(/[.,;!?。！，？)]+$/u, "");
  }

  function appendInline(parent, text, doc, depth = 0) {
    const source = String(text || "");
    let last = 0;
    const matcher = new RegExp(INLINE_TOKEN.source, INLINE_TOKEN.flags);
    let match;
    while ((match = matcher.exec(source)) !== null) {
      if (match.index > last) {
        parent.append(doc.createTextNode(source.slice(last, match.index)));
      }
      const token = match[0];
      if (token.startsWith("`")) {
        const code = doc.createElement("code");
        code.className = "rm-inline-code";
        code.textContent = token.slice(1, -1);
        parent.append(code);
      } else if (token.startsWith("**")) {
        const strong = doc.createElement("strong");
        if (depth < 2) appendInline(strong, token.slice(2, -2), doc, depth + 1);
        else strong.textContent = token.slice(2, -2);
        parent.append(strong);
      } else if (token.startsWith("~~")) {
        const del = doc.createElement("del");
        if (depth < 2) appendInline(del, token.slice(2, -2), doc, depth + 1);
        else del.textContent = token.slice(2, -2);
        parent.append(del);
      } else if (token.startsWith("*")) {
        const em = doc.createElement("em");
        if (depth < 2) appendInline(em, token.slice(1, -1), doc, depth + 1);
        else em.textContent = token.slice(1, -1);
        parent.append(em);
      } else if (match[2] !== undefined && match[3] !== undefined) {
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
      } else if (match[4]) {
        const cleanUrl = trimBareUrl(match[4]);
        const trailing = match[4].slice(cleanUrl.length);
        if (SAFE_URL.test(cleanUrl)) {
          const link = doc.createElement("a");
          link.className = "rm-link";
          link.href = cleanUrl;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = cleanUrl;
          parent.append(link);
          if (trailing) parent.append(doc.createTextNode(trailing));
        } else {
          parent.append(doc.createTextNode(token));
        }
      } else if (match[5]) {
        const mention = doc.createElement("span");
        mention.className = "rm-mention";
        mention.textContent = match[5];
        parent.append(mention);
      }
      last = match.index + token.length;
    }
    if (last < source.length) {
      parent.append(doc.createTextNode(source.slice(last)));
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
      const fence = openFence(line);
      if (fence) {
        const marker = fence[1];
        const lang = (fence[2] || "").trim();
        const codeLines = [];
        index += 1;
        while (index < lines.length && !closesFence(lines[index], marker)) {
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

      const headingMatch = line.match(HEADING_LINE);
      if (headingMatch) {
        const level = Math.min(3, headingMatch[1].length);
        const heading = doc.createElement(`h${level}`);
        heading.className = `rm-heading rm-h${level}`;
        appendInline(heading, headingMatch[2].trim(), doc);
        nodes.push(heading);
        index += 1;
        continue;
      }

      if (HR_LINE.test(line)) {
        const hr = doc.createElement("hr");
        hr.className = "rm-hr";
        nodes.push(hr);
        index += 1;
        continue;
      }

      if (QUOTE_LINE.test(line)) {
        const quote = doc.createElement("blockquote");
        quote.className = "rm-quote";
        const quoteLines = [];
        while (index < lines.length && QUOTE_LINE.test(lines[index])) {
          quoteLines.push(lines[index].replace(QUOTE_LINE, "$1"));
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
        const alignments = tableAlignments(lines[index + 1]);
        index += 2; // skip header + separator
        const bodyRows = [];
        while (
          index < lines.length &&
          lines[index].trim() &&
          lines[index].includes("|") &&
          !openFence(lines[index])
        ) {
          bodyRows.push(splitTableRow(lines[index]));
          index += 1;
        }
        const wrap = doc.createElement("div");
        wrap.className = "rm-table-wrap";
        const table = doc.createElement("table");
        table.className = "rm-table";

        const thead = doc.createElement("thead");
        const headTr = doc.createElement("tr");
        headerCells.forEach((cell, c) => {
          const th = doc.createElement("th");
          if (alignments[c]) th.className = `rm-align-${alignments[c]}`;
          appendInline(th, cell, doc);
          headTr.append(th);
        });
        thead.append(headTr);
        table.append(thead);

        if (bodyRows.length > 0) {
          const tbody = doc.createElement("tbody");
          for (const row of bodyRows) {
            const tr = doc.createElement("tr");
            for (let c = 0; c < headerCells.length; c += 1) {
              const td = doc.createElement("td");
              if (alignments[c]) td.className = `rm-align-${alignments[c]}`;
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

      if (UNORDERED_ITEM.test(line)) {
        const ul = doc.createElement("ul");
        ul.className = "rm-list";
        while (index < lines.length && UNORDERED_ITEM.test(lines[index])) {
          const li = doc.createElement("li");
          appendInline(li, lines[index].replace(UNORDERED_ITEM, "$1"), doc);
          ul.append(li);
          index += 1;
        }
        nodes.push(ul);
        continue;
      }

      if (ORDERED_ITEM.test(line)) {
        const ol = doc.createElement("ol");
        ol.className = "rm-list rm-ol";
        while (index < lines.length && ORDERED_ITEM.test(lines[index])) {
          const li = doc.createElement("li");
          appendInline(li, lines[index].replace(ORDERED_ITEM, "$1"), doc);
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
        !openFence(lines[index]) &&
        !HEADING_LINE.test(lines[index]) &&
        !HR_LINE.test(lines[index]) &&
        !QUOTE_LINE.test(lines[index]) &&
        !isTableStart(lines, index) &&
        !UNORDERED_ITEM.test(lines[index]) &&
        !ORDERED_ITEM.test(lines[index])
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
