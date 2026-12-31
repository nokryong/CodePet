// 채팅 창: 참가자·모델 설정 팝오버, 토론, 작업 폴더·권한
function makeField(labelText, control) {
  const field = document.createElement("label");
  field.className = "popover-field";
  const label = document.createElement("span");
  label.textContent = labelText;
  field.append(label, control);
  return field;
}

function openAgentPopover(anchor, agentId, { withMention = false } = {}) {
  const sessionId = activeSessionId;
  const agent = agentById(agentId);
  const provider = providerById(agentId);
  if (!agent || !provider) return;
  const config = sessionMeta?.agents?.[agentId] || {};

  openPopover(anchor, (root) => {
    const head = document.createElement("div");
    head.className = "popover-head";
    const dot = makeAgentAvatar(agent, "popover-avatar");
    const name = document.createElement("strong");
    name.textContent = `${agent.name} (@${agentMention(agent)})`;
    head.append(dot, name);
    root.append(head);
    const canEdit = !storeReadOnly && !sessionMeta?.readOnly;
    if (withMention && agent.available && agent.enabled && canEdit) {
      const mention = document.createElement("button");
      mention.type = "button";
      mention.className = "button";
      mention.textContent = uiText`@${agentMention(agent)} 멘션`;
      mention.addEventListener("click", () => {
        closePopover();
        insertAgentMention(agentMention(agent));
      });
      root.append(mention);
    }

    const status = document.createElement("p");
    status.className = "popover-status";
    if (provider.available) {
      if (agent.providerId === "local") {
        const mode = sessionMeta?.permissionMode || "chat";
        const enforcement = provider.permissions?.[mode]?.enforcement || "chat-only";
        status.textContent = (provider.kind === "api" ? "API" : uiText("로컬")) + " · " + ENFORCEMENT_LABEL[enforcement];
      } else status.textContent = uiText`CLI 확인됨 · ${provider.version || ""}`;
      if (agent.isMain) status.textContent = `${uiText("메인")} · ${status.textContent}`;
      if (agent.reason) status.textContent += ` · ${agent.reason}`;
    } else {
      status.classList.add("is-warning");
      status.textContent = provider.reason || uiText("CLI를 사용할 수 없습니다.");
    }
    root.append(status);
    if (agent.accountLabel) {
      const account = document.createElement("p");
      account.className = "popover-hint";
      account.textContent = agent.accountLabel;
      root.append(account);
    }

    const identityForm = document.createElement("form");
    identityForm.className = "agent-identity-form";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.maxLength = 40;
    nameInput.value = agent.name;
    nameInput.placeholder = provider.name;
    const mentionInput = document.createElement("input");
    mentionInput.type = "text";
    mentionInput.maxLength = 41;
    mentionInput.value = agentMention(agent);
    mentionInput.placeholder = agent.id;
    mentionInput.spellcheck = false;
    const saveIdentity = document.createElement("button");
    saveIdentity.type = "submit";
    saveIdentity.className = "button popover-submit";
    saveIdentity.textContent = uiText("이름 저장");
    identityForm.append(makeField(uiText("표시 이름"), nameInput), makeField(uiText("호출명 (@)"), mentionInput), saveIdentity);
    identityForm.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.isComposing) event.preventDefault();
    });
    identityForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (activeSessionId !== sessionId) return;
      const patch = {};
      if (nameInput.value !== agent.name) patch.name = nameInput.value;
      if (mentionInput.value !== agentMention(agent)) patch.mention = mentionInput.value;
      if (Object.keys(patch).length === 0) {
        closePopover();
        return;
      }
      saveIdentity.disabled = true;
      const result = await configureAgent(agentId, patch);
      saveIdentity.disabled = false;
      if (result && activeSessionId === sessionId && identityForm.isConnected) closePopover();
    });
    root.append(identityForm);

    const picker = chatArtwork.characterSelect(config.character, uiText("기본 캐릭터 사용"), uiText);
    picker.addEventListener("change", async () => {
      if (activeSessionId !== sessionId) return;
      picker.disabled = true;
      const result = await configureAgent(agentId, { character: picker.value });
      picker.disabled = false;
      if (result && sessionId === activeSessionId) updateAgentAvatarPet(dot);
      else picker.value = sessionMeta?.agents?.[agentId]?.character || "";
    });
    root.append(makeField(uiText("프로필과 이모티콘"), picker));

    // 참가 토글
    const enableToggle = document.createElement("input");
    enableToggle.type = "checkbox";
    enableToggle.checked = agent.enabled;
    enableToggle.disabled = !enableToggle.checked && !provider.available;
    enableToggle.addEventListener("change", async () => {
      if (activeSessionId !== sessionId) return;
      const enabled = enableToggle.checked;
      enableToggle.disabled = true;
      if (!(await configureAgent(agentId, { enabled }))) enableToggle.checked = !enabled;
      enableToggle.disabled = !enableToggle.checked && !provider.available;
    });
    root.append(makeField(uiText("이 스레드에 참여"), enableToggle));

    const groupToggle = document.createElement("input");
    groupToggle.type = "checkbox";
    groupToggle.checked = agent.includeInGroup !== false;
    groupToggle.disabled = !canEdit;
    groupToggle.title = uiText("그룹 호출에서 제외해도 직접 멘션할 수 있어요.");
    groupToggle.addEventListener("change", async () => {
      if (activeSessionId !== sessionId) return;
      const included = groupToggle.checked;
      groupToggle.disabled = true;
      if (!(await configureAgent(agentId, { includeInGroup: included }))) groupToggle.checked = !included;
      groupToggle.disabled = !canEdit;
    });
    root.append(makeField(uiText("그룹 호출에 포함"), groupToggle));

    // 모델 선택
    const modelSelect = document.createElement("select");
    const modelOptions = provider.modelOptions || [];
    const inheritedModel = agent.defaultModel || "default";
    const inheritedEffort = agent.defaultEffort || "default";
    const inheritedModelLabel = modelOptions.find(({ id }) => id === inheritedModel)?.label || modelLabel(inheritedModel);
    modelSelect.append(new Option(uiText`앱 기본값 따름 · ${inheritedModelLabel}`, ""));
    const defaultModel = document.createElement("option");
    defaultModel.value = "default";
    defaultModel.textContent = provider.available ? uiText("CLI 설정 따름") : uiText("모델 목록 확인 불가");
    modelSelect.append(defaultModel);
    for (const model of modelOptions) {
      const option = document.createElement("option");
      option.value = model.id;
      option.textContent = model.label || model.id;
      modelSelect.append(option);
    }
    let savedModel = config.model || "";
    let savedEffort = config.effort || "";
    if (savedModel && savedModel !== "default" && !modelOptions.some((option) => option.id === savedModel)) {
      const legacyOption = document.createElement("option");
      legacyOption.value = savedModel;
      legacyOption.textContent = uiText`${savedModel} (현재 설정 · 목록에 없음)`;
      legacyOption.disabled = true;
      modelSelect.append(legacyOption);
    }
    modelSelect.value = savedModel;
    modelSelect.disabled = !provider.available;
    if (agent.providerId !== "local") root.append(makeField(uiText("모델"), modelSelect));

    // 추론 단계 선택
    const effortSelect = document.createElement("select");
    function effortsForModel(modelId) {
      const option = modelOptions.find((entry) => entry.id === modelId);
      return option?.efforts || [];
    }
    function populateEfforts(modelId, selected) {
      effortSelect.textContent = "";
      const effectiveModel = modelId || inheritedModel;
      const efforts = effortsForModel(effectiveModel);
      const defaultValue = effectiveModel === inheritedModel ? inheritedEffort : "default";
      effortSelect.append(new Option(uiText`앱 기본값 따름 · ${effortLabel(defaultValue)}`, ""));
      const cliDefault = document.createElement("option");
      cliDefault.value = "default";
      cliDefault.textContent = provider.available ? uiText("CLI 설정 따름") : uiText("조회 불가");
      effortSelect.append(cliDefault);
      for (const effort of efforts) {
        const option = document.createElement("option");
        option.value = effort;
        option.textContent = effortLabel(effort);
        effortSelect.append(option);
      }
      if (selected && selected !== "default" && !efforts.includes(selected)) {
        const stale = document.createElement("option");
        stale.value = selected;
        stale.textContent = uiText`${effortLabel(selected)} (지원 확인 불가)`;
        stale.disabled = true;
        effortSelect.append(stale);
      }
      effortSelect.value = selected;
      effortSelect.disabled = !provider.available || (efforts.length === 0 && !selected);
      effortSelect.title = efforts.length === 0 ? uiText("이 모델에서 CLI가 제공한 추론 선택지가 없습니다") : "";
    }
    populateEfforts(savedModel, savedEffort);
    modelSelect.addEventListener("change", async () => {
      const requested = modelSelect.value;
      modelSelect.disabled = true;
      effortSelect.disabled = true;
      if (await configureAgent(agentId, { model: requested, effort: "" })) {
        savedModel = requested;
        savedEffort = "";
      }
      modelSelect.value = savedModel;
      modelSelect.disabled = !provider.available;
      populateEfforts(savedModel, savedEffort);
    });
    effortSelect.addEventListener("change", async () => {
      const requested = effortSelect.value;
      modelSelect.disabled = true;
      effortSelect.disabled = true;
      if (await configureAgent(agentId, { effort: requested })) savedEffort = requested;
      modelSelect.disabled = !provider.available;
      populateEfforts(savedModel, savedEffort);
    });
    if (agent.providerId !== "local") root.append(makeField(uiText("추론"), effortSelect));

    if (agent.providerId !== "local") {
      const field = makeField(uiText("도구 승인"), document.createElement("select"));
      const hint = document.createElement("p");
      hint.className = "popover-hint";
      function renderApproval(access) {
        const control = globalThis.codepetToolApproval.create({
          uiText, agent, permissionMode: sessionMeta?.permissionMode, remote: isRemoteMirror, access, locked: !canEdit,
          target: isRemoteMirror ? `${window.chatApi.pcTarget.pcName} · ${sessionMeta.title}` : "",
          askApproval: (message, confirmLabel) => globalThis.codepetDialog.confirm(message, { confirmLabel, danger: true }),
          save: patch => sessionId === activeSessionId && configureAgent(agentId, patch),
        });
        field.lastElementChild.replaceWith(control.select);
        hint.textContent = control.hint.textContent;
        hint.hidden = control.hint.hidden;
      }
      root.append(field, hint);
      renderApproval();
      if (isRemoteMirror) {
        hint.hidden = true;
        window.chatApi.remoteAgentSettings(sessionId).then(access => {
          if (sessionId === activeSessionId && field.isConnected) renderApproval(access);
        }).catch(() => {
          hint.textContent = uiText("이 PC에 연결할 수 없어요");
          hint.hidden = false;
        });
      }
    }
    const petSettings = document.createElement("button");
    petSettings.type = "button";
    petSettings.className = "button";
    petSettings.textContent = uiText("CLI별 채팅 기본값 설정");
    petSettings.addEventListener("click", () => {
      closePopover();
      window.chatApi.openPetSettings();
    });
    if (agent.providerId !== "local") root.append(petSettings);
    if (canEdit && !agent.isMain && isDefaultCliAgent(agent) && provider.available) {
      const makeMain = document.createElement("button");
      makeMain.type = "button";
      makeMain.className = "button";
      makeMain.textContent = uiText("메인으로 지정");
      makeMain.title = uiText("멘션 없이 보낸 메시지에 이 에이전트가 답합니다");
      makeMain.disabled = Boolean(turnState.current);
      makeMain.addEventListener("click", async () => {
        makeMain.disabled = true;
        const result = await configureAgent(agentId, { isMain: true });
        if (result && activeSessionId === sessionId) closePopover();
        else makeMain.disabled = Boolean(turnState.current);
      });
      root.append(makeMain);
    }
    if (canEdit && !agent.isMain) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button";
      remove.textContent = uiText("이 방에서 빼기");
      remove.disabled = Boolean(turnState.current);
      remove.addEventListener("click", async () => {
        const sessionId = activeSessionId;
        const request = sessionSelectionRequest;
        const result = await call(window.chatApi.agentRemove(sessionId, agentId));
        if (result && request === sessionSelectionRequest && !sessionSelectionPending && activeSessionId === sessionId) { closePopover(); applyFullState(result); }
      });
      root.append(remove);
    }

    if (agent.providerId !== "local" && (provider.status === "gui-only" || provider.status === "absent")) {
      const hint = document.createElement("p");
      hint.className = "popover-hint";
      hint.textContent =
        provider.status === "gui-only"
          ? uiText("GUI 앱은 감지되었지만 CLI가 없어 채팅에는 참여할 수 없습니다.")
          : uiText("CLI가 설치되어 있지 않습니다.");
      root.append(hint);
    }
  });
  agentPopoverTrigger = anchor;
  anchor.setAttribute("aria-expanded", "true");
  popover.querySelector("input:not([disabled]), select:not([disabled]), button:not([disabled])")?.focus();
}

