// The desktop picker and the phone sheet send the same explicit choice.
// A legacy host gets only the boolean it understands, never a full-access request.
(function attach(root) {
  function labels(uiText) {
    return { manual: uiText("수동 승인"), auto: uiText("자동 승인"), full: uiText("전체 권한") };
  }

  function description(uiText, mode) {
    if (mode === "full") return uiText("CLI의 도구 승인과 작업 폴더 제한을 해제합니다. 다른 폴더의 파일을 변경하거나 삭제할 수 있고 네트워크에 접근할 수 있습니다.");
    if (mode === "auto") return uiText("AI가 도구 실행 위험을 판단합니다. CLI가 직접 확인을 요구하는 작업은 승인창이 뜰 수 있습니다.");
    return uiText("CLI가 승인을 요청하면 직접 확인합니다.");
  }

  function create({ uiText, agent, permissionMode, access, remote, locked, target, askApproval, save }) {
    const titles = labels(uiText);
    const select = document.createElement("select");
    select.setAttribute("aria-label", uiText("도구 승인"));
    const hint = document.createElement("small");
    const legacy = remote && !access?.toolApprovalModes;
    const inherited = agent.defaultToolApproval || "manual";
    let saved = (!legacy && agent.toolApprovalChoice) || (agent.autoApprove ? "auto" : "manual");
    const effective = choice => choice === "default" ? inherited : choice;
    const blocked = !remote ? "" : !access ? uiText("대상 PC의 CodePet을 업데이트해 주세요.")
      : !access.canEnableAutoApprove ? uiText("대상 PC의 원격 접속 설정에서 이 기기의 자동 승인 켜기를 허용해 주세요.")
      : !legacy && !access.canEnableFullAccess ? uiText("대상 PC의 원격 접속 설정에서 이 기기에 전체 권한을 허용해 주세요.") : "";
    const unavailable = permissionMode !== "workspace-write" ? uiText("워크스페이스 쓰기 권한에서만 사용할 수 있습니다")
      : agent.available === false ? uiText("CLI를 사용할 수 없습니다.") : "";
    const options = legacy ? ["manual", "auto"] : ["default", "manual", "auto", "full"];
    for (const choice of options) {
      const mode = effective(choice);
      const option = new Option(choice === "default" ? uiText`앱 기본값 따름 · ${titles[inherited]}` : titles[choice], choice);
      option.disabled = mode !== "manual" && (Boolean(unavailable) || (remote &&
        (mode === "full" ? !access?.canEnableFullAccess : !access?.canEnableAutoApprove)));
      select.append(option);
    }
    const scope = mode => legacy && !access?.workspaceAutoApprove && mode === "auto"
      ? uiText("이전 버전의 호스트에서는 자동 승인 시 작업 폴더 밖까지 전체 권한이 허용될 수 있습니다.")
      : description(uiText, mode);
    function render() {
      select.value = saved;
      select.disabled = locked || (remote && !access) || (Boolean(unavailable) && effective(saved) === "manual");
      select.title = unavailable || scope(effective(saved));
      hint.textContent = unavailable || blocked;
      hint.hidden = !hint.textContent;
    }
    select.addEventListener("change", async () => {
      const choice = select.value;
      const mode = effective(choice);
      if (select.disabled || select.selectedOptions[0]?.disabled || !options.includes(choice) || saved === choice) return render();
      select.disabled = true;
      try {
        if (mode === "full" || (remote && mode === "auto")) {
          const question = mode === "full" ? uiText`${agent.name}에게 전체 권한을 줄까요?` : uiText`${agent.name}의 도구 자동 승인을 켤까요?`;
          if (!await askApproval([question, target, scope(mode)].filter(Boolean).join("\n"), titles[mode])) return;
        }
        const patch = legacy ? { autoApprove: mode === "auto", ...(mode === "auto" && { confirmAutoApprove: true }) }
          : { toolApproval: choice, ...(mode !== "manual" && { confirmToolApproval: mode }) };
        if (await save(patch)) saved = choice;
      } finally { render(); }
    });
    render();
    return { select, hint };
  }

  const api = { create, labels, description };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetToolApproval = api;
})(globalThis);
