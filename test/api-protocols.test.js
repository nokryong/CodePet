const test = require("node:test");
const assert = require("node:assert/strict");
const { apiHeaders, isNative, nativeRequest, parseNativeResponse } = require("../src/chat/api-protocols");
const { runLocalModel, changeLocalModels, listLocalModels, saveApiModelKey, readApiModelKey } = require("../src/chat/local-models");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

const base = "https://example.invalid/proxy/v1";
test("saved credentials stay bound to their original endpoint", async () => {
  let value;
  const store = { writeCredential: (_, entry) => { value = JSON.stringify(entry); }, readCredential: () => value };
  await saveApiModelKey("profile", "demo", store, base);
  assert.equal(await readApiModelKey("profile", store, base), "demo");
  assert.equal(await readApiModelKey("profile", store, "https://other.invalid/v1"), "");
});
const messages = [{ role: "system", content: "room" }, { role: "user", content: "read" }];
function sse(...events) {
  const data = events.map(e => "data: " + JSON.stringify(e) + "\r\n\r\n").join("");
  const bytes = Buffer.from(data);
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.subarray(i, i + 7));
    controller.close();
  } }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

const fixtures = {
  anthropic: {
    endpoint: "/messages", header: "x-api-key", auth: "test",
    first: () => sse(
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tool_1", name: "read_file", input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"path":' } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '"a.txt"}' } },
      { type: "message_stop" }),
    check(body) {
      assert.equal(body.messages.at(-1).content[0].tool_use_id, "tool_1");
      assert.equal(body.messages.at(-2).content[0].input.path, "a.txt");
      assert.equal(body.system, "room\n\nonly-this-profile");
    },
    last: () => sse({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "완료" } }, { type: "message_stop" }),
  },
  gemini: {
    endpoint: "/models/my-model:streamGenerateContent?alt=sse", header: "x-goog-api-key", auth: "test",
    first: () => sse({ candidates: [{ content: { parts: [
      { thoughtSignature: "sig-1", functionCall: { name: "read_file", args: { path: "a.txt" } } },
      { functionCall: { name: "list_files", args: {} } },
    ] }, finishReason: "STOP" }] }),
    check(body) {
      assert.equal(body.contents.at(-2).parts[0].thoughtSignature, "sig-1");
      assert.deepEqual(body.contents.at(-1).parts.map(p => p.functionResponse.name), ["read_file", "list_files"]);
      assert.equal(body.systemInstruction.parts[0].text, "room\n\nonly-this-profile");
    },
    last: () => sse({ candidates: [{ content: { parts: [{ text: "완료" }] }, finishReason: "STOP" }] }),
  },
  responses: {
    endpoint: "/responses", header: "Authorization", auth: "Bearer test",
    first: () => sse({ type: "response.completed", response: { status: "completed", output: [
      { type: "reasoning", encrypted_content: "opaque", summary: [] },
      { type: "function_call", name: "read_file", call_id: "c1", arguments: '{"path":"a.txt"}' },
    ] } }),
    check(body) {
      assert.equal(body.input.at(-1).call_id, "c1");
      assert.equal(body.input.at(-3).encrypted_content, "opaque");
      assert.equal(body.instructions, "room\n\nonly-this-profile");
      assert.equal(body.store, false);
    },
    last: () => sse({ type: "response.output_text.delta", delta: "완료" },
      { type: "response.completed", response: { status: "completed", output: [
        { type: "message", content: [{ type: "output_text", text: "완료" }] },
      ] } }),
  },
};

for (const [preset, fixture] of Object.entries(fixtures)) {
  test(preset + " uses the configured host, profile prompt and native tool follow-up", async t => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), "codepet-protocol-"));
    t.after(() => rm(workspace, { recursive: true, force: true }));
    await writeFile(path.join(workspace, "a.txt"), "file-content");
    const [profile] = changeLocalModels([], { action: "add", baseUrl: base, preset,
      model: "my-model", instructions: "only-this-profile" });
    assert.equal(profile.preset, preset);
    let requests = 0;
    const events = [];
    const result = await runLocalModel(profile, messages, [], {
      apiKey: "test", workspace, permissionMode: "workspace-read", emitEvent: e => events.push(e),
      fetchImpl: async (url, init) => {
        assert.equal(url, base + fixture.endpoint);
        assert.equal(init.headers[fixture.header], fixture.auth);
        assert.equal(init.redirect, "error");
        assert.ok(!init.body.includes("write_file"));
        assert.ok(init.body.includes("read_file"));
        if (++requests === 1) return fixture.first();
        assert.match(init.body, /file-content/);
        fixture.check(JSON.parse(init.body));
        return fixture.last();
      },
    }).promise;
    assert.equal(result.ok, true, result.error);
    assert.equal(requests, 2);
    assert.equal(result.text, "완료");
    assert.deepEqual(events.filter(e => e.kind === "delta").map(e => e.text), ["완료"]);
    assert.equal(messages[0].content, "room");
  });
}

test("native discovery uses the protocol headers without putting keys in URLs", async () => {
  for (const [preset, fixture] of Object.entries(fixtures)) {
    const result = await listLocalModels(base, { preset, apiKey: "test", fetchImpl: async (url, init) => {
      assert.equal(url, base + "/models");
      assert.equal(init.headers[fixture.header], fixture.auth);
      return Response.json(preset === "gemini" ? { models: [{ name: "models/my-model" }] } : { data: [{ id: "my-model" }] });
    } });
    assert.deepEqual(result, ["my-model"]);
  }
});

test("partial native tool streams cannot execute and chat-only requests omit tools", async () => {
  assert.equal(isNative("custom"), false);
  for (const preset of Object.keys(fixtures)) {
    assert.ok(isNative(preset));
    assert.ok(!("tools" in nativeRequest(preset, base, { model: "m", messages }).body));
    await assert.rejects(parseNativeResponse(preset, sse({ type: "ping" }), null, 1000));
  }
  assert.deepEqual(apiHeaders("gemini", ""), {});
});

test("instructions are opt-in per connection, editable and clearable", async () => {
  const [a, b] = changeLocalModels([], { action: "addMany", baseUrl: "http://localhost:1234", models: ["a", "b"] });
  assert.equal(a.instructions, undefined);
  const [edited, untouched] = changeLocalModels([a, b], { action: "update", key: a.key, instructions: "Style A" });
  assert.equal(edited.instructions, "Style A");
  assert.equal(untouched.instructions, undefined);
  const [cleared] = changeLocalModels([edited], { action: "update", key: edited.key, instructions: "" });
  assert.equal(cleared.instructions, undefined);
  for (const profile of [edited, untouched, cleared]) {
    const result = await runLocalModel(profile, messages, [], async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.messages[0].content, profile === edited ? "room\n\nStyle A" : "room");
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    }).promise;
    assert.equal(result.ok, true, result.error);
  }
});
