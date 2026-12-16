const { t: uiText } = require("../ui-i18n");
const { isCharacter } = require("../chat-artwork");
const { randomUUID } = require("node:crypto");
const { StringDecoder } = require("node:string_decoder");
const credentialStore = require("../credential-store");
const { createWorkspaceToolExecutor } = require("./api-model-tools");
const { apiHeaders, isNative, nativeRequest, parseNativeResponse } = require("./api-protocols");
const { makeStep, finishStep } = require("./chat-run-steps");
const { redactSensitiveText } = require("./chat-run-diagnostics");

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_TOOL_ROUNDS = 20;
const API_KEY_TARGET_PREFIX = "code-pet/api-model/";
const PROFILE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const API_PRESETS = Object.freeze([
  Object.freeze({
    id: "local",
    label: "로컬 서버 (Ollama · LM Studio)",
    kind: "local",
    baseUrl: "http://localhost:11434/v1",
    requiresKey: false,
    color: "#6372ae",
    placeholderModel: "qwen3:8b",
    suggestedModels: Object.freeze([]),
  }),
  ...[
    ["custom", "OpenAI Chat Completions", "https://api.openai.com/v1", "gpt-4.1-mini"],
    ["responses", "OpenAI Responses", "https://api.openai.com/v1", "gpt-4.1-mini"],
    ["anthropic", "Claude Messages", "https://api.anthropic.com/v1", "claude-…"],
    ["gemini", "Gemini GenerateContent", "https://generativelanguage.googleapis.com/v1beta", "gemini-…"],
  ].map(([id, label, baseUrl, placeholderModel]) => Object.freeze({
    id, label, kind: "api", baseUrl, placeholderModel, requiresKey: true, color: "#6372ae", suggestedModels: [],
  })),
  Object.freeze({
    id: "deepseek",
    fixedEndpoint: true,
    label: "DeepSeek API",
    kind: "api",
    baseUrl: "https://api.deepseek.com/v1",
    requiresKey: true,
    color: "#4d6bfe",
    placeholderModel: "deepseek-flash",
    suggestedModels: Object.freeze(["deepseek-flash", "deepseek-v4-pro"]),
  }),
  Object.freeze({
    id: "exaone",
    fixedEndpoint: true,
    label: "EXAONE API",
    kind: "api",
    baseUrl: "https://api.exaone.ai/v1",
    requiresKey: true,
    color: "#a50034",
    placeholderModel: "k-exaone",
    suggestedModels: Object.freeze(["k-exaone"]),
  }),
  Object.freeze({
    id: "openrouter",
    fixedEndpoint: true,
    label: "OpenRouter",
    kind: "api",
    baseUrl: "https://openrouter.ai/api/v1",
    requiresKey: true,
    color: "#6366f1",
    placeholderModel: "deepseek/deepseek-v4.1-flash",
    suggestedModels: Object.freeze([]),
  }),
]);

const PRESET_BY_ID = new Map(API_PRESETS.map(preset => [preset.id, preset]));

function isLoopbackHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return host === "localhost" || host === "[::1]" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host);
}

function isLocalEndpoint(value) {
  try {
    return isLoopbackHost(new URL(value).hostname);
  } catch {
    return false;
  }
}

function endpointKind(baseUrl) {
  return isLocalEndpoint(baseUrl) ? "local" : "api";
}

function inferPreset(baseUrl, requested) {
  if (typeof requested === "string" && PRESET_BY_ID.has(requested)) return requested;
  if (isLocalEndpoint(baseUrl)) return "local";
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === "api.deepseek.com") return "deepseek";
    if (host === "api.exaone.ai") return "exaone";
    if (host === "openrouter.ai") return "openrouter";
  } catch {}
  return "custom";
}

// A named provider must never send an existing key to a different service.
// In particular, older EXAONE profiles pointed at FriendliAI. Do not migrate their secrets.
function checkProvider(base, preset) {
  const provider = PRESET_BY_ID.get(preset);
  if (provider?.fixedEndpoint && base !== provider.baseUrl) {
    throw new Error(uiText("프리셋과 서버 주소가 다릅니다. 프리셋을 다시 선택하고 해당 서비스의 키를 입력해 주세요."));
  }
}

