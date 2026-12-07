const { t: uiText } = require("../ui-i18n");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { writeJsonAtomic } = require("./chat-store");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scopeKey(scope) {
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

// A tiny cursor per participant, separate from renderer-visible metadata and
// the append-only transcript. Native histories remain owned by each CLI.
class NativeSessionLink {
  constructor(store, sessionId, agentId, scope, { legacyScope, migrate, protectedScopes = [], memoryProjectId = null } = {}) {
    this.store = store;
    this.sessionId = sessionId;
    this.agentId = agentId;
    this.file = path.join(store.sessionDir(sessionId), "native-sessions.json");
    this.scope = scopeKey(scope);
    this.memoryProjectId = memoryProjectId;
    this.token = randomUUID();
    const previous = this.read()[agentId];
    if (previous && (typeof previous !== "object" || typeof previous.scope !== "string" ||
        (previous.cliSessionId !== null && !UUID.test(previous.cliSessionId)))) {
      throw new Error(uiText("CLI 세션 연결 정보가 손상되었습니다."));
    }
    // A temporary catalog fallback is not a user-requested scope change.
    const projectMatches = previous?.memoryProjectId === undefined || previous.memoryProjectId === memoryProjectId;
    if (projectMatches && UUID.test(previous?.cliSessionId) && previous.scope !== this.scope &&
        protectedScopes.some((candidate) => previous.scope === scopeKey(candidate))) {
      throw new Error(uiText("지정한 모델 또는 추론 단계를 지금 사용할 수 없어 기존 CLI 대화 연결을 유지했습니다. 모델 목록을 새로고침하거나 이 채팅방의 모델·추론 설정을 직접 변경해 주세요."));
    }
    const legacyHash = legacyScope && scopeKey(legacyScope);
    const migrating = projectMatches && previous?.scope === legacyHash && UUID.test(previous?.cliSessionId) && typeof migrate === "function";
    if (migrating) migrate(previous.cliSessionId); // Failure leaves the original cursor intact.
    this.cliSessionId = projectMatches && (previous?.scope === this.scope || migrating) && UUID.test(previous.cliSessionId) ? previous.cliSessionId : null;
    this.lastMessageId = this.cliSessionId ? previous.lastMessageId || null : null;
    this.deliveredAhead = new Set(this.cliSessionId && Array.isArray(previous.deliveredAhead)
      ? previous.deliveredAhead.filter(id => typeof id === "string") : []);
    this.write(true);
  }

  read() {
    try {
      const value = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
      throw new Error("Invalid native session index");
    } catch (error) {
      if (error.code !== "ENOENT") throw new Error(uiText("CLI 세션 연결 정보를 읽지 못했습니다."));
    }
    return {};
  }

  write(begin = false) {
    const meta = this.store.readMeta(this.sessionId);
    if (!meta || this.store.readOnly || meta.readOnly) return false;
    const links = this.read();
    // A cancelled/deleted run cannot overwrite a newer run's session cursor.
    if (!begin && links[this.agentId]?.token !== this.token) return false;
    links[this.agentId] = { scope: this.scope, token: this.token,
      cliSessionId: this.cliSessionId, lastMessageId: this.lastMessageId,
      ...(this.memoryProjectId ? { memoryProjectId: this.memoryProjectId } : {}),
      ...(this.deliveredAhead.size ? { deliveredAhead: [...this.deliveredAhead] } : {}) };
    writeJsonAtomic(this.file, links);
    return true;
  }

  observe(id) {
    if (!UUID.test(id)) throw new Error(uiText("CLI 세션 ID가 올바르지 않습니다."));
    if (this.cliSessionId && this.cliSessionId !== id) {
      throw new Error(uiText("CLI가 기존 세션을 이어받지 못했습니다. 세션 기록을 확인해 주세요."));
    }
    this.cliSessionId = id;
    this.write();
  }

  delivered(messageId) {
    if (!this.cliSessionId || !messageId || messageId === this.lastMessageId) return;
    this.lastMessageId = messageId;
    this.write();
  }

  deliveredSeparately(id) {
    if (!id || this.deliveredAhead.has(id) || this.lastMessageId === id) return;
    this.deliveredAhead.add(id);
    this.write();
  }

  // A steered message can leapfrog a queued one. Keep the cursor before the
  // first unread message and remember only the delivered IDs beyond that gap.
  planDelivery(history, withheld) {
    const messages = [];
    const add = [];
    const remove = [];
    let cursor = null;
    let gap = false;
    for (const message of history) {
      const { id } = message;
      const seen = this.deliveredAhead.has(id);
      if (!seen && withheld?.has(id)) { gap = true; continue; }
      if (!seen) messages.push(message);
      if (gap) {
        if (!seen) add.push(id);
      } else {
        cursor = id;
        if (seen) remove.push(id);
      }
    }
    let confirmed = false;
    return { messages, confirm: () => {
      if (confirmed || !this.cliSessionId) return;
      confirmed = true;
      for (const id of add) this.deliveredAhead.add(id);
      for (const id of remove) this.deliveredAhead.delete(id);
      if (cursor && cursor !== this.lastMessageId) this.delivered(cursor);
      else if (add.length || remove.length) this.write();
    } };
  }
}

module.exports = { NativeSessionLink };
