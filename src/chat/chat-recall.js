const { reverseMessages } = require("./chat-history");

// 에이전트의 지난 대화 회상입니다. 같은 프로젝트의 방만 찾습니다.
// 프로젝트 없는 방에서는 현재 방의 대화만 찾습니다.
async function recallConversation(store, sessionId, request) {
  const meta = store.readMeta(sessionId);
  if (!meta) return { status: "not_found" };
  const scopedSessions = store.listSessions().filter(entry =>
    meta.projectId ? entry.projectId === meta.projectId : entry.id === sessionId);
  const sessions = new Map(scopedSessions.map(entry => [entry.id, entry]));
  if (request.query) {
    const terms = [request.query, ...request.query.split(" ").filter(term => term.length >= 2)].slice(0, 4);
    const seen = new Set();
    const results = [];
    for (const term of [...new Set(terms)]) {
      for (const hit of await store.searchSessionsAsync(term, scopedSessions)) {
        if (!sessions.has(hit.sessionId) || seen.has(hit.messageId)) continue;
        seen.add(hit.messageId);
        results.push({ sessionId: hit.sessionId, title: hit.title, messageId: hit.messageId, ts: hit.ts, snippet: hit.snippet,
          ...(hit.sessionId === sessionId ? { currentRoom: true } : {}) });
      }
      if (results.length >= 50) break;
    }
    const offset = request.offset || 0;
    return {
      query: request.query, total: results.length, offset,
      nextOffset: offset + 10 < results.length ? offset + 10 : null,
      results: results.slice(offset, offset + 10),
      ...(results.length ? {} : { status: "no_evidence" }),
    };
  }
  if (!sessions.has(request.sessionId)) return { status: "not_found" };
  const newer = [];
  const older = [];
  let target = null;
  let scanned = 0;
  for (const message of reverseMessages(store.transcriptPath(request.sessionId))) {
    if (++scanned > 5000) break;
    if (!target) {
      if (message.id === request.messageId) target = message;
      else { newer.unshift(message); if (newer.length > 2) newer.pop(); }
    } else {
      older.unshift(message);
      if (older.length >= 2) break;
    }
  }
  if (!target) return { status: "not_found" };
  const view = message => ({
    id: message.id, author: message.authorType === "user" ? "user" : message.author,
    ts: message.ts, text: String(message.text || "").slice(0, 2000),
  });
  return { title: sessions.get(request.sessionId).title, messages: [...older, target, ...newer].map(view), focus: target.id };
}

module.exports = { recallConversation };