function openParticipantsPopover(anchor) {
  const sessionId = activeSessionId;
  const list = orderedAgents();
  if (!sessionId || !list.length) return;
  openPopover(anchor, (root) => {
    const head = document.createElement("div");
    head.className = "popover-head";
    const title = document.createElement("strong");
    title.textContent = uiText`참가자 ${list.length}명`;
    head.append(title);
    root.append(head);
    const rows = document.createElement("div");
    rows.className = "participant-list";
    rows.setAttribute("role", "list");
    for (const agent of list) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "participant-row";
      row.setAttribute("role", "listitem");
      row.style.setProperty("--agent-color", agent.color);
      if (!(agent.available && agent.enabled)) row.classList.add("is-unavailable");
      if (typingAgents.has(agent.id)) row.classList.add("is-typing");
      const avatar = makeAgentAvatar(agent, "agent-avatar");
      avatar.setAttribute("aria-hidden", "true");
      const copy = document.createElement("span");
      copy.className = "participant-copy";
      const name = document.createElement("strong");
      name.textContent = agent.name;
      const detail = document.createElement("small");
      const state = !agent.available ? uiText("사용 불가") : !agent.enabled ? uiText("비활성화") : "";
      detail.textContent = [`@${agentMention(agent)}`, agent.isMain ? uiText("메인") : "", state].filter(Boolean).join(" · ");
      copy.append(name, detail);
      row.append(avatar, copy);
      row.title = uiText`@${agentMention(agent)} 참가자 설정`;
      row.addEventListener("click", () => {
        if (activeSessionId !== sessionId) return;
        openAgentPopover(anchor, agent.id, { withMention: true });
      });
      rows.append(row);
    }
    root.append(rows);
    if (!storeReadOnly && !sessionMeta?.readOnly) {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "button";
      add.textContent = uiText("참가자 추가");
      add.addEventListener("click", () => void openAddAgentPopover(anchor));
      root.append(add);
    }
  });
  agentPopoverTrigger = anchor;
  anchor.setAttribute("aria-expanded", "true");
  popover.querySelector(".participant-row")?.focus();
}

