const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");

// 폰 짝짓기와 기기 토큰을 관리합니다.
// 토큰 원문은 폰에만 있고, PC에는 SHA-256 해시만 남깁니다.

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const CODE_TTL_MS = 5 * 60 * 1000;
const MAX_FAILURES_PER_MINUTE = 5;
const MAX_DEVICES = 20;
const SEEN_WRITE_INTERVAL_MS = 60 * 1000;

function hashToken(token) {
  return createHash("sha256").update(String(token), "utf8").digest("hex");
}

function sameHash(a, b) {
  const left = Buffer.from(String(a), "hex");
  const right = Buffer.from(String(b), "hex");
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function cleanName(value) {
  return String(value || "").replace(/[\x00-\x1f\x7f]/g, "").replace(/\s+/g, " ").trim().slice(0, 60) || "Phone";
}

// Pairing lets the user choose a mode. It does not select a mode for any agent.
// Older clients stored only the auto-approval switch, never a full-access limit.
function toolApprovalAccess(device) {
  const canEnableAutoApprove = device.canEnableAutoApprove !== false;
  return { canEnableAutoApprove, canEnableFullAccess: canEnableAutoApprove && device.canEnableFullAccess !== false };
}

function newCode() {
  const bytes = randomBytes(CODE_LENGTH);
  let code = "";
  for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return code;
}

class RemoteAuth {
  constructor({ dir, now = Date.now, readOnly = () => false } = {}) {
    if (typeof dir !== "string" || !dir) throw new Error("RemoteAuth requires a directory");
    this.dir = dir;
    this.now = now;
    this.readOnly = readOnly;
    this.file = path.join(dir, "devices.json");
    this.pairing = null;
    this.failures = [];
    this.state = this.load();
  }

  load() {
    let data = null;
    try { data = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch {}
    const devices = Array.isArray(data?.devices) ? data.devices.filter(device =>
      typeof device?.id === "string" && /^[0-9a-f]{64}$/.test(device?.tokenHash || "")) : [];
    return { pcId: typeof data?.pcId === "string" && data.pcId ? data.pcId : randomUUID(), devices };
  }

  save(state = this.state) {
    if (this.readOnly()) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get pcId() {
    return this.state.pcId;
  }

  // 새 연결 코드를 만듭니다. 이전 코드는 바로 무효가 됩니다.
  startPairing() {
    if (!fs.existsSync(this.file)) this.save();
    this.pairing = { code: newCode(), expiresAt: this.now() + CODE_TTL_MS };
    return { ...this.pairing };
  }

  cancelPairing() {
    this.pairing = null;
  }

  pairingStatus() {
    if (this.pairing && this.pairing.expiresAt <= this.now()) this.pairing = null;
    return this.pairing ? { ...this.pairing } : null;
  }

  rateLimited() {
    const cutoff = this.now() - 60 * 1000;
    this.failures = this.failures.filter(ts => ts > cutoff);
    return this.failures.length >= MAX_FAILURES_PER_MINUTE;
  }

  // 코드가 맞으면 기기를 등록하고 토큰 원문을 한 번만 돌려줍니다.
  pair(code, deviceName, { pairingKey, previousToken } = {}) {
    if (this.rateLimited()) return { ok: false, code: "rate_limited" };
    const active = this.pairingStatus();
    const input = String(code || "").toUpperCase().replace(/[\s-]/g, "");
    const inputBytes = Buffer.from(input);
    const matches = active && inputBytes.length === CODE_LENGTH &&
      timingSafeEqual(inputBytes, Buffer.from(active.code));
    if (!matches) {
      this.failures.push(this.now());
      return { ok: false, code: "invalid_code" };
    }
    if (this.readOnly()) return { ok: false, code: "read_only" };
    const pairingKeyHash = typeof pairingKey === "string" && /^[0-9a-f]{64}$/u.test(pairingKey)
      ? hashToken(pairingKey) : null;
    const sameInstallation = pairingKeyHash && this.state.devices.find(entry => sameHash(entry.pairingKeyHash, pairingKeyHash));
    const prior = sameInstallation || this.findDevice(previousToken);
    const installationHash = pairingKeyHash || prior?.pairingKeyHash;
    const token = randomBytes(32).toString("base64url");
    const now = this.now();
    const device = {
      id: prior?.id || randomUUID(),
      name: cleanName(deviceName),
      tokenHash: hashToken(token),
      ...(installationHash ? { pairingKeyHash: installationHash } : {}),
      ...(prior && toolApprovalAccess(prior)),
      createdAt: now,
      lastSeenAt: now,
    };
    const devices = this.state.devices.filter(entry => entry.id !== device.id);
    const state = { ...this.state, devices: [...devices, device].slice(-MAX_DEVICES) };
    this.save(state);
    this.state = state;
    this.pairing = null;
    return { ok: true, deviceId: device.id, token };
  }

  findDevice(token) {
    if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
    const hash = hashToken(token);
    return this.state.devices.find(entry => sameHash(entry.tokenHash, hash)) || null;
  }

  // Bearer 토큰으로 기기를 찾습니다. 없거나 지운 기기면 null입니다.
  authenticate(token) {
    const device = this.findDevice(token);
    if (!device) return null;
    const now = this.now();
    if (now - (device.lastSeenAt || 0) > SEEN_WRITE_INTERVAL_MS) {
      device.lastSeenAt = now;
      try { this.save(); } catch {}
    }
    return { id: device.id, name: device.name, ...(device.canManageHost === true ? { canManageHost: true } : {}),
      ...toolApprovalAccess(device) };
  }

  listDevices() {
    return this.state.devices.map(({ id, name, createdAt, lastSeenAt, canManageHost, ...device }) =>
      ({ id, name, createdAt, lastSeenAt, ...(canManageHost === true ? { canManageHost: true } : {}),
        ...toolApprovalAccess(device) }));
  }

  // Only the local settings window can grant this. A new pairing starts without it.
  setHostAccess(deviceId, enabled) {
    return this.setDeviceFlag(deviceId, enabled, "canManageHost");
  }

  setAutoApproveAccess(deviceId, enabled) {
    return typeof enabled === "boolean" && this.setToolApprovalAccess(deviceId, enabled ? "auto" : "manual");
  }

  setToolApprovalAccess(deviceId, mode) {
    if (!["manual", "auto", "full"].includes(mode)) return false;
    return this.updateDevice(deviceId, { canEnableAutoApprove: mode !== "manual", canEnableFullAccess: mode === "full" });
  }

  setDeviceFlag(deviceId, enabled, flag) {
    return typeof enabled === "boolean" && this.updateDevice(deviceId, { [flag]: enabled });
  }

  updateDevice(deviceId, patch) {
    if (this.readOnly() || !this.state.devices.some(d => d.id === deviceId)) return false;
    const devices = this.state.devices.map(d => d.id === deviceId ? { ...d, ...patch } : d);
    const next = { ...this.state, devices };
    this.save(next);
    this.state = next;
    return true;
  }

  revoke(deviceId) {
    const before = this.state.devices.length;
    this.state.devices = this.state.devices.filter(device => device.id !== deviceId);
    if (this.state.devices.length === before) return false;
    this.save();
    return true;
  }

  revokeAll() {
    this.state.devices = [];
    this.pairing = null;
    this.save();
  }
}

module.exports = { RemoteAuth, hashToken, CODE_LENGTH, CODE_TTL_MS };
