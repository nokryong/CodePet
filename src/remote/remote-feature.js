const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { RemoteAuth } = require("./remote-auth");
const { RemoteBridge } = require("./remote-bridge");
const { DeviceRoom } = require("./device-room");

// 설정에서 켜고 끄는 원격 접속 기능 묶음입니다.
// 원격 창구(브리지)와 tsnet 사이드카를 함께 시작하고 멈춥니다.
// 사이드카는 선택 사항이며, 없으면 PC 안(127.0.0.1)에서만 접속할 수 있습니다.

const TAILNET_PORT = 7420;

function createRemoteFeature({
  dir,
  api,
  getConfig = () => ({}),
  setConfig = () => {},
  readOnly = () => false,
  version = "",
  pcName = os.hostname(),
  staticDir = path.join(__dirname, "..", "remote-web"),
  staticFiles = {
    "/ui-messages.js": path.join(__dirname, "..", "ui-messages.js"),
    "/ui-i18n.js": path.join(__dirname, "..", "ui-i18n.js"),
  },
  createSidecar = null,
  onStatus = () => {},
  log = () => {},
} = {}) {
  const auth = new RemoteAuth({ dir, readOnly });
  let bridge = null;
  let sidecar = null;
  let sidecarState = null;
  let starting = null;
  let lastError = null;
  let room = null;
  let syncTimer = null;
  function deviceRoom() {
    if (!api.deviceAgents || readOnly()) throw new Error("기기간 대화를 사용할 수 없어요.");
    if (!room) {
      // A local member can join before the first phone pairing.
      if (!fs.existsSync(auth.file)) auth.save();
      room = new DeviceRoom({
        dir, pcId: auth.pcId, pcName, agents: api.deviceAgents, run: api.deviceRun,
        prepare: api.prepareDeviceChat, onChange: api.deviceRoomChanged,
        ownerActive: id => auth.listDevices().some(device => device.id === id),
        transport: async (host, packet) => {
          const response = await sidecar?.requestDesktop?.(`/pc/${host}/v1/device-room/sync`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify(packet), signal: AbortSignal.timeout(9000),
          });
          if (!response?.ok) throw new Error("기기 연결 대기 중");
          return response.json();
        },
      });
    }
    return room;
  }

  const sync = () => {
    if (!api.deviceAgents || !sidecar || !room && !fs.existsSync(path.join(dir, "device-room.json"))) return;
    try { void deviceRoom().tick().catch(error => log("device room", error.message)); }
    catch (error) { log("device room", error.message); }
  };

  function status() {
    const pairing = auth.pairingStatus();
    const host = sidecarState?.host || null;
    const connectedDevices = bridge?.connectedDeviceIds();
    return {
      enabled: Boolean(getConfig()?.enabled),
      running: Boolean(bridge?.server),
      readOnly: Boolean(readOnly()),
      pcId: auth.pcId,
      pcName,
      bridgePort: bridge?.port || null,
      tailnet: sidecar ? {
        state: sidecarState?.state || "Starting",
        host,
        login: sidecarState?.login || null,
        // 로그인 주소는 화면에만 잠깐 보여 주고 기록에는 남기지 않습니다.
        authUrl: sidecarState?.state === "NeedsLogin" ? sidecarState.authUrl || null : null,
      } : null,
      pairing: pairing ? {
        code: pairing.code,
        expiresAt: pairing.expiresAt,
        qr: JSON.stringify({ v: 1, host, port: TAILNET_PORT, code: pairing.code, fp: auth.pcId }),
      } : null,
      devices: auth.listDevices().map(device => ({ ...device, connected: Boolean(connectedDevices?.has(device.id)) })),
      error: lastError,
    };
  }

  const notify = () => { try { onStatus(status()); } catch {} };

  async function start() {
    if (bridge?.server) return status();
    if (starting) return starting;
    starting = (async () => {
      lastError = null;
      const secret = randomBytes(32).toString("base64url");
      bridge = new RemoteBridge({
        auth, api, version, pcName, staticDir, staticFiles, log,
        deviceRoom: api.deviceAgents ? deviceRoom : null,
        sidecarSecret: createSidecar ? secret : null,
        expectedLogin: () => sidecarState?.login || null,
      });
      bridge.onDevicesChanged = notify;
      try {
        await bridge.start();
        if (createSidecar) {
          sidecar = createSidecar({ bridgePort: bridge.port, secret, hostname: `codepet-${auth.pcId.slice(0, 8)}` });
          sidecar.on?.("status", (state) => { sidecarState = state; notify(); });
          sidecar.on?.("error", (error) => { lastError = String(error?.message || error); notify(); });
          await sidecar.start?.();
          sync();
          syncTimer = setInterval(sync, 3000); // Recovery and presence for sleeping / legacy peers.
          syncTimer.unref?.();
        }
      } catch (error) {
        lastError = String(error?.message || error);
        await stopRuntime();
        throw error;
      }
      return status();
    })();
    try { return await starting; } finally { starting = null; notify(); }
  }

  async function stopRuntime() {
    clearInterval(syncTimer);
    const current = bridge;
    const currentSidecar = sidecar;
    bridge = null;
    sidecar = null;
    sidecarState = null;
    auth.cancelPairing();
    await Promise.allSettled([current?.stop(), currentSidecar?.stop?.()]);
  }

  return {
    status,
    deviceRoom: input => deviceRoom().action(input),
    hasDesktopClient: () => Boolean(sidecar?.hasDesktopClient?.()),
    requestDesktop: (pathname, options) => sidecar?.requestDesktop?.(pathname, options),
    // 설정에 켜져 있으면 앱 시작 때 자동으로 엽니다.
    async resume() {
      if (!getConfig()?.enabled || readOnly()) return status();
      try { return await start(); } catch { return status(); }
    },
    async enable() {
      if (readOnly()) throw new Error("CodePet storage is read-only.");
      setConfig({ ...(getConfig() || {}), enabled: true });
      return start();
    },
    async disable({ forgetDevices = false } = {}) {
      setConfig({ ...(getConfig() || {}), enabled: false });
      await stopRuntime();
      if (forgetDevices) { auth.revokeAll(); room?.checkOwner(); }
      notify();
      return status();
    },
    startPairing() {
      if (!bridge?.server) throw new Error("Turn on remote access first.");
      auth.startPairing();
      notify();
      return status();
    },
    cancelPairing() {
      auth.cancelPairing();
      notify();
      return status();
    },
    setHostAccess(deviceId, enabled) {
      if (!auth.setHostAccess(deviceId, enabled)) throw new Error("Cannot change access for this device.");
      bridge?.disconnectDevice(deviceId);
      notify();
      return status();
    },
    setAutoApproveAccess(deviceId, enabled) {
      if (!auth.setAutoApproveAccess(deviceId, enabled)) throw new Error("Cannot change access for this device.");
      notify();
      return status();
    },
    revoke(deviceId) {
      if (typeof deviceId !== "string" || !auth.revoke(deviceId)) throw new Error("The device was not found.");
      room?.checkOwner();
      bridge?.disconnectDevice(deviceId);
      notify();
      return status();
    },
    handleChatEvent(channel, payload) {
      if (bridge?.server) bridge.handleChatEvent(channel, payload);
    },
    // 열려 있는 게 없으면 바로 끝나도록 null을 돌려줍니다.
    close() {
      room?.close();
      return bridge || sidecar || starting ? stopRuntime() : null;
    },
  };
}

module.exports = { createRemoteFeature, TAILNET_PORT };
