const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { worktreeAvailability, createThreadWorktree, removeThreadWorktree } = require("./chat-worktrees");
const { compareWorktrees } = require("./chat-competition-git");

function refuse(code) {
  throw Object.assign(new Error(code), { competitionCode: code });
}

function candidateAgents(agents) {
  return agents.filter(agent => agent.available && agent.enabled !== false && agent.providerId !== "local");
}

function contestantMeta(store, round, contender) {
  if (!store.hasSession(contender.id)) return null;
  const meta = store.readMeta(contender.id);
  const entry = meta?.competitionEntry;
  if (!entry || entry.roundId !== round.id || entry.agentId !== contender.agentId ||
      entry.parentId !== round.parentId || !meta.worktree || meta.workspace !== meta.worktree.path ||
      path.relative(round.root, meta.worktree.repo) || path.basename(meta.workspace) !== contender.id || path.basename(path.dirname(meta.workspace)) !== "worktrees") return null;
  return meta;
}

// A round is a set of normal, individually stoppable threads. Only their IDs
// are accepted over IPC. The renderer never supplies a checkout, branch or SHA.
function createCompetition({ store, getRoom, busy, locked, assertActive, workDetails, notify }) {
  const requireParent = (id, write = false) => {
    assertActive(id);
    const meta = store.readMeta(id);
    if (!meta?.workspace || meta.competitionEntry) refuse("workspace");
    if (write && (store.readOnly || meta.readOnly || meta.permissionMode !== "workspace-write")) refuse("permission");
    return meta;
  };
  const rounds = meta => Array.isArray(meta.competitions) ? meta.competitions : [];
  const active = round => round.members.some(member => busy(member.id));
  const list = id => {
    const meta = requireParent(id);
    return { rounds: rounds(meta).map(({ id, title, createdAt, adopted }) => ({ id, title, createdAt, adopted })) };
  };
  const start = async (sessionId, { text, agentIds }) => {
    const parent = requireParent(sessionId, true);
    if (typeof text !== "string" || !text.trim() || text.length > 32000) refuse("task");
    if (!Array.isArray(agentIds) || agentIds.length < 2 || agentIds.length > 4 || new Set(agentIds).size !== agentIds.length) refuse("agents");
    const available = () => candidateAgents(getRoom(sessionId).publicAgents());
    const chosen = agentIds.map(id => available().find(agent => agent.id === id));
    if (chosen.some(agent => !agent)) refuse("agents");
    if (busy(sessionId) || rounds(parent).some(active)) refuse("busy");
    const source = await worktreeAvailability(parent.workspace);
    if (!source.canCreate || path.relative(source.root, parent.workspace)) refuse("workspace");
    const round = {
      id: randomUUID(), parentId: sessionId, root: source.root, base: source.head, createdAt: Date.now(),
      title: text.trim().replace(/\s+/gu, " ").slice(0, 140), members: [],
    };
    const prepared = [];
    let persisted = false;
    try {
      for (const agent of chosen) {
        const child = store.createSession({
          title: "⚑ " + agent.name + " · " + round.title,
          projectId: parent.projectId, permissionMode: "workspace-write",
          mainAgentId: agent.id,
          // A parent thread's approval exception does not extend to a new checkout.
          agents: { [agent.id]: { ...parent.agents?.[agent.id], enabled: true, toolApproval: "manual", autoApprove: false } },
        });
        locked.add(child.id);
        const state = { id: child.id };
        prepared.push(state);
        const worktree = await createThreadWorktree(store.root, child.id, parent.workspace, source, { fresh: true });
        state.worktree = worktree;
        store.updateMeta(child.id, {
          worktree, workspace: worktree.path, folderId: parent.folderId ?? null,
          ...(typeof parent.fastMode === "boolean" ? { fastMode: parent.fastMode } : {}),
          competitionEntry: { parentId: sessionId, roundId: round.id, agentId: agent.id },
        });
        round.members.push({ id: child.id, agentId: agent.id, name: agent.name });
      }
      const current = requireParent(sessionId, true);
      if (current.workspace !== parent.workspace || busy(sessionId) || current.projectId !== parent.projectId) refuse("stale");
      for (const member of round.members) {
        if (!available().some(agent => agent.id === member.agentId) ||
            !getRoom(member.id).enabledAgents().some(agent => agent.id === member.agentId)) refuse("agents");
      }
      store.updateMeta(sessionId, { competitions: [...rounds(current), round] });
      persisted = true;
      // Schedule only after every checkout has been prepared at exactly the same commit.
      for (const { id } of round.members) getRoom(id).sendUserMessage({ text: text.trim() });
      notify(sessionId, "start", round);
      return { id: round.id };
    } finally {
      for (const { id, worktree } of prepared) {
        try {
          if (!persisted && !busy(id) && !store.readMessagesPage(id, { limit: 1 }).messages.length &&
              (!worktree || await removeThreadWorktree(store.root, id, worktree, { unusedHead: source.head }))) {
            store.deleteSession(id);
          }
        } finally {
          locked.delete(id);
        }
      }
    }
  };

  async function inspect(sessionId, { id, candidateId, token }, action) {
    const applying = action === "apply";
    const parent = requireParent(sessionId, applying);
    const round = rounds(parent).find(round => round.id === id && round.parentId === sessionId);
    if (!round || path.relative(round.root, parent.workspace)) refuse("stale");
    const rows = [];
    const entries = [];
    for (const member of round.members) {
      const child = contestantMeta(store, round, member);
      const row = { ...member, status: "missing" };
      rows.push(row);
      if (!child) continue;
      const messages = store.readMessagesPage(member.id, { limit: 12 }).messages;
      const last = messages.at(-1);
      row.status = busy(member.id) ? "running" : last?.authorType !== "agent" || last.phase === "commentary"
        ? "stopped" : last.error ? "failed" : "completed";
      if (row.status !== "running" && last?.authorType === "agent") {
        row.durationMs = last.durationMs;
        row.summary = last.text?.slice(0, 1200);
        if (last.workTrace?.id) {
          const details = await workDetails(member.id, last.workTrace.id);
          row.checks = details?.work?.checks || {};
        }
      }
      if (row.status !== "running") entries.push({ id: member.id, path: child.workspace, branch: child.worktree.branch });
    }
    const result = { id, base: round.base, title: round.title, rows, adopted: round.adopted, comparisons: [] };
    if (action === "status") return result;
    if (rows.some(row => row.status === "running")) refuse("busy");
    if (!entries.length) refuse("stale");
    const assertCurrent = () => {
      const current = requireParent(sessionId, applying);
      const latest = rounds(current).find(item => item.id === id);
      if (!latest || latest.root !== round.root || latest.base !== round.base || current.workspace !== parent.workspace ||
          (applying && (latest.adopted || busy(sessionId))) || active(round)) refuse("stale");
      for (const entry of entries) {
        const member = round.members.find(item => item.id === entry.id);
        if (contestantMeta(store, round, member)?.workspace !== entry.path) refuse("stale");
      }
    };
    const selected = rows.find(row => row.id === candidateId);
    if (applying && (selected?.status !== "completed" || !token || round.adopted)) refuse("stale");
    assertCurrent();
    const review = await compareWorktrees({
      root: round.root, base: round.base, assertCurrent,
      entries: applying ? entries.filter(entry => entry.id === candidateId) : entries,
      apply: applying ? { id: candidateId, token } : null,
    });
    if (applying) {
      const history = rounds(store.readMeta(sessionId));
      store.updateMeta(sessionId, { competitions: history.map(item => item.id === id ? { ...item, adopted: candidateId } : item) });
      notify(sessionId, "adopt", selected);
      return review;
    }
    assertCurrent();
    for (const row of rows) Object.assign(row, review.results.find(item => item.id === row.id));
    result.comparisons = review.comparisons;
    return result;
  }

  return async (sessionId, action, input = {}) => {
    if (action === "list") return list(sessionId);
    if (!["start", "status", "compare", "apply"].includes(action)) refuse("invalid");
    if (action === "status") return inspect(sessionId, input, action);
    if (locked.has(sessionId)) refuse("busy");
    const locks = [sessionId];
    if (action === "apply") {
      const round = rounds(requireParent(sessionId, true)).find(round => round.id === input.id);
      if (!round || round.members.some(member => locked.has(member.id))) refuse("busy");
      locks.push(...round.members.map(member => member.id));
    }
    for (const id of locks) locked.add(id);
    try {
      return action === "start" ? await start(sessionId, input) : await inspect(sessionId, input, action);
    } finally {
      for (const id of locks) locked.delete(id);
    }
  };
}

module.exports = { createCompetition, candidateAgents };
