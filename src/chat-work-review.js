(function () {
  function element(tag, className, text) {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (text) item.textContent = text;
    return item;
  }

  function button(text, action) {
    const item = element("button", "work-review-button", text);
    item.type = "button";
    item.addEventListener("click", action);
    return item;
  }

  function createWorkReview({ api, text, getSession, getAgents }) {
    const dialog = element("dialog", "work-review");
    dialog.setAttribute("aria-labelledby", "work-review-title");
    const title = element("h2", "", text("작업 기록"));
    title.id = "work-review-title";
    const header = element("header", "work-review-header");
    header.append(title, button(text("닫기"), () => dialog.close()));
    const content = element("div", "work-review-content");
    const status = element("p", "work-review-status");
    status.setAttribute("role", "status");
    const controls = element("footer", "work-review-controls");
    dialog.append(header, content, status, controls);
    document.body.append(dialog);
    let requestId = 0;
    let origin;
    const pending = new Set();
    dialog.addEventListener("close", () => {
      requestId += 1;
      if (origin?.isConnected) origin.focus();
    });

    function section(label, children) {
      const result = element("section", "work-review-section");
      result.append(element("h3", "", label), ...children);
      content.append(result);
    }

    async function open(trace, trigger) {
      const epoch = ++requestId;
      const sessionId = getSession();
      const active = () => requestId === epoch && dialog.open && getSession() === sessionId;
      origin = trigger;
      content.replaceChildren();
      controls.replaceChildren();
      status.textContent = text("불러오는 중…");
      if (!dialog.open) dialog.showModal();
      try {
        const detail = await api.workTrace(sessionId, trace.id);
        if (!active()) return;
        if (!detail.ok) throw new Error(detail.error);
        status.textContent = "";
        const attempts = detail.attempts || [];
        if (attempts.length) {
          const list = element("ol", "work-review-attempts");
          for (const attempt of attempts) {
            const row = element("li");
            row.append(element("strong", "", attempt.tool || text("도구")));
            if (attempt.input) row.append(element("pre", "", attempt.input));
            if (attempt.error) row.append(element("pre", "work-review-error", attempt.error));
            if (attempt.exitCode != null) row.append(element("small", "", `${text("종료 코드")} ${attempt.exitCode}`));
            list.append(row);
          }
          section(text("반복 실패"), [list]);
        }
        if (detail.files?.length) {
          const files = element("ul", "work-review-files");
          for (const file of detail.files) files.append(element("li", "", file));
          section(text("변경 파일"), [files]);
        }
        const checks = Object.entries(detail.checks || {});
        if (checks.length) {
          const list = element("ul", "work-review-files");
          for (const [check, outcome] of checks) list.append(element("li", "", `${check} · ${text(outcome === "passed" ? "통과" : "실패")}`));
          section(text("검증 결과"), [list]);
        }

        const rows = element("div", "work-review-raw");
        let offset = 0;
        const more = button(text("실행 로그 보기"), async () => {
          more.disabled = true;
          try {
            const result = await api.workTrace(sessionId, trace.id, offset);
            if (!active()) return;
            if (!result.ok) throw new Error(result.error);
            // Replace the displayed page so large traces do not create an unbounded DOM.
            const contents = result.page?.events.map(entry => JSON.stringify(entry, null, 2)) || [];
            rows.replaceChildren(element("pre", "", contents.join("\n\n") || text("표시할 실행 기록이 없습니다.")));
            if (result.page?.nextOffset == null) more.remove();
            else {
              offset = result.page.nextOffset;
              more.textContent = text("다음 기록");
              more.disabled = false;
            }
          } catch (error) {
            if (active()) { status.textContent = error.message; more.disabled = false; }
          }
        });
        section(text("실행 로그"), [more, rows]);

        const targets = getAgents().filter(agent => agent.id !== detail.agentId && agent.available && agent.enabled !== false);
        if (detail.canContinue && targets.length) {
          const picker = element("select");
          picker.setAttribute("aria-label", text("이어받을 참가자"));
          for (const agent of targets) {
            const option = element("option", "", agent.name);
            option.value = agent.id;
            picker.append(option);
          }
          const key = `${sessionId}:${trace.id}`;
          const setBusy = busy => {
            picker.disabled = busy;
            handoff.disabled = busy;
            if (stop) stop.disabled = busy;
          };
          const submit = async stopFirst => {
            pending.add(key);
            setBusy(true);
            status.textContent = text("진행 중인 작업이 끝나면 이어서 맡깁니다.");
            try {
              const result = await api.continueWork(sessionId, trace.id, picker.value, stopFirst);
              if (active()) status.textContent = result.ok ? text("이어받기를 시작했습니다.") : result.error;
              if (!result.ok && active()) setBusy(false);
            } catch (error) {
              if (active()) {
                status.textContent = error.message;
                setBusy(false);
              }
            } finally { pending.delete(key); }
          };
          const handoff = button(text("이어서 맡기기"), () => void submit(false));
          const stop = detail.status === "running" ? button(text("중지하고 이어 맡기기"), () => void submit(true)) : null;
          setBusy(pending.has(key));
          controls.append(picker, handoff);
          if (stop) controls.append(stop);
        }
      } catch (error) {
        if (active()) status.textContent = error.message;
      }
    }

    return {
      button(trace, label = text("작업 기록")) {
        const trigger = button(label, () => void open(trace, trigger));
        trigger.classList.add("work-review-launch");
        return trigger;
      },
      close() { if (dialog.open) dialog.close(); },
    };
  }

  window.ChatWorkReview = { createWorkReview };
}());
