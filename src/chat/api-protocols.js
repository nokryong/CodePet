// Protocols share the workspace tool executor, never credentials or provider sessions.
// Native assistant blocks stay in this request's conversation for follow-up tool turns.
const { t } = require("../ui-i18n");
const { randomUUID } = require("node:crypto");

const protocols = new Set(["anthropic", "gemini", "responses"]);
const isNative = preset => protocols.has(preset);

function apiHeaders(preset, key) {
  if (preset === "anthropic") return { "anthropic-version": "2023-06-01", ...(key ? { "x-api-key": key } : {}) };
  if (preset === "gemini") return key ? { "x-goog-api-key": key } : {};
  return key ? { Authorization: "Bearer " + key } : {};
}

function nativeRequest(preset, base, { model, messages, tools = [] }) {
  const system = messages.filter(m => m.role === "system").map(m => m.content).join("\n");
  const history = messages.filter(m => m.role !== "system");
  const functions = tools.map(tool => tool.function);
  if (preset === "responses") {
    const input = history.flatMap(m => {
      if (m.nativeBlocks) return m.nativeBlocks;
      if (m.role === "tool") return [{ type: "function_call_output", call_id: m.tool_call_id, output: m.content }];
      return [{ role: m.role, content: m.content }];
    });
    return { url: base + "/responses", body: {
      model, stream: true, store: false, instructions: system, input,
      include: ["reasoning.encrypted_content"],
      ...(functions.length ? { tools: functions.map(fn => ({ ...fn, type: "function", strict: false })) } : {}),
    } };
  }
  const gemini = preset === "gemini";
  const blocks = gemini ? "parts" : "content";
  const turns = [];
  const calls = new Map();
  for (const message of history) {
    if (message.role === "tool") {
      const call = calls.get(message.tool_call_id);
      const block = gemini ? { functionResponse: {
        name: call.function.name, ...(call.nativeId ? { id: call.nativeId } : {}), response: JSON.parse(message.content),
      } } : { type: "tool_result", tool_use_id: message.tool_call_id, content: message.content };
      if (turns.at(-1)?.role === "user") turns.at(-1)[blocks].push(block);
      else turns.push({ role: "user", [blocks]: [block] });
      continue;
    }
    for (const call of message.tool_calls || []) calls.set(call.id, call);
    const role = gemini && message.role === "assistant" ? "model" : message.role;
    turns.push({ role, [blocks]: message.nativeBlocks || [gemini
      ? { text: message.content } : { type: "text", text: message.content }] });
  }
  if (gemini) {
    const name = encodeURIComponent(model.replace(/^models\//, ""));
    return { url: base + "/models/" + name + ":streamGenerateContent?alt=sse", body: {
      contents: turns, ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      ...(functions.length ? { tools: [{ functionDeclarations: functions.map(({ name, description, parameters }) =>
        ({ name, description, parametersJsonSchema: parameters })) }] } : {}),
    } };
  }
  return { url: base + "/messages", body: {
    model, stream: true, max_tokens: 4096, messages: turns, ...(system ? { system } : {}),
    ...(functions.length ? { tools: functions.map(({ name, description, parameters }) =>
      ({ name, description, input_schema: parameters })) } : {}),
  } };
}

async function* frames(response, limit) {
  const stream = response.headers?.get?.("content-type")?.includes("text/event-stream");
  const decoder = new TextDecoder();
  let buffer = "", size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw new Error(t("모델 응답이 너무 큽니다."));
    buffer += decoder.decode(chunk, { stream: true });
    if (!stream) continue;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data && data !== "[DONE]") yield JSON.parse(data);
    }
  }
  buffer += decoder.decode();
  const last = stream ? (buffer.startsWith("data:") ? buffer.slice(5).trim() : "") : buffer.trim();
  if (last && last !== "[DONE]") yield JSON.parse(last);
}

async function parseNativeResponse(preset, response, emitEvent, limit) {
  let content = "", complete = false;
  const toolCalls = [];
  const nativeBlocks = [];
  const inputs = new Map();
  function text(value) {
    if (!value || typeof value !== "string") return;
    content += value;
    emitEvent?.({ kind: "delta", text: value });
  }
  function call(id, name, args) {
    if (!name) throw new Error(t("도구 인자가 올바른 JSON 형식이 아닙니다."));
    toolCalls.push({ id: id || randomUUID(), nativeId: id, type: "function",
      function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args || {}) } });
  }
  for await (const event of frames(response, limit)) {
    if (event.error || event.type === "error" || event.type === "response.failed") {
      throw new Error(event.error?.message || event.response?.error?.message || t("모델에서 텍스트 답변을 받지 못했습니다."));
    }
    if (preset === "gemini") {
      const candidate = event.candidates?.[0];
      for (const part of candidate?.content?.parts || []) {
        // Retain thought signatures in the original part, including parallel calls.
        nativeBlocks.push(part);
        if (!part.thought) text(part.text);
        const fn = part.functionCall;
        if (fn) call(fn.id, fn.name, fn.args);
      }
      if (candidate?.finishReason === "STOP") complete = true;
    } else if (preset === "responses") {
      if (event.type === "response.output_text.delta") text(event.delta);
      const result = event.type === "response.completed" ? event.response : event;
      if (result?.status !== "completed" || !Array.isArray(result.output)) continue;
      complete = true;
      const streamed = Boolean(content);
      for (const item of result.output) {
        if (item.type === "function_call") call(item.call_id, item.name, item.arguments);
        if (item.type === "message" && !streamed) for (const part of item.content || []) text(part.text);
        if (["reasoning", "message", "function_call"].includes(item.type)) nativeBlocks.push(item);
      }
    } else {
      if (event.type === "message") {
        nativeBlocks.push(...event.content);
        for (const block of event.content) if (block.type === "text") text(block.text);
        complete = event.stop_reason !== "max_tokens";
      } else if (event.type === "content_block_start") {
        const block = event.content_block;
        nativeBlocks[event.index] = block;
        if (block.type === "text") text(block.text);
      } else if (event.type === "content_block_delta") {
        const block = nativeBlocks[event.index];
        const delta = event.delta;
        if (delta.type === "text_delta") { block.text += delta.text; text(delta.text); }
        if (delta.type === "input_json_delta") inputs.set(event.index, (inputs.get(event.index) || "") + delta.partial_json);
        if (delta.type === "thinking_delta") block.thinking += delta.thinking;
        if (delta.type === "signature_delta") block.signature = (block.signature || "") + delta.signature;
      } else if (event.type === "message_stop") complete = true;
    }
  }
  // Never execute a tool from a truncated stream.
  if (!complete) throw new Error(t("모델 응답이 끝나기 전에 연결이 끊겼습니다."));
  if (preset === "anthropic") {
    for (const [index, block] of nativeBlocks.entries()) {
      if (block?.type !== "tool_use") continue;
      if (inputs.get(index)) block.input = JSON.parse(inputs.get(index));
      call(block.id, block.name, block.input);
    }
  }
  return { content, toolCalls, nativeBlocks };
}

module.exports = { apiHeaders, isNative, nativeRequest, parseNativeResponse };
