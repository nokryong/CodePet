(function attachLocalPath(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.chatLocalPath = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const DRIVE = /^[a-z]:[\\/]/i;
  const NETWORK = /^[\\/]{2}/;
  const INVALID_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
  const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i;

  function normalizeLocalPath(value) {
    if (typeof value !== "string" || value.length > 32767 || INVALID_CONTROL.test(value) || NETWORK.test(value)) return null;
    const windows = DRIVE.test(value);
    if (!windows && !value.startsWith("/")) return null;

    const separator = windows ? "\\" : "/";
    const root = windows ? value[0].toUpperCase() + ":\\" : "/";
    const segments = value.slice(windows ? 3 : 1).split(windows ? /[\\/]+/ : "/");
    const parts = [];
    for (const segment of segments) {
      if (!segment || segment === ".") continue;
      if (segment === "..") {
        parts.pop();
        continue;
      }
      if (windows && (/[<>:"|?*]|[. ]$/.test(segment)
        || WINDOWS_DEVICE.test(segment.split(".")[0].trimEnd()))) return null;
      parts.push(segment);
    }
    return root + parts.join(separator);
  }

  function parseLocalLinkTarget(value) {
    const target = value.trim();
    if (/^file:/i.test(target)) {
      // Accept only an empty authority. Decoding must not turn it into a UNC path.
      if (!/^file:\/\/\/(?![\\/])/i.test(target)) return null;
      try {
        const decoded = decodeURIComponent(target.slice(7).split(/[?#]/, 1)[0]);
        return normalizeLocalPath(/^\/[a-z]:[\\/]/i.test(decoded) ? decoded.slice(1) : decoded);
      } catch {
        return null;
      }
    }

    const withoutAnchor = target.replace(/#L\d+(?:-L?\d+)?$/i, "");
    // Named paths may also be copied from a URL. Keep literal percent signs that
    // do not form an encoded character and decode each valid sequence only once.
    const decoded = withoutAnchor.replace(/(?:%[\da-f]{2})+/gi, (encoded) => {
      try { return decodeURIComponent(encoded); }
      catch { return encoded; }
    });
    return normalizeLocalPath(decoded);
  }

  return { normalizeLocalPath, parseLocalLinkTarget };
});
