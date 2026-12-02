const fs = require("node:fs");
const readline = require("node:readline");

// Read on demand with a bounded result list. Old answers have no reliable caller.
async function readInvocations(store, { sessionId, accountId, kind, before, limit = 100, activeIds = new Set() } = {}) {
  const accounts = new Map();
  const rows = [];
  let legacyAnswers = 0;
  let total = 0;
  let matches = 0;
  for (const session of store.listSessions()) {
    if (sessionId && session.id !== sessionId) continue;
    const calls = new Map();
    const stream = fs.createReadStream(store.transcriptPath(session.id), { encoding: "utf8" });
    const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.kind === "invocation" && event.action === "start" && event.invocation?.id) {
          const call = event.invocation;
          calls.set(call.id, { ...call, sessionId: session.id, title: session.title, status: activeIds.has(call.id) ? "running" : "interrupted" });
        } else if (event.kind === "invocation" && event.action === "end") {
          const call = calls.get(event.id);
          if (call) call.status = event.status;
        } else if (event.kind === "message" && event.message?.authorType === "agent") {
          const message = event.message;
          const call = calls.get(message.invocation?.id);
          if (call) call.responseMessageId = message.id;
          else if (!message.invocation) legacyAnswers += 1;
        }
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    } finally {
      lines.close();
      stream.destroy();
    }
    for (const call of calls.values()) {
      let account = accounts.get(call.accountId);
      if (!account) {
        account = { id: call.accountId, name: call.name, label: call.accountLabel, providerId: call.providerId,
          counts: { user: 0, peer: 0, delegation: 0, discussion: 0, unknown: 0 }, total: 0 };
        accounts.set(call.accountId, account);
      }
      const sourceKind = Object.hasOwn(account.counts, call.source?.kind) ? call.source.kind : "unknown";
      account.counts[sourceKind] += 1;
      account.total += 1;
      if (accountId && call.accountId !== accountId || kind && sourceKind !== kind) continue;
      total += 1;
      if (before && (call.ts > before.ts || call.ts === before.ts && call.id.localeCompare(before.id) >= 0)) continue;
      matches += 1;
      rows.push(call);
      rows.sort((a, b) => b.ts - a.ts || b.id.localeCompare(a.id));
      if (rows.length > limit) rows.length = limit;
    }
  }
  const last = rows.at(-1);
  return { accounts: [...accounts.values()], rows, total, legacyAnswers, hasMore: matches > rows.length,
    before: last ? { ts: last.ts, id: last.id } : null };
}

module.exports = { readInvocations };