async function configureAgent(agentId, patch) {
  const sessionId = activeSessionId;
  const result = await call(window.chatApi.agentConfigure(sessionId, agentId, patch));
  if (result?.meta && activeSessionId === sessionId) {
    sessionMeta = result.meta;
    renderHeader();
  }
  return result;
}

async function openAddAgentPopover(anchor) {
  const sessionId = activeSessionId;
  if (!sessionId || storeReadOnly || sessionMeta?.readOnly) return;
  anchor.disabled = true;
  let result;
  try { result = await call(window.chatApi.accountsList()); }
  finally { anchor.disabled = !activeSessionId || storeReadOnly || Boolean(sessionMeta?.readOnly); }
  if (!result || activeSessionId !== sessionId) return;
  openPopover(anchor, (root) => {
    const heading = document.createElement("strong");
    heading.textContent = uiText("에이전트 추가");
    root.append(heading);
    const configs = Object.values(sessionMeta?.agents || {});
    const presets = (result.presets || []).filter(preset => !configs.some(config => config.presetId === preset.id))
      .map(preset => ({ ...preset, kind: "preset" }));
    const accounts = [...presets, ...result.accounts.filter((account) => account.kind === "cli"
      ? !agentById(account.providerId)
      : !configs.some((config) => config.profileKey === account.key && config.providerId === (account.providerId || "codex")))];
    if (!accounts.length) {
      const hint = document.createElement("p");
      hint.className = "popover-hint";
      hint.textContent = uiText("설정 → 에이전트에서 프리셋, 로컬 또는 API 모델을 등록할 수 있어요.");
      const settings = document.createElement("button");
      settings.className = "button";
      settings.textContent = uiText("계정 설정 열기");
      settings.addEventListener("click", () => {
        closePopover();
        if (window.chatApi.openAccountSettings) window.chatApi.openAccountSettings();
        else window.chatApi.openSettings();
      });
      // 계정·모델 등록 화면은 PC에서만 열 수 있습니다.
      const manage = document.createElement("button");
      manage.type = "button";
      manage.className = "button";
      manage.textContent = uiText("프리셋 관리");
      manage.addEventListener("click", () => { closePopover(); window.chatApi.openPetSettings(); });
      root.append(hint, ...(isRemoteMirror ? [] : [manage, settings]));
      return;
    }
    const select = document.createElement("select");
    for (const [index, account] of accounts.entries()) {
      if (account.kind === "preset") {
        select.append(new Option([account.name, "@" + account.mention, account.providerId,
          uiText("프리셋")].join(" · "), String(index)));
        continue;
      }
      if (account.kind === "cli") {
        const provider = providerById(account.providerId);
        select.append(new Option(`${provider?.name || account.label || account.providerId} · ${uiText("기본 CLI")}`, String(index)));
        continue;
      }
      if (account.providerId === "local") {
        select.append(new Option(account.label + (account.kind === "api" ? " · API" : uiText(" · 로컬 모델")), String(index)));
        continue;
      }
      const provider = providerById(account.providerId || "codex");
      select.append(new Option(`${account.email || account.label}(${provider?.name || account.providerId || "Codex"})${account.plan ? `(${account.plan})` : ""}`, String(index)));
    }
    const name = document.createElement("input");
    name.type = "text";
    name.maxLength = 40;
    name.placeholder = uiText("예: 검토 담당");
    const accountField = makeField(uiText("계정 또는 모델"), select);
    accountField.classList.add("account-picker");
    const character = chatArtwork.characterSelect("", uiText("기본 캐릭터 사용"), uiText);
    root.append(accountField, makeField(uiText("참가자 이름 (선택)"), name),
      makeField(uiText("프로필과 이모티콘"), character));
    const presetInfo = document.createElement("p");
    presetInfo.className = "popover-hint";
    root.append(presetInfo);
    let customName = "", customCharacter = "", showingPreset = false;
    const syncPreset = () => {
      const account = accounts[Number(select.value)];
      const isPreset = account?.kind === "preset";
      if (isPreset && !showingPreset) { customName = name.value; customCharacter = character.value; }
      if (!isPreset && showingPreset) { name.value = customName; character.value = customCharacter; }
      showingPreset = isPreset;
      if (isPreset) { name.value = account.name; character.value = account.character || ""; }
      name.disabled = character.disabled = isPreset;
      presetInfo.hidden = !isPreset;
      presetInfo.textContent = isPreset ? ["@" + account.mention, account.model, effortLabel(account.effort),
        account.includeInGroup === false ? uiText("직접 멘션만") : uiText("그룹 호출에 포함")].join(" · ") : "";
    };
    select.addEventListener("change", syncPreset);
    syncPreset();
    if (!isRemoteMirror) {
      const manage = document.createElement("button");
      manage.type = "button";
      manage.className = "button";
      manage.textContent = uiText("프리셋 관리");
      manage.addEventListener("click", () => { closePopover(); window.chatApi.openPetSettings(); });
      root.append(manage);
    }
    const add = document.createElement("button");
    add.className = "button button-primary";
    add.textContent = uiText("추가");
    add.addEventListener("click", async () => {
      add.disabled = true;
      add.textContent = uiText("모델 확인 중…");
      const account = accounts[Number(select.value)];
      const request = sessionSelectionRequest;
      const added = await call(window.chatApi.agentAdd(sessionId, account.kind === "cli" || account.kind === "preset" ? "" : account.key,
        name.value, account.providerId || "codex", character.value, account.kind === "preset" ? account.id : undefined));
      if (added && request === sessionSelectionRequest && !sessionSelectionPending && activeSessionId === sessionId) { closePopover(); applyFullState(added); }
      add.disabled = false;
      add.textContent = uiText("추가");
    });
    root.append(add);
  });
}

