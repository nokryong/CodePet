const { randomUUID } = require("node:crypto");

function localBaseUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("로컬 모델 서버의 기본 URL을 입력해 주세요."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash
    || !(["localhost", "[::1]"].includes(url.hostname) || /^127\.\d+\.\d+\.\d+$/.test(url.hostname))) {
    throw new Error("이 컴퓨터에서 실행 중인 서버의 localhost 또는 루프백 주소를 입력해 주세요.");
  }
  if (url.pathname === "/") url.pathname = "/v1";
  return url.href.replace(/\/+$/, "");
}

function changeLocalModels(profiles, input) {
  const entries = Array.isArray(profiles) ? profiles : [];
  if (input?.action === "remove") return entries.filter((profile) => profile.key !== input.key);
  if (input?.action !== "add") throw new Error("지원하지 않는 로컬 모델 작업입니다.");
  const model = typeof input.model === "string" ? input.model.trim() : "";
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!model || model.length > 256 || label.length > 40 || /[\p{Cc}\p{Cf}]/u.test(model + label)) {
    throw new Error("모델 ID와 40자 이내의 표시 이름을 확인해 주세요.");
  }
  const baseUrl = localBaseUrl(input.baseUrl);
  if (entries.some((entry) => entry.baseUrl === baseUrl && entry.model === model)) {
    throw new Error("같은 서버의 모델이 이미 등록됐어요.");
  }
  return [...entries, { key: randomUUID(), label: label || model.slice(0, 40), baseUrl, model }];
}

function localModelRecord(profile) {
  return {
    name: profile?.label || "삭제된 로컬 모델", color: "#6372ae", status: profile ? "cli" : "absent",
    catalogStatus: profile ? "ready" : "unavailable", reason: profile ? "" : "설정에서 삭제된 로컬 모델입니다.",
    models: profile ? [profile.model] : [], modelOptions: profile ? [{ id: profile.model, label: profile.model, efforts: [], isDefault: true }] : [],
    permissions: Object.fromEntries(["chat", "workspace-read", "workspace-write"].map(mode => [mode, { supported: true, enforcement: "chat-only" }])),
    efforts: [], supportsImages: "unsupported",
  };
}

function runLocalModel(profile, prompt, deliveries, fetchImpl = fetch) {
  const controller = new AbortController();
  const promise = (async () => {
    try {
      const response = await fetchImpl(localBaseUrl(profile.baseUrl) + "/chat/completions", {
        method: "POST", redirect: "error", signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: profile.model, stream: false, messages: [
          { role: "system", content: "CodePet 그룹 채팅에 참여합니다. 로컬 모델에는 파일, 터미널 및 작업 기록 조회 도구가 연결되어 있지 않습니다." },
          { role: "user", content: prompt },
        ] }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return { ok: false, status: "failed", httpStatus: response.status, error: "로컬 모델 서버가 HTTP " + response.status + "을 반환했습니다. 서버의 모델 ID와 상태를 확인해 주세요." };
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) throw new Error("로컬 모델 응답이 너무 큽니다.");
        chunks.push(chunk);
      }
      const text = JSON.parse(Buffer.concat(chunks).toString("utf8")).choices?.[0]?.message?.content;
      if (typeof text !== "string" || !text.trim()) throw new Error("로컬 모델에서 텍스트 답변을 받지 못했습니다.");
      return { ok: true, status: "completed", text, deliveries };
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, status: "cancelled", cancelled: true };
      return { ok: false, status: "failed", error: "로컬 모델 호출 실패 · " + (error.cause?.message || error.message) };
    }
  })();
  return { promise, cancel: () => controller.abort() };
}

module.exports = { changeLocalModels, localModelRecord, runLocalModel };