function endpointBaseUrl(value, { allowRemote = true } = {}) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch {
    throw new Error(uiText("모델 서버의 기본 URL을 입력해 주세요."));
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(uiText("올바른 HTTP 또는 HTTPS 서버 주소를 입력해 주세요."));
  }
  const loopback = isLoopbackHost(url.hostname);
  if (!loopback) {
    if (!allowRemote) {
      throw new Error(uiText("이 컴퓨터에서 실행 중인 서버의 localhost 또는 루프백 주소를 입력해 주세요."));
    }
    if (url.protocol !== "https:") {
      throw new Error(uiText("외부 API 서버는 HTTPS 주소만 사용할 수 있습니다. 로컬 서버는 localhost 또는 루프백 주소를 입력해 주세요."));
    }
  }
  if (url.pathname === "/") url.pathname = "/v1";
  return url.href.replace(/\/+$/, "");
}

// Keep localBaseUrl exported for callers and tests; remote HTTPS endpoints are now supported as well.
function localBaseUrl(value, options) {
  return endpointBaseUrl(value, options);
}

function normalizedModelId(value) {
  const id = typeof value === "string" ? value.trim() : "";
  return id.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(id) ? id : "";
}

function normalizeApiKey(value) {
  if (value == null || value === "") return "";
  if (typeof value !== "string") throw new Error(uiText("API 키 형식을 확인해 주세요."));
  const trimmed = value.trim();
  if (trimmed.length > 2048 || /[\r\n\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error(uiText("API 키 형식을 확인해 주세요."));
  }
  return trimmed;
}

function apiKeyCredentialTarget(profileKey) {
  const key = String(profileKey || "").trim();
  if (!PROFILE_KEY_PATTERN.test(key)) throw new Error(uiText("올바르지 않은 모델 프로필 키입니다."));
  return `${API_KEY_TARGET_PREFIX}${key}`;
}

async function saveApiModelKey(profileKey, apiKey, store = credentialStore, baseUrl) {
  const normalized = normalizeApiKey(apiKey);
  if (!normalized) {
    await deleteApiModelKey(profileKey, store);
    return false;
  }
  await store.writeCredential(apiKeyCredentialTarget(profileKey), { apiKey: normalized, ...(baseUrl ? { baseUrl } : {}) }, "codepet");
  return true;
}

async function readApiModelKey(profileKey, store = credentialStore, baseUrl) {
  try {
    const raw = await store.readCredential(apiKeyCredentialTarget(profileKey));
    if (!raw) return "";
    try {
      const parsed = JSON.parse(raw);
      if (baseUrl && parsed?.baseUrl !== baseUrl) return "";
      return typeof parsed?.apiKey === "string" ? parsed.apiKey : "";
    } catch {
      return !baseUrl && typeof raw === "string" ? raw.trim() : "";
    }
  } catch {
    return "";
  }
}

async function deleteApiModelKey(profileKey, store = credentialStore) {
  try {
    await store.deleteCredential(apiKeyCredentialTarget(profileKey));
  } catch {}
}

function characterFields(character = "") {
  if (character === "") return {};
  if (!isCharacter(character)) throw new Error(uiText("캐릭터를 선택해 주세요."));
  return { character };
}

function profileFields(input, existing = null) {
  const model = normalizedModelId(input.model);
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!model || label.length > 40 || /[\p{Cc}\p{Cf}]/u.test(label)) {
    throw new Error(uiText("모델 ID와 40자 이내의 표시 이름을 확인해 주세요."));
  }
  const baseUrl = endpointBaseUrl(input.baseUrl);
  const kind = endpointKind(baseUrl);
  const preset = inferPreset(baseUrl, input.preset);
  checkProvider(baseUrl, preset);
  const instructions = typeof input.instructions === "string" ? input.instructions.trim() : "";
  if (instructions.length > 16000) throw new Error(uiText("연결 지침은 16,000자 이내로 입력해 주세요."));
  const hasApiKey = input.clearApiKey === true
    ? false
    : typeof input.hasApiKey === "boolean"
      ? input.hasApiKey
      : Boolean(existing?.hasApiKey);
  return {
    baseUrl,
    model,
    label: label || model.slice(0, 40),
    ...characterFields(input.character),
    kind,
    preset,
    ...(instructions ? { instructions } : {}),
    ...(hasApiKey ? { hasApiKey: true } : {}),
  };
}

