const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parsePairingQr,
  parseTailnetAddress,
  parseSseBuffer,
  emoticonAssetPath,
  createRemoteClient,
} = require("../src/remote-web/protocol-client");
const { renderMarkdownInto } = require("../src/remote-web/markdown-lite");
const {
  createRemoteState,
  getPairingKey,
  STORAGE_KEY_V1,
  STORAGE_KEY_V2,
  loadPcRegistry,
  savePcRegistry,
  upsertPcRecord,
  removePcRecord,
} = require("../src/remote-web/state");
const { createMockRemoteServer } = require("../src/remote-web/mock-server");

function waitFor(predicate, timeoutMs = 3000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      try {
        const value = predicate();
        if (value) {
          resolve(value);
          return;
        }
      } catch (error) {
        reject(error);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error("Timed out waiting for condition"));
        return;
      }
      setTimeout(check, 15);
    };
    check();
  });
}

test("QR 파서는 PC가 발급하는 숫자 8과 9를 포함한 연결 코드를 받는다", () => {
  const qr = parsePairingQr(JSON.stringify({
    v: 1,
    host: "home-pc.tail1234.ts.net",
    port: 7420,
    code: "abcd-2389",
    fp: "pc-abc",
  }));
  assert.equal(qr.ok, true);
  assert.equal(qr.host, "home-pc.tail1234.ts.net");
  assert.equal(qr.port, 7420);
  assert.equal(qr.code, "ABCD2389");
  assert.equal(qr.fp, "pc-abc");

  const codeOnly = parsePairingQr("mnbv 6789");
  assert.equal(codeOnly.ok, true);
  assert.equal(codeOnly.code, "MNBV6789");
  assert.equal(codeOnly.host, null);

  assert.equal(parsePairingQr('{"v":2,"code":"ABCD2345"}').ok, false);
  assert.equal(parsePairingQr("12345").ok, false);
  assert.equal(parsePairingQr("INVALID1").ok, false);
});

test("안드로이드에서 코드를 직접 입력할 때 PC의 내장 연결 주소를 쓴다", () => {
  const expected = { host: "home-pc.tail1234.ts.net", port: 7420 };
  assert.deepEqual(parseTailnetAddress(expected.host), expected);
  assert.deepEqual(parseTailnetAddress(`http://${expected.host}:7420/`), expected);
  assert.equal(parseTailnetAddress(`http://${expected.host}:1234`), null);
  assert.equal(parseTailnetAddress(`http://${expected.host}/different`), null);
  assert.equal(parseTailnetAddress("127.0.0.1:7420"), null);
});

test("SSE 파서는 분할 청크와 CRLF, resync 이벤트를 정확히 파싱한다", () => {
  const events = [];
  let rem = "";
  rem = parseSseBuffer(rem + "id: 10\r\nevent: message.delta\r\ndata: {\"text\":\"안", (e) => events.push(e));
  assert.equal(events.length, 0);
  rem = parseSseBuffer(rem + "녕\"}\r\n\r\nid: 11\nevent: resync\ndata: {}\n\n", (e) => events.push(e));
  assert.equal(rem, "");
  assert.equal(events.length, 2);
  assert.deepEqual(events[0], { id: "10", event: "message.delta", data: { text: "안녕" } });
  assert.deepEqual(events[1], { id: "11", event: "resync", data: {} });
});

test("모바일 마크다운 렌더러는 안전 링크만 허용하고 XSS를 차단한다", () => {
  class Node {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.dataset = {};
      this.textContent = "";
    }
    append(...items) {
      this.children.push(...items);
    }
    replaceChildren(...items) {
      this.children = [...items];
    }
  }
  const doc = {
    createElement: (tag) => new Node(tag),
    createTextNode: (text) => ({ text }),
  };
  const host = new Node("div");
  renderMarkdownInto(
    host,
    "**굵게** `code` [안전](https://example.com) [위험](javascript:alert(1))\n\n```js\nconst x = 1;\n```",
    doc
  );
  assert.equal(host.children.length, 2);
  assert.equal(host.children[0].tag, "p");
  assert.equal(host.children[1].tag, "pre");
  const links = host.children[0].children.filter((node) => node.tag === "a");
  assert.equal(links.length, 1);
  assert.equal(links[0].href, "https://example.com");
});

