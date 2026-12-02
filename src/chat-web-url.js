(function attachChatWebUrl(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.chatWebUrl = api;
})(globalThis, () => {
  const WWW = /^www(?:\\)?\./i;
  const LOOPBACK = /^(?:localhost|127\.0\.0\.1|\[::1\]):\d+(?=[/?#]|$)/i;
  const HTTP = /^https?:\/\/[^/]/i;
  const WWW_HOST = /^www(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?){2,}\.?$/i;

  function normalizeWebUrl(value) {
    if (typeof value !== "string" || /[\s\p{Cc}]/u.test(value)) return null;
    const www = WWW.test(value);
    let address = value;
    if (www) address = `https://${value.replace(/^www\\\./i, "www.")}`;
    else if (LOOPBACK.test(value)) address = `http://${value}`;
    else if (!HTTP.test(value)) return null;
    if (address.includes("\\")) return null;

    const url = URL.parse(address);
    if (!url?.hostname || url.username || url.password || (www && !WWW_HOST.test(url.hostname))) return null;
    return url.href;
  }

  return { normalizeWebUrl };
});
