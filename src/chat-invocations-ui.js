(() => {
  const labels = { user: "사용자 직접 호출", peer: "동료 요청", delegation: "한도 위임", discussion: "자율 토론", unknown: "호출 정보 없음" };
  const statuses = { completed: "완료", failed: "실패", cancelled: "중지", interrupted: "중단됨", running: "실행 중" };
  let navigate;

  function provenance(source, sessionId) {
    if (!source) return null;
    const element = document.createElement(source.messageId ? "button" : "span");
    element.className = "message-invocation";
    element.textContent = labels[source.kind] || labels.unknown;
    if (source.kind === "peer" || source.kind === "delegation") element.textContent += ` · ${source.name || source.author || "이전 참가자"}`;
    if (source.messageId) {
      element.type = "button";
      element.title = "원래 요청으로 이동";
      element.addEventListener("click", () => navigate(sessionId, source.messageId));
    }
    return element;
  }

  function init({ openPopover, closePopover, activeSession, navigateToMessage }) {
    navigate = navigateToMessage;
    const button = document.getElementById("btn-call-history");
    button.addEventListener("click", () => openPopover(button, (popover) => {
      popover.classList.add("invocation-popover");
      const heading = document.createElement("h3");
      heading.textContent = "호출 기록";
      const note = document.createElement("p");
      note.textContent = "실행을 시작한 횟수예요. 승인 후 재실행도 포함돼요. 토큰·한도 소진량은 서비스에서 확인해 주세요.";
      const filters = document.createElement("div");
      filters.className = "invocation-filters";
      const scope = document.createElement("select");
      scope.setAttribute("aria-label", "호출 기록 대화 범위");
      scope.append(new Option("현재 대화", "current"), new Option("모든 대화", "all"));
      const account = document.createElement("select");
      account.setAttribute("aria-label", "호출 기록 계정");
      account.append(new Option("모든 계정", ""));
      const kind = document.createElement("select");
      kind.setAttribute("aria-label", "호출 유형");
      kind.append(new Option("모든 호출", ""), ...Object.entries(labels).map(([value, label]) => new Option(label, value)));
      filters.append(scope, account, kind);
      const summary = document.createElement("p");
      summary.setAttribute("role", "status");
      const counts = document.createElement("p");
      const list = document.createElement("ol");
      list.className = "invocation-list";
      const more = document.createElement("button");
      more.type = "button";
      more.className = "button";
      more.textContent = "이전 호출 불러오기";
      more.hidden = true;
      let cursor = null;
      let sequence = 0;
      async function load(append = false) {
        const request = ++sequence;
        more.disabled = true;
        summary.textContent = "호출 기록을 불러오고 있어요.";
        const result = await window.chatApi.invocations({ sessionId: scope.value === "current" ? activeSession() : null,
          accountId: account.value, kind: kind.value, before: append ? cursor : null }).catch(() => null);
        if (request !== sequence || !heading.isConnected || popover.hidden) return;
        more.disabled = false;
        if (!result?.ok) {
          summary.textContent = result?.error || "호출 기록을 불러오지 못했어요.";
          return;
        }
        if (!append) {
          list.replaceChildren();
          const selected = account.value;
          account.replaceChildren(new Option("모든 계정", ""), ...(result.accounts || []).map((entry) =>
            new Option(`${entry.name}${entry.label ? ` · ${entry.label}` : ""} (${entry.total})`, entry.id)));
          account.value = selected;
        }
        const selectedAccounts = (result.accounts || []).filter((entry) => !account.value || entry.id === account.value);
        counts.textContent = Object.entries(labels).map(([key, label]) => `${label} ${selectedAccounts.reduce((sum, entry) => sum + entry.counts[key], 0)}회`).join(" · ");
        for (const call of result.rows || []) {
          const item = document.createElement("li");
          const title = document.createElement("strong");
          title.textContent = `${call.name}${call.accountLabel ? ` · ${call.accountLabel}` : ""}`;
          const detail = document.createElement("span");
          detail.textContent = `${new Date(call.ts).toLocaleString()} · ${call.title || "대화"} · ${statuses[call.status] || "상태 정보 없음"} · ${call.model}`;
          const jump = document.createElement("button");
          jump.type = "button";
          jump.textContent = `${labels[call.source?.kind] || labels.unknown}${call.source?.name && call.source.kind !== "user" ? ` · ${call.source.name}` : ""}`;
          const target = call.source?.messageId || call.responseMessageId;
          jump.disabled = !target;
          jump.title = target ? "요청 대화로 이동" : "연결된 메시지가 없습니다";
          jump.addEventListener("click", () => { closePopover(); navigate(call.sessionId, target); });
          item.append(title, detail, jump);
          list.append(item);
        }
        cursor = result.before;
        more.hidden = !result.hasMore;
        summary.textContent = `${result.total}회${result.legacyAnswers ? ` · 호출 정보가 없는 과거 답변 ${result.legacyAnswers}개` : ""}${!result.total ? " · 표시할 호출이 없어요." : ""}`;
        // Results arrive after openPopover positions the initially empty panel.
        const bounds = popover.getBoundingClientRect();
        popover.style.top = `${Math.max(8, Math.min(bounds.top, innerHeight - bounds.height - 8))}px`;
      }
      for (const control of [scope, account, kind]) control.addEventListener("change", () => void load());
      more.addEventListener("click", () => void load(true));
      popover.append(heading, note, filters, counts, summary, list, more);
      void load();
    }));
  }

  window.ChatInvocations = { init, provenance };
})();