test("상태 스토어는 스트리밍 델타, 턴 상태, 승인 요청/해제를 일관되게 반영한다", () => {
  const store = createRemoteState();
  store.setRooms([
    { id: "r1", title: "방1", updatedAt: 100, busy: false, unread: 2 },
    { id: "r2", title: "방2", updatedAt: 200, busy: false, unread: 0 },
  ]);
  assert.deepEqual(store.getState().rooms.map((r) => r.id), ["r2", "r1"]);

  store.setActiveRoom("r1");
  assert.equal(store.getState().rooms.find((r) => r.id === "r1").unread, 0);

  store.applyEvent({
    id: "1",
    event: "message.added",
    data: { message: { id: "m1", sessionId: "r1", author: "agy", authorName: "젬", text: "안", ts: 10, status: "streaming" } },
  });
  store.applyEvent({
    id: "2",
    event: "message.delta",
    data: { sessionId: "r1", messageId: "m1", text: "녕!" },
  });
  assert.equal(store.getState().messagesByRoom.r1[0].text, "안녕!");

  store.applyEvent({
    id: "3",
    event: "message.done",
    data: { message: { id: "m1", sessionId: "r1", author: "agy", authorName: "젬", text: "안녕! 완료", ts: 10, status: "done" } },
  });
  assert.equal(store.getState().messagesByRoom.r1[0].status, "done");

  store.applyEvent({
    id: "4",
    event: "approval.requested",
    data: { approvalId: "a1", sessionId: "r1", agent: "codex", summary: "테스트 실행", detail: "npm test" },
  });
  assert.equal(store.getState().approvals.length, 1);

  store.applyEvent({
    id: "5",
    event: "approval.resolved",
    data: { approvalId: "a1", decision: "approve" },
  });
  assert.equal(store.getState().approvals.length, 0);
});

