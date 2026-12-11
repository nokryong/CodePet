const { t: uiText } = require("./ui-i18n");
const {
  readInstructions,
  applySyncedInstruction,
  splitInstructionContent,
  mergeInstructionContent,
  computeInstructionDiff,
  LOCAL_ONLY_START,
  LOCAL_ONLY_END,
} = require("./agent-instructions");

const AGENT_IDS = Object.freeze(["claude", "codex", "agy"]);

function createAgentInstructionsSync({
  sync,
  getConfig,
  setConfig,
  backupDir,
  deviceId = () => "local",
  instructionOptions,
  onStatus = () => {},
  now = Date.now,
}) {
  let closed = false;
  let uploading = false;
  let lastError = null;
  const conflicts = new Map();

  function buildConflict(item, split, remote) {
    return {
      id: item.id,
      label: item.label,
      file: item.file,
      localSharedText: split.sharedText,
      remoteSharedText: remote.text,
      remoteHash: remote.hash,
      remoteUpdatedAt: remote.updatedAt || null,
      remoteUpdatedBy: remote.updatedBy || null,
      diff: computeInstructionDiff(split.sharedText, remote.text),
    };
  }

  const config = () => {
    const raw = getConfig?.();
    return {
      enabled: raw?.enabled === true,
      states: raw?.states && typeof raw.states === "object" ? raw.states : {},
    };
  };

  const saveConfig = (patch) => {
    const current = config();
    setConfig?.({
      ...current,
      ...patch,
      states: patch.states ? patch.states : current.states,
    });
  };

  function inspectItems(remoteMap = sync?.instructionsMetadata?.() || new Map()) {
    const current = config();
    const localItems = readInstructions(instructionOptions);
    return localItems.map((item) => {
      const remote = remoteMap.get(item.id) || null;
      const saved = current.states[item.id] || {};
      let split = null;
      let markerError = item.error || null;
      if (!markerError) {
        try {
          split = splitInstructionContent(item.text || "");
        } catch (error) {
          markerError = error.message;
        }
      }
      const conflict = conflicts.get(item.id) || null;
      let state = "disabled";
      if (current.enabled) {
        if (markerError) state = "error";
        else if (conflict) state = "conflict";
        else if (!remote) state = split.sharedText ? "local-only" : "empty";
        else if (split.sharedHash === remote.hash) state = "synced";
        else if (saved.ignoredRemoteHash === remote.hash || (saved.baseHash && remote.hash === saved.baseHash)) state = "local-modified";
        else state = "out-of-sync";
      }
      return {
        id: item.id,
        label: item.label,
        file: item.file,
        exists: item.exists,
        state,
        hasLocalOnly: Boolean(split?.hasLocalOnly),
        markerError,
        hasRemote: Boolean(remote),
        remoteUpdatedAt: remote?.updatedAt || null,
        remoteUpdatedBy: remote?.updatedBy || null,
        lastAppliedAt: saved.lastAppliedAt || null,
        lastUploadedAt: saved.lastUploadedAt || null,
        lastBackupPath: saved.lastBackupPath || null,
        conflict,
      };
    });
  }

  function status({ applied = [] } = {}) {
    const current = config();
    const memorySyncStatus = sync?.status?.() || { enabled: false };
    const remoteMap = sync?.instructionsMetadata?.() || new Map();
    const items = inspectItems(remoteMap);
    return {
      enabled: current.enabled,
      memorySyncEnabled: memorySyncStatus.enabled === true,
      repo: memorySyncStatus.repo || "codepet-memory",
      account: memorySyncStatus.account || null,
      error: lastError,
      localOnlyStart: LOCAL_ONLY_START,
      localOnlyEnd: LOCAL_ONLY_END,
      applied: [...applied],
      items,
      conflicts: items.filter((item) => item.conflict).map((item) => item.conflict),
    };
  }

  function publish(extra) {
    if (!closed) onStatus(status(extra));
  }

  function reconcileRemote(remoteMap = sync?.instructionsMetadata?.() || new Map()) {
    if (closed || uploading) return { applied: [], conflicts: [] };
    const current = config();
    if (!current.enabled) {
      conflicts.clear();
      return { applied: [], conflicts: [] };
    }
    const nextStates = { ...current.states };
    let stateChanged = false;
    const applied = [];
    const localItems = readInstructions(instructionOptions);

    for (const item of localItems) {
      const remote = remoteMap.get(item.id);
      if (!remote || item.error) {
        conflicts.delete(item.id);
        continue;
      }
      let split;
      try {
        split = splitInstructionContent(item.text || "");
      } catch {
        // Broken local-only markers: never overwrite the user's file.
        conflicts.delete(item.id);
        continue;
      }
      const prev = nextStates[item.id] || {};
      if (split.sharedHash === remote.hash) {
        conflicts.delete(item.id);
        if (prev.baseHash !== remote.hash || prev.ignoredRemoteHash) {
          nextStates[item.id] = { ...prev, baseHash: remote.hash, ignoredRemoteHash: null };
          stateChanged = true;
        }
        continue;
      }

      if (prev.ignoredRemoteHash === remote.hash) {
        conflicts.delete(item.id);
        continue;
      }

      const localEmpty = !item.exists || split.sharedText === "";
      const localUnchangedSinceBase = Boolean(prev.baseHash && split.sharedHash === prev.baseHash);
      const remoteUnchangedSinceBase = Boolean(prev.baseHash && remote.hash === prev.baseHash);

      if (localEmpty || localUnchangedSinceBase) {
        const merged = mergeInstructionContent(remote.text, item.text || "");
        const result = applySyncedInstruction(
          { id: item.id, text: merged, backupDir, now },
          instructionOptions
        );
        nextStates[item.id] = {
          ...prev,
          baseHash: remote.hash,
          ignoredRemoteHash: null,
          lastAppliedAt: now(),
          lastBackupPath: result.backupPath,
        };
        stateChanged = true;
        conflicts.delete(item.id);
        applied.push(item.id);
      } else if (remoteUnchangedSinceBase) {
        // Only this PC edited the shared section; keep local changes until manual upload.
        conflicts.delete(item.id);
      } else {
        conflicts.set(item.id, buildConflict(item, split, remote));
      }
    }

    if (stateChanged) saveConfig({ states: nextStates });
    lastError = null;
    publish({ applied });
    return { applied, conflicts: [...conflicts.values()] };
  }

  async function setEnabled(enabled) {
    const nextEnabled = enabled === true;
    lastError = null;
    saveConfig({ enabled: nextEnabled });
    if (!nextEnabled) {
      conflicts.clear();
      publish({ applied: [] });
      return status();
    }
    if (sync?.status?.().enabled) {
      const first = reconcileRemote(sync.instructionsMetadata());
      await sync.syncNow();
      const second = reconcileRemote(sync.instructionsMetadata());
      const applied = [...new Set([...first.applied, ...second.applied])];
      return status({ applied });
    } else {
      publish({ applied: [] });
    }
    return status();
  }

  async function upload({ id, force = false } = {}) {
    const current = config();
    if (!current.enabled) throw new Error(uiText("에이전트 지침 동기화가 꺼져 있어요."));
    if (!sync?.status?.().enabled) throw new Error(uiText("먼저 기억 동기화를 켜 주세요."));
    if (id !== undefined && !AGENT_IDS.includes(id)) throw new Error(uiText("알 수 없는 에이전트입니다."));

    const targetIds = id ? [id] : [...AGENT_IDS];
    const localItems = readInstructions(instructionOptions);
    const prepared = [];
    for (const targetId of targetIds) {
      const item = localItems.find((entry) => entry.id === targetId);
      if (!item) continue;
      if (item.error) throw new Error(item.error);
      if (!id && !item.exists) continue;
      const split = splitInstructionContent(item.text || "");
      prepared.push({ item, split });
    }
    if (!prepared.length) {
      throw new Error(uiText("올릴 지침 파일이 아직 없어요."));
    }

    const ts = now();
    const authorDevice = deviceId();
    let outcome;
    uploading = true;
    try {
      outcome = await sync.updateInstructionsMetadata((entries) => {
        const uploaded = [];
        const conflicted = [];
        for (const { item, split } of prepared) {
          const previous = entries.get(item.id);
          const baseHash = current.states[item.id]?.baseHash || null;
          if (!force && previous && previous.hash !== baseHash && previous.hash !== split.sharedHash) {
            conflicted.push({ item, split, remote: previous });
            continue;
          }
          const rev = (previous && Number.isSafeInteger(previous.rev) ? previous.rev : 0) + 1;
          entries.set(item.id, {
            agentId: item.id,
            text: split.sharedText,
            hash: split.sharedHash,
            updatedAt: ts,
            updatedBy: authorDevice,
            rev,
          });
          uploaded.push({ item, split });
        }
        return { uploaded, conflicted };
      });
    } finally {
      uploading = false;
    }

    const latest = config();
    const nextStates = { ...latest.states };
    for (const { item, split } of outcome.uploaded) {
      const prev = nextStates[item.id] || {};
      nextStates[item.id] = {
        ...prev,
        baseHash: split.sharedHash,
        ignoredRemoteHash: null,
        lastUploadedAt: ts,
      };
      conflicts.delete(item.id);
    }
    for (const { item, split, remote } of outcome.conflicted) {
      conflicts.set(item.id, buildConflict(item, split, remote));
    }
    if (outcome.uploaded.length) saveConfig({ states: nextStates });
    lastError = null;
    publish({ applied: [] });
    return status();
  }

  async function resolveConflict({ id, choice }) {
    if (!AGENT_IDS.includes(id)) throw new Error(uiText("알 수 없는 에이전트입니다."));
    if (!["remote", "local", "upload-local"].includes(choice)) {
      throw new Error(uiText("올바르지 않은 충돌 해결 선택입니다."));
    }
    const remote = sync?.instructionsMetadata?.().get(id);
    if (!remote) {
      conflicts.delete(id);
      publish({ applied: [] });
      return status();
    }

    if (choice === "upload-local") {
      return upload({ id, force: true });
    }

    const latest = config();
    const nextStates = { ...latest.states };
    const prev = nextStates[id] || {};
    if (choice === "remote") {
      const item = readInstructions(instructionOptions).find((entry) => entry.id === id);
      if (item?.error) throw new Error(item.error);
      const merged = mergeInstructionContent(remote.text, item?.text || "");
      const applied = applySyncedInstruction({ id, text: merged, backupDir, now }, instructionOptions);
      nextStates[id] = {
        ...prev,
        baseHash: remote.hash,
        ignoredRemoteHash: null,
        lastAppliedAt: now(),
        lastBackupPath: applied.backupPath,
      };
      saveConfig({ states: nextStates });
      conflicts.delete(id);
      lastError = null;
      publish({ applied: [id] });
      return status({ applied: [id] });
    }

    // choice === "local": keep this PC's file and remember we skipped this remote hash.
    nextStates[id] = {
      ...prev,
      ignoredRemoteHash: remote.hash,
    };
    saveConfig({ states: nextStates });
    conflicts.delete(id);
    lastError = null;
    publish({ applied: [] });
    return status();
  }

  async function syncNow() {
    if (closed || !sync?.status?.().enabled) return status();
    await sync.syncNow();
    const { applied } = reconcileRemote(sync.instructionsMetadata());
    return status({ applied });
  }

  function close() {
    closed = true;
    conflicts.clear();
    return null;
  }

  return {
    status,
    setEnabled,
    upload,
    resolveConflict,
    syncNow,
    reconcileRemote,
    close,
  };
}

module.exports = { createAgentInstructionsSync, AGENT_IDS };
