(function attachRemoteRoomSettings(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetRemoteRoomSettings = api;
})(globalThis, () => {
  function createRemoteRoomSettings(ctx) {
    const { uiText, store, dom, ui } = ctx;

    function effortName(id) {
      const labels = {
        default: uiText("CLI 설정"),
        minimal: uiText("최소"),
        low: uiText("낮음"),
        medium: uiText("중간"),
        high: uiText("높음"),
        xhigh: uiText("매우 높음"),
        max: uiText("최대"),
        ultra: uiText("극대"),
      };
      return Object.hasOwn(labels, id) ? labels[id] : id;
    }

    function settingSwitch(label, on, action, hint = "", disabled = false) {
      const row = document.createElement("div");
      row.className = "room-setting-switch";
      const copy = document.createElement("div");
      copy.textContent = label;
      if (hint) {
        const note = document.createElement("small");
        note.textContent = hint;
        copy.append(note);
      }
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = `switch-btn${on ? " is-on" : ""}`;
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-label", label);
      toggle.setAttribute("aria-checked", String(on));
      toggle.textContent = on ? uiText("켜짐") : uiText("꺼짐");
      toggle.disabled = disabled;
      toggle.addEventListener("click", action);
      row.append(copy, toggle);
      return row;
    }

    function settingSelect(label, choices, current, inherited, change, disabled) {
      const field = document.createElement("label");
      field.className = "agent-config-field";
      const heading = document.createElement("span");
      heading.textContent = label;
      const select = document.createElement("select");
      if (inherited !== null) select.append(new Option(uiText`앱 기본값 따름 · ${inherited}`, ""));
      select.append(new Option(uiText("CLI 설정 따름"), "default"));
      for (const { id, label: title } of choices) {
        if (id && id !== "default") select.append(new Option(title || id, id));
      }
      if (current && current !== "default" && !choices.some(option => option.id === current)) {
        const stale = new Option(uiText`${current} (지원 확인 불가)`, current);
        stale.disabled = true;
        select.append(stale);
      }
      select.value = current;
      select.disabled = disabled;
      select.addEventListener("change", () => change(select.value));
      field.append(heading, select);
      return field;
    }

    function renderParticipantPicker(editor, agents, locked) {
      const panel = document.getElementById("settings-participants");
      panel.hidden = !ctx.state.supportsRoomActions;
      panel.replaceChildren();
      if (panel.hidden) return;
      const actions = document.createElement("div");
      actions.className = "participant-actions";
      actions.append(ui.actionButton(uiText("CLI 다시 탐지"), locked, () => void participantAction(editor, "providersRefresh")));
      if (!editor.accounts) {
        actions.append(ui.actionButton(uiText("참가자 추가"), locked, () => void participantAction(editor, "accountsList"), true));
      } else {
        const accounts = editor.accounts.filter(account => !agents.some(agent => account.kind === "preset"
          ? agent.presetId === account.id : account.kind === "cli"
            ? agent.id === account.providerId
            : agent.providerId === (account.providerId || "codex") && agent.profileKey === account.key));
        if (accounts.length) {
          const select = document.createElement("select");
          accounts.forEach((account, index) => {
            const kind = account.kind === "preset" ? [uiText("프리셋"), "@" + account.mention, account.providerId, account.model].join(" · ")
              : account.kind === "cli" ? uiText("기본 CLI") : account.kind === "api" ? "API" : account.providerId;
            select.append(new Option(`${account.name || account.label || account.email || account.model || account.providerId} · ${kind}`, String(index)));
          });
          panel.append(ui.participantField(uiText("참가자 추가 (CLI·프리셋·로컬·API 모델)"), select, locked));
          actions.append(ui.actionButton(uiText("추가"), locked, () => {
            const account = accounts[select.selectedIndex];
            if (account) void participantAction(editor, "agentAdd", {
              providerId: account.providerId || "codex", profileKey: account.kind === "cli" || account.kind === "preset" ? "" : account.key,
              ...(account.kind === "preset" ? { presetId: account.id } : {}),
            });
          }, true));
        } else {
          const hint = document.createElement("small");
          hint.textContent = uiText("추가할 수 있는 참가자가 없어요.");
          panel.append(hint);
        }
        actions.append(ui.actionButton(uiText("닫기"), locked, () => {
          editor.accounts = null;
          renderParticipantPicker(editor, agents, locked);
        }));
      }
      panel.append(actions);
    }

    function participantDetails(editor, agent, locked, expanded) {
      const details = document.createElement("details");
      details.dataset.agentId = "identity:" + agent.id;
      details.open = expanded.has(details.dataset.agentId);
      const summary = document.createElement("summary");
      summary.textContent = [uiText("이름 / 호출명"), uiText("캐릭터")].join(" · ");
      const fields = document.createElement("div");
      fields.className = "agent-config-row";
      const name = document.createElement("input");
      const mention = document.createElement("input");
      name.maxLength = mention.maxLength = 40;
      name.value = agent.name || "";
      mention.value = agent.mention || "";
      const character = document.createElement("select");
      character.append(new Option(uiText("기본 캐릭터 사용"), ""));
      for (const [id, label] of Object.entries(editor.access?.characterNames || {})) {
        character.append(new Option(uiText(label), id));
      }
      character.value = agent.characterOverride || "";
      const configure = patch => void participantAction(editor, "agentConfigure", { agentId: agent.id, patch });
      const actions = document.createElement("div");
      actions.className = "participant-actions";
      actions.append(ui.actionButton(uiText("저장"), locked, () => {
        const patch = {};
        if (name.value !== (agent.name || "")) patch.name = name.value;
        if (mention.value !== (agent.mention || "")) patch.mention = mention.value;
        if (character.value !== (agent.characterOverride || "")) patch.character = character.value;
        if (Object.keys(patch).length) configure(patch);
      }, true));
      if (!agent.isMain) {
        if (agent.id === agent.providerId && agent.available && agent.providerId !== "local") {
          actions.append(ui.actionButton(uiText("메인으로 지정"), locked, () => configure({ isMain: true })));
        }
        actions.append(ui.actionButton(uiText("이 방에서 빼기"), locked,
          () => void participantAction(editor, "agentRemove", { agentId: agent.id })));
      }
      fields.append(ui.participantField(uiText("표시 이름"), name, locked),
        ui.participantField(uiText`${agent.name} 호출명 (@)`, mention, locked),
        ui.participantField(uiText("캐릭터"), character, locked), actions);
      details.append(summary, fields);
      return details;
    }

    function renderRoomSettingsSheet(activeRoom) {
      const editor = ctx.state.roomEditor;
      if (dom.sheetRoomSettings.hidden || !activeRoom || !editor || editor.epoch !== ctx.state.connectEpoch || editor.id !== activeRoom.id) return;
      if (document.activeElement !== dom.settingsRoomTitle) dom.settingsRoomTitle.value = activeRoom.title || "";
      const state = store.getState();
      const mode = activeRoom.permissionMode || "chat";
      const agents = activeRoom.agents || [];
      const providers = state.roomProvidersByRoom[activeRoom.id] || [];
      const locked = editor.busy || state.connection !== "connected";
      dom.settingsRoomManage.hidden = !ctx.state.supportsRoomActions;
      if (dom.settingsRoomManage && globalThis.codepetHostTools) {
        let tools = document.getElementById("btn-host-tools");
        if (!tools) {
          tools = document.createElement("button");
          tools.id = "btn-host-tools";
          tools.className = "btn btn-ghost btn-compact";
          tools.type = "button";
          tools.textContent = uiText("PC 도구");
          dom.roomChangesBtn.parentElement.append(tools);
        }
        tools.hidden = !ctx.state.supportsHostActions;
        tools.disabled = locked;
        tools.onclick = () => {
          const epoch = ctx.state.connectEpoch, id = activeRoom.id, peer = ctx.state.client;
          const invoke = async (method, args) => {
            if (epoch !== ctx.state.connectEpoch || peer !== ctx.state.client || id !== store.getState().activeRoomId) throw new Error(uiText("이 PC에 연결할 수 없어요"));
            if (method === "hostTools" && args.op === "open") await peer.invoke("sessionsSelect", { sessionId: id });
            return peer.invoke(method, args);
          };
          void globalThis.codepetHostTools.open(state.pcName || state.activePcKey, "general", id, invoke);
        };
      }
      dom.roomChangesBtn.disabled = state.connection !== "connected";
      // Older hosts do not report the archive state, so the toggle only appears when it is known.
      dom.roomArchiveBtn.hidden = typeof activeRoom.archived !== "boolean";
      dom.roomArchiveBtn.textContent = activeRoom.archived ? uiText("보관 해제") : uiText("보관하기");
      dom.roomArchiveBtn.disabled = locked;
      const snapshot = JSON.stringify([mode, agents, providers, editor.access, locked]);
      if (editor.snapshot === snapshot) return;
      const expanded = new Set(editor.snapshot
        ? Array.from(dom.settingsAgentList.querySelectorAll("details[open]"), details => details.dataset.agentId) : []);
      editor.snapshot = snapshot;
      for (const btn of dom.settingsPermissionGroup.querySelectorAll("[data-perm]")) {
        btn.classList.toggle("is-active", btn.dataset.perm === mode);
        btn.setAttribute("aria-checked", String(btn.dataset.perm === mode));
        btn.disabled = locked;
      }
      dom.roomRenameForm.querySelector("button").disabled = locked;
      const fast = document.getElementById("settings-fast-mode");
      fast.hidden = !editor.access?.fastMode;
      if (!fast.hidden) {
        const capable = agents.filter(a => a.enabled && a.available && a.fastModeSupported);
        const on = capable.some(a => a.fastMode);
        fast.replaceChildren(settingSwitch(uiText("고속 모드"), on,
          () => void updateRoomPatch({ fastMode: !on }, editor),
          capable.length ? uiText("고속 모드 · 사용량·요금이 더 높을 수 있습니다.") : uiText("고속 모드를 지원하는 모델을 선택하세요."),
          locked || !capable.length));
      }
      renderParticipantPicker(editor, agents, locked);
      if (!agents.length) {
        const emptyLi = document.createElement("li");
        emptyLi.className = "empty-state";
        emptyLi.textContent = uiText("이 방에서 에이전트 목록을 지원하지 않아요.");
        dom.settingsAgentList.replaceChildren(emptyLi);
        return;
      }
      const rows = agents.map(agent => {
        const li = document.createElement("li");
        li.className = "agent-toggle-card";
        const providerId = agent.providerId || agent.id;
        const change = patch => void updateRoomPatch({ agentId: agent.id, ...patch }, editor);
        const name = agent.name || ui.agentDisplayName(agent.id);
        const head = settingSwitch(name, agent.enabled !== false, () => change({ enabled: agent.enabled === false }),
          [agent.isMain ? uiText("메인") : "", agent.available === false ? uiText("사용 불가") : `@${agent.mention || name}`]
            .filter(Boolean).join(" · "), locked);
        head.classList.add("agent-toggle-head");
        head.prepend(ui.createAvatarElement(providerId, name, { small: true, avatarUrl: agent.avatarUrl }));
        li.append(head);
        // Older hosts omit this field and do not support the new option.
        if (typeof agent.includeInGroup === "boolean") li.append(settingSwitch(uiText("그룹 호출에 포함"), agent.includeInGroup,
          () => change({ includeInGroup: !agent.includeInGroup }), uiText("그룹 호출에서 제외해도 직접 멘션할 수 있어요."), locked));
        if (ctx.state.supportsRoomActions) li.append(participantDetails(editor, agent, locked, expanded));
        if (providerId === "local") return li;

        const provider = providers.find(p => p.id === agent.id) || providers.find(p => p.id === providerId);
        const models = (provider?.modelOptions || []).map(opt => typeof opt === "string"
          ? { id: opt } : { ...opt, id: opt.id || opt.value, label: opt.label || opt.name });
        const model = agent.model || "default";
        const selected = models.find(opt => opt.id === model);
        const efforts = (selected?.efforts ?? (editor.access ? [] : provider?.efforts || [])).map(opt => {
          const id = typeof opt === "string" ? opt : opt.id || opt.value;
          return { id, label: opt.label || effortName(id) };
        });
        const inherited = agent.defaultModel || "default";
        const inheritedName = models.find(opt => opt.id === inherited)?.label || (inherited === "default" ? uiText("CLI 설정") : inherited);
        const inheritedEffort = model === inherited ? agent.defaultEffort || "default" : "default";
        const details = document.createElement("details");
        details.dataset.agentId = agent.id;
        details.open = expanded.has(agent.id);
        const summary = document.createElement("summary");
        summary.textContent = [selected?.label || (model === "default" ? uiText("CLI 설정") : model),
          efforts.length ? effortName(agent.effort || "default") : ""].filter(Boolean).join(" · ");
        details.append(summary);
        const config = document.createElement("div");
        config.className = "agent-config-row";
        const unavailable = locked || provider?.available === false;
        config.append(settingSelect(uiText("모델"), models, agent.modelOverride ?? model,
          agent.modelOverride === undefined ? null : inheritedName,
          value => change({ model: value, effort: "" }), unavailable || !models.length));
        config.append(settingSelect(uiText("추론 강도"), efforts, agent.effortOverride ?? (agent.effort || "default"),
          agent.effortOverride === undefined ? null : effortName(inheritedEffort),
          value => change({ effort: value }), unavailable || (!efforts.length && !agent.effortOverride)));
        if (!efforts.length) {
          const hint = document.createElement("small");
          hint.textContent = uiText("이 모델에서 CLI가 제공한 추론 선택지가 없습니다");
          config.append(hint);
        }
        details.append(config);
        const approval = globalThis.codepetToolApproval.create({
          uiText, agent: { ...agent, name }, permissionMode: mode, remote: true, access: editor.access, locked,
          target: `${state.pcName || state.activePcKey} · ${activeRoom.title}`,
          askApproval: (message, confirmLabel) => ctx.remoteConfirm(message, { title: uiText("도구 승인"), confirmLabel, danger: true }),
          save: patch => updateRoomPatch({ agentId: agent.id, ...patch }, editor),
        });
        const field = document.createElement("label");
        field.className = "agent-config-field agent-approval";
        const heading = document.createElement("span");
        heading.textContent = uiText("도구 승인");
        field.append(heading, approval.select);
        if (!approval.hint.hidden) field.append(approval.hint);
        head.after(field);
        li.append(details);
        return li;
      });
      dom.settingsAgentList.replaceChildren(...rows);
    }

    function openRoomSettingsSheet() {
      const epoch = ctx.state.connectEpoch;
      const state = store.getState();
      const room = state.rooms.find((r) => r.id === state.activeRoomId);
      if (!room) return;
      const editor = ctx.state.roomEditor = { id: room.id, epoch, busy: true };
      dom.roomSettingsError.hidden = true;
      dom.sheetRoomSettings.hidden = false;
      renderRoomSettingsSheet(room);
      void ctx.state.client.getRoom(room.id).then((res) => {
        if (ctx.state.roomEditor !== editor || epoch !== ctx.state.connectEpoch || res?.room?.id !== room.id) return;
        editor.access = res.agentSettings || null;
        if (Array.isArray(res.room.providers)) {
          store.setRoomProviders(room.id, res.room.providers);
        }
        store.upsertRoom(res.room);
      }).catch(error => {
        if (ctx.state.roomEditor !== editor || epoch !== ctx.state.connectEpoch) return;
        dom.roomSettingsError.textContent = error?.message || uiText("이 PC에 연결할 수 없어요");
        dom.roomSettingsError.hidden = false;
      }).finally(() => {
        if (ctx.state.roomEditor !== editor || epoch !== ctx.state.connectEpoch) return;
        editor.busy = false;
        renderRoomSettingsSheet(store.getState().rooms.find(r => r.id === room.id));
      });
    }

    async function participantAction(editor, method, args = {}) {
      if (!ctx.state.supportsRoomActions) return;
      return editRoom(editor, async roomId => {
        const remote = ctx.state.client;
        const reply = await remote.invoke(method, { sessionId: roomId, ...args });
        if (editor !== ctx.state.roomEditor || editor.epoch !== ctx.state.connectEpoch || roomId !== store.getState().activeRoomId) return;
        editor.accounts = method === "accountsList"
          ? [...(reply.presets || []).map(preset => ({ ...preset, kind: "preset" })), ...(reply.accounts || [])] : null;
        if (method !== "accountsList") return remote.getRoom(roomId);
      });
    }

    // Thread-scoped v4 actions (memories, workspace review) act on the thread this device selected on
    // the PC. The selection is per device, so it never moves the PC user's own active thread.
    async function withRemoteRoom(roomId, action) {
      const epoch = ctx.state.connectEpoch;
      try {
        if (ctx.state.remoteSelection.epoch !== epoch || ctx.state.remoteSelection.roomId !== roomId) {
          await ctx.state.client.invoke("sessionsSelect", { sessionId: roomId });
          if (epoch === ctx.state.connectEpoch) ctx.state.remoteSelection = { epoch, roomId };
        }
        return await action();
      } catch (error) {
        ctx.state.remoteSelection = { epoch: -1, roomId: null };
        throw error;
      }
    }

    function updateRoomPatch(patch, editor = ctx.state.roomEditor) {
      return editRoom(editor, roomId => ctx.state.client.updateRoom(roomId, patch));
    }

    async function editRoom(editor, apply) {
      const epoch = ctx.state.connectEpoch;
      const roomId = store.getState().activeRoomId;
      if (!roomId || !editor || editor !== ctx.state.roomEditor || editor.busy || editor.epoch !== epoch || editor.id !== roomId) return;
      editor.busy = true;
      renderRoomSettingsSheet(store.getState().rooms.find(r => r.id === roomId));
      dom.roomSettingsError.hidden = true;
      try {
        const res = await apply(roomId);
        if (epoch !== ctx.state.connectEpoch || editor !== ctx.state.roomEditor || res?.room?.id !== roomId) return;
        if (res.agentSettings) editor.access = res.agentSettings;
        if (Array.isArray(res.room.providers)) store.setRoomProviders(roomId, res.room.providers);
        store.upsertRoom(res.room);
        return true;
      } catch (error) {
        if (epoch !== ctx.state.connectEpoch || editor !== ctx.state.roomEditor) return;
        dom.roomSettingsError.textContent = error?.message || uiText("설정을 변경하지 못했어요.");
        dom.roomSettingsError.hidden = false;
      } finally {
        if (epoch === ctx.state.connectEpoch && editor === ctx.state.roomEditor) {
          editor.busy = false;
          renderRoomSettingsSheet(store.getState().rooms.find(r => r.id === roomId));
        }
      }
    }

    return {
      effortName,
      settingSwitch,
      settingSelect,
      renderParticipantPicker,
      participantDetails,
      renderRoomSettingsSheet,
      openRoomSettingsSheet,
      participantAction,
      withRemoteRoom,
      updateRoomPatch,
      editRoom,
    };
  }

  return { createRemoteRoomSettings };
});
