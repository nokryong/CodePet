const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { encodeQrMatrix, renderQrSvgElement } = require("../src/qr-svg");
const { mountRemoteAccessSettings, formatCountdown, formatCode } = require("../src/settings-remote-access");

class FakeTextNode {
  constructor(text) {
    this.textContent = String(text);
  }
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.id = "";
    this.className = "";
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.type = "";
  }
  get textContent() {
    return this.children.map((child) => child.textContent).join("");
  }
  set textContent(value) {
    this.children = value === "" || value == null ? [] : [new FakeTextNode(value)];
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  append(...nodes) {
    for (const node of nodes) {
      this.children.push(typeof node === "string" ? new FakeTextNode(node) : node);
    }
  }
  appendChild(node) {
    this.children.push(node);
    return node;
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  dispatchEvent(type, event = {}) {
    const payload = { type, target: this, preventDefault() {}, ...event };
    for (const listener of this.listeners.get(type) || []) listener(payload);
  }
  matches(selector) {
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    if (selector.startsWith(".")) return this.className.split(/\s+/).includes(selector.slice(1));
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }
  querySelectorAll(selector, out = []) {
    for (const child of this.children) {
      if (child instanceof FakeElement) {
        if (child.matches(selector)) out.push(child);
        child.querySelectorAll(selector, out);
      }
    }
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function createFixture() {
  const doc = {
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    createElementNS(_ns, tag) {
      return new FakeElement(tag, doc);
    },
  };
  const section = doc.createElement("fieldset");
  section.id = "remote-access-section";
  const toggle = doc.createElement("input");
  toggle.id = "remote-access-toggle";
  toggle.type = "checkbox";
  const summary = doc.createElement("small");
  summary.id = "remote-access-summary";
  const desktop = doc.createElement("button");
  desktop.id = "remote-desktop-open";
  const dialog = doc.createElement("div");
  dialog.id = "remote-access-dialog";
  const statusEl = doc.createElement("div");
  statusEl.id = "remote-access-status";
  const pairing = doc.createElement("div");
  pairing.id = "remote-access-pairing";
  const devices = doc.createElement("div");
  devices.id = "remote-access-devices";
  section.append(toggle, summary, desktop, dialog, statusEl, pairing, devices);
  return { doc, section, toggle, summary, desktop, dialog, statusEl, pairing, devices };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("QR 인코더는 표준 파인더·타이밍·다크 모듈·SVG 경로를 생성한다", () => {
  const payload = JSON.stringify({
    v: 1,
    host: "codepet-home.tail1234.ts.net",
    port: 7420,
    code: "ABCD2345",
    fp: "pc-12345678",
  });
  const qr = encodeQrMatrix(payload);
  assert.ok(qr.version >= 4 && qr.version <= 10);
  assert.equal(qr.size, 17 + qr.version * 4);
  // 좌상단 파인더 패턴 7x7 중심과 외곽 검증
  assert.equal(qr.modules[0][0], 1);
  assert.equal(qr.modules[0][6], 1);
  assert.equal(qr.modules[1][1], 0);
  assert.equal(qr.modules[3][3], 1);
  // 다크 모듈 (size - 8, 8)
  assert.equal(qr.modules[qr.size - 8][8], 1);
  // 타이밍 패턴 (row 6, col 8..size-9)
  assert.equal(qr.modules[6][8], 1);
  assert.equal(qr.modules[6][9], 0);

  const { doc } = createFixture();
  const svg = renderQrSvgElement(payload, doc);
  assert.equal(svg.tagName, "SVG");
  assert.equal(svg.children.length, 2);
  assert.ok(svg.children[1].getAttribute("d").includes("M4,4h1v1h-1z"));
});

test("원격 페어링 QR은 타이밍 선을 지나는 정렬 패턴을 유지한다", () => {
  const payload = JSON.stringify({
    v: 1,
    host: "codepet-a12b3c4d.tail01234.ts.net",
    port: 7420,
    code: "ABCD2345",
    fp: "26b8d413-24cb-4a81-8ff5-743756eacd12",
  });
  const { version, modules } = encodeQrMatrix(payload);
  assert.equal(version, 8);
  const alignment = [
    [1, 1, 1, 1, 1],
    [1, 0, 0, 0, 1],
    [1, 0, 1, 0, 1],
    [1, 0, 0, 0, 1],
    [1, 1, 1, 1, 1],
  ];
  for (const [row, col] of [[6, 24], [24, 6]]) {
    const pattern = modules.slice(row - 2, row + 3).map(line => Array.from(line.slice(col - 2, col + 3)));
    assert.deepEqual(pattern, alignment);
  }
});

test("원격 접속 설정 UI는 켜기·Tailscale 로그인·QR/코드/카운트다운·기기 해제·끄기 확인을 처리한다", async () => {
  const { section, toggle, desktop, dialog, statusEl, pairing, devices } = createFixture();
  const calls = { enable: 0, disable: [], startPairing: 0, cancelPairing: 0, revoke: [], openLogin: 0, openDesktop: 0 };
  let statusHandler = null;
  let unsubscribed = false;
  const baseNow = 1796613000000;

  let current = {
    enabled: false,
    running: false,
    readOnly: false,
    pcId: "pc-1",
    pcName: "HomePC",
    bridgePort: null,
    tailnet: null,
    pairing: null,
    devices: [],
    error: null,
  };

  const api = {
    async getStatus() {
      return { ok: true, ...current };
    },
    async enable() {
      calls.enable += 1;
      current = {
        ...current,
        enabled: true,
        running: true,
        bridgePort: 45123,
        tailnet: {
          state: "NeedsLogin",
          host: null,
          login: null,
          authUrl: "https://login.tailscale.com/a/abc123",
        },
      };
      return { ok: true, ...current };
    },
    async disable(options) {
      calls.disable.push(options);
      current = { ...current, enabled: false, running: false, tailnet: null, pairing: null, devices: options.forgetDevices ? [] : current.devices };
      return { ok: true, ...current };
    },
    async startPairing() {
      calls.startPairing += 1;
      current = {
        ...current,
        pairing: {
          code: "ABCD2345",
          expiresAt: baseNow + 295_000,
          qr: JSON.stringify({ v: 1, host: "home.tail.ts.net", port: 7420, code: "ABCD2345", fp: "pc-1" }),
        },
      };
      return { ok: true, ...current };
    },
    async cancelPairing() {
      calls.cancelPairing += 1;
      current = { ...current, pairing: null };
      return { ok: true, ...current };
    },
    async setAutoApproveAccess(deviceId, enabled) {
      current = { ...current, devices: current.devices.map(d => d.id === deviceId ? { ...d, canEnableAutoApprove: enabled } : d) };
      return { ok: true, ...current };
    },
    async revoke(deviceId) {
      calls.revoke.push(deviceId);
      current = { ...current, devices: current.devices.filter((d) => d.id !== deviceId) };
      return { ok: true, ...current };
    },
    async openLogin() {
      calls.openLogin += 1;
      return { ok: true };
    },
    async openDesktop() {
      calls.openDesktop += 1;
      return { ok: true };
    },
    onStatus(fn) {
      statusHandler = fn;
      return () => { unsubscribed = true; };
    },
  };

  const controller = mountRemoteAccessSettings(section, {
    api,
    now: () => baseNow,
    formatDateTime: () => "12-07 12:30",
  });
  await flush();
  assert.equal(toggle.checked, false);
  assert.equal(desktop.disabled, false);
  desktop.dispatchEvent("click");
  await flush();
  assert.equal(calls.openDesktop, 1);
  assert.equal(calls.enable, 0);

  // 1. 켜기 -> Tailscale 로그인 버튼 표시 및 클릭
  toggle.checked = true;
  toggle.dispatchEvent("change");
  await flush();
  assert.equal(calls.enable, 1);
  const loginBtn = statusEl.querySelector(".remote-open-login-btn");
  assert.ok(loginBtn);
  loginBtn.dispatchEvent("click");
  await flush();
  assert.equal(calls.openLogin, 1);

  // 2. 로그인 완료 이벤트 수신 -> 로그인 버튼 숨김
  current = {
    ...current,
    tailnet: { state: "Running", host: "home.tail.ts.net", login: "nokryong@github", authUrl: null },
    devices: [{ id: "dev-1", name: "Galaxy S25", createdAt: baseNow - 60_000, lastSeenAt: baseNow, connected: true }],
  };
  statusHandler(current);
  assert.equal(statusEl.querySelector(".remote-open-login-btn"), null);
  assert.match(statusEl.textContent, /nokryong@github/);

  // 3. 새 기기 연결(QR) -> SVG QR + 8자리 코드 + 남은 시간 표시
  pairing.querySelector(".remote-start-pairing-btn").dispatchEvent("click");
  await flush();
  assert.equal(calls.startPairing, 1);
  assert.ok(pairing.querySelector("svg"));
  assert.equal(pairing.querySelector(".remote-pairing-code").textContent, "ABCD-2345");
  assert.match(pairing.querySelector(".remote-pairing-countdown").textContent, /04:55/);

  // 4. 짝짓기 취소
  pairing.querySelector(".remote-cancel-pairing-btn").dispatchEvent("click");
  await flush();
  assert.equal(calls.cancelPairing, 1);

  // 5. 연결된 기기 목록 + 연결 해제
  assert.match(devices.textContent, /Galaxy S25/);
  assert.match(devices.textContent, /현재 접속 중/);
  assert.match(devices.textContent, /연결 등록: 12-07 12:30/);
  assert.match(devices.textContent, /최근 접속: 12-07 12:30/);
  const previous = globalThis.codepetDialog;
  const ask = (answer) => { globalThis.codepetDialog = { confirm: async (prompt) => answer(prompt) }; };
  try {
    const access = () => devices.querySelector(".remote-device-approval");
    assert.equal(access().checked, false);
    ask(() => false);
    access().checked = true;
    access().dispatchEvent("change");
    await flush();
    assert.equal(access().checked, false);
    ask(prompt => prompt.includes("Galaxy S25"));
    access().checked = true;
    access().dispatchEvent("change");
    await flush();
    assert.equal(current.devices[0].canEnableAutoApprove, true);
    ask(() => { throw new Error("Disabling access should not prompt."); });
    access().checked = false;
    access().dispatchEvent("change");
    await flush();
    assert.equal(current.devices[0].canEnableAutoApprove, false);
  } finally {
    if (previous === undefined) delete globalThis.codepetDialog;
    else globalThis.codepetDialog = previous;
  }
  devices.querySelector(".remote-revoke-btn").dispatchEvent("click");
  await flush();
  assert.deepEqual(calls.revoke, ["dev-1"]);

  // 6. 기기가 남아 있을 때 끄기 -> forgetDevices 확인창 표시
  statusHandler({
    ...current,
    devices: [{ id: "dev-2", name: "Pixel", createdAt: baseNow, lastSeen: baseNow }],
  });
  toggle.checked = false;
  toggle.dispatchEvent("change");
  assert.equal(dialog.hidden, false);
  const forgetBox = dialog.querySelector(".remote-forget-devices");
  forgetBox.checked = true;
  forgetBox.dispatchEvent("change");
  dialog.querySelector(".button-danger").dispatchEvent("click");
  await flush();
  assert.deepEqual(calls.disable, [{ forgetDevices: true }]);

  assert.equal(formatCountdown(65_000), "01:05");
  assert.equal(formatCode("abcd2345"), "ABCD-2345");

  controller.dispose();
  assert.equal(unsubscribed, true);
});

test("설정 HTML·CSS·JS와 채팅 임베드 HTML에 원격 접속 섹션과 QR 스크립트가 연결되어 있다", () => {
  const settingsHtml = fs.readFileSync(path.join(__dirname, "..", "src", "settings.html"), "utf8");
  const chatHtml = fs.readFileSync(path.join(__dirname, "..", "src", "chat.html"), "utf8");
  const settingsJs = fs.readFileSync(path.join(__dirname, "..", "src", "settings.js"), "utf8");
  const settingsCss = fs.readFileSync(path.join(__dirname, "..", "src", "settings.css"), "utf8");

  assert.match(settingsHtml, /id="remote-access-section"/);
  assert.match(settingsHtml, /id="remote-access-toggle"/);
  assert.match(settingsHtml, /id="remote-desktop-open"/);
  assert.match(settingsHtml, /src="\.\/qr-svg\.js"/);
  assert.match(settingsHtml, /src="\.\/settings-remote-access\.js"/);
  assert.match(chatHtml, /src="\.\/qr-svg\.js"/);
  assert.match(chatHtml, /src="\.\/settings-remote-access\.js"/);
  assert.match(settingsJs, /mountRemoteAccessSettings/);
  assert.match(settingsCss, /\.remote-pairing-card\s*\{/);
});
