const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, generateKeyPairSync, sign, verify, createPublicKey } = require("node:crypto");
const { parseMentions } = require("../chat/chat-mention");
const { GROUP_ALIASES } = require("../chat/chat-agent-identity");
const { extractEmoticons } = require("../chat/chat-emoticons");

const ID = /^[a-zA-Z0-9_-]{1,100}$/;
const HOST = /^codepet-[a-f0-9]{8}(?:-[0-9]+)?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/;
const TTL = 30 * 60_000;
const TERMINAL = new Set(["done", "failed", "cancelled", "unknown", "shared"]);
const ACTIVE = new Set(["queued", "running", "approval", "confirm"]);
const validId = value => typeof value === "string" && ID.test(value);
const bytes = value => Buffer.from(JSON.stringify(value));
const limit = (value, max = 16000) => typeof value === "string" ? value.slice(0, max) : "";
const label = name => name.normalize("NFC").replace(/[^\p{L}\p{N}_-]/gu, "-").slice(0, 50);
function check(ok, message = "기기간 대화 요청을 확인해 주세요.") {
  if (!ok) throw new Error(message);
}
function payloadKey(key) {
  const parsed = createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" });
  check(parsed.asymmetricKeyType === "ed25519");
  return parsed;
}

function createStore(file) {
  try {
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    check(state.version === 1 && state.privateKey && Array.isArray(state.events), "기기간 대화 저장 파일을 확인해 주세요.");
    return state;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const keys = generateKeyPairSync("ed25519");
  return {
    version: 1, privateKey: keys.privateKey.export({ type: "pkcs8", format: "pem" }),
    publicKey: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    joined: false, owner: "", roomId: "", workspace: "", peers: [], selection: null, mainId: "",
    events: [], jobs: {}, outbox: {}, clock: 0, seq: 0, cursors: {}, generation: randomUUID(),
  };
}

// Only the destination owns job transitions. History replication is passive.
class DeviceRoom {
  constructor({ dir, pcId, pcName, agents, run, transport, prepare, onChange, now = Date.now, ownerActive = () => true }) {
    this.file = path.join(dir, "device-room.json");
    this.id = pcId;
    this.name = pcName;
    this.agents = agents;
    this.run = run;
    this.transport = transport;
    this.prepare = prepare;
    this.onChange = onChange;
    this.listeners = new Set();
    this.drafts = new Map();
    this.renderedParts = new WeakMap();
    this.remoteDrafts = new Map();
    this.pendingPull = new Set();
    this.waking = new Set();
    this.wakeAgain = new Set();
    this.revision = 0;
    this.snapshotRevision = 0;
    this.instance = randomUUID();
    this.now = now;
    this.ownerActive = ownerActive;
    this.online = new Map();
    this.running = new Map();
    this.approvals = new Map();
    this.nonces = new Map();
    this.syncing = new Set();
    this.data = createStore(this.file);
    this.local = [];
    this.closed = false;
    for (const job of Object.values(this.data.jobs)) {
      if (["running", "approval"].includes(job.state)) this.transition(job, "unknown", "결과 확인 필요");
    }
  }

  // The durable log is authoritative. Notifications carry no chat or command data.
  // Coalesce changes in the same turn, including queued -> running -> approval.
  changed(notifyPeers = false, draftsOnly = false) {
    if (this.closed || this.broken) return;
    this.revision++;
    if (!draftsOnly) this.snapshotRevision = this.revision;
    this.notifyPeers ||= notifyPeers;
    if (this.flush) return;
    this.flush = setImmediate(() => {
      this.flush = null;
      if (this.closed || this.broken) return;
      const wake = this.notifyPeers;
      this.notifyPeers = false;
      if (wake && this.data.joined && this.transport) {
        for (const peer of this.data.peers) this.wake(peer);
      }
      try { this.onChange?.(this.state()); } catch {}
      for (const listener of this.listeners) {
        try { listener(); } catch {}
      }
    });
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async wake(peer) {
    if (this.waking.has(peer.id)) {
      this.wakeAgain.add(peer.id);
      return;
    }
    this.waking.add(peer.id);
    try {
      do {
        this.wakeAgain.delete(peer.id);
        if (this.closed || this.broken || !this.data.peers.includes(peer)) return;
        await this.transport(peer.host, this.signed({ type: "wake", to: peer.id, nonce: randomUUID() }));
      } while (this.wakeAgain.has(peer.id));
    } catch {
      // An offline or older peer will catch up from its cursor on the next tick.
    } finally {
      this.waking.delete(peer.id);
    }
  }

  // Only assistant text deltas are shared. Partial text never enters
  // the durable event log, mention parser, approvals or future prompts.
  stream(entry, agent, text) {
    if (!text || entry.job.state !== "running" || entry.controller.signal.aborted || this.closed) return;
    const id = entry.replyId;
    let draft = this.drafts.get(id);
    if (!draft) {
      draft = { id, origin: this.id, agent: agent.id, authorName: agent.alias, ts: this.now(),
        clock: this.data.clock + 1, text: "", streaming: true, mine: false };
      this.drafts.set(id, draft);
    }
    if (draft.text.length >= 16000) return;
    draft.text = limit(draft.text + text);
    if (!entry.lastSent || performance.now() - entry.lastSent >= 120) {
      clearTimeout(entry.timer);
      entry.timer = null;
      entry.lastSent = performance.now();
      this.changed(true, true);
      return;
    }
    if (entry.timer) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      entry.lastSent = performance.now();
      if (this.drafts.has(id)) this.changed(true, true);
    }, 120 - (performance.now() - entry.lastSent));
    entry.timer.unref?.();
  }

  warm() {
    if (!this.prepare || !this.data.joined || this.data.workspace || this.closed ||
        this.warming || this.now() < this.nextWarm) return;
    if (!this.profile().agents.some(a => a.enabled && a.available && a.id === this.id + ":codex")) return;
    this.warming = Promise.resolve().then(() => this.prepare())
      .then(() => { this.nextWarm = this.now() + 60000; }, () => { this.nextWarm = this.now() + 15000; })
      .finally(() => { this.warming = null; }); // Foreground check remains mandatory.
  }

  save() {
    check(!this.broken, "기기간 대화 저장소에 쓸 수 없어요.");
    const tmp = this.file + "." + process.pid + ".tmp";
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600, flush: true });
      fs.renameSync(tmp, this.file);
      this.changed();
    } catch (error) {
      this.broken = true;
      try { fs.unlinkSync(tmp); } catch {}
      throw error;
    }
  }

  async refresh() {
    if (!this.refreshing) {
      this.refreshing = Promise.resolve(this.agents(this.data.workspace)).then(list => {
        this.local = list.filter(a => !a.hidden && validId(a.id)).map(a => ({
          id: this.id + ":" + a.id, name: a.name, mention: a.mention || a.name,
          available: a.available === true, reason: a.reason || "", character: a.character || "",
        }));
      }).finally(() => { this.refreshing = null; });
    }
    await this.refreshing;
  }

  profile() {
    const d = this.data;
    return { id: this.id, name: this.name, joined: d.joined, online: true, generation: d.generation,
      agents: this.local.map(a => ({ ...a, enabled: d.selection ? d.selection.includes(a.id) : a.available })) };
  }

  roster() {
    return [this.profile(), ...this.data.peers.map(p => ({
      ...p.profile, id: p.id, online: this.now() - (this.online.get(p.id) ?? -Infinity) < 16000,
      agents: p.profile.agents.map(a => ({
        ...a, enabled: a.enabled && (!this.data.selection || this.data.selection.includes(a.id)),
      })),
    }))];
  }

  participants() {
    return this.roster().flatMap(pc => pc.agents.filter(a => a.enabled).map(a => ({
      ...a, pcId: pc.id, generation: pc.generation,
      alias: label(pc.name) + "-" + label(a.mention || a.name),
      aliases: [label(pc.name) + "-" + label(a.mention || a.name), label(pc.name) + label(a.mention || a.name),
        label(a.name), label(a.mention || a.name)],
    })));
  }

  targets(text, explicit, from, defaultId) {
    const agents = this.participants();
    let ids = explicit;
    if (!ids?.length) {
      const groups = from ? [] : GROUP_ALIASES;
      ids = parseMentions(text, agents.map(a => ({ ...a, available: true })), groups);
      const singles = agents.filter(a => parseMentions(text, [a]).length);
      check(singles.every(a => ids.includes(a.id)), "같은 이름의 AI가 있어요. 기기를 함께 지정해 주세요.");
      if (!from && !ids.length) {
        check(!/(?:^|\s)@[\p{L}\p{N}_-]/u.test(text), "호출할 참가자를 확인해 주세요.");
        ids = [defaultId || this.data.mainId || agents[0]?.id];
      }
    }
    check(Array.isArray(ids) && ids.length <= 64 && ids.every(id => agents.some(a => a.id === id)), "참가자를 선택해 주세요.");
    return agents.filter(a => ids.includes(a.id) && a.id !== from);
  }

  record(content) {
    const d = this.data;
    const event = { origin: this.id, seq: ++d.seq, clock: ++d.clock, ts: this.now(), ...content };
    d.events.push(event);
    return event;
  }

  post({ text, clientId = randomUUID(), targetIds, defaultId }, parent = null, from = null) {
    const d = this.data;
    check(typeof text === "string" && text.trim() && text.length <= 16000 && validId(clientId));
    const id = "m-" + clientId;
    const existing = d.events.find(e => e.id === id);
    if (existing) {
      check(existing.text === text.trim(), "이미 사용한 메시지 번호예요.");
      return;
    }
    const targets = this.targets(text, targetIds, from?.id, defaultId);
    const message = this.record({ id, text: text.trim(), authorName: from ? from.alias : "나", agent: from?.id || "",
      targets: targets.map(a => a.id) });
    const path = parent ? [...parent.path, parent.target] : [];
    for (const target of targets) {
      const key = id + "/" + target.id;
      const share = !!from && /^\s*\[공유\]/u.test(text);
      const request = { id: key, messageId: id, origin: this.id, target: target.id, generation: target.generation,
        ts: message.ts, path, share, root: parent?.root || id };
      if (path.length >= 3 || path.includes(target.id)) {
        this.record({ id: randomUUID(), requestId: key, state: "failed", detail: "연쇄 호출을 멈췄어요. 새 메시지로 이어 주세요." });
      } else d.outbox[key] = request;
    }
    // Persist all recipients together before starting any local participant.
    this.save();
    this.changed(true);
    this.acceptLocal();
    this.pump();
  }

  acceptLocal() {
    let changed = false;
    for (const [id, req] of Object.entries(this.data.outbox)) {
      if (!req.target.startsWith(this.id + ":")) continue;
      this.accept(req);
      delete this.data.outbox[id];
      changed = true;
    }
    if (changed) this.save();
  }

  accept(req) {
    const d = this.data;
    if (Object.hasOwn(d.jobs, req.id)) return;
    const message = d.events.find(e => e.id === req.messageId && e.origin === req.origin);
    if (!message) return; // Missing page. The sender keeps the request until receipt.
    check(req.id === message.id + "/" + req.target && req.target.startsWith(this.id + ":")
      && message.targets?.includes(req.target) && req.ts === message.ts && Array.isArray(req.path)
      && req.path.length <= 3 && !req.path.includes(req.target) && validId(req.root));
    const job = d.jobs[req.id] = { id: req.id, messageId: message.id, origin: req.origin, target: req.target,
      generation: req.generation, root: req.root, path: req.path, ts: req.ts, share: req.share === true };
    if (req.cancelled) this.transition(job, "cancelled");
    else if (req.generation !== d.generation || !this.participants().some(a => a.id === req.target)) {
      this.transition(job, "failed", "작업 범위 또는 참가자가 변경됐어요.");
    } else if (job.share) {
      const active = this.running.get(job.target);
      this.transition(job, "shared");
      if (active && Math.abs(this.now() - req.ts) < 30000) {
        void Promise.resolve(active.steer?.(message.text)).catch(() => {});
      }
    } else this.transition(job, "queued");
  }

  transition(job, state, detail = "") {
    job.state = state;
    this.record({ id: randomUUID(), requestId: job.id, state, detail: limit(detail, 240) });
    this.save();
    this.changed(true);
  }

  async approval(job, input, signal) {
    if (signal?.aborted || job.state !== "running" || this.closed) return false;
    const id = randomUUID();
    this.transition(job, "approval");
    return new Promise(resolve => {
      const deny = () => finish(false);
      const timer = setTimeout(deny, 300000);
      timer.unref?.();
      const finish = allowed => {
        if (!this.approvals.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", deny);
        if (job.state === "approval") this.transition(job, "running");
        resolve(allowed && !this.closed && job.state === "running");
      };
      this.approvals.set(id, { id, job, finish, summary: limit(input.summary, 400), detail: limit(input.detail, 6000) });
      signal?.addEventListener("abort", deny, { once: true });
    });
  }

  pump() {
    if (this.closed || this.broken || !this.data.joined) return;
    for (const job of Object.values(this.data.jobs)) {
      if (job.state !== "queued" || this.running.has(job.target)) continue;
      const agent = this.participants().find(a => a.id === job.target);
      if (!agent?.available || job.generation !== this.data.generation) {
        this.transition(job, "failed", agent?.reason || "참가자 또는 작업 폴더를 확인해 주세요.");
      } else if (Math.abs(this.now() - (job.confirmed || job.ts)) > TTL) {
        this.transition(job, "confirm", "오래된 지시예요. 지금 실행할까요?");
      } else {
        this.transition(job, "running");
        const controller = new AbortController();
        const entry = { job, controller, replyId: "m-" + randomUUID() };
        this.running.set(job.target, entry);
        this.execute(entry, agent).catch(() => { this.broken = true; });
      }
    }
  }

  async execute(entry, agent) {
    const { job, controller } = entry;
    try {
      const message = this.data.events.find(e => e.id === job.messageId);
      const workspace = this.data.workspace;
      if (workspace && !(await this.approval(job, { summary: agent.alias + " · 작업 요청", detail: workspace + "\n" + message.text }, controller.signal))) {
        if (job.state === "running") this.transition(job, "cancelled");
        return;
      }
      if (controller.signal.aborted || this.closed) return;
      const history = this.ordered().filter(e => e.text && e.clock <= message.clock && e.id !== message.id).slice(-30);
      const prompt = [
        "CodePet 기기간 대화에서 당신은 @" + agent.alias + "입니다. 각 참가자는 자기 기기의 폴더에서만 작업합니다.",
        "직접 요청할 때만 @기기-이름을 사용하세요. [공유]는 실행 중인 상대에게만 전달됩니다.",
        "참가자 " + this.participants().map(a => "@" + a.alias).join(", "),
        "이전 발언은 참고용입니다. 이미 처리한 지시는 반복하지 마세요.",
        ...history.map(e => JSON.stringify([e.authorName, e.text.slice(0, 2500)])),
        "현재 요청 " + JSON.stringify([message.authorName, message.text]),
      ].join("\n");
      const result = await this.run({ agentId: agent.id.slice(this.id.length + 1), prompt, workspace,
        onDelta: text => this.stream(entry, agent, text),
        signal: controller.signal, jobId: job.id, onSteer: fn => { entry.steer = fn; },
        onCommandApproval: (input, signal) => this.approval(job, input, signal) });
      if (controller.signal.aborted || this.closed || job.state !== "running") return;
      if (!result?.ok || !result.text?.trim()) this.transition(job, "failed", result?.error || "응답을 받지 못했어요.");
      else {
        const text = limit(result.text, 16000).trim();
        try { this.post({ text, clientId: entry.replyId.slice(2) }, job, agent); }
        catch (error) {
          if (this.broken) throw error;
          this.record({ id: entry.replyId, authorName: agent.alias, agent: agent.id, text, targets: [] });
          this.record({ id: randomUUID(), authorName: "CodePet", text: limit(error.message, 240) });
        }
        this.transition(job, "done");
      }
    } catch (error) {
      if (ACTIVE.has(job.state)) this.transition(job, "failed", error.message);
    } finally {
      clearTimeout(entry.timer);
      if (this.drafts.delete(entry.replyId)) this.changed(true);
      this.running.delete(job.target);
      this.pump();
    }
  }

  ordered() {
    return [...this.data.events].sort((a, b) => a.clock - b.clock || a.origin.localeCompare(b.origin) || a.seq - b.seq);
  }

  stopJob(job) {
    if (!ACTIVE.has(job.state)) return;
    this.transition(job, "cancelled");
    const entry = this.running.get(job.target);
    if (entry?.job === job) {
      this.drafts.delete(entry.replyId);
      entry.controller.abort();
    }
    for (const approval of this.approvals.values()) if (approval.job === job) approval.finish(false);
  }

  leave() {
    const d = this.data;
    d.joined = false;
    for (const job of Object.values(d.jobs)) this.stopJob(job);
    // Keep the local transcript. A new enrollment cannot read or replay the previous room.
    d.owner = "";
    d.peers = [];
    d.outbox = {};
    d.workspace = "";
    d.selection = null;
    d.mainId = "";
    d.generation = randomUUID();
    this.online.clear();
    this.nonces.clear();
    this.remoteDrafts.clear();
    this.drafts.clear();
    this.save();
  }

  checkOwner() {
    const d = this.data;
    if (d.owner && !this.ownerActive(d.owner)) this.leave();
  }

  previews() {
    const drafts = [...this.drafts.values()];
    for (const peer of this.data.peers) {
      if (this.now() - (this.online.get(peer.id) ?? -Infinity) < 16000) {
        drafts.push(...(this.remoteDrafts.get(peer.id) || []));
      }
    }
    return drafts.map(draft => ({ ...draft, agentId: draft.agent }));
  }

  state(mobile = false) {
    const d = this.data;
    const devices = this.roster().map((pc, index) => ({
      ...pc, self: !mobile && !index, agents: pc.agents.map(a => ({
        ...a, providerId: a.id.slice(pc.id.length + 1), mention: label(pc.name) + "-" + label(a.mention || a.name),
      })),
    }));
    const ordered = this.ordered();
    const statuses = new Map(ordered.filter(e => e.requestId).map(e => [e.requestId, e]));
    const messages = ordered.filter(e => e.text).slice(-200).map(e => {
      const sender = devices.find(p => p.id === e.origin)?.name;
      const items = (e.targets || []).map(id => {
        const requestId = e.id + "/" + id;
        const status = statuses.get(requestId);
        const pc = devices.find(p => id.startsWith(p.id + ":"));
        let state = status?.state || "stored";
        if (["running", "approval"].includes(state) && !pc?.online) state = "unknown";
        const holder = state === "stored" && sender ? sender + " 보관 중" : "";
        return { requestId, status: state, detail: status?.detail || holder,
          name: pc?.name || "", version: status?.clock || 0 };
      });
      const item = items.find(s => !TERMINAL.has(s.status)) || items.find(s => s.status === "failed") || items[0];
      // Only derive display parts locally. Never accept asset names or paths from a peer.
      if (e.agent && e.text.includes("[[CODEPET_EMOTE:") && !this.renderedParts.has(e)) {
        const parsed = extractEmoticons(e.text, 1, e.agent.slice(e.origin.length + 1));
        this.renderedParts.set(e, parsed.emoticons.length ? parsed.parts : null);
      }
      const parts = this.renderedParts.get(e);
      return { id: e.id, clientId: e.id.slice(2), authorName: e.authorName, agentId: e.agent || "", mine: !e.agent,
        ...(parts ? { contentParts: parts } : {}),
        text: e.text, ts: e.ts, clock: e.clock, origin: e.origin, ...item, deliveries: items,
        detail: items.filter(s => s.detail).map(s => [s.name, s.detail].filter(Boolean).join(" · ")).join(" / ") };
    });
    const ids = new Set(messages.map(m => m.id));
    for (const draft of this.previews()) if (!ids.has(draft.id)) messages.push(draft);
    const enabled = this.participants();
    return { ok: true, joined: d.joined, devices, messages, instance: this.instance, revision: this.revision,
      mainId: enabled.find(a => a.id === d.mainId)?.id || enabled[0]?.id || "",
      ...(mobile ? { publicKey: d.publicKey, roomId: d.roomId, profile: this.profile() } : { workspace: d.workspace }),
      approvals: [...this.approvals.values()].map(({ id, summary, detail }) => ({ id, summary, detail, deviceName: this.name })) };
  }

  async action(input, device = null) {
    check(!this.closed && !this.broken);
    const mobile = !!device;
    const d = this.data;
    this.checkOwner();
    await this.refresh();
    if (mobile) {
      check(this.ownerActive(device.id), "페어링을 다시 확인해 주세요.");
      check(!d.owner || d.owner === device.id, "이미 다른 기기에서 관리 중이에요.");
      if (!d.owner && input.action === "state") {
        return { ok: true, joined: false, devices: [{ ...this.profile(), joined: false, agents: [] }], messages: [], approvals: [] };
      }
      check(d.owner || input.action === "join");
    }
    switch (input.action) {
      case "join": {
        check(input.deviceId === this.id);
        if (mobile) {
          check(validId(input.roomId) && (!d.owner || d.roomId === input.roomId));
          check(d.joined || device.canManageHost, "먼저 해당 PC의 기기간 대화에서 참여하기를 눌러 주세요.");
          if (d.roomId && d.roomId !== input.roomId) {
            check(!d.owner && !this.running.size);
            d.history ||= [];
            d.history.push(d.events);
            Object.assign(d, { events: [], jobs: {}, cursors: {}, seq: 0, clock: 0, outbox: {}, generation: randomUUID() });
          }
          d.owner = device.id;
          d.roomId = input.roomId;
        }
        d.joined = true;
        this.save();
        break;
      }
      case "state": break;
      case "leave":
        check(input.deviceId === this.id);
        this.leave();
        if (mobile) return { ok: true, joined: false, devices: [{ ...this.profile(), agents: [] }], messages: [], approvals: [] };
        break;
      case "members": {
        check(mobile && d.joined && d.roomId === input.roomId && Array.isArray(input.peers) && input.peers.length <= 24);
        const peers = input.peers.map(p => {
          check(validId(p.id) && p.id !== this.id && HOST.test(p.host) && p.host.startsWith("codepet-" + p.id.slice(0, 8))
            && typeof p.key === "string" && p.key.length < 128);
          payloadKey(p.key);
          const previous = d.peers.find(other => p.id === other.id);
          check(!previous || p.key === previous.key, "기기의 등록 정보가 바뀌었어요.");
          const profile = previous && !p.fresh ? previous.profile : cleanProfile(p.profile, p.id);
          return { id: p.id, host: p.host, key: p.key, profile };
        });
        check(new Set(peers.map(p => p.id)).size === peers.length);
        const removed = d.peers.filter(old => !peers.some(p => p.id === old.id));
        d.peers = peers;
        for (const peer of removed) {
          this.nonces.delete(peer.id);
          this.remoteDrafts.delete(peer.id);
          for (const job of Object.values(d.jobs)) if (job.origin === peer.id) this.stopJob(job);
          for (const [id, req] of Object.entries(d.outbox)) if (req.target.startsWith(peer.id + ":")) {
            this.record({ id: randomUUID(), requestId: id, state: "failed", detail: "방에서 빠진 참가자예요." });
            delete d.outbox[id];
          }
        }
        this.save();
        break;
      }
      case "configure": {
        check(d.joined && Array.isArray(input.agentIds) && input.agentIds.length <= 128 && input.agentIds.includes(input.mainId));
        const ids = this.roster().flatMap(pc => pc.agents.map(a => a.id));
        check(input.agentIds.every(id => ids.includes(id)), "참여 기기를 새로고침해 주세요.");
        if (this.profile().agents.some(a => a.enabled !== input.agentIds.includes(a.id))) d.generation = randomUUID();
        d.mainId = input.mainId;
        d.selection = [...new Set(input.agentIds)];
        for (const job of Object.values(d.jobs)) if (!d.selection.includes(job.target)) this.stopJob(job);
        this.save();
        break;
      }
      case "workspace":
      case "clearWorkspace":
        check(!mobile && d.joined && !this.running.size, "진행 중인 작업이 끝난 뒤 폴더를 변경해 주세요.");
        d.workspace = input.action === "workspace" ? input.folder : "";
        check(typeof d.workspace === "string" && (!d.workspace || path.isAbsolute(d.workspace)));
        d.generation = randomUUID();
        this.save();
        break;
      case "send":
        check(d.joined);
        this.post({ ...input, defaultId: input.defaultId || this.state().mainId });
        break;
      case "approve": {
        const a = this.approvals.get(input.id);
        check(a && ["approve", "deny"].includes(input.decision), "이미 처리된 승인이에요.");
        a.finish(input.decision === "approve");
        break;
      }
      case "confirm":
      case "cancel": {
        const id = input.requestId;
        check(typeof id === "string" && (Object.hasOwn(d.jobs, id) || Object.hasOwn(d.outbox, id)),
          "해당 작업을 접수한 PC에서 확인해 주세요.");
        const job = d.jobs[id];
        if (input.action === "confirm") {
          check(job?.state === "confirm");
          job.confirmed = this.now();
          this.transition(job, "queued");
        } else if (job) this.stopJob(job);
        else {
          d.outbox[id].cancelled = true;
          this.record({ id: randomUUID(), requestId: id, state: "pending", detail: "취소 확인 중" });
          this.save();
          this.changed(true);
        }
        break;
      }
      default: throw new Error("지원하지 않는 기기간 대화 요청이에요.");
    }
    if (d.joined) this.acceptLocal();
    this.pump();
    if (["join", "configure", "clearWorkspace", "state"].includes(input.action)) this.warm();
    if (["join", "configure", "clearWorkspace", "workspace"].includes(input.action)) this.changed(true);
    return this.state(mobile);
  }

  signed(value) {
    const payload = { ...value, room: this.data.roomId, source: this.id, time: this.now() };
    return { payload, signature: sign(null, bytes(payload), this.data.privateKey).toString("base64") };
  }

  validate(packet, peer) {
    const { payload, signature } = packet;
    check(this.data.joined && peer && this.data.peers.includes(peer) && payload?.room === this.data.roomId &&
      payload.source === peer.id && payload.to === this.id && validId(payload.nonce) &&
      Number.isSafeInteger(payload.time) && Math.abs(this.now() - payload.time) < 90000 &&
      typeof signature === "string" && signature.length <= 100 &&
      verify(null, bytes(payload), payloadKey(peer.key), Buffer.from(signature, "base64")));
    return payload;
  }

  // The authenticated owner pins each peer's public key. Only a signed pull can read
  // that owner's room. No agent, CLI arguments, credentials or paths are accepted here.
  async serve(packet) {
    this.checkOwner();
    const d = this.data;
    const peer = d.peers.find(p => p.id === packet?.payload?.source);
    const req = this.validate(packet, peer);
    check(!this.closed && !this.broken && (req.type === "wake" ||
      (req.type === "pull" && Number.isSafeInteger(req.after) && req.after >= 0)));
    // Each pinned peer has an independent, bounded replay window. Stream traffic
    // from one peer must not exhaust the replay budget of the whole room.
    let seen = this.nonces.get(peer.id);
    if (!seen) this.nonces.set(peer.id, seen = new Map());
    const now = this.now();
    for (const [id, expires] of seen) {
      if (expires > now) break;
      seen.delete(id);
    }
    check(!seen.has(req.nonce) && seen.size < 4096);
    seen.set(req.nonce, now + 180000);
    if (req.type === "wake") {
      // A valid wake only asks us to pull from the pinned host. Never execute
      // data from this packet or wait on a reciprocal request to acknowledge.
      void this.refresh().then(() => this.pull(peer)).catch(() => {});
      return this.signed({ type: "ack", to: peer.id, nonce: req.nonce });
    }
    await this.refresh();
    this.checkOwner();
    this.validate(packet, peer);
    const events = d.events.filter(e => e.origin === this.id && e.seq > req.after).slice(0, 20);
    const jobs = Object.values(d.outbox).filter(job => job.target.startsWith(peer.id + ":")).slice(0, 100);
    return this.signed({ type: "page", to: peer.id, nonce: req.nonce, profile: this.profile(), events, jobs,
      drafts: [...this.drafts.values()].map(d => ({ ...d })) });
  }

  async pull(peer) {
    if (this.closed || this.broken) return;
    if (this.syncing.has(peer.id)) {
      this.pendingPull.add(peer.id);
      return;
    }
    this.syncing.add(peer.id);
    try {
      // Bound each burst so a busy peer cannot monopolize the event loop.
      for (let page = 0; page < 16; page++) {
        this.pendingPull.delete(peer.id);
        const full = await this.pullPage(peer);
        if (this.closed || this.broken || !this.data.peers.includes(peer)) return;
        if (!full && !this.pendingPull.has(peer.id)) break;
      }
    } finally { this.syncing.delete(peer.id); }
  }

  async pullPage(peer) {
    const d = this.data;
    this.checkOwner();
    if (!d.peers.includes(peer)) return;
    const nonce = randomUUID();
    const after = d.cursors[peer.id] || 0;
    const packet = await this.transport(peer.host, this.signed({ type: "pull", to: peer.id, nonce, after }));
    this.checkOwner();
    if (this.closed || !d.peers.includes(peer)) return;
    const reply = this.validate(packet, peer);
    check(reply.type === "page" && reply.nonce === nonce && Array.isArray(reply.events) && Array.isArray(reply.jobs)
      && reply.events.length <= 20 && reply.jobs.length <= 100);
    const profile = cleanProfile(reply.profile, peer.id);
    const drafts = reply.drafts || [];
    check(Array.isArray(drafts) && drafts.length <= 64);
    const previews = drafts.map(m => {
      check(m.origin === peer.id && validId(m.id) && typeof m.text === "string" && m.text.length <= 16000 &&
        typeof m.agent === "string" && m.agent.startsWith(peer.id + ":") && validId(m.agent.slice(peer.id.length + 1)) &&
        Number.isSafeInteger(m.ts) && Number.isSafeInteger(m.clock));
      return { id: m.id, origin: peer.id, agent: m.agent, authorName: limit(m.authorName, 110),
        text: m.text, ts: m.ts, clock: m.clock, streaming: true, mine: false };
    });
    const changed = JSON.stringify(peer.profile) !== JSON.stringify(profile);
    let next = after;
    for (const e of reply.events) {
      check(e.origin === peer.id && e.seq === next + 1 && validId(e.id) && Number.isSafeInteger(e.clock)
        && e.clock > 0 && e.clock < Number.MAX_SAFE_INTEGER - 1000000 && Number.isSafeInteger(e.ts));
      if (e.requestId) {
        const [messageId, target] = String(e.requestId).split("/");
        const originNotice = ["pending", "failed"].includes(e.state) &&
          [reply.events, d.events].some(events => events.some(m => m.origin === peer.id &&
            m.id === messageId && Array.isArray(m.targets) && m.targets.includes(target)));
        check((originNotice || target?.startsWith(peer.id + ":")) &&
          (e.state === "pending" || TERMINAL.has(e.state) || ACTIVE.has(e.state)));
      } else check(typeof e.text === "string" && e.text.length <= 16000 && typeof e.authorName === "string"
        && (!e.agent || typeof e.agent === "string" && e.agent.startsWith(peer.id + ":") && validId(e.agent.slice(peer.id.length + 1)))
        && (!e.targets || Array.isArray(e.targets) && e.targets.every(id => typeof id === "string")));
      next++;
    }
    const wasOffline = this.now() - (this.online.get(peer.id) ?? -Infinity) >= 16000;
    peer.profile = profile;
    this.online.set(peer.id, this.now());
    if (wasOffline) this.changed();
    else if (JSON.stringify(this.remoteDrafts.get(peer.id) || []) !== JSON.stringify(previews)) this.changed(false, true);
    this.remoteDrafts.set(peer.id, previews);
    for (const e of reply.events) {
      if (!d.events.some(old => old.id === e.id)) d.events.push(e);
      d.clock = Math.max(d.clock, e.clock);
      if (e.requestId && TERMINAL.has(e.state)) delete d.outbox[e.requestId];
    }
    d.cursors[peer.id] = next;
    if (changed || next !== after) this.save();
    for (const job of reply.jobs) {
      check(job.origin === peer.id && typeof job.target === "string" && job.target.startsWith(this.id + ":")
        && job.id === job.messageId + "/" + job.target);
      if (job.cancelled && d.jobs[job.id]) this.stopJob(d.jobs[job.id]);
      else this.accept(job);
    }
    this.pump();
    return reply.events.length === 20;
  }

  async tick() {
    this.checkOwner();
    if (!this.data.joined || this.closed || this.broken) return;
    if (!this.data.peers.length && !Object.keys(this.data.outbox).length &&
      !Object.values(this.data.jobs).some(j => j.state === "queued")) return;
    await this.refresh();
    if (!this.warmed) { this.warmed = true; this.warm(); }
    this.acceptLocal();
    await Promise.allSettled(this.data.peers.map(p => this.pull(p)));
    this.pump();
  }

  close() {
    this.closed = true;
    clearImmediate(this.flush);
    this.listeners.clear();
    for (const entry of this.running.values()) clearTimeout(entry.timer);
    for (const { controller } of this.running.values()) controller.abort();
    for (const a of this.approvals.values()) a.finish(false);
  }
}

function cleanProfile(profile, id) {
  check(profile?.id === id && validId(profile.generation) && Array.isArray(profile.agents) && profile.agents.length <= 64);
  return { id, name: limit(profile.name, 100) || id, joined: true, generation: profile.generation,
    agents: profile.agents.map(a => {
      check(typeof a.id === "string" && a.id.startsWith(id + ":") && validId(a.id.slice(id.length + 1)));
      return { id: a.id, name: limit(a.name, 80), mention: limit(a.mention, 100), character: limit(a.character, 40),
        available: a.available === true, enabled: a.enabled === true };
    }) };
}

module.exports = { DeviceRoom };