function changeLocalModels(profiles, input) {
  const entries = Array.isArray(profiles) ? profiles : [];
  if (input?.action === "character") {
    if (!entries.some(profile => profile.key === input.key)) throw new Error(uiText("수정할 모델을 찾지 못했습니다."));
    if (input.character !== "" && !isCharacter(input.character)) throw new Error(uiText("캐릭터를 선택해 주세요."));
    return entries.map(profile => {
      if (profile.key !== input.key) return profile;
      const next = { ...profile };
      if (input.character) next.character = input.character;
      else delete next.character;
      return next;
    });
  }
  if (input?.action === "remove") return entries.filter((profile) => profile.key !== input.key);
  if (input?.action === "addMany") {
    if (!Array.isArray(input.models) || !input.models.length) {
      throw new Error(uiText("추가할 모델을 선택해 주세요."));
    }
    const baseUrl = endpointBaseUrl(input.baseUrl);
    const kind = endpointKind(baseUrl);
    const preset = inferPreset(baseUrl, input.preset);
    checkProvider(baseUrl, preset);
    const hasApiKey = Boolean(input.hasApiKey);
    const registered = new Set(entries.filter(entry => entry.baseUrl === baseUrl).map(entry => entry.model));
    // Older clients send IDs. Each new row carries its own selection, keyed by model rather than list position.
    const additions = [];
    for (const item of input.models) {
      const model = normalizedModelId(typeof item === "string" ? item : item?.model);
      if (!model) throw new Error(uiText("추가할 모델 ID를 확인해 주세요."));
      if (registered.has(model)) continue;
      registered.add(model);
      additions.push({ model, ...characterFields(item?.character) });
    }
    return [
      ...entries,
      ...additions.map(({ model, ...character }) => ({
        key: randomUUID(),
        ...character,
        baseUrl,
        model,
        label: model.slice(0, 40),
        kind,
        preset,
        ...(hasApiKey ? { hasApiKey: true } : {}),
      })),
    ];
  }
  if (!["add", "update"].includes(input?.action)) throw new Error(uiText("지원하지 않는 모델 작업입니다."));
  const existing = input.action === "update" ? entries.find(profile => profile.key === input.key) : null;
  if (input.action === "update" && !existing) throw new Error(uiText("수정할 모델을 찾지 못했습니다."));
  const fields = profileFields({ ...existing, ...input }, existing);
  if (entries.some(entry => entry.key !== existing?.key && entry.baseUrl === fields.baseUrl && entry.model === fields.model)) {
    throw new Error(uiText("같은 서버의 모델이 이미 등록됐어요."));
  }
  if (existing) {
    const next = { ...existing, ...fields };
    if (!fields.character) delete next.character;
    if (!fields.hasApiKey) delete next.hasApiKey;
    if (!fields.instructions) delete next.instructions;
    return entries.map(profile => profile.key === existing.key ? next : profile);
  }
  return [...entries, { key: randomUUID(), ...fields }];
}

function sanitizeErrorText(text, apiKey) {
  let clean = redactSensitiveText(String(text || ""));
  if (apiKey) clean = clean.split(apiKey).join("[REDACTED]");
  return clean;
}

