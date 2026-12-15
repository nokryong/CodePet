// Element picker for the workspace browser. The function below is serialized and
// run in an isolated world, so page scripts cannot replace its helpers.
const PICKER_WORLD = 1197;
const MAX_IMAGE_EDGE = 1600;

/* global document, window, CSS, requestAnimationFrame */
function runPicker() {
  const previous = window.__codepetPicker;
  if (previous) previous.cancel();
  const unique = (selector) => {
    try { return document.querySelectorAll(selector).length === 1; } catch { return false; }
  };
  const stableName = (value) => /^[A-Za-z_][\w-]{0,63}$/.test(value) && !/\d{4,}|[a-f0-9]{8,}/i.test(value);
  const stableAttribute = (node) => {
    for (const name of ["data-testid", "data-test", "data-cy", "data-qa", "name", "aria-label"]) {
      const value = node.getAttribute(name);
      if (value && value.length <= 80) return `${node.localName}[${name}="${CSS.escape(value)}"]`;
    }
    return "";
  };
  // Prefer short selectors that survive layout changes; fall back to a structural path.
  function selectorFor(element) {
    if (element.id && stableName(element.id) && unique(`#${CSS.escape(element.id)}`)) return `#${CSS.escape(element.id)}`;
    const parts = [];
    for (let node = element; node && node.nodeType === 1 && node !== document.documentElement; node = node.parentElement) {
      const attribute = stableAttribute(node);
      if (attribute) {
        const candidate = [attribute, ...parts].join(" > ");
        if (unique(candidate)) return candidate;
      }
      let part = node.localName;
      const classes = [...node.classList].filter(stableName).slice(0, 2);
      if (classes.length) part += classes.map((name) => `.${CSS.escape(name)}`).join("");
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((child) => child.localName === node.localName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      const candidate = parts.join(" > ");
      if (unique(candidate)) return candidate;
      if (node.id && stableName(node.id)) {
        const anchored = [`#${CSS.escape(node.id)}`, ...parts.slice(1)].join(" > ");
        if (unique(anchored)) return anchored;
      }
    }
    return parts.join(" > ");
  }

  return new Promise((resolve) => {
    const box = document.createElement("div");
    const label = document.createElement("div");
    for (const [node, style] of [
      [box, "position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #2f6fed;background:rgba(47,111,237,.12);border-radius:2px;display:none"],
      [label, "position:fixed;z-index:2147483647;pointer-events:none;max-width:70vw;padding:2px 6px;border-radius:3px;background:#2f6fed;color:#fff;font:12px/1.4 ui-monospace,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:none"],
    ]) {
      node.style.cssText = style;
      node.setAttribute("data-codepet-picker", "");
      document.documentElement.append(node);
    }
    let target = null;
    const ownNode = (node) => node === box || node === label;
    const move = (event) => {
      const node = document.elementFromPoint(event.clientX, event.clientY);
      if (!node || ownNode(node) || node === target) return;
      target = node;
      const rect = node.getBoundingClientRect();
      Object.assign(box.style, { display: "block", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      label.textContent = `${node.localName}${node.id ? `#${node.id}` : ""} ${Math.round(rect.width)}×${Math.round(rect.height)}`;
      Object.assign(label.style, { display: "block", left: `${Math.max(0, rect.left)}px`, top: `${rect.top >= 22 ? rect.top - 22 : rect.bottom + 2}px` });
    };
    const block = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const finish = (value) => {
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("keydown", key, true);
      for (const type of ["click", "mousedown", "mouseup", "pointerdown", "pointerup", "auxclick", "dblclick", "contextmenu"]) {
        window.removeEventListener(type, type === "click" ? pick : block, true);
      }
      box.remove();
      label.remove();
      window.__codepetPicker = null;
      // Wait until the overlay is gone from the next painted frame before capturing.
      // Hidden or throttled pages may not paint, so a short timer settles it anyway.
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      requestAnimationFrame(() => requestAnimationFrame(settle));
      setTimeout(settle, 120);
    };
    const pick = (event) => {
      block(event);
      const node = document.elementFromPoint(event.clientX, event.clientY) || target;
      if (!node || ownNode(node)) return;
      const rect = node.getBoundingClientRect();
      const text = (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
      finish({
        selector: selectorFor(node),
        tag: node.localName,
        text: text.slice(0, 200),
        html: node.outerHTML.slice(0, 600),
        rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        url: window.location.href,
        title: document.title.slice(0, 200),
      });
    };
    const key = (event) => {
      if (event.key !== "Escape") return;
      block(event);
      finish(null);
    };
    window.addEventListener("mousemove", move, true);
    window.addEventListener("keydown", key, true);
    for (const type of ["click", "mousedown", "mouseup", "pointerdown", "pointerup", "auxclick", "dblclick", "contextmenu"]) {
      window.addEventListener(type, type === "click" ? pick : block, true);
    }
    window.__codepetPicker = { cancel: () => finish(null) };
  });
}

const PICKER_SOURCE = `(${runPicker.toString()})()`;
const CANCEL_SOURCE = "window.__codepetPicker?.cancel(); true";

// Clamp the element to the visible viewport and add a little context around it.
function captureRect(pick, padding = 8) {
  const { rect, viewport } = pick || {};
  if (!rect || !viewport) return null;
  const left = Math.max(0, Math.floor(rect.x - padding));
  const top = Math.max(0, Math.floor(rect.y - padding));
  const right = Math.min(viewport.width, Math.ceil(rect.x + rect.width + padding));
  const bottom = Math.min(viewport.height, Math.ceil(rect.y + rect.height + padding));
  if (right - left < 2 || bottom - top < 2) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function cleanPick(value) {
  if (!value || typeof value !== "object" || typeof value.selector !== "string") return null;
  const text = (input, limit) => String(input ?? "").slice(0, limit);
  const numbers = (input, keys) => Object.fromEntries(keys.map((key) => [key, Number.isFinite(input?.[key]) ? input[key] : 0]));
  return {
    selector: text(value.selector, 2000),
    tag: text(value.tag, 40),
    text: text(value.text, 200),
    html: text(value.html, 600),
    rect: numbers(value.rect, ["x", "y", "width", "height"]),
    viewport: numbers(value.viewport, ["width", "height"]),
    url: text(value.url, 4096),
    title: text(value.title, 200),
  };
}

async function pickElement(contents) {
  const pick = cleanPick(await contents.executeJavaScriptInIsolatedWorld(PICKER_WORLD, [{ code: PICKER_SOURCE }], true));
  if (!pick || contents.isDestroyed()) return null;
  const rect = captureRect(pick);
  let image = null;
  if (rect) {
    const zoom = contents.getZoomFactor();
    let shot;
    try {
      shot = await contents.capturePage(zoom === 1 ? rect : Object.fromEntries(Object.entries(rect).map(([key, value]) => [key, Math.round(value * zoom)])));
    } catch {
      // A hidden or minimized view has no surface to copy. The selector is still useful.
      return { pick, image: null };
    }
    const size = shot.getSize();
    const longest = Math.max(size.width, size.height);
    if (longest > MAX_IMAGE_EDGE) {
      const scale = MAX_IMAGE_EDGE / longest;
      shot = shot.resize({ width: Math.round(size.width * scale), height: Math.round(size.height * scale), quality: "good" });
    }
    if (!shot.isEmpty()) {
      const { width, height } = shot.getSize();
      image = { name: `element-${Date.now()}.png`, type: "image/png", data: shot.toPNG(), width, height };
    }
  }
  return { pick, image };
}

function cancelPick(contents) {
  if (contents.isDestroyed()) return Promise.resolve();
  return contents.executeJavaScriptInIsolatedWorld(PICKER_WORLD, [{ code: CANCEL_SOURCE }], true).catch(() => {});
}

module.exports = { pickElement, cancelPick, captureRect, cleanPick, PICKER_SOURCE };