addAgentButton?.addEventListener("click", () => void openAddAgentPopover(addAgentButton));

// --- 토론 팝오버 ---
discussionButton.addEventListener("click", () => {
  openPopover(headerMenuTrigger || discussionButton, (root) => {
    const head = document.createElement("div");
    head.className = "popover-head";
    const title = document.createElement("strong");
    title.textContent = uiText("에이전트 토론");
    head.append(title);
    root.append(head);

    const desc = document.createElement("p");
    desc.className = "popover-status";
    desc.textContent = uiText("한 턴씩 차례로 말하고, 합의·결론·패스가 이어지면 스스로 끝냅니다.");
    root.append(desc);

    const checkboxes = [];
    for (const agent of agents) {
      if (!agent.available || !agent.enabled) continue;
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = true;
      checkbox.dataset.agentId = agent.id;
      checkboxes.push(checkbox);
      root.append(makeField(`@${agentMention(agent)} (${agent.name})`, checkbox));
    }

    const startBtn = document.createElement("button");
    startBtn.type = "button";
    startBtn.className = "button button-primary popover-submit";
    startBtn.textContent = uiText("토론 시작");
    startBtn.addEventListener("click", async () => {
      const agentIds = checkboxes
        .filter((checkbox) => checkbox.checked)
        .map((checkbox) => checkbox.dataset.agentId);
      if (agentIds.length < 2) {
        flashNotice(uiText("토론에는 두 명 이상을 선택해야 합니다."));
        return;
      }
      closePopover();
      await call(window.chatApi.discussionStart(activeSessionId, agentIds));
    });
    root.append(startBtn);
  });
});

