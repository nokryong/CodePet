const { t: uiText } = require("../ui-i18n");
const { randomUUID } = require("node:crypto");

function localBaseUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error(uiText("로컬 모델 서버의 기본 URL을 입력해 주세요.")); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash
    || !(["localhost", "[::1]"].includes(url.hostname) || /^127\.\d+\.\d+\.\d+$/.test(url.hostname))) {
    throw new Error(uiText("이 컴퓨터에서 실행 중인 서버의 localhost 또는 루프백 주소를 입력해 주세요."));
  }
  if (url.pathname === "/") url.pathname = "/v1";
  return url.href.replace(/\/+$/, "");
}

function normalizedModelId(value) {
  const id = typeof value === "string" ? value.trim() : "";
  return id.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(id) ? id : "";
}

function changeLocalModels(profiles, input) {
  const entries = Array.isArray(profiles) ? profiles : [];
  if (input?.action === "remove") return entries.filter((profile) => profile.key !== input.key);
  if (input?.action === "addMany") {
    if (!Array.isArray(input.models) || !input.models.length) {
      throw new Error(uiText("추가할 모델을 선택해 주세요."));
    }
    const baseUrl = localBaseUrl(input.baseUrl);
    const registered = new Set(entries.filter(entry => entry.baseUrl === baseUrl).map(entry => entry.model));
    const models = new Set(input.models.map(normalizedModelId));
    if (models.has("")) throw new Error(uiText("추가할 모델 ID를 확인해 주세요."));
    const additions = [...models].filter(model => !registered.has(model));
    return [...entries, ...additions.map(model => ({ key: randomUUID(), baseUrl, model, label: model.slice(0, 40) }))];
  }
  if (!["add", "update"].includes(input?.action)) throw new Error(uiText("지원하지 않는 로컬 모델 작업입니다."));
  const existing = input.action === "update" ? entries.find(profile => profile.key === input.key) : null;
  if (input.action === "update" && !existing) throw new Error(uiText("수정할 로컬 모델을 찾지 못했습니다."));
  const fields = localProfileFields({ ...existing, ...input });
  if (entries.some(entry => entry.key !== existing?.key && entry.baseUrl === fields.baseUrl && entry.model === fields.model)) {
    throw new Error(uiText("같은 서버의 모델이 이미 등록됐어요."));
  }
  if (existing) return entries.map(profile => profile.key === existing.key ? { ...profile, ...fields } : profile);
  return [...entries, { key: randomUUID(), ...fields }];
}

function localProfileFields(input) {
  const model = normalizedModelId(input.model);
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!model || label.length > 40 || /[\p{Cc}\p{Cf}]/u.test(label)) {
    throw new Error(uiText("모델 ID와 40자 이내의 표시 이름을 확인해 주세요."));
  }
  return { baseUrl: localBaseUrl(input.baseUrl), model, label: label || model.slice(0, 40) };
}

async function listLocalModels(baseUrl, fetchImpl = fetch) {
  const endpoint = localBaseUrl(baseUrl) + "/models";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetchImpl(endpoint, {
      method: "GET", redirect: "error", signal: controller.signal, headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(uiText`서버가 HTTP ${response.status}을 반환했습니다. 서버 주소와 모델 목록 API를 확인해 주세요.`);
    }
    if (!response.body) throw new Error(uiText("서버가 빈 응답을 보냈습니다."));
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 1024 * 1024) {
        controller.abort();
        throw new Error(uiText("모델 목록 응답이 너무 큽니다."));
      }
      chunks.push(chunk);
    }
    let result;
    try { result = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { throw new Error(uiText("서버의 모델 목록 응답이 올바른 JSON이 아닙니다.")); }
    if (!Array.isArray(result?.data)) throw new Error(uiText("서버의 모델 목록 응답에 data 배열이 없습니다."));
    return [...new Set(result.data.map(entry => normalizedModelId(entry?.id)).filter(Boolean))];
  } catch (error) {
    if (controller.signal.aborted && error.name === "AbortError") throw new Error(uiText("로컬 모델 서버 연결 시간이 초과됐어요. 서버가 실행 중인지 확인해 주세요."));
    if (error.cause?.code === "ECONNREFUSED") throw new Error(uiText("서버에 연결할 수 없습니다. 로컬 서버가 실행 중인지 주소와 포트를 확인해 주세요."));
    throw new Error(uiText("모델 목록을 불러오지 못했습니다 · ") + (error.cause?.message || error.message));
  } finally {
    clearTimeout(timeout);
  }
}

function localModelRecord(profile) {
  return {
    name: profile?.label || uiText("삭제된 로컬 모델"), color: "#6372ae", status: profile ? "cli" : "absent",
    catalogStatus: profile ? "ready" : "unavailable", reason: profile ? "" : uiText("설정에서 삭제된 로컬 모델입니다."),
    models: profile ? [profile.model] : [], modelOptions: profile ? [{ id: profile.model, label: profile.model, efforts: [], isDefault: true }] : [],
    permissions: Object.fromEntries(["chat", "workspace-read", "workspace-write"].map(mode => [mode, { supported: true, enforcement: "chat-only" }])),
    efforts: [], supportsImages: "unsupported",
  };
}

function runLocalModel(profile, messages, deliveries, fetchImpl = fetch) {
  const controller = new AbortController();
  const promise = (async () => {
    try {
      const response = await fetchImpl(localBaseUrl(profile.baseUrl) + "/chat/completions", {
        method: "POST", redirect: "error", signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: profile.model, stream: false, messages }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return { ok: false, status: "failed", httpStatus: response.status, error: uiText("로컬 모델 서버가 HTTP ") + response.status + uiText("을 반환했습니다. 서버의 모델 ID와 상태를 확인해 주세요.") };
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) throw new Error(uiText("로컬 모델 응답이 너무 큽니다."));
        chunks.push(chunk);
      }
      const text = JSON.parse(Buffer.concat(chunks).toString("utf8")).choices?.[0]?.message?.content;
      if (typeof text !== "string" || !text.trim()) throw new Error(uiText("로컬 모델에서 텍스트 답변을 받지 못했습니다."));
      return { ok: true, status: "completed", text, deliveries };
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, status: "cancelled", cancelled: true };
      return { ok: false, status: "failed", error: uiText("로컬 모델 호출 실패 · ") + (error.cause?.message || error.message) };
    }
  })();
  return { promise, cancel: () => controller.abort() };
}

module.exports = { changeLocalModels, listLocalModels, localBaseUrl, localModelRecord, runLocalModel };