test("모의 서버와 프로토콜 클라이언트 E2E: 페어링·방·멱등 전송·SSE 스트리밍·승인·리플레이·401/429", async (t) => {
  const mock = createMockRemoteServer({ port: 0, streamDelayMs: 15, pingIntervalMs: 60_000, pairingCode: "ABCD2345" });
  const info = await mock.start();
  t.after(() => mock.close());

  // 정적 파일 서빙 확인
  const htmlRes = await fetch(`${info.url}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /id="view-pair"/);
  assert.match(html, /id="view-rooms"/);
  assert.match(html, /id="view-chat"/);

  let unauthorizedCount = 0;
  const client = createRemoteClient({
    baseUrl: info.url,
    onUnauthorized: () => { unauthorizedCount += 1; },
  });

  // 1. 무인증 health
  const health = await client.health();
  assert.equal(health.ok, true);
  assert.equal(health.version, "1.8.0");

  // 2. 무인증 /v1/rooms -> 401
  await assert.rejects(() => client.listRooms(), (err) => err.status === 401);
  assert.equal(unauthorizedCount, 1);

  // 3. 페어링 성공 + 일회용 코드 재사용 차단
  const paired = await client.pair({ code: "ABCD2345", deviceName: "Galaxy Test" });
  assert.ok(paired.token.length >= 40);
  assert.ok(paired.deviceId);
  await assert.rejects(() => client.pair({ code: "ABCD2345", deviceName: "Again" }), (err) => err.status === 400);

  client.setToken(paired.token);

  // 4. 방 목록 & 메시지 조회
  const { rooms } = await client.listRooms();
  assert.ok(rooms.length >= 2);
  const roomId = rooms[0].id;
  const { messages } = await client.listMessages(roomId, { limit: 1 });
  assert.equal(messages.length, 1);

  // 5. SSE 연결 + 멱등 메시지 전송 + 스트리밍 + 승인
  const store = createRemoteState();
  store.setRooms(rooms);
  const receivedEvents = [];
  let resyncCount = 0;
  const stream = client.connectEvents({
    onEvent: (evt) => {
      receivedEvents.push(evt);
      store.applyEvent(evt);
    },
    onResync: () => { resyncCount += 1; },
  });
  t.after(() => stream.close());

  await waitFor(() => receivedEvents.length >= 0);

  const first = await client.sendMessage(roomId, { text: "승인 테스트 해줘", clientId: "same-client-id" });
  const duplicate = await client.sendMessage(roomId, { text: "승인 테스트 해줘", clientId: "same-client-id" });
  assert.equal(first.message.id, duplicate.message.id, "clientId가 같으면 멱등 응답해야 한다");

  // 승인 요청 수신 및 승인 처리
  const approval = await waitFor(() => store.getState().approvals[0]);
  await client.respondApproval(approval.approvalId, "approve");
  await waitFor(() => store.getState().approvals.length === 0);

  // 스트리밍 완료 메시지 수신 확인
  const doneAgentMsg = await waitFor(() =>
    (store.getState().messagesByRoom[roomId] || []).find((m) => m.author !== "user" && m.status === "done")
  );
  assert.match(doneAgentMsg.text, /확인했어요/);

  // 6. cancel 엔드포인트 확인
  const cancelRes = await client.cancelRoom(roomId);
  assert.equal(cancelRes.ok, true);

  // 7. ?since= 재연결 리플레이 확인
  const lastId = Number(stream.getLastEventId());
  assert.ok(lastId > 2);
  const replayEvents = [];
  const replayStream = client.connectEvents({
    since: String(lastId - 2),
    onEvent: (evt) => replayEvents.push(evt),
  });
  t.after(() => replayStream.close());
  await waitFor(() => replayEvents.length >= 2);

  // 8. 오래된 since -> resync 이벤트 확인 (501개 이벤트 밀어넣기)
  for (let i = 0; i < 505; i += 1) {
    mock.broadcast("room.updated", { room: rooms[0] });
  }
  let forcedResync = 0;
  const staleStream = client.connectEvents({
    since: "1",
    onResync: () => { forcedResync += 1; },
  });
  t.after(() => staleStream.close());
  await waitFor(() => forcedResync >= 1);

  // 9. 실패 5회 후 429 속도 제한 확인 (앞선 재사용 실패 1회 포함해 4회 추가)
  for (let i = 0; i < 4; i += 1) {
    await assert.rejects(() => client.pair({ code: "ZZZZ2222", deviceName: "Bad" }), (err) => err.status === 400);
  }
  await assert.rejects(() => client.pair({ code: "ZZZZ2222", deviceName: "Bad" }), (err) => err.status === 429);

  // 10. 토큰 폐기 후 401 확인
  mock.revokeAllTokens();
  await assert.rejects(() => client.listRooms(), (err) => err.status === 401);
  assert.ok(unauthorizedCount >= 2);
  assert.equal(resyncCount >= 0, true);
});

test("v2 마크다운은 제목·인용·표·코드 복사 헤더를 안전하게 렌더링한다", () => {
  class Node {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.dataset = {};
      this.textContent = "";
    }
    append(...items) {
      this.children.push(...items);
    }
    replaceChildren(...items) {
      this.children = [...items];
    }
  }
  const doc = {
    createElement: (tag) => new Node(tag),
    createTextNode: (text) => ({ text }),
  };
  const host = new Node("div");
  renderMarkdownInto(
    host,
    [
      "## 제목",
      "",
      "> 인용 문구",
      "",
      "| 이름 | 역할 |",
      "| --- | --- |",
      "| 젬 | UI |",
      "",
      "```ts",
      "const a = 1;",
      "```",
    ].join("\n"),
    doc
  );
  assert.deepEqual(
    host.children.map((node) => node.tag),
    ["h2", "blockquote", "div", "pre"]
  );
  const table = host.children[2].children[0];
  assert.equal(table.tag, "table");
  const pre = host.children[3];
  const copyBtn = pre.children[0].children[1];
  assert.equal(copyBtn.dataset.copyCode, "const a = 1;");
});