// --- 워크스페이스 / 권한 ---
workspaceButton.addEventListener("click", async () => {
  if (!activeSessionId || sessionMeta?.worktree) return;
  if (sessionMeta?.projectId) {
    if (storeReadOnly) return;
    const project = projects.find((entry) => entry.id === sessionMeta.projectId);
    if (project) openProjectMenu(workspaceButton, project);
    return;
  }
  const sessionId = activeSessionId;
  const result = await call(window.chatApi.workspaceChoose(sessionId));
  if (result?.meta && sessionId === activeSessionId) {
    if (sessionMeta?.workspace !== result.meta.workspace) setSidePanelOpen(false);
    sessionMeta = result.meta;
    sessions = result.sessions || sessions;
    renderSessions();
    renderHeader();
  }
});

workspaceButton.addEventListener("contextmenu", async (event) => {
  event.preventDefault();
  if (!sessionMeta?.workspace || sessionMeta.projectId || sessionMeta.worktree) return;
  const sessionId = activeSessionId;
  const result = await call(window.chatApi.workspaceClear(sessionId));
  if (result?.meta && sessionId === activeSessionId) {
    setSidePanelOpen(false);
    sessionMeta = result.meta;
    sessions = result.sessions || sessions;
    renderSessions();
    renderHeader();
  }
});

permissionSelect.addEventListener("change", async () => {
  const result = await call(window.chatApi.permissionSet(activeSessionId, permissionSelect.value));
  if (result?.meta) {
    sessionMeta = result.meta;
  }
  renderHeader();
});
