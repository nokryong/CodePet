// A competition is explicitly started from this dialog. Normal sends never enter this path.
(function attachCompetition(win) {
  const uiText = win.uiText;
  const el = (tag, css, text) => {
    const node = document.createElement(tag);
    if (css) node.className = css;
    if (text) node.textContent = text;
    return node;
  };
  function button(label, click, primary = false) {
    const node = el("button", primary ? "button button-primary" : "button", label);
    node.type = "button";
    node.addEventListener("click", click);
    return node;
  }
  function errorText(code) {
    switch (code) {
      case "agents": return uiText("사용 가능한 에이전트를 2~4명 선택해 주세요.");
      case "permission": return uiText("워크스페이스 쓰기 권한에서만 사용할 수 있습니다");
      case "workspace": return uiText("첫 커밋이 있는 Git 저장소의 루트 폴더를 선택해 주세요.");
      case "task": return uiText("보낼 내용이 없습니다.");
      case "busy": return uiText("진행 중인 작업이 끝난 뒤 다시 시도해 주세요.");
      case "conflict": case "unmerged": return uiText("병합 충돌을 먼저 해결해 주세요.");
      case "tooLarge": return uiText("비교 범위가 500개 파일 또는 12MiB를 넘어요. 후보 스레드에서 직접 확인해 주세요.");
      case "unsupported": return uiText("이 변경은 자동으로 적용할 수 없어요. 후보 스레드에서 직접 확인해 주세요.");
      case "wrongRepo": case "stale": return uiText("재확인 필요 · 변경 내용이 바뀌었어요.");
      default: return uiText("경쟁 결과를 처리하지 못했어요. Git 버전과 작업 폴더를 확인해 주세요.");
    }
  }

  let current;
  function close() { current?.close(); }
  function open({ sessionId, agents, draft, writable, selectSession, showFileDiff, formatWorkTime, refreshWorkspaceChanges }) {
    close();
    const dialog = el("dialog", "competition");
    current = dialog;
    dialog.setAttribute("aria-labelledby", "competition-title");
    const head = el("div", "competition-head");
    const title = el("h2", "", uiText("경쟁 모드"));
    title.id = "competition-title";
    const history = el("select", "competition-history");
    history.setAttribute("aria-label", uiText("경쟁 기록"));
    history.hidden = true;
    const status = el("div", "competition-status");
    status.setAttribute("role", "status");
    const body = el("div", "competition-body");
    const dismiss = button(uiText("닫기"), close);
    head.append(title, history, dismiss);
    dialog.append(head, status, body);
    document.body.append(dialog);
    let timer;
    let request = 0;
    let locked = false;
    dialog.addEventListener("cancel", event => { if (locked) event.preventDefault(); });
    dialog.addEventListener("close", () => {
      clearTimeout(timer);
      if (current === dialog) current = null;
      dialog.remove();
    });
    dialog.showModal();
    const alive = () => dialog.open && current === dialog;
    const tell = (text = "", warning = false) => {
      status.textContent = text;
      status.classList.toggle("is-warning", warning);
    };
    async function ask(action, input, block = false) {
      if (locked || !alive()) return null;
      clearTimeout(timer);
      const seq = ++request;
      if (block) {
        locked = true;
        body.inert = history.disabled = dismiss.disabled = true;
      }
      if (action !== "status") tell(uiText("불러오는 중…"));
      let reply;
      try {
        reply = await win.chatApi.competition(sessionId, action, input);
      } catch { reply = null; }
      finally {
        if (block) locked = body.inert = history.disabled = dismiss.disabled = false;
      }
      if (!alive() || seq !== request) return null;
      if (!reply?.ok) {
        tell(reply?.error || errorText(reply?.competitionError), true);
        return null;
      }
      tell();
      return reply;
    }

    function form() {
      clearTimeout(timer);
      request++;
      tell();
      body.replaceChildren();
      const note = el("p", "competition-note", uiText("이번 요청만 각자 별도 폴더에서 실행해요. 현재 커밋을 기준으로 시작하며 참가자마다 사용량이 발생해요."));
      const task = el("textarea", "competition-task");
      task.rows = 4;
      task.maxLength = 32000;
      task.placeholder = uiText("모두에게 보낼 텍스트 요청");
      task.setAttribute("aria-label", task.placeholder);
      task.value = draft;
      const choices = el("div", "competition-choices");
      const selected = new Set();
      const submit = button(uiText("이번 요청 시작"), async () => {
        const started = await ask("start", { text: task.value, agentIds: [...selected] }, true);
        if (started) await load(started.id);
      }, true);
      submit.dataset.competition = "start";
      const validate = () => {
        submit.disabled = !writable || !task.value.trim() || task.value.length > task.maxLength || selected.size < 2 || selected.size > 4;
      };
      const eligible = agents.filter(agent => agent.available && agent.enabled !== false && agent.providerId !== "local");
      for (const agent of eligible) {
        const label = el("label", "competition-choice");
        const check = el("input");
        check.type = "checkbox";
        check.value = agent.id;
        check.addEventListener("change", () => {
          if (check.checked) selected.add(agent.id);
          else selected.delete(agent.id);
          for (const input of choices.querySelectorAll("input")) input.disabled = !input.checked && selected.size >= 4;
          validate();
        });
        label.append(check, document.createTextNode([agent.name, agent.model, agent.accountLabel].filter(Boolean).join(" · ")));
        choices.append(label);
      }
      task.addEventListener("input", validate);
      validate();
      body.append(note, task, el("p", "competition-note", errorText("agents")), choices, submit);
      if (!writable || eligible.length < 2) tell(errorText(writable ? "agents" : "permission"), true);
      task.focus();
    }

    function render(snapshot, reviewed) {
      const { rows, id, base, adopted } = snapshot;
      const running = rows.some(row => row.status === "running");
      const intro = el("div", "competition-intro");
      intro.append(el("strong", "", snapshot.title), el("code", "", base.slice(0, 8)));
      const cards = el("div", "competition-cards");
      const preview = el("section", "competition-preview");
      const confirm = el("div", "competition-confirm");
      const labels = { completed: uiText("완료"), stopped: uiText("중지됨"), failed: uiText("실패"),
        running: uiText("실행 중"), missing: uiText("스레드를 찾을 수 없습니다.") };
      const name = key => rows.find(row => row.id === key)?.name || "";
      for (const row of rows) {
        const card = el("section", "competition-card");
        const chosen = row.id === adopted;
        if (chosen) card.classList.add("is-chosen");
        const heading = el("div", "competition-card-title");
        heading.append(el("strong", "", row.name), el("span", "", chosen ? uiText("채택됨") : labels[row.status]));
        card.append(heading);
        const facts = el("div", "competition-facts");
        if (Number.isFinite(row.durationMs)) facts.append(el("span", "", formatWorkTime(row.durationMs)));
        if (row.files) facts.append(el("span", "", uiText("변경 파일") + " " + row.files.length));
        const checked = row.checks?.test;
        facts.append(el("span", checked === "failed" ? "is-warning" : "",
          checked === "passed" ? uiText("테스트 통과") : checked === "failed" ? uiText("테스트 실패") : uiText("테스트 기록 없음")));
        card.append(facts);
        if (row.summary) card.append(el("p", "competition-summary", row.summary));
        if (row.files?.length) {
          const files = el("div", "competition-files");
          const parts = (row.diff || "").split(/^(?=diff --git )/m);
          for (const [index, path] of row.files.entries()) {
            const view = button(path, () => {
              const patch = parts[index];
              preview.replaceChildren(el("strong", "", row.name));
              const detail = el("div", "competition-diff");
              preview.append(detail);
              if (patch) void showFileDiff(sessionId, path, detail, { diff: patch, truncated: row.truncated && index === parts.length - 1 });
              else detail.textContent = uiText("변경 내용이 길어 일부만 표시했어요.");
              preview.scrollIntoView({ block: "nearest" });
            });
            view.title = path;
            view.className = "competition-file";
            files.append(view);
          }
          card.append(files);
          if (row.truncated) card.append(el("p", "is-warning", uiText("변경 내용이 길어 일부만 표시했어요.")));
        }
        if (row.conflicts?.length) card.append(el("p", "is-warning", uiText("원본과 충돌") + " · " + row.conflicts.join(", ")));
        const actions = el("div", "competition-actions");
        if (row.status !== "missing") actions.append(button(uiText("스레드 열기"), () => { close(); void selectSession(row.id); }));
        if (writable && reviewed && !adopted && row.status === "completed" && row.files?.length && !row.identical && !row.conflicts?.length) {
          const choose = button(uiText("채택"), () => {
            const apply = button(uiText("작업 폴더에 적용"), async () => {
              const result = await ask("apply", { id, candidateId: row.id, token: row.token }, true);
              if (!result) { confirm.replaceChildren(); return; }
              void refreshWorkspaceChanges();
              await show(id, true);
            }, true);
            apply.dataset.competition = "apply";
            confirm.replaceChildren(el("strong", "", row.name + " · " + uiText("변경 파일") + " " + row.files.length),
              el("span", "", uiText("이 후보만 원본에 적용해요. 다른 후보는 보관하며 커밋하지 않아요.")),
              button(uiText("취소"), () => { confirm.replaceChildren(); choose.focus(); }), apply);
            apply.focus();
          }, true);
          choose.dataset.competition = "choose";
          actions.append(choose);
        }
        card.append(actions);
        cards.append(card);
      }
      body.replaceChildren(intro, cards);
      for (const pair of snapshot.comparisons) {
        const conflicts = pair.conflicts.length > 0;
        const text = name(pair.left) + " / " + name(pair.right) + " · " +
          (conflicts ? uiText("후보 간 충돌") : uiText("같은 파일 · 병합 가능")) + " · " +
          (conflicts ? pair.conflicts : pair.overlap).join(", ");
        body.append(el("div", conflicts ? "competition-note is-warning" : "competition-note", text));
      }
      const actions = el("div", "competition-actions");
      if (!running) {
        const compare = button(reviewed ? uiText("새로고침") : uiText("결과 비교"), () => show(id, true), !reviewed);
        compare.dataset.competition = "compare";
        actions.append(compare);
      }
      body.append(actions, confirm, preview);
      if (running) timer = setTimeout(() => { if (alive()) void show(id, false); }, 2500);
    }

    async function show(id, review) {
      if (!id) return form();
      const snapshot = await ask(review ? "compare" : "status", { id }, review);
      if (snapshot) render(snapshot, review);
    }
    async function load(preferred) {
      const result = await ask("list");
      if (!result) return;
      history.replaceChildren(new Option(uiText("새 경쟁"), ""));
      for (const round of result.rounds.slice().reverse()) {
        history.append(new Option(new Date(round.createdAt).toLocaleString() + " · " + round.title, round.id));
      }
      history.hidden = !result.rounds.length;
      history.value = preferred || result.rounds.at(-1)?.id || "";
      await show(history.value, false);
    }
    history.addEventListener("change", () => {
      body.replaceChildren();
      void show(history.value, false);
    });
    void load();
  }
  win.chatCompetition = { open, close };
})(window);
