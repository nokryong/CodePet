// 채팅 창: CLI 진단(닥터) 대화상자
function doctorStatus(diagnostic) {
  if (diagnostic.provider === "local" && diagnostic.installed === true) {
    return { tone: "warning", label: uiText("접속 미확인"), detail: diagnostic.message };
  }
  if (diagnostic.generalProbe?.status === "failed") {
    return { tone: "error", label: uiText("일반 셸 시작 실패"), detail: diagnostic.generalProbe.message };
  }
  if (diagnostic.shellProbe?.status === "failed") {
    return diagnostic.shellProbe.separate
      ? { tone: "warning", label: uiText("별도 샌드박스 실패"), detail: diagnostic.shellProbe.message }
      : { tone: "error", label: uiText("셸 실행 실패"), detail: diagnostic.shellProbe.message };
  }
  if (diagnostic.shellProbe?.status === "ready" && diagnostic.loggedIn === true && !diagnostic.errorCode) {
    return { tone: "ready", label: diagnostic.shellProbe.separate ? uiText("별도 샌드박스 확인됨") : uiText("셸 실행 확인됨"), detail: diagnostic.shellProbe.message };
  }
  if (diagnostic.errorCode === "model-catalog-unavailable") {
    return { tone: "error", label: uiText("모델 조회 실패"), detail: diagnostic.message };
  }
  if (diagnostic.installed !== true) {
    return {
      tone: "error",
      label: diagnostic.errorCode === "gui-only" ? uiText("CLI 필요") : diagnostic.installed === null ? uiText("실행 오류") : uiText("설치 필요"),
      detail: diagnostic.message || uiText("CLI를 사용할 수 없습니다."),
    };
  }
  if (diagnostic.loggedIn === false) {
    return { tone: "error", label: uiText("로그인 필요"), detail: diagnostic.message || uiText("로그인이 필요합니다.") };
  }
  if (diagnostic.loggedIn === null) {
    return { tone: "warning", label: uiText("CLI 확인됨"), detail: diagnostic.message || uiText("로그인 상태는 자동 확인할 수 없습니다.") };
  }
  return { tone: "ready", label: uiText("준비됨"), detail: diagnostic.version || uiText("CLI와 로그인을 확인했습니다.") };
}

function renderDoctor() {
  doctorList.textContent = "";
  const readyCount = diagnostics.filter((diagnostic) => doctorStatus(diagnostic).tone === "ready").length;
  const attentionCount = diagnostics.length - readyCount;
  doctorSummary.textContent = attentionCount > 0
    ? uiText`${readyCount}개 준비됨 · ${attentionCount}개 확인이 필요해요.`
    : uiText`${readyCount}개 에이전트가 모두 준비됐어요.`;

  for (const diagnostic of diagnostics) {
    const status = doctorStatus(diagnostic);
    const item = document.createElement("article");
    item.className = `doctor-item is-${status.tone}`;

    const marker = document.createElement("span");
    marker.className = "doctor-marker";
    marker.setAttribute("aria-hidden", "true");

    const body = document.createElement("div");
    body.className = "doctor-item-body";
    const title = document.createElement("div");
    title.className = "doctor-item-title";
    const name = document.createElement("strong");
    name.textContent = diagnostic.accountLabel ? `${diagnostic.name} · ${diagnostic.accountLabel}` : diagnostic.name;
    const badge = document.createElement("span");
    badge.className = "doctor-badge";
    badge.textContent = status.label;
    title.append(name, badge);
    const detail = document.createElement("p");
    detail.textContent = status.detail;
    body.append(title, detail);
    if (diagnostic.shellProbe) {
      const scope = document.createElement("p");
      const permissions = { chat: uiText("대화"), "workspace-read": uiText("작업 폴더 읽기"), "workspace-write": uiText("작업 폴더 쓰기") };
      const permission = permissions[diagnostic.permissionMode] || uiText("현재 권한");
      scope.textContent = diagnostic.shellProbe.message === status.detail ? permission : `${permission} · ${diagnostic.shellProbe.message}`;
      body.append(scope);
    }
    if (diagnostic.generalProbe) {
      const general = document.createElement("p");
      general.textContent = uiText`일반 셸 · ${diagnostic.generalProbe.message}`;
      body.append(general);
    }

    const actions = document.createElement("div");
    actions.className = "doctor-item-actions";
    if (diagnostic.installed !== true && diagnostic.installUrl) {
      const install = document.createElement("button");
      install.className = "button button-small";
      install.type = "button";
      install.textContent = uiText("설치 안내");
      install.addEventListener("click", () => call(window.chatApi.openExternal(diagnostic.installUrl)));
      actions.append(install);
    } else if (diagnostic.loggedIn === false && diagnostic.loginCommand) {
      const login = document.createElement("button");
      login.className = "button button-small";
      login.type = "button";
      login.textContent = uiText("로그인 명령 복사");
      login.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(diagnostic.loginCommand);
          flashNotice(uiText`${diagnostic.loginCommand} 명령을 복사했습니다.`, false);
        } catch {
          flashNotice(uiText`터미널에서 ${diagnostic.loginCommand} 명령을 실행해 주세요.`);
        }
      });
      actions.append(login);
    }
    for (const check of ["general", "sandbox"]) {
      const field = check === "general" ? "generalProbe" : "shellProbe";
      if (!diagnostic[field]?.supported) continue;
      const probe = document.createElement("button");
      probe.className = "button button-small";
      probe.type = "button";
      probe.textContent = check === "general" ? uiText("일반 셸 확인")
        : diagnostic.shellProbe.separate ? uiText("샌드박스 확인") : uiText("셸 실행 확인");
      probe.addEventListener("click", async () => {
        const sessionId = activeSessionId;
        probe.disabled = true;
        probe.textContent = uiText("확인 중…");
        const result = await call(window.chatApi.diagnosticProbe(sessionId, diagnostic.agentId, check));
        if (sessionId !== activeSessionId || !diagnostics.includes(diagnostic)) return;
        if (result?.[field]) diagnostic[field] = { ...diagnostic[field], ...result[field] };
        renderDoctor();
      });
      actions.append(probe);
    }
    item.append(marker, body, actions);
    doctorList.append(item);
  }
}

let doctorTrigger = null;
function openDoctor({ firstRun = false } = {}) {
  if (firstRun && window.workspacePages?.isOpen()) return;
  if (doctorBackdrop.hidden) {
    const focused = document.activeElement;
    doctorTrigger = focused?.shadowRoot?.activeElement || focused;
  }
  renderDoctor();
  doctorBackdrop.hidden = false;
  if (firstRun) doctorBackdrop.dataset.firstRun = "true";
  doctorDone.focus();
}

function closeDoctor() {
  doctorBackdrop.hidden = true;
  delete doctorBackdrop.dataset.firstRun;
  localStorage.setItem(DOCTOR_SEEN_KEY, "true");
  doctorTrigger?.focus();
  doctorTrigger = null;
}
