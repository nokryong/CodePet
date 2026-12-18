(function attach(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  else root.createDeviceRoomClient = factory;
})(globalThis, function createDeviceRoomClient({
  latestRegistry, resolveTailnetBaseUrl, createRemoteClient, storage = globalThis.localStorage,
  uuid = () => globalThis.crypto.randomUUID(),
}) {
  const key = "codepet.device-room.v1";
  let saved;
  try { saved = JSON.parse(storage.getItem(key)); } catch {}
  if (!saved?.roomId) saved = { roomId: uuid(), members: {}, history: [], mainId: "", pending: {} };
  const clients = new Map();
  const applied = new Map();
  const live = new Map();
  const errors = new Map();
  const listeners = new Set();
  const streams = new Map();
  const supportsEvents = new WeakSet();
  const endpoints = new WeakMap();
  const pcId = pc => pc.pcId || pc.key;

  function save() {
    // Never serialize a pairing token, approval detail or client object into the room cache.
    storage.setItem(key, JSON.stringify(saved));
  }

  async function contact(pc) {
    const id = pcId(pc);
    const baseUrl = await resolveTailnetBaseUrl(pc.host, pc.port || 7420, pc.baseUrl);
    const client = createRemoteClient({ baseUrl });
    const health = await client.health(AbortSignal.timeout(6500));
    if (!pc.pcId || health.pcId !== pc.pcId) throw new Error("등록한 PC인지 다시 확인해 주세요.");
    if (health.deviceConversation !== 1) throw new Error("업데이트 필요");
    client.setToken(pc.token);
    endpoints.set(client, { host: pc.host, port: pc.port, token: pc.token, baseUrl: pc.baseUrl });
    if (health.deviceRoomEvents && client.connectEvents) supportsEvents.add(client);
    const result = await client.deviceRoom({ action: "state" }, AbortSignal.timeout(12000));
    if (!result.ok) throw new Error(result.error);
    clients.set(id, client);
    update(pc, result);
  }

  function matches(client, pc) {
    const endpoint = endpoints.get(client);
    return endpoint && endpoint.host === pc.host && endpoint.port === pc.port &&
      endpoint.token === pc.token && endpoint.baseUrl === pc.baseUrl;
  }

  function update(pc, result) {
    const id = pcId(pc);
    if (!result.ok) throw new Error(result.error || "요청을 처리하지 못했어요.");
    const device = result.devices.find(item => item.id === id);
    if (!device) throw new Error("기기 정보가 일치하지 않아요.");
    const prior = live.get(id);
    if (prior?.instance && prior.instance === result.instance && prior.revision > result.revision) return;
    if (result.joined) {
      if (result.roomId !== saved.roomId) throw new Error("기존 관리 기기에서 방 연결을 해제해 주세요.");
      const previous = saved.members[id];
      if (previous && previous.key !== result.publicKey) throw new Error("기기 등록 정보가 변경됐어요.");
      saved.members[id] = { id, name: device.name, host: pc.host, key: result.publicKey, profile: result.profile,
        mentions: Object.fromEntries(device.agents.map(agent => [agent.id, agent.mention])) };
    } else {
      delete saved.members[id];
      applied.delete(id);
    }
    live.set(id, result);
  }

  function manageStreams() {
    const pcs = latestRegistry().pcs;
    const wanted = new Map(pcs.filter(pc => listeners.size && live.get(pcId(pc))?.joined &&
      supportsEvents.has(clients.get(pcId(pc))) && matches(clients.get(pcId(pc)), pc)).map(pc => [pcId(pc), pc]));
    for (const [id, stream] of streams) {
      if (wanted.has(id) && stream.client === clients.get(id)) continue;
      streams.delete(id);
      stream.connection.close();
    }
    for (const [id, pc] of wanted) {
      if (streams.has(id)) continue;
      const client = clients.get(id);
      const stream = { client };
      streams.set(id, stream);
      stream.connection = client.connectEvents({
        deviceRoom: true,
        onEvent({ event, data }) {
          if (streams.get(id) !== stream || !listeners.size) return;
          const current = latestRegistry().pcs;
          if (!current.some(p => pcId(p) === id && matches(client, p))) return;
          if (!saved.members[id]) return;
          if (event === "device-room-drafts") {
            const base = live.get(id);
            if (!base?.joined || base.instance !== data.instance || data.revision <= base.revision ||
                !Array.isArray(data.drafts)) return;
            const messages = base.messages.filter(m => !m.streaming);
            live.set(id, { ...base, revision: data.revision,
              messages: messages.concat(data.drafts.filter(d => d.streaming)) });
          } else if (event === "device-room" && data?.joined && data.roomId === saved.roomId) {
            update(pc, data);
          } else return;
          const snapshot = view(current, event !== "device-room-drafts");
          for (const fn of listeners) fn(snapshot);
        },
      });
    }
  }

  async function invoke(pc, action) {
    const client = clients.get(pcId(pc));
    if (!client || !matches(client, pc)) throw new Error(errors.get(pcId(pc)) || "대상 PC가 오프라인이에요.");
    const result = await client.deviceRoom(action, AbortSignal.timeout(15000));
    update(pc, result);
    return result;
  }

  // Different PCs may know about different recipients of the same broadcast.
  // Merge the receipt for each target without regressing a newer local result.
  function mergeReceipts(old, next, reporter) {
    if (!old || !next.deliveries?.length) return next;
    const previous = new Map(old.deliveries?.map(item => [item.requestId, item]));
    const deliveries = next.deliveries.map(item => {
      const prior = previous.get(item.requestId);
      if (!prior || item.version > prior.version ||
        (item.version === prior.version && item.requestId.includes("/" + reporter + ":"))) return item;
      return prior;
    });
    const current = deliveries.find(s => !["done", "failed", "cancelled", "unknown", "shared"].includes(s.status))
      || deliveries.find(s => s.status === "failed") || deliveries[0];
    const detail = deliveries.filter(s => s.detail).map(s => [s.name, s.detail].filter(Boolean).join(" · ")).join(" / ");
    return { ...next, ...current, deliveries, detail };
  }

  function view(pcs, persist = true) {
    const messages = new Map(saved.history.map(m => [m.id, m]));
    const previews = new Map();
    const approvals = [];
    const devices = pcs.map(pc => {
      const id = pcId(pc);
      const result = live.get(id);
      const device = result?.devices.find(item => item.id === id);
      const known = saved.members[id];
      if (result?.joined) {
        for (const m of result.messages) {
          if (m.streaming) {
            const old = previews.get(m.id);
            if (!old || m.text.length > old.text.length) previews.set(m.id, m);
            continue;
          }
          const old = messages.get(m.id);
          messages.set(m.id, mergeReceipts(old, m, id));
          if (m.clientId) delete saved.pending[m.clientId];
        }
        approvals.push(...result.approvals);
      }
      const cached = known && { ...known.profile, agents: known.profile.agents.map(agent =>
        ({ ...agent, mention: known.mentions?.[agent.id] || agent.mention })) };
      return { ...(device || cached || { id, name: pc.pcName || id, agents: [] }),
        joined: !!known, online: !!result, unsupported: errors.get(id) === "업데이트 필요" };
    });
    const ordered = [...messages.values()].sort((a, b) =>
      a.clock - b.clock || (a.origin || "").localeCompare(b.origin || "") || a.id.localeCompare(b.id));
    saved.history = ordered.slice(-200);
    const active = devices.filter(device => device.joined);
    const enabled = active.flatMap(pc => pc.agents).filter(a => a.enabled);
    const mainId = [saved.mainId, ...[...live.values()].map(s => s.mainId)].find(id => enabled.some(a => a.id === id)) || enabled[0]?.id || "";
    const visible = saved.history.map(m => {
      const owner = active.find(d => m.requestId?.includes("/" + d.id + ":"));
      if (!owner?.online && ["running", "approval"].includes(m.status)) return { ...m, status: "unknown" };
      return m;
    });
    for (const m of previews.values()) {
      // Prefer the originating PC; a delayed mirror must not resurrect a cancelled draft.
      const owner = live.get(m.origin);
      if (owner && !owner.messages.some(item => item.id === m.id && item.streaming)) continue;
      if (!messages.has(m.id)) visible.push(m);
    }
    if (persist) save();
    const unsent = Object.entries(saved.pending).map(([clientId, { text, ts }]) => ({ clientId, text, ts }));
    return { ok: true, joined: active.length > 0, devices, mainId, messages: visible, approvals, unsent };
  }

  async function refresh(pcs, progressive = false) {
    for (const id of clients.keys()) {
      if (pcs.some(pc => pcId(pc) === id)) continue;
      clients.delete(id);
      live.delete(id);
      errors.delete(id);
    }
    for (const id of Object.keys(saved.members)) {
      if (!pcs.some(p => pcId(p) === id)) {
        delete saved.members[id];
        applied.delete(id);
      }
    }
    await Promise.all(pcs.map(async pc => {
      const id = pcId(pc);
      try {
        // A connected stream already authenticated this endpoint. Use one
        // lightweight recovery request, never rebuild all subscriptions on a timer.
        const current = clients.get(id);
        const stream = streams.get(id);
        if (stream && stream.client === current && matches(current, pc)) {
          const result = await current.deviceRoom({ action: "state" }, AbortSignal.timeout(4000));
          update(pc, result);
        } else await contact(pc);
        errors.delete(id);
      }
      catch (error) {
        live.delete(id);
        clients.delete(id);
        applied.delete(id);
        errors.set(id, error.message);
        if (error.code === "unauthorized" || error.status === 401) delete saved.members[id];
      }
      if (progressive && listeners.size && live.get(id)?.joined) {
        manageStreams();
        const snapshot = view(latestRegistry().pcs);
        for (const fn of listeners) fn(snapshot);
      }
    }));
  }

  async function link(pcs) {
    const members = Object.values(saved.members);
    const updated = await Promise.allSettled(pcs.filter(pc => live.get(pcId(pc))?.joined).map(async pc => {
      const id = pcId(pc);
      const peers = members.filter(m => m.id !== id).map(({ id, key, host, profile }) =>
        ({ id, key, host, profile, fresh: live.has(id) }));
      const fingerprint = JSON.stringify(peers.map(m => [m.id, m.key, m.host, m.profile]));
      if (applied.get(id) === fingerprint) return;
      await invoke(pc, { action: "members", peers, roomId: saved.roomId });
      applied.set(id, fingerprint);
    }));
    const failed = updated.find(r => r.status === "rejected");
    if (failed) throw failed.reason;
  }

  async function request(input) {
    const pcs = latestRegistry().pcs;
    const find = id => pcs.find(pc => pcId(pc) === id);
    if (input.action === "unpair") {
      const id = input.deviceId;
      if (!Object.hasOwn(saved.members, id)) return { ok: true };
      // Tell the departing PC while we still have its token, then remove its
      // key from reachable peers even if the departing PC is offline.
      await refresh(pcs);
      const selected = find(id);
      let complete = !!live.get(id);
      if (selected && live.get(id)?.joined) {
        try { await invoke(selected, { action: "leave", deviceId: id }); }
        catch { complete = false; }
      }
      delete saved.members[id];
      clients.delete(id);
      live.delete(id);
      applied.delete(id);
      save();
      const others = pcs.filter(pc => pcId(pc) !== id);
      try { await link(others); }
      catch { complete = false; }
      return { ok: complete && Object.keys(saved.members).every(key => live.has(key)) };
    }
    if (input.action === "discard") {
      delete saved.pending[input.clientId];
      return view(pcs);
    }
    if (input.action === "send") {
      saved.pending[input.clientId] ||= { text: input.text, ts: Date.now() };
      save();
    }
    if (input.action === "state" || !clients.size) await refresh(pcs, input.action === "state");
    const selected = find(input.deviceId);
    if (input.action === "join" || input.action === "leave") {
      if (!selected) throw new Error("등록한 기기를 선택해 주세요.");
      await invoke(selected, { ...input, roomId: saved.roomId });
      save();
    }
    // A send to an enrolled PC does not need a fresh membership write on every PC.
    if (input.action !== "send" || !applied.size) await link(pcs);
    const online = pcs.filter(pc => live.get(pcId(pc))?.joined);
    const snapshot = view(pcs);
    switch (input.action) {
      case "state":
      case "join":
      case "leave": return snapshot;
      case "configure": {
        if (online.length !== Object.keys(saved.members).length || !online.length) {
          throw new Error("참여 PC에 모두 연결되면 참가자 설정을 저장할 수 있어요.");
        }
        const results = await Promise.allSettled(online.map(pc => invoke(pc, input)));
        if (results.some(r => r.status === "rejected")) throw new Error("일부 기기에 설정을 적용하지 못했어요. 다시 저장해 주세요.");
        saved.mainId = input.mainId;
        await link(pcs);
        break;
      }
      case "send": {
        // Pin the first accepting host across ambiguous delivery failures.
        const prior = saved.pending[input.clientId];
        if (!prior) return snapshot; // A previously lost receipt was recovered by refresh.
        const pc = prior.pc ? find(prior.pc) : online.find(pc => snapshot.mainId.startsWith(pcId(pc) + ":")) || online[0];
        if (!pc || !live.get(pcId(pc))?.joined) throw new Error("보관할 PC에 연결되지 않았어요. 연결 후 다시 보내 주세요.");
        prior.pc = pcId(pc);
        save();
        await invoke(pc, { ...input, defaultId: snapshot.mainId });
        delete saved.pending[input.clientId];
        break;
      }
      case "approve": {
        const pc = online.find(p => live.get(pcId(p)).approvals.some(a => a.id === input.id));
        if (!pc) throw new Error("승인할 수 있는 상태인지 다시 확인해 주세요.");
        await invoke(pc, input);
        break;
      }
      case "confirm":
      case "cancel": {
        const message = snapshot.messages.find(m => m.requestId === input.requestId);
        const destination = online.find(pc => input.requestId.includes("/" + pcId(pc) + ":"));
        const source = online.find(pc => pcId(pc) === message?.origin);
        const pc = input.action === "cancel" && message?.status === "stored" ? source : destination || source;
        if (!pc) throw new Error("해당 PC에 다시 연결한 뒤 확인해 주세요.");
        await invoke(pc, input);
        break;
      }
      default: throw new Error("지원하지 않는 작업이에요.");
    }
    return view(pcs);
  }

  let queue = Promise.resolve(), refreshing = null;
  const sending = new Map();
  const dispatch = input => {
    // A sleeping secondary PC must not block input to a reachable host. Keep
    // enrollment and revocation serialized, including the first membership sync.
    if (input.action === "send" && refreshing && listeners.size && applied.size &&
        [...live.values()].some(s => s.joined)) {
      const id = input.clientId;
      if (sending.has(id)) return sending.get(id);
      const delivery = request(input).finally(() => sending.delete(id));
      sending.set(id, delivery);
      queue = Promise.allSettled([queue, delivery]);
      return delivery;
    }
    const turn = queue.then(async () => {
      if (input.action === "state") refreshing = input;
      try { return await request(input); }
      finally {
        if (refreshing === input) refreshing = null;
        manageStreams();
      }
    });
    queue = turn.catch(() => {});
    return turn;
  };
  dispatch.subscribe = listener => {
    listeners.add(listener);
    manageStreams();
    return () => {
      listeners.delete(listener);
      manageStreams();
    };
  };
  return dispatch;
});
