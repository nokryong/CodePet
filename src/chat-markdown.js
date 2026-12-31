// 안전한 마크다운-라이트 토크나이저.
// HTML을 만들지 않고 토큰만 반환합니다. 렌더링은 chat.js가 DOM API(textContent)로만 수행하므로
// 에이전트 출력에 어떤 마크업이 있어도 스크립트/HTML로 해석되지 않습니다.
// 지원: 문단, 제목, 인용구, 순서/비순서 목록, ``` 코드 펜스(언어 라벨),
// `인라인 코드`, **굵게**, *기울임*, ~~취소선~~, http(s)·로컬 링크, @멘션.
(function attachChatMarkdown(global) {
  const { parseLocalLinkTarget } = typeof module !== "undefined" && module.exports
    ? require("./chat-local-path")
    : global.chatLocalPath;
  const { normalizeWebUrl } = typeof module !== "undefined" && module.exports
    ? require("./chat-web-url")
    : global.chatWebUrl;
  const FENCE_OPEN = /^(`{3,}|~{3,})([A-Za-z0-9_+-]*)\s*$/;
  const FENCE_CLOSE = /^(`{3,}|~{3,})\s*$/;
  const LIST_ITEM = /^(\s*)([-*]|\d+[.)])\s+(.*)$/;
  const HEADING = /^(#{1,3})[ \t]+(.+?)\s*$/;
  const QUOTE_LINE = /^\s{0,3}>[ \t]?(.*)$/;
  const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const MAX_TABLE_COLUMNS = 20;
  const MAX_INLINE_DEPTH = 8;
  const INLINE_CODE = /(?<!`)(?<ticks>`+)(?!`)(?<code>[^\r\n]+?)(?<!`)\k<ticks>(?!`)/g;
  const IMAGE_REFERENCE = new RegExp(`${INLINE_CODE.source}|(?<!\\\\)!\\[(?<alt>[^\\]\\r\\n]*)\\]\\(`, "g");
  const WEB_START = String.raw`https?:\/\/|www(?:\\)?\.|(?:localhost|127\.0\.0\.1|\[::1\]):\d`;
  const WEB_SUFFIX = /[^\s<>"'`|]*/u.source;
  const WEB_LINKS = [
    String.raw`\[(?<webLabel>[^\[\]\r\n]+)\]\((?=[ \t]*<?(?:${WEB_START}))`,
    `<(?<webAngle>(?:${WEB_START})${WEB_SUFFIX})>`,
    String.raw`(?<![\p{L}\p{N}_.@:/\\-])(?<webBare>(?:${WEB_START})${WEB_SUFFIX})`,
  ].join("|");
  const INLINE_FORMATS =
    /\[(?<localLabel>[^\[\]\r\n]+)\]\((?=[ \t]*<?(?:[a-z]:[\\/]|file:|\/|\\\\))|\[(?<otherLabel>[^\[\]\r\n]+)\]\(|<(?<angleTarget>(?:[a-z]:[\\/]|file:|\/(?![/\\]))[^<>\r\n]+)>|(?<bareFile>\bfile:\/\/\/[^\s<>"'`\]]*)|\*\*(?<bold>[^*\n]+)\*\*|~~(?<strike>[^~\n]+)~~|\*(?<italicAsterisk>[^*\n]+)\*|_(?<italicUnderscore>[^_\n]+)_|(?<mention>@[\p{L}\p{N}_-]+)/u;
  const BARE_PATH = /(?<![^\s(["'“‘])(?<barePath>(?:[a-z]:[\\/]|\/(?![/\\]))[^\s<>"'`\[\]*]+)/u;
  const INLINE_PATTERN = new RegExp(`${INLINE_CODE.source}|${WEB_LINKS}|${INLINE_FORMATS.source}|${BARE_PATH.source}`, "giu");
  const INLINE_PROTECTION = new RegExp(`${INLINE_CODE.source}|\\[(?<protectedLabel>[^\\[\\]\\r\\n]{1,4096})\\]\\(|<(?<protectedAngle>(?:${WEB_START}|[a-z]:[\\\\/]|file:|\\/(?![/\\\\]))[^<>\\r\\n]+)>|(?<![\\p{L}\\p{N}.@:/\\\\-])(?<protectedBare>(?:${WEB_START})${WEB_SUFFIX})`, "giu");

  function openFence(line) {
    return FENCE_OPEN.exec(line);
  }

  function closesFence(line, marker) {
    const candidate = FENCE_CLOSE.exec(line)?.[1];
    return candidate?.[0] === marker[0] && candidate.length >= marker.length;
  }

  function closingParenthesis(text, start) {
    let depth = 0;
    const limit = Math.min(text.length, start + 32770);
    for (let i = start; i < limit; i += 1) {
      const char = text[i];
      if (char === "\r" || char === "\n") return -1;
      if (char === "(") depth += 1;
      if (char === ")") {
        if (!depth) return i;
        depth -= 1;
      }
    }
    return -1;
  }

  function linkDestination(source, start) {
    if (source.slice(start).match(/^[ \t]*</)) {
      const angle = /^[ \t]*<([^<>\r\n]+)>[ \t]*\)/.exec(source.slice(start));
      return angle ? { target: angle[1], end: start + angle[0].length } : null;
    }
    const close = closingParenthesis(source, start);
    return close < 0 ? null : { target: source.slice(start, close), end: close + 1 };
  }

  function markdownImages(text) {
    const images = [];
    let offset = 0;
    let fence = "";
    for (const line of String(text || "").split("\n")) {
      const opening = fence ? null : openFence(line);
      if (opening) fence = opening[1];
      else if (fence && closesFence(line, fence)) fence = "";
      else if (!fence) {
        const matcher = new RegExp(IMAGE_REFERENCE);
        let item;
        while ((item = matcher.exec(line)) && images.length < 20) {
          if (item.groups.alt === undefined) continue;
          const destination = linkDestination(line, matcher.lastIndex);
          if (!destination) continue;
          images.push({ from: offset + item.index, to: offset + destination.end,
            target: destination.target.trim(), alt: item.groups.alt });
          matcher.lastIndex = destination.end;
        }
      }
      offset += line.length + 1;
    }
    return images;
  }

  function barePathTarget(source, offset, token) {
    const close = closingParenthesis(token, 0);
    const target = (close < 0 ? token : token.slice(0, close)).replace(/[.,;!]+$/, "");
    const path = target.replace(/#L\d+(?:-L?\d+)?$/i, "");
    const body = path.replace(/^(?:[a-z]:)?[\\/]/i, "");
    // In prose, do not guess where a space-containing path or an extensionless
    // folder ends. Those can use a Markdown link or angle brackets.
    if (!/^[\p{L}\p{N}\p{M}._+@%#~()=\\/-]+$/u.test(body)) return "";
    const looksLikeFile = /[^\\/]\.[\p{L}\p{N}]+$/u.test(body);
    const endsWithSeparator = /[\\/]$/.test(body);
    if (looksLikeFile || endsWithSeparator) return target;
    if (!/[\\/]/.test(body)) return "";
    const end = offset + token.length;
    const lineStart = offset ? source.lastIndexOf("\n", offset - 1) + 1 : 0;
    const lineEnd = source.indexOf("\n", end);
    const wholeLine = !source.slice(lineStart, offset).trim() && !source.slice(end, lineEnd < 0 ? source.length : lineEnd).trim();
    return wholeLine ? target : "";
  }

  function bareWebTarget(token) {
    const closers = [];
    let end = token.length;
    for (let i = 0; i < token.length; i += 1) {
      const char = token[i];
      if (char === "(") closers.push(")");
      else if (char === "[") closers.push("]");
      else if ((char === ")" || char === "]") && closers.pop() !== char) {
        end = i;
        break;
      }
    }
    return token.slice(0, end).replace(/[.,;!?。！，？]+$/, "");
  }

  // A malformed line may contain thousands of opening parentheses. Index
  // matching pairs once per scan instead of rescanning each named candidate.
  function destinationReader(source) {
    let ends = null;
    return start => {
      let targetStart = start;
      while (source[targetStart] === " " || source[targetStart] === "\t") targetStart += 1;
      if (source[targetStart] === "<") return linkDestination(source, start);
      if (!ends) {
        ends = new Map();
        const openings = [];
        for (let i = 0; i < source.length; i += 1) {
          if (source[i] === "\r" || source[i] === "\n") openings.length = 0;
          else if (source[i] === "(") openings.push(i + 1);
          else if (source[i] === ")" && openings.length) {
            const from = openings.pop();
            if (i - from < 32770) ends.set(from, i);
          }
        }
      }
      const close = ends.get(start);
      return close === undefined ? null : { target: source.slice(start, close), end: close + 1 };
    };
  }

  // Outer emphasis delimiters must not match characters inside a complete
  // named link or code span (for example underscores in a URL query). Only
  // the matcher sees these placeholders; all displayed text and destinations
  // are sliced from the unmodified source.
  function protectInlineDelimiters(source, readDestination) {
    if (!/[*_~]/.test(source)) return source;
    const matcher = new RegExp(INLINE_PROTECTION);
    const parts = [];
    let previousEnd = 0;
    let match;
    while ((match = matcher.exec(source))) {
      if (match.groups.protectedLabel !== undefined) {
        const destination = readDestination(matcher.lastIndex);
        if (!destination) continue;
        matcher.lastIndex = destination.end;
      }
      let end = matcher.lastIndex;
      if (match.groups.protectedBare !== undefined) {
        const target = bareWebTarget(match.groups.protectedBare);
        matcher.lastIndex = match.index + target.length;
        // Preserve trailing emphasis delimiters; only URL interior markers
        // need protection. The main scanner restores the exact source URL.
        end = match.index + target.replace(/[*_~]+$/, "").length;
      }
      const span = source.slice(match.index, end);
      if (!/[*_~]/.test(span)) continue;
      parts.push(source.slice(previousEnd, match.index), span.replace(/[*_~]/g, "\uE000"));
      previousEnd = end;
    }
    return previousEnd ? parts.join("") + source.slice(previousEnd) : source;
  }

  // Preserve escaped Markdown labels and delimiters as literal text.
  function escapedAt(source, index) {
    let backslashes = 0;
    while (index > 0 && source[--index] === "\\") backslashes += 1;
    return backslashes % 2 === 1;
  }

  function withInlineChildren(token, depth, allowLinks, visitLink) {
    if (depth >= MAX_INLINE_DEPTH) return token;
    const children = scanInline(token.text, visitLink, depth + 1, allowLinks);
    // Keep simple tokens and the plain-text renderer's original text contract.
    return children.some(child => child.type !== "text") ? { ...token, children } : token;
  }

  function scanInline(text, visitLink, depth = 0, allowLinks = true) {
    const source = String(text || "");
    const tokens = [];
    let lastIndex = 0;
    const matcher = new RegExp(INLINE_PATTERN);
    const readDestination = destinationReader(source);
    const protectedSource = protectInlineDelimiters(source, readDestination);
    let match;
    while ((match = matcher.exec(protectedSource))) {
      if (match.index > lastIndex) {
        tokens.push({ type: "text", text: source.slice(lastIndex, match.index) });
      }
      const {
        ticks, code, webLabel, webAngle, webBare, localLabel, otherLabel, angleTarget, bareFile, barePath,
        bold, strike, italicAsterisk, italicUnderscore, mention,
      } = match.groups;
      if (code) tokens.push({ type: "code", text: source.slice(match.index + ticks.length, matcher.lastIndex - ticks.length) });
      else if (webLabel || webAngle || webBare) {
        let target = webAngle && source.slice(match.index + 1, matcher.lastIndex - 1);
        const label = webLabel && source.slice(match.index + 1, matcher.lastIndex - 2);
        if (webLabel) {
          const destination = readDestination(matcher.lastIndex);
          if (destination) {
            target = destination.target.trim();
            matcher.lastIndex = destination.end;
          } else if (depth > 0 && !visitLink) {
            // The parent shorthand delimiter may have cut off a destination.
            // Never promote a partial named destination to a bare clickable URL.
            matcher.lastIndex = source.length;
          }
        } else if (webBare) {
          target = bareWebTarget(source.slice(match.index, match.index + webBare.length));
          matcher.lastIndex = match.index + target.length;
        }
        const href = normalizeWebUrl(target);
        if (href) {
          visitLink?.(match.index, matcher.lastIndex);
          if (!allowLinks || (webLabel && escapedAt(source, match.index))) {
            tokens.push({ type: "text", text: source.slice(match.index, matcher.lastIndex) });
          } else {
            const token = { type: "link", href, text: label || target.replace(/^(www)\\\./i, "$1.") };
            tokens.push(webLabel ? withInlineChildren(token, depth, false) : token);
          }
        } else {
          tokens.push({ type: "text", text: source.slice(match.index, matcher.lastIndex) });
        }
      } else if (otherLabel) {
        // Unsupported named destinations remain literal as a whole; do not
        // accidentally auto-link a URL embedded in that rejected destination.
        const destination = readDestination(matcher.lastIndex);
        if (destination) {
          matcher.lastIndex = destination.end;
          visitLink?.(match.index, matcher.lastIndex);
        } else if (depth > 0 && !visitLink) {
          matcher.lastIndex = source.length;
        }
        tokens.push({ type: "text", text: source.slice(match.index, matcher.lastIndex) });
      } else if (localLabel || angleTarget || bareFile || barePath) {
        // Keep simple closing HTML tags as literal markup.
        const angle = angleTarget && source.slice(match.index + 1, matcher.lastIndex - 1);
        let target = angle && !/^\/[a-z][\w:-]*$/i.test(angle) ? angle : "";
        const label = localLabel && source.slice(match.index + 1, matcher.lastIndex - 2);
        if (localLabel) {
          const destination = readDestination(matcher.lastIndex);
          if (destination) {
            target = destination.target;
            matcher.lastIndex = destination.end;
          } else if (depth > 0 && !visitLink) {
            matcher.lastIndex = source.length;
          }
        } else if (bareFile) {
          const raw = source.slice(match.index, match.index + bareFile.length);
          const close = closingParenthesis(raw, 0);
          target = (close < 0 ? raw : raw.slice(0, close)).replace(/[.,;!]+$/, "");
          matcher.lastIndex = match.index + target.length;
        }
        if (barePath) {
          target = barePathTarget(source, match.index, source.slice(match.index, match.index + barePath.length));
          matcher.lastIndex = match.index + (target ? target.length : 1);
        }
        const path = target && parseLocalLinkTarget(target);
        if (path) {
          visitLink?.(match.index, matcher.lastIndex);
          if (!allowLinks || (localLabel && escapedAt(source, match.index))) {
            tokens.push({ type: "text", text: source.slice(match.index, matcher.lastIndex) });
          } else {
            const token = { type: "local-link", path, text: label || target };
            tokens.push(localLabel ? withInlineChildren(token, depth, false) : token);
          }
        } else {
          tokens.push({ type: "text", text: source.slice(match.index, matcher.lastIndex) });
        }
      } else if (bold || strike || italicAsterisk || italicUnderscore) {
        const type = bold ? "bold" : strike ? "strike" : "italic";
        const delimiterLength = type === "italic" ? 1 : 2;
        const start = match.index + delimiterLength;
        const content = source.slice(start, matcher.lastIndex - delimiterLength);
        const nestedVisitor = visitLink && ((from, to) => visitLink(start + from, start + to));
        const token = withInlineChildren({ type, text: content }, depth, allowLinks, nestedVisitor);
        if (escapedAt(source, match.index) || escapedAt(source, matcher.lastIndex - delimiterLength)) {
          tokens.push({ type: "text", text: source.slice(match.index, matcher.lastIndex) });
        } else {
          tokens.push(token);
        }
      } else if (mention) tokens.push({ type: "mention", text: mention });
      lastIndex = matcher.lastIndex;
    }
    if (lastIndex < source.length) {
      tokens.push({ type: "text", text: source.slice(lastIndex) });
    }
    return tokens;
  }

  function tokenizeInline(text) {
    return scanInline(text);
  }

  function tokenizePlain(text) {
    let fence = "";
    return String(text || "").split(/(\r?\n)/).flatMap((line, index) => {
      if (index % 2) return { type: "text", text: line };
      const opening = fence ? null : openFence(line);
      if (opening || fence) {
        if (opening) fence = opening[1];
        else if (closesFence(line, fence)) fence = "";
        return { type: "text", text: line };
      }
      return tokenizeInline(line).map((token) => {
        if (token.type === "link" || token.type === "local-link") {
          const { children, ...plain } = token;
          return plain;
        }
        return token.type === "mention" ? token : { type: "text", text: token.text };
      });
    });
  }

  function maskLinks(source) {
    let start = 0;
    const parts = [];
    scanInline(source, (from, to) => {
      parts.push(source.slice(start, from), " ".repeat(to - from));
      start = to;
    });
    return start ? parts.join("") + source.slice(start) : source;
  }

  function maskInlineCode(source) {
    return source.replace(INLINE_CODE, (match) => " ".repeat(match.length));
  }

  // Splits a GFM table row on unescaped pipes outside inline code.
  function splitTableRow(line) {
    let body = line.trim();
    if (body.startsWith("|")) body = body.slice(1);
    if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);
    const cells = [];
    let cell = "";
    let inCode = false;
    for (let i = 0; i < body.length; i += 1) {
      const char = body[i];
      if (char === "\\" && body[i + 1] === "|") { cell += "|"; i += 1; continue; }
      if (char === "`") inCode = !inCode;
      if (char === "|" && !inCode) { cells.push(cell.trim()); cell = ""; continue; }
      cell += char;
    }
    cells.push(cell.trim());
    return cells;
  }

  function tableAlignments(divider) {
    return splitTableRow(divider).map((cell) => {
      const left = cell.startsWith(":");
      const right = cell.endsWith(":");
      return left && right ? "center" : right ? "right" : left ? "left" : "";
    });
  }

  function tokenizeBlocks(text, { maxInlineLength = Infinity } = {}) {
    // Live previews may repeatedly tokenize unfinished text. Bound single-line
    // inline scans there; completed messages keep the normal full parser.
    const parseInline = line => line.length > maxInlineLength
      ? [{ type: "text", text: line }]
      : tokenizeInline(line);
    const lines = String(text || "").split(/\r?\n/);
    const blocks = [];
    let paragraph = [];
    let index = 0;

    const flushParagraph = () => {
      if (paragraph.length === 0) return;
      blocks.push({ type: "paragraph", lines: paragraph.map(parseInline) });
      paragraph = [];
    };

    while (index < lines.length) {
      const line = lines[index];
      // Oversized unfinished lines are literal in the live preview, including
      // their block markers, to avoid repeatedly scanning adversarial syntax.
      if (line.length > maxInlineLength) {
        paragraph.push(line);
        index += 1;
        continue;
      }
      const fenceMatch = openFence(line);
      if (fenceMatch) {
        flushParagraph();
        const [, marker, lang] = fenceMatch;
        const codeLines = [];
        index += 1;
        while (index < lines.length && (lines[index].length > maxInlineLength || !closesFence(lines[index], marker))) {
          codeLines.push(lines[index]);
          index += 1;
        }
        index += 1; // 닫는 펜스(또는 EOF) 건너뛰기
        blocks.push({ type: "fence", lang, code: codeLines.join("\n") });
        continue;
      }

      if (line.includes("|") && index + 1 < lines.length && lines[index + 1].length <= maxInlineLength && TABLE_DIVIDER.test(lines[index + 1])) {
        const header = splitTableRow(line);
        const align = tableAlignments(lines[index + 1]);
        if (header.length === align.length && header.length <= MAX_TABLE_COLUMNS) {
          flushParagraph();
          const rows = [];
          index += 2;
          while (index < lines.length && lines[index].length <= maxInlineLength && lines[index].includes("|") && lines[index].trim()) {
            const cells = splitTableRow(lines[index]).slice(0, header.length);
            while (cells.length < header.length) cells.push("");
            rows.push(cells.map(parseInline));
            index += 1;
          }
          blocks.push({ type: "table", align, header: header.map(parseInline), rows });
          continue;
        }
      }

      const listMatch = line.match(LIST_ITEM);
      if (listMatch) {
        flushParagraph();
        const ordered = /^\d/.test(listMatch[2]);
        const items = [];
        while (index < lines.length) {
          if (lines[index].length > maxInlineLength) break;
          const itemMatch = lines[index].match(LIST_ITEM);
          if (!itemMatch || /^\d/.test(itemMatch[2]) !== ordered) break;
          items.push(parseInline(itemMatch[3]));
          index += 1;
        }
        blocks.push({ type: "list", ordered, items });
        continue;
      }

      const headingMatch = line.match(HEADING);
      if (headingMatch) {
        flushParagraph();
        blocks.push({
          type: "heading",
          level: headingMatch[1].length,
          tokens: parseInline(headingMatch[2]),
        });
        index += 1;
        continue;
      }

      const quoteMatch = line.match(QUOTE_LINE);
      if (quoteMatch) {
        flushParagraph();
        const quoteLines = [];
        while (index < lines.length) {
          if (lines[index].length > maxInlineLength) break;
          const currentQuote = lines[index].match(QUOTE_LINE);
          if (!currentQuote) break;
          quoteLines.push(parseInline(currentQuote[1]));
          index += 1;
        }
        blocks.push({ type: "quote", lines: quoteLines });
        continue;
      }

      if (!line.trim()) {
        flushParagraph();
        index += 1;
        continue;
      }

      paragraph.push(line);
      index += 1;
    }
    flushParagraph();
    return blocks;
  }

  const api = { tokenizeBlocks, tokenizeInline, tokenizePlain, maskInlineCode, maskLinks, openFence, closesFence, markdownImages };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    global.chatMarkdown = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