test("모바일 마크다운은 짧은 구분선(|-|-|), 정렬, 인라인 코드 파이프, 멘션을 표로 정확히 렌더링한다", () => {
  class Node {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.dataset = {};
      this.textContent = "";
    }
    append(...items) {
      this.children.push(...items);
    }
    replaceChildren(...items) {
      this.children = [...items];
    }
  }
  const doc = {
    createElement: (tag) => new Node(tag),
    createTextNode: (text) => ({ text }),
  };
  const host = new Node("div");
  renderMarkdownInto(
    host,
    [
      "**장면 구성**",
      "| 시간 | 내용 |",
      "|-|:-:|",
      "| 0~3초 | `approve|deny` 처리 및 @클 호출 |",
      "| 3~9초 | 파이프\\|이스케이프 |",
    ].join("\n"),
    doc
  );
  assert.deepEqual(
    host.children.map((node) => node.tag),
    ["p", "div"]
  );
  const table = host.children[1].children[0];
  assert.equal(table.tag, "table");
  const headCells = table.children[0].children[0].children;
  assert.equal(headCells.length, 2);
  assert.equal(headCells[1].className, "rm-align-center");
  const bodyRows = table.children[1].children;
  assert.equal(bodyRows.length, 2);
  assert.equal(bodyRows[0].children.length, 2);
  assert.equal(bodyRows[0].children[1].children.some((n) => n.tag === "code" && n.textContent === "approve|deny"), true);
  assert.equal(bodyRows[0].children[1].children.some((n) => n.className === "rm-mention" && n.textContent === "@클"), true);
  assert.equal(bodyRows[1].children[1].children[0].text, "파이프|이스케이프");
});

test("v2 이모티콘 경로 생성과 도구 단계(step.updated) 상태 스토어 동작 확인", () => {
  assert.equal(
    emoticonAssetPath({ folder: "claude", file: "검토완료.png" }),
    `v1/assets/emoticons/new/claude/${encodeURIComponent("검토완료.webp")}`
  );
  assert.equal(
    emoticonAssetPath({ folder: "claude", file: "검토완료.png", url: "v1/assets/emoticons/classic/claude/test.png" }),
    "v1/assets/emoticons/classic/claude/test.png"
  );
  assert.equal(emoticonAssetPath({ folder: "claude", file: "../secret.png" }), null);
  for (const folder of ["gpt", "claude", "gemini", "deepseek", "exaone", "nokryong", "pepper", "songyi"]) {
    for (const pack of ["classic", "new"]) {
      assert.equal(emoticonAssetPath({ folder, pack, file: "하트.png" }),
        `v1/assets/emoticons/new/${folder}/${encodeURIComponent("하트.webp")}`);
    }
  }

  const store = createRemoteState();
  store.applyEvent({
    id: "1",
    event: "step.updated",
    data: { sessionId: "r1", agent: "agy", step: { id: "s1", toolName: "read_file", state: "active", summary: "a.js" } },
  });
  assert.equal(store.getState().stepsByRoom.r1.agy.length, 1);
  assert.equal(store.getState().stepsByRoom.r1.agy[0].state, "active");

  store.applyEvent({
    id: "2",
    event: "step.updated",
    data: { sessionId: "r1", agent: "agy", step: { id: "s1", toolName: "read_file", state: "done", summary: "a.js" } },
  });
  assert.equal(store.getState().stepsByRoom.r1.agy[0].state, "done");

  store.applyEvent({
    id: "3",
    event: "message.done",
    data: { message: { id: "m10", sessionId: "r1", author: "agy", authorName: "젬", text: "완료", ts: 50, status: "done" } },
  });
  assert.equal(store.getState().stepsByRoom.r1.agy, undefined);
  assert.equal(store.getState().messagesByRoom.r1[0].steps.length, 1);
});

