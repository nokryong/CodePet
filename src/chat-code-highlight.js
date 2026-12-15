// 안전한 코드 문법 강조 DOM 렌더러.
// HTML 문자열을 만들지 않고 토큰 배열을 DOM API(textContent, createElement)로만 조립합니다.
(function attachChatCodeHighlight(global) {
  const STYLE_ITALIC = 1;
  const STYLE_BOLD = 2;
  const STYLE_UNDERLINE = 4;

  function appendTokensToTarget(doc, target, tokens) {
    let hasText = false;
    for (const token of tokens) {
      if (!Array.isArray(token) || typeof token[0] !== "string" || !token[0]) continue;
      hasText = true;
      const [content, light, dark, mask = 0] = token;
      if (!light && !dark && !mask) {
        target.append(doc.createTextNode(content));
        continue;
      }
      const span = doc.createElement("span");
      span.className = "shiki-token";
      if (mask & STYLE_ITALIC) span.classList.add("is-italic");
      if (mask & STYLE_BOLD) span.classList.add("is-bold");
      if (mask & STYLE_UNDERLINE) span.classList.add("is-underline");
      if (light) span.style.setProperty("--shiki-light", light);
      if (dark) span.style.setProperty("--shiki-dark", dark);
      span.textContent = content;
      target.append(span);
    }
    return hasText;
  }

  function renderSingleTokenLine(doc, container, tokens) {
    if (!doc || !container || !Array.isArray(tokens)) return false;
    const fragment = doc.createDocumentFragment();
    appendTokensToTarget(doc, fragment, tokens);
    container.replaceChildren(fragment);
    return true;
  }

  function renderTokenLines(doc, container, lines, { highlightLine = 0, truncatedSuffix = "" } = {}) {
    if (!doc || !container || !Array.isArray(lines)) return { mark: null };
    const fragment = doc.createDocumentFragment();
    let mark = null;

    for (let index = 0; index < lines.length; index += 1) {
      if (index > 0) fragment.append(doc.createTextNode("\n"));
      const tokens = Array.isArray(lines[index]) ? lines[index] : [];
      const isMarked = highlightLine > 0 && index + 1 === highlightLine;
      const target = isMarked ? doc.createElement("mark") : fragment;
      if (isMarked) {
        target.className = "file-preview-line";
        mark = target;
      }

      const hasText = appendTokensToTarget(doc, target, tokens);

      if (isMarked) {
        if (!hasText) target.append(doc.createTextNode(" "));
        fragment.append(target);
      }
    }

    if (truncatedSuffix) {
      fragment.append(doc.createTextNode(truncatedSuffix));
    }

    container.replaceChildren(fragment);
    return { mark };
  }

  async function highlightElement(element, {
    code = "",
    lang = "",
    path = "",
    highlightLine = 0,
    truncatedSuffix = "",
    request = null,
    isCurrent = null,
    onRendered = null,
  } = {}) {
    if (!element || !code || typeof request !== "function") return false;
    if (!lang && !path) return false;
    try {
      const result = await request({ code, lang, path });
      if (!result?.ok || !Array.isArray(result.lines)) return false;
      if (typeof isCurrent === "function" ? !isCurrent() : !element.isConnected) return false;
      const doc = element.ownerDocument || global.document;
      const rendered = renderTokenLines(doc, element, result.lines, { highlightLine, truncatedSuffix });
      if (typeof onRendered === "function") onRendered(rendered);
      return true;
    } catch {
      return false;
    }
  }

  const api = { renderTokenLines, renderSingleTokenLine, highlightElement };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.chatCodeHighlight = api;
})(typeof window !== "undefined" ? window : globalThis);
