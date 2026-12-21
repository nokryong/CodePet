const assert = require("node:assert/strict");
const test = require("node:test");
const { createDesktopRemoteHandler } = require("../src/remote/desktop-window");
const { BUNDLED_EMOTES, createRemoteClient } = require("../src/remote-web/protocol-client");

const origin = "codepet-remote://desktop";
const host = "codepet-1234abcd.mesh.ts.net";
const peer = `/pc/${host}`;

test("desktop remote uses trusted local assets and only forwards CodePet peer API requests", async () => {
  const calls = [];
  const remote = {
    status: () => ({ enabled: true, pcName: "Client PC", tailnet: { state: "Running", login: "private", authUrl: "private" } }),
    hasDesktopClient: () => true,
    requestDesktop: async (path, options) => {
      calls.push({ path, options });
      if (path.endsWith("/v1/rooms")) return Response.json({ rooms: [] });
      if (path.includes("/v1/events?")) {
        return new Response("event: ping\ndata: {}\n\n", { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("<script>untrusted</script>", {
        headers: { "Content-Type": "text/html", "Set-Cookie": "private" },
      });
    },
  };
  const handle = createDesktopRemoteHandler(remote, { readFile: async () => "<html lang='ko'></html>" });
  const request = (path, options) => handle(new Request(origin + path, options));

  assert.equal((await request("/")).headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.deepEqual(await (await request("/local/status")).json(), { state: "Running", ready: true, pcName: "Client PC" });
  for (const url of ["/mock-server.js", "/package.json", `${peer}/settings.html`, "/pc/example.com/v1/health"]) {
    assert.equal((await request(url)).status, 404);
  }
  assert.equal((await handle(new Request("codepet-remote://another/local/status"))).status, 404);
  assert.equal(calls.length, 0);

  const client = createRemoteClient({ baseUrl: origin + peer, token: "paired-token",
    fetchImpl: (url, options) => handle(new Request(url, options)) });
  assert.deepEqual(await client.listRooms(), { rooms: [] });
  assert.equal(calls[0].path, `${peer}/v1/rooms`);
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer paired-token");

  const res = await request(`${peer}/v1/pair`, { method: "POST", body: "{}", headers: { Cookie: "private", "X-CodePet-Sidecar": "forged" } });
  assert.equal(res.headers.get("Content-Type"), "text/plain; charset=utf-8");
  assert.equal(res.headers.has("Set-Cookie"), false);
  assert.equal(calls[1].options.headers.has("Cookie"), false);
  assert.equal(calls[1].options.headers.has("X-CodePet-Sidecar"), false);
  assert.equal(await new Response(calls[1].options.body).text(), "{}");
  const events = await request(`${peer}/v1/events?since=7`);
  assert.equal(calls[2].path, `${peer}/v1/events?since=7`);
  assert.equal(events.headers.get("Content-Type"), "text/event-stream");
  assert.match(await events.text(), /event: ping/);
});

test("desktop mirror serves only packaged renderer assets and forwards the two v4 methods", async () => {
  const calls = [];
  const remote = { requestDesktop: async (path, options) => {
    calls.push([path, options.method]);
    return Response.json({ ok: true });
  } };
  const handler = createDesktopRemoteHandler(remote);
  const call = (path, method = "GET") => handler(new Request(origin + path, { method }));
  const document = await (await call("/chat/")).text();
  for (const [base, html] of [["/chat/", document], ["/", await (await call("/")).text()]]) {
    for (const [, asset] of html.matchAll(/<(?:link|script)\b[^>]*?\b(?:src|href)="([^"]+\.(?:js|css))"/g)) {
      const route = new URL(asset, "https://desktop" + base).pathname;
      const response = await call(route);
      assert.equal(response.status, 200, route);
      assert.match(response.headers.get("Content-Type"), route.endsWith(".js") ? /javascript/ : /css/, route);
      await response.body.cancel();
    }
  }
  assert.equal((await call("/mock-server.js")).status, 404);
  assert.match(document, /remote-chat-api\.js[\s\S]*?chat\.js/u);
  assert.equal((await call("/chat/chat-remote-mirror.js")).status, 200);
  for (const file of ["chat-agent-room.js", "chat-agent-room-scene.js", "chat-agent-room.css"]) {
    assert.ok(document.includes(file));
    assert.equal((await call("/chat/" + file)).status, 200);
  }
  for (const id of ["gpt", "gemini", "claude"]) {
    const avatar = await call("/avatar-" + id + ".png");
    assert.equal(avatar.headers.get("Content-Type"), "image/png");
    assert.deepEqual(await avatar.arrayBuffer(), await (await call("/chat/chat-assets/" + id + ".png")).arrayBuffer());
  }
  assert.equal((await call("/chat/chat-assets/grok.png")).status, 404);
  const roomPath = "/chat/agent-room-assets/";
  for (const name of require("../src/chat-agent-room-scene").assets) {
    const image = await call(roomPath + name + ".webp");
    assert.equal(image.headers.get("Content-Type"), "image/webp");
    assert.equal(Buffer.from(await image.arrayBuffer()).toString("ascii", 8, 12), "WEBP");
  }
  assert.equal((await call(roomPath + "unknown.webp")).status, 404);
  const artwork = require("../src/chat-artwork");
  const manifest = require("../src/chat-icon/emoticons/manifest.json");
  for (const id of artwork.avatarFolders) {
    assert.equal((await call(`/chat/chat-assets/${id}.png`)).status, 200);
    for (const file of Object.values(manifest)) {
      const url = artwork.emoticonUrl(id, file);
      const response = await call("/chat/" + url);
      assert.equal(response.status, 200, url);
      assert.equal(response.headers.get("Content-Type"), "image/webp");
      await response.body.cancel();
    }
  }
  assert.equal(new Set(BUNDLED_EMOTES.map(item => item.file)).size, 21);
  for (const { folder, key, file } of BUNDLED_EMOTES) {
    const bundled = await call("/" + file);
    assert.equal(bundled.status, 200, file);
    const original = await call("/chat/" + artwork.emoticonUrl(folder, manifest[key]));
    assert.deepEqual(await bundled.arrayBuffer(), await original.arrayBuffer(), file);
  }
  for (const path of ["/chat/chat-preload.js", "/chat/settings.html", "/chat/chat-icon/emoticons/new/gpt/%2e%2e%2f..%2fmain.js", `${peer}/v4/other`]) {
    assert.equal((await call(path)).status, 404);
  }
  assert.equal((await call(`${peer}/v4/invoke`)).status, 404);
  assert.equal((await call(`${peer}/v4/events`, "POST")).status, 404);
  assert.equal((await call(`${peer}/v4/invoke`, "POST")).status, 200);
  assert.equal((await call(`${peer}/v4/events`)).status, 200);
  assert.deepEqual(calls, [[`${peer}/v4/invoke`, "POST"], [`${peer}/v4/events`, "GET"]]);
});