test("v2 E2E: 프로젝트·방 생성/설정·이미지 업로드·답장·기억·이모티콘 자산", async (t) => {
  const mock = createMockRemoteServer({ port: 0, streamDelayMs: 10, pingIntervalMs: 60_000, pairingCode: "WXYZ2345" });
  const info = await mock.start();
  t.after(() => mock.close());

  const client = createRemoteClient({ baseUrl: info.url });
  const paired = await client.pair({ code: "WXYZ2345", deviceName: "Pixel Test" });
  client.setToken(paired.token);

  // 1. 프로젝트 조회 및 새 방 생성
  const { projects } = await client.listProjects();
  assert.ok(projects.length >= 1);
  const created = await client.createRoom({ projectId: projects[0].id, title: "모바일 v2 방" });
  assert.equal(created.room.title, "모바일 v2 방");
  assert.equal(created.room.projectId, projects[0].id);

  // 2. 방 설정 변경 (이름, 권한 모드, 에이전트 토글)
  const patched = await client.updateRoom(created.room.id, {
    title: "수정된 방",
    permissionMode: "workspace-write",
    agentId: "claude",
    enabled: false,
  });
  assert.equal(patched.room.title, "수정된 방");
  assert.equal(patched.room.permissionMode, "workspace-write");
  assert.equal(patched.room.agents.find((a) => a.id === "claude").enabled, false);

  // 3. 이미지 첨부 업로드 + 인증 fetchBlobUrl + 이미지 단독 메시지 + 답장
  const pngBytes = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const uploaded = await client.uploadAttachment(created.room.id, {
    name: "photo.png",
    mime: "image/png",
    dataBase64: pngBytes.toString("base64"),
  });
  assert.equal(uploaded.attachment.isImage, true);
  assert.match(uploaded.attachment.url, /^v1\/rooms\//);

  const blobUrl = await client.fetchBlobUrl(uploaded.attachment.url, { auth: true });
  assert.ok(typeof blobUrl === "string" && blobUrl.length > 0);
  client.revokeBlobUrls();

  const imgMsg = await client.sendMessage(created.room.id, {
    text: "",
    attachmentIds: [uploaded.attachment.id],
    replyTo: { messageId: "m-1", author: "agy", authorType: "agent", excerpt: "이전 메시지" },
  });
  assert.equal(imgMsg.message.attachments.length, 1);
  assert.equal(imgMsg.message.replyTo.messageId, "m-1");

  // 4. 기억 조회 + 삭제
  const userMem = await client.listMemories({ scope: "user" });
  assert.ok(userMem.memories.length >= 1);
  const targetMem = userMem.memories[0];
  const delRes = await client.deleteMemory(targetMem.id, { scope: "user", rev: targetMem.rev });
  assert.equal(delRes.ok, true);
  const afterDel = await client.listMemories({ scope: "user" });
  assert.equal(afterDel.memories.some((m) => m.id === targetMem.id), false);

  // 5. 이모티콘 및 번들 아바타 정적 경로 확인
  const avatarRes = await fetch(`${info.url}/avatar-gemini.png`);
  assert.equal(avatarRes.status, 200);
  assert.equal(avatarRes.headers.get("content-type"), "image/png");
  const sharedAvatar = await fetch(info.url + "/v1/assets/avatars/gemini.png");
  assert.deepEqual(await avatarRes.arrayBuffer(), await sharedAvatar.arrayBuffer());
  const bundledEmoteRes = await fetch(`${info.url}/emote-gemini-reviewed.webp`);
  assert.equal(bundledEmoteRes.status, 200);
  const emotePath = emoticonAssetPath({ folder: "gemini", file: "검토완료.png" });
  const emoteRes = await fetch(`${info.url}/${emotePath}`);
  assert.equal(emoteRes.status, 200);
  const extraAvatar = await fetch(`${info.url}/v1/assets/avatars/nokryong.png`);
  assert.equal(extraAvatar.status, 200);
  const heart = emoticonAssetPath({ folder: "nokryong", file: "하트.png", pack: "classic" });
  const extraEmote = await fetch(`${info.url}/${heart}`);
  assert.equal(extraEmote.headers.get("content-type"), "image/webp");
});

test("멀티 PC 레지스트리는 기존 단일 세션을 마이그레이션하고 여러 PC 추가·전환·삭제를 유지한다", () => {
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };

  // 1. v1 단일 세션 자동 마이그레이션
  storage.setItem(STORAGE_KEY_V1, JSON.stringify({
    pcId: "pc-home",
    pcName: "soon-desktop",
    host: "soon-desktop.tail123.ts.net",
    port: 7420,
    token: "tok-home-1",
    deviceId: "dev-1",
  }));
  let reg = loadPcRegistry(storage);
  assert.equal(reg.pcs.length, 1);
  assert.equal(reg.activeKey, "pc-home");
  assert.ok(storage.getItem(STORAGE_KEY_V2));

  // 2. 두 번째 PC 추가
  reg = upsertPcRecord(reg, {
    pcId: "pc-vm",
    pcName: "SOON_VM_WIN",
    host: "soon-vm-win.tail123.ts.net",
    port: 7420,
    token: "tok-vm-1",
    deviceId: "dev-2",
  });
  savePcRegistry(storage, reg);
  assert.equal(reg.pcs.length, 2);
  assert.equal(reg.activeKey, "pc-vm");

  // 3. 같은 PC 재연결 시 중복 없이 토큰만 갱신
  reg = upsertPcRecord(reg, {
    pcId: "pc-home",
    pcName: "soon-desktop",
    host: "soon-desktop.tail123.ts.net",
    port: 7420,
    token: "tok-home-2",
    deviceId: "dev-1b",
  });
  assert.equal(reg.pcs.length, 2);
  assert.equal(reg.pcs.find((p) => p.pcId === "pc-home").token, "tok-home-2");
  assert.equal(reg.activeKey, "pc-home");

  // 4. 한 대 삭제하면 남은 PC로 자동 전환
  reg = removePcRecord(reg, "pc-home");
  savePcRegistry(storage, reg);
  assert.equal(reg.pcs.length, 1);
  assert.equal(reg.activeKey, "pc-vm");

  // 5. 상태 스토어 피어 온라인/오프라인 상태 반영
  const store = createRemoteState();
  store.setPcs(reg.pcs, reg.activeKey);
  store.setTailnetPeers([
    { host: "soon-desktop.tail123.ts.net", online: false },
    { host: "soon-vm-win.tail123.ts.net", online: true },
  ]);
  assert.equal(store.getState().tailnetPeers["soon-desktop.tail123.ts.net"], false);
  assert.equal(store.getState().tailnetPeers["soon-vm-win.tail123.ts.net"], true);
});