async function listLocalModels(baseUrl, optionsOrFetch = fetch) {
  const options = typeof optionsOrFetch === "function" ? { fetchImpl: optionsOrFetch } : (optionsOrFetch || {});
  const fetchImpl = options.fetchImpl || fetch;
  const apiKey = normalizeApiKey(options.apiKey || "");
  const normalizedUrl = endpointBaseUrl(baseUrl);
  const preset = inferPreset(normalizedUrl, options.preset);
  checkProvider(normalizedUrl, preset);
  const official = PRESET_BY_ID.get(preset);
  if (!apiKey && official.requiresKey && normalizedUrl === official.baseUrl) {
    throw new Error(uiText("API 키를 입력해 주세요."));
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), preset === "exaone" ? 30000 : 10000);
  let remaining = 2 * 1024 * 1024;
  async function request(path, body, key = apiKey) {
    const response = await fetchImpl(normalizedUrl + path, {
      method: body ? "POST" : "GET",
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: controller.signal,
      headers: { ...apiHeaders(preset, key), Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        throw new Error(uiText`API 키 인증에 실패했습니다(HTTP ${response.status}). API 키를 확인해 주세요.`);
      }
      throw new Error(uiText`서버가 HTTP ${response.status}을 반환했습니다. 서버 주소와 모델 목록 API를 확인해 주세요.`);
    }
    if (!response.body) throw new Error(uiText("서버가 빈 응답을 보냈습니다."));
    const chunks = [];
    for await (const chunk of response.body) {
      remaining -= chunk.length;
      if (remaining < 0) {
        controller.abort();
        throw new Error(uiText("모델 목록 응답이 너무 큽니다."));
      }
      chunks.push(chunk);
    }
    let result;
    try { result = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { throw new Error(uiText("서버의 모델 목록 응답이 올바른 JSON이 아닙니다.")); }
    if (result?.error) throw new Error(uiText("API 응답을 확인할 수 없습니다. 키와 서버 주소를 확인해 주세요."));
    return result;
  }
  try {
    // LG documents chat completions, not model discovery. Only the explicit
    // connection check sends this fixed, minimal prompt, never user content.
    if (preset === "exaone") {
      const result = await request("/chat/completions", {
        model: official.placeholderModel, messages: [{ role: "user", content: "Hi" }],
        stream: false, max_tokens: 1, reasoning_effort: "low",
      });
      if (result?.model !== official.placeholderModel || !result?.choices?.[0]?.message) {
        throw new Error(uiText("API 응답을 확인할 수 없습니다. 키와 서버 주소를 확인해 주세요."));
      }
      return [official.placeholderModel];
    }
    // OpenRouter's public model catalog succeeds even without valid credentials.
    if (preset === "openrouter") {
      const info = await request("/key");
      if (typeof info?.data?.label !== "string") {
        throw new Error(uiText("API 응답을 확인할 수 없습니다. 키와 서버 주소를 확인해 주세요."));
      }
    }
    const models = new Set();
    const pages = new Set();
    let path = "/models";
    while (path) {
      if (pages.has(path) || pages.size >= 32) throw new Error(uiText("모델 목록 응답이 너무 큽니다."));
      pages.add(path);
      const result = await request(path, null, preset === "openrouter" ? "" : apiKey);
      const list = preset === "gemini" && Array.isArray(result?.models)
        ? result.models.filter(entry => !Array.isArray(entry?.supportedGenerationMethods)
          || entry.supportedGenerationMethods.includes("generateContent")).map(entry => entry?.name?.replace(/^models\//, ""))
        : Array.isArray(result?.data) ? result.data : Array.isArray(result) ? result : null;
      if (!list) throw new Error(uiText("서버의 모델 목록 응답에 data 배열이 없습니다."));
      for (const entry of list) {
        const outputs = entry?.architecture?.output_modalities;
        if (preset === "openrouter" && Array.isArray(outputs) && !outputs.includes("text")) continue;
        const id = normalizedModelId(typeof entry === "string" ? entry : entry?.id);
        if (id) models.add(id);
      }
      path = "";
      if (preset === "gemini" && result.nextPageToken) path = "/models?pageToken=" + encodeURIComponent(result.nextPageToken);
      if (preset === "anthropic" && result.has_more && result.last_id) path = "/models?after_id=" + encodeURIComponent(result.last_id);
    }
    return [...models];
  } catch (error) {
    if (controller.signal.aborted && error.name === "AbortError") {
      throw new Error(uiText("모델 서버 연결 시간이 초과됐어요. 서버 주소와 네트워크 상태를 확인해 주세요."));
    }
    if (error.cause?.code === "ECONNREFUSED") {
      throw new Error(uiText("서버에 연결할 수 없습니다. 로컬 서버가 실행 중인지 주소와 포트를 확인해 주세요."));
    }
    throw new Error(uiText("모델 목록을 불러오지 못했습니다 · ") + sanitizeErrorText(error.cause?.message || error.message, apiKey));
  } finally {
    clearTimeout(timeout);
  }
}

function profileColor(profile) {
  const preset = PRESET_BY_ID.get(profile?.preset || inferPreset(profile?.baseUrl));
  return preset?.color || "#6372ae";
}

function localModelRecord(profile) {
  const kind = profile ? (profile.kind || endpointKind(profile.baseUrl)) : "local";
  return {
    name: profile?.label || uiText("삭제된 모델"),
    color: profileColor(profile),
    status: profile ? "cli" : "absent",
    catalogStatus: profile ? "ready" : "unavailable",
    reason: profile ? "" : uiText("설정에서 삭제된 모델입니다."),
    kind,
    preset: profile?.preset || (profile ? inferPreset(profile.baseUrl) : "local"),
    hasApiKey: Boolean(profile?.hasApiKey),
    models: profile ? [profile.model] : [],
    modelOptions: profile ? [{ id: profile.model, label: profile.model, efforts: [], isDefault: true }] : [],
    permissions: {
      chat: { supported: true, enforcement: "chat-only" },
      "workspace-read": { supported: true, enforcement: "tool-policy" },
      "workspace-write": { supported: true, enforcement: "tool-policy" },
    },
    efforts: [],
    supportsImages: "unsupported",
  };
}

async function readStreamBody(response, limit = MAX_RESPONSE_BYTES) {
  if (!response.body) return "";
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error(uiText("모델 응답이 너무 큽니다."));
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function mergeToolCallDelta(map, delta) {
  const index = Number.isInteger(delta?.index) ? delta.index : map.size;
  let entry = map.get(index);
  if (!entry) {
    entry = { id: "", type: "function", function: { name: "", arguments: "" } };
    map.set(index, entry);
  }
  if (typeof delta?.id === "string" && delta.id) entry.id = delta.id;
  if (typeof delta?.type === "string" && delta.type) entry.type = delta.type;
  if (typeof delta?.function?.name === "string") entry.function.name += delta.function.name;
  if (typeof delta?.function?.arguments === "string") entry.function.arguments += delta.function.arguments;
}

function finalizeToolCalls(rawList) {
  return rawList
    .filter(call => call?.function?.name)
    .map((call, index) => ({
      id: call.id || `call_${index + 1}`,
      type: "function",
      function: {
        name: String(call.function.name),
        arguments: typeof call.function.arguments === "string" ? call.function.arguments : JSON.stringify(call.function.arguments || {}),
      },
    }));
}

async function parseCompletionResponse(response, { emitEvent, roundIndex }) {
  const contentType = String(response.headers?.get?.("content-type") || "").toLowerCase();
  if (!contentType.includes("text/event-stream")) {
    const raw = await readStreamBody(response);
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch { throw new Error(uiText("모델 서버의 응답이 올바른 JSON이 아닙니다.")); }
    const message = parsed?.choices?.[0]?.message || {};
    const content = typeof message.content === "string" ? message.content : "";
    const reasoning = typeof message.reasoning_content === "string"
      ? message.reasoning_content
      : typeof message.reasoning === "string"
        ? message.reasoning
        : "";
    const toolCalls = Array.isArray(message.tool_calls) ? finalizeToolCalls(message.tool_calls) : [];
    if (content && !toolCalls.length) emitEvent?.({ kind: "delta", text: content });
    return { content, reasoning, toolCalls, usage: parsed?.usage || null };
  }

  const decoder = new StringDecoder("utf8");
  let buffer = "";
  let totalBytes = 0;
  let content = "";
  let reasoning = "";
  let usage = null;
  let thinkingStep = null;
  const toolCallsMap = new Map();
  let complete = false;

  const startThinking = () => {
    if (thinkingStep) return;
    thinkingStep = makeStep({
      id: `think-${roundIndex}`,
      tool: "reasoning",
      type: "think",
      target: uiText("추론 중"),
      status: "running",
    });
    if (thinkingStep) emitEvent?.({ kind: "step", step: thinkingStep });
  };

  const endThinking = () => {
    if (!thinkingStep) return;
    emitEvent?.({ kind: "step", step: finishStep(thinkingStep, { ok: true }) });
    thinkingStep = null;
  };

  const handleDataLine = (payload) => {
    const trimmed = payload.trim();
    if (!trimmed) return;
    if (trimmed === "[DONE]") { complete = true; return; }
    let chunk;
    try { chunk = JSON.parse(trimmed); }
    catch { throw new Error(uiText("모델 서버의 응답이 올바른 JSON이 아닙니다.")); }
    if (chunk.error) throw new Error(chunk.error.message || uiText("모델에서 텍스트 답변을 받지 못했습니다."));
    if (chunk?.usage) usage = chunk.usage;
    const choice = chunk?.choices?.[0];
    if (choice?.finish_reason === "tool_calls" || choice?.finish_reason === "stop") complete = true;
    if (choice?.finish_reason === "length" && toolCallsMap.size) throw new Error(uiText("모델 응답이 끝나기 전에 연결이 끊겼습니다."));
    const delta = choice?.delta;
    if (!delta || typeof delta !== "object") return;
    const reasoningDelta = typeof delta.reasoning_content === "string"
      ? delta.reasoning_content
      : typeof delta.reasoning === "string"
        ? delta.reasoning
        : "";
    if (reasoningDelta) {
      reasoning += reasoningDelta;
      startThinking();
    }
    if (typeof delta.content === "string" && delta.content) {
      endThinking();
      content += delta.content;
      emitEvent?.({ kind: "delta", text: delta.content });
    }
    if (Array.isArray(delta.tool_calls)) {
      endThinking();
      for (const tc of delta.tool_calls) mergeToolCallDelta(toolCallsMap, tc);
    }
  };

  for await (const chunk of response.body) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_RESPONSE_BYTES) throw new Error(uiText("모델 응답이 너무 큽니다."));
    buffer += decoder.write(chunk);
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (line.startsWith("data:")) handleDataLine(line.slice(5));
    }
  }
  buffer += decoder.end();
  if (buffer.trim().startsWith("data:")) handleDataLine(buffer.trim().slice(5));
  endThinking();

  if (toolCallsMap.size && !complete) throw new Error(uiText("모델 응답이 끝나기 전에 연결이 끊겼습니다."));
  const orderedToolCalls = [...toolCallsMap.entries()].sort((a, b) => a[0] - b[0]).map(([, entry]) => entry);
  return { content, reasoning, toolCalls: finalizeToolCalls(orderedToolCalls), usage };
}

function looksLikeToolsUnsupported(status, body) {
  if (status !== 400 && status !== 422) return false;
  return /tools?|function[_ -]?call|not support|unsupported|does not support/i.test(String(body || ""));
}

function runLocalModel(profile, messages, deliveries, optionsOrFetch = fetch) {
  const options = typeof optionsOrFetch === "function" ? { fetchImpl: optionsOrFetch } : (optionsOrFetch || {});
  const fetchImpl = options.fetchImpl || fetch;
  const permissionMode = options.permissionMode || "chat";
  const workspace = options.workspace || null;
  const autoApprove = Boolean(options.autoApprove);
  const emitEvent = typeof options.emitEvent === "function" ? options.emitEvent : null;
  const onCommandApproval = typeof options.onCommandApproval === "function" ? options.onCommandApproval : null;
  const maxToolRounds = Number.isInteger(options.maxToolRounds) && options.maxToolRounds > 0
    ? options.maxToolRounds
    : MAX_TOOL_ROUNDS;

  const controller = new AbortController();
  const executor = createWorkspaceToolExecutor({
    workspace,
    permissionMode,
    autoApprove,
    onCommandApproval,
    emitEvent,
    signal: controller.signal,
    commandRunner: options.commandRunner,
  });

  const promise = (async () => {
    let apiKey = typeof options.apiKey === "string" ? options.apiKey.trim() : "";
    try {
      const base = endpointBaseUrl(profile.baseUrl);
      checkProvider(base, profile.preset);
      if (!apiKey && typeof options.getApiKey === "function") {
        apiKey = String((await options.getApiKey()) || "").trim();
      }
      if (profile.hasApiKey && !apiKey) throw new Error(uiText("저장된 API 키를 읽을 수 없습니다. 키를 다시 입력해 주세요."));
      if (controller.signal.aborted) {
        return { ok: false, status: "cancelled", cancelled: true };
      }
      const native = isNative(profile.preset);
      const conversation = messages.map(msg => ({ ...msg }));
      if (profile.instructions) {
        if (conversation[0]?.role === "system") conversation[0].content += "\n\n" + profile.instructions;
        else conversation.unshift({ role: "system", content: profile.instructions });
      }
      let useTools = executor.definitions.length > 0;
      let finalText = "";

      for (let round = 0; round < maxToolRounds; round += 1) {
        if (controller.signal.aborted) {
          return { ok: false, status: "cancelled", cancelled: true };
        }
        const requestBody = {
          model: profile.model,
          stream: true,
          messages: conversation,
          ...(useTools ? { tools: executor.definitions, tool_choice: "auto" } : {}),
        };
        const request = native ? nativeRequest(profile.preset, base, requestBody)
          : { url: base + "/chat/completions", body: requestBody };
        const response = await fetchImpl(request.url, {
          method: "POST",
          redirect: "error",
          signal: controller.signal,
          headers: {
            ...apiHeaders(profile.preset, apiKey),
            "Content-Type": "application/json",
            Accept: "text/event-stream, application/json",
          },
          body: JSON.stringify(request.body),
        });

        if (!response.ok) {
          let errorBody = "";
          try { errorBody = (await readStreamBody(response, 32 * 1024)).trim(); } catch {}
          if (useTools && round === 0 && looksLikeToolsUnsupported(response.status, errorBody)) {
            useTools = false;
            emitEvent?.({ kind: "status", label: uiText("이 모델이 도구 호출을 지원하지 않아 대화 모드로 전환했어요.") });
            round -= 1;
            continue;
          }
          if (response.status === 401 || response.status === 403) {
            return {
              ok: false,
              status: "failed",
              httpStatus: response.status,
              error: uiText`API 키 인증에 실패했습니다(HTTP ${response.status}). 설정에서 API 키를 확인해 주세요.`,
            };
          }
          const detail = errorBody ? ` · ${sanitizeErrorText(errorBody.slice(0, 240), apiKey)}` : "";
          return {
            ok: false,
            status: "failed",
            httpStatus: response.status,
            error: uiText`모델 서버가 HTTP ${response.status}을 반환했습니다. 모델 ID와 서버 상태를 확인해 주세요.${detail}`,
          };
        }

        const parsed = native ? await parseNativeResponse(profile.preset, response, emitEvent, MAX_RESPONSE_BYTES)
          : await parseCompletionResponse(response, { emitEvent, roundIndex: round });

        if (!parsed.toolCalls.length) {
          finalText = parsed.content;
          if (!finalText.trim()) throw new Error(uiText("모델에서 텍스트 답변을 받지 못했습니다."));
          return {
            ok: true,
            status: "completed",
            text: finalText,
            deliveries,
            sideEffectsPossible: executor.hasSideEffects(),
          };
        }

        const assistantMessage = {
          role: "assistant",
          content: parsed.content || null,
          tool_calls: parsed.toolCalls,
          ...(native ? { nativeBlocks: parsed.nativeBlocks } : {}),
          ...(parsed.reasoning ? { reasoning_content: parsed.reasoning } : {}),
        };
        conversation.push(assistantMessage);

        for (const call of parsed.toolCalls) {
          if (controller.signal.aborted) {
            return { ok: false, status: "cancelled", cancelled: true, sideEffectsPossible: executor.hasSideEffects() };
          }
          const result = await executor.execute({
            id: call.id,
            name: call.function.name,
            arguments: call.function.arguments,
          });
          if (controller.signal.aborted) {
            return { ok: false, status: "cancelled", cancelled: true, sideEffectsPossible: executor.hasSideEffects() };
          }
          conversation.push({
            role: "tool",
            tool_call_id: call.id,
            content: JSON.stringify(result),
          });
        }
      }

      return {
        ok: false,
        status: "failed",
        error: uiText("도구 호출 횟수 한도에 도달해 응답을 마무리하지 못했습니다."),
        sideEffectsPossible: executor.hasSideEffects(),
      };
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: false, status: "cancelled", cancelled: true, sideEffectsPossible: executor.hasSideEffects() };
      }
      return {
        ok: false,
        status: "failed",
        error: uiText("모델 호출 실패 · ") + sanitizeErrorText(error.cause?.message || error.message, apiKey),
        sideEffectsPossible: executor.hasSideEffects(),
      };
    }
  })();
  return { promise, cancel: () => controller.abort() };
}

module.exports = {
  API_PRESETS,
  apiKeyCredentialTarget,
  changeLocalModels,
  checkProvider,
  deleteApiModelKey,
  endpointBaseUrl,
  endpointKind,
  inferPreset,
  isLocalEndpoint,
  listLocalModels,
  localBaseUrl,
  localModelRecord,
  normalizeApiKey,
  readApiModelKey,
  runLocalModel,
  saveApiModelKey,
};