test("a phone reuses a private pairing key for the same PC and uses separate keys for other PCs", () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  const first = getPairingKey(storage, "pc-one");
  assert.match(first, /^[0-9a-f]{64}$/u);
  assert.equal(getPairingKey(storage, "pc-one"), first);
  assert.notEqual(getPairingKey(storage, "pc-two"), first);
});

test("v3 E2E: 사용량·검색·스킬·대기열·토론·작업기록·모델/추론 강도 설정", async (t) => {
  const mock = createMockRemoteServer({ port: 0, streamDelayMs: 10, pingIntervalMs: 60_000, pairingCode: "ABCD6789" });
  const info = await mock.start();
  t.after(() => mock.close());

  const client = createRemoteClient({ baseUrl: info.url });
  const paired = await client.pair({ code: "ABCD6789", deviceName: "Phone v3" });
  client.setToken(paired.token);

  const usage = await client.getUsage();
  assert.ok(usage.providers.some((p) => p.id === "codex" && p.remaining === 62));

  const search = await client.searchMessages("모바일");
  assert.ok(search.results.length >= 1);

  const { rooms } = await client.listRooms();
  const roomId = rooms[0].id;
  const detailed = await client.getRoom(roomId);
  assert.ok(Array.isArray(detailed.room.providers) && detailed.room.providers.length >= 1);

  const patched = await client.updateRoom(roomId, { agentId: "codex", model: "gpt-5.4", effort: "high" });
  assert.equal(patched.room.agents.find((a) => a.id === "codex").model, "gpt-5.4");
  assert.equal(patched.room.agents.find((a) => a.id === "codex").effort, "high");

  const skills = await client.listSkills(roomId);
  assert.equal(skills.skills[0].name, "release");
  const sent = await client.sendMessage(roomId, { text: "배포 진행해줘", skillIds: [skills.skills[0].id] });
  assert.ok(sent.message.id);

  const turns = await client.getTurns(roomId);
  assert.equal(turns.turns.queue[0].turnId, "t-1");
  assert.equal((await client.cancelTurn(roomId, "t-1")).ok, true);
  assert.equal((await client.interjectRoom(roomId)).result, true);
  assert.equal((await client.startDiscussion(roomId, ["claude", "codex"])).ok, true);

  const traces = await client.listTraces(roomId);
  assert.equal(traces.traces.length, 1);
  const page = await client.readTrace(roomId, traces.traces[0].id);
  assert.equal(page.events[0].tool, "shell");

  const store = createRemoteState();
  store.applyEvent({ id: "10", event: "turns.updated", data: { sessionId: roomId, turns: turns.turns } });
  store.applyEvent({ id: "11", event: "usage.updated", data: { providers: usage.providers } });
  assert.equal(store.getState().turnStateByRoom[roomId].queue.length, 1);
  assert.equal(store.getState().usageProviders.length, 2);
});

test("분리된 remote-web 스타일시트와 모듈 스크립트는 모두 index.html에 연결되고 평탄 경로로 로드된다", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = path.join(__dirname, "..", "src", "remote-web");
  const html = fs.readFileSync(path.join(dir, "index.html"), "utf8");
  const cssFiles = [...html.matchAll(/href="\.\/([^"]+\.css)"/g)].map((m) => m[1]);
  const jsFiles = [...html.matchAll(/src="\.\/([^"]+\.js)"/g)].map((m) => m[1]);
  assert.ok(cssFiles.length >= 2);
  assert.ok(jsFiles.includes("app.js"));
  for (const file of [...cssFiles, ...jsFiles]) {
    assert.match(file, /^[A-Za-z0-9][A-Za-z0-9._-]*$/, file);
    assert.equal(fs.existsSync(path.join(dir, file)), true, file);
  }
  assert.equal(typeof require("../src/remote-web/app-ui").createRemoteUi, "function");
  assert.equal(typeof require("../src/remote-web/app-rooms").createRemoteRooms, "function");
  assert.equal(typeof require("../src/remote-web/app-room-settings").createRemoteRoomSettings, "function");
  assert.equal(typeof require("../src/remote-web/app-chat-render").createRemoteChatRender, "function");
  assert.equal(typeof require("../src/remote-web/app-sheets").createRemoteSheets, "function");
  assert.equal(typeof require("../src/remote-web/app-workspace").createRemoteWorkspace, "function");
  assert.equal(typeof require("../src/remote-web/app-connection").createRemoteConnection, "function");
});
