(function attachChatRunStepsUi(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.chatRunStepsUi = api;
})(globalThis, () => {
  const uiText = typeof module === "object" && module.exports
    ? require("./ui-i18n").t
    : (globalThis.uiText ?? ((strings, ...values) => (Array.isArray(strings)
      ? strings.reduce((acc, part, idx) => acc + part + (values[idx] ?? ""), "")
      : String(strings ?? ""))));

  const SVG_NS = "http://www.w3.org/2000/svg";
  const LIVE_VISIBLE_LIMIT = 3;
  const MAX_STEPS_DEFAULT = 400;
  const STEP_TYPES = Object.freeze([
    "read", "edit", "write", "delete", "command", "search", "web", "plan", "agent", "think", "tool",
  ]);

  // 16x16 stroke-based icons matching CodePet's chat UI icon language.
  const TYPE_ICON_PATHS = Object.freeze({
    read: ["M4 2.5h5.5L12.5 5.5v8a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z", "M9.5 2.5v3h3", "M5.5 8.5h5", "M5.5 11h3.5"],
    edit: ["M11.2 2.6a1.5 1.5 0 0 1 2.2 2.2L6.1 12.1 2.8 13.2 3.9 9.9 11.2 2.6Z", "M9.7 4.1 11.9 6.3"],
    write: ["M4 2.5h5.5L12.5 5.5v8a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z", "M8 7v4", "M6 9h4"],
    delete: ["M3 4.5h10", "M6 4.5V3.2a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.3", "M4.5 4.5 5.1 12.6a1.2 1.2 0 0 0 1.2 1.1h3.4a1.2 1.2 0 0 0 1.2-1.1l.6-8.1"],
    command: ["M3 4.5 6.8 8 3 11.5", "M8 11.5h5"],
    search: ["M7.2 11.7a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z", "M10.6 10.6 13.5 13.5"],
    web: ["M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11Z", "M2.5 8h11", "M8 2.5c1.7 1.6 2.5 3.4 2.5 5.5S9.7 11.9 8 13.5C6.3 11.9 5.5 10.1 5.5 8S6.3 4.1 8 2.5Z"],
    plan: ["M3.2 4.5h1.5", "M6.8 4.5h6", "M3.2 8h1.5", "M6.8 8h6", "M3.2 11.5h1.5", "M6.8 11.5h6"],
    agent: ["M6 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z", "M11 7.8a1.7 1.7 0 1 0 0-3.4 1.7 1.7 0 0 0 0 3.4Z", "M2.5 12.8c.4-1.9 1.8-3 3.5-3s3.1 1.1 3.5 3", "M9.5 12.8c.3-1.4 1.2-2.2 2.5-2.2.9 0 1.7.4 2.2 1.2"],
    think: ["M8 2.5a4 4 0 0 0-2.2 7.3c.5.4.7.9.7 1.5h3c0-.6.2-1.1.7-1.5A4 4 0 0 0 8 2.5Z", "M6.5 13.3h3"],
    tool: ["M10.8 2.7a3.2 3.2 0 0 0-3.8 4.2L3.1 10.8a1.5 1.5 0 0 0 2.1 2.1l3.9-3.9a3.2 3.2 0 0 0 4.2-3.8l-1.9 1.9-1.5-.4-.4-1.5 1.3-2.5Z"],
  });

  function stepTypeLabel(type) {
    switch (type) {
      case "read": return uiText("읽음");
      case "edit": return uiText("수정");
      case "write": return uiText("작성");
      case "delete": return uiText("삭제");
      case "command": return uiText("실행");
      case "search": return uiText("검색");
      case "web": return uiText("웹");
      case "plan": return uiText("계획");
      case "agent": return uiText("하위 작업");
      case "think": return uiText("생각");
      default: return uiText("도구");
    }
  }

  function stepStatusLabel(status) {
    if (status === "done") return uiText("완료");
    if (status === "failed") return uiText("실패");
    return uiText("실행 중");
  }

  function normalizeStatus(rawStatus, rawState) {
    const value = String(rawStatus ?? rawState ?? "").trim().toLowerCase();
    if (value === "done" || value === "completed" || value === "ok" || value === "success") return "done";
    if (value === "failed" || value === "error" || value === "canceled" || value === "cancelled") return "failed";
    return "running";
  }

  function normalizeStep(raw, fallbackIndex = 0) {
    if (!raw || typeof raw !== "object") return null;
    const rawId = typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim()
      : `step-${fallbackIndex}`;
    const rawType = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
    const type = STEP_TYPES.includes(rawType) ? rawType : "tool";
    const tool = typeof raw.tool === "string" && raw.tool.trim()
      ? raw.tool.trim()
      : typeof raw.toolName === "string" && raw.toolName.trim()
        ? raw.toolName.trim()
        : null;
    const target = typeof raw.target === "string" && raw.target.trim()
      ? raw.target.trim()
      : typeof raw.summary === "string" && raw.summary.trim()
        ? raw.summary.trim()
        : "";
    const detail = typeof raw.detail === "string" && raw.detail.trim() ? raw.detail.trim() : null;
    const status = normalizeStatus(raw.status, raw.state);
    const at = Number.isFinite(raw.at) ? raw.at : null;
    return { id: rawId, type, tool, target, detail, status, at };
  }

  function upsertStep(steps, rawStep, maxSteps = MAX_STEPS_DEFAULT) {
    const incoming = normalizeStep(rawStep, steps.length);
    if (!incoming) return steps;
    const next = steps.slice();
    const index = next.findIndex((item) => item.id === incoming.id);
    if (index !== -1) {
      const prev = next[index];
      next[index] = {
        ...prev,
        ...incoming,
        target: incoming.target || prev.target,
        tool: incoming.tool || prev.tool,
        detail: incoming.detail ?? prev.detail,
        at: prev.at ?? incoming.at,
      };
      return next;
    }
    next.push(incoming);
    if (next.length > maxSteps) {
      next.splice(0, next.length - maxSteps);
    }
    return next;
  }

  function createSvg(doc, className, paths, { viewBox = "0 0 16 16", ariaLabel = null } = {}) {
    const make = typeof doc.createElementNS === "function"
      ? (tag) => doc.createElementNS(SVG_NS, tag)
      : (tag) => doc.createElement(tag);
    const svg = make("svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("class", className);
    if (ariaLabel) {
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", ariaLabel);
    } else {
      svg.setAttribute("aria-hidden", "true");
    }
    for (const d of paths) {
      const pathEl = make("path");
      pathEl.setAttribute("d", d);
      svg.append(pathEl);
    }
    return svg;
  }

  function createStatusIcon(doc, status) {
    const wrap = doc.createElement("span");
    wrap.className = `run-step-status is-${status}`;
    const label = stepStatusLabel(status);
    wrap.title = label;
    if (status === "running") {
      wrap.append(createSvg(doc, "run-step-spinner", ["M8 2.2a5.8 5.8 0 1 1-4.9 2.7"], { ariaLabel: label }));
    } else if (status === "failed") {
      wrap.append(createSvg(doc, "run-step-state-svg", ["M4.5 4.5 11.5 11.5", "M11.5 4.5 4.5 11.5"], { ariaLabel: label }));
    } else {
      wrap.append(createSvg(doc, "run-step-state-svg", ["M3.2 8.3 6.5 11.5 12.8 4.8"], { ariaLabel: label }));
    }
    return wrap;
  }

  function createStepRow(doc, step) {
    const li = doc.createElement("li");
    li.className = `run-step-item is-${step.status} is-type-${step.type}`;
    li.dataset.stepId = step.id;
    li.dataset.stepType = step.type;
    li.dataset.stepStatus = step.status;

    const statusEl = createStatusIcon(doc, step.status);

    const iconWrap = doc.createElement("span");
    iconWrap.className = "run-step-icon";
    iconWrap.append(createSvg(doc, "run-step-type-svg", TYPE_ICON_PATHS[step.type] || TYPE_ICON_PATHS.tool));

    const verbEl = doc.createElement("span");
    verbEl.className = "run-step-verb";
    verbEl.textContent = stepTypeLabel(step.type);

    li.append(statusEl, iconWrap, verbEl);

    const displayTarget = step.target || step.tool || "";
    if (displayTarget) {
      const targetEl = doc.createElement("span");
      targetEl.className = "run-step-target";
      targetEl.textContent = displayTarget;
      targetEl.title = displayTarget;
      li.append(targetEl);
    }

    if (step.detail) {
      const detailEl = doc.createElement("span");
      detailEl.className = "run-step-detail";
      detailEl.textContent = step.detail;
      detailEl.title = step.detail;
      li.append(detailEl);
    }

    return li;
  }

  function createLiveStepsView(doc, { visibleLimit = LIVE_VISIBLE_LIMIT, onUpdate = null } = {}) {
    const rootEl = doc.createElement("div");
    rootEl.className = "run-steps-live";
    rootEl.hidden = true;
    rootEl.setAttribute("role", "region");
    rootEl.setAttribute("aria-label", uiText("진행 중인 작업 단계"));

    const listEl = doc.createElement("ul");
    listEl.className = "run-steps-list";

    const toggleBtn = doc.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "run-steps-toggle";
    toggleBtn.hidden = true;
    toggleBtn.setAttribute("aria-expanded", "false");

    rootEl.append(listEl, toggleBtn);

    let steps = [];
    let expanded = false;

    function render() {
      if (steps.length === 0) {
        rootEl.hidden = true;
        listEl.replaceChildren();
        toggleBtn.hidden = true;
        toggleBtn.setAttribute("aria-expanded", "false");
        return;
      }

      rootEl.hidden = false;
      const hasOverflow = steps.length > visibleLimit;
      const shown = !hasOverflow || expanded ? steps : steps.slice(-visibleLimit);

      const rows = shown.map((step) => createStepRow(doc, step));
      listEl.replaceChildren(...rows);

      if (hasOverflow) {
        toggleBtn.hidden = false;
        toggleBtn.setAttribute("aria-expanded", String(expanded));
        toggleBtn.textContent = expanded
          ? uiText("접기")
          : uiText`전체 보기 (${steps.length}단계)`;
      } else {
        toggleBtn.hidden = true;
        toggleBtn.setAttribute("aria-expanded", "false");
      }
      rootEl.classList.toggle("is-expanded", expanded);
    }

    toggleBtn.addEventListener("click", () => {
      expanded = !expanded;
      render();
      if (typeof onUpdate === "function") onUpdate(steps, expanded);
    });

    return {
      el: rootEl,
      push(rawStep) {
        const next = upsertStep(steps, rawStep);
        if (next === steps) return false;
        steps = next;
        render();
        if (typeof onUpdate === "function") onUpdate(steps, expanded);
        return true;
      },
      setSteps(rawSteps) {
        steps = [];
        for (const entry of Array.isArray(rawSteps) ? rawSteps : []) {
          steps = upsertStep(steps, entry);
        }
        render();
      },
      getSteps() {
        return steps.slice();
      },
      isExpanded() {
        return expanded;
      },
      setExpanded(nextExpanded) {
        expanded = Boolean(nextExpanded);
        render();
      },
    };
  }

  function createCompletedStepsView(doc, rawSteps, { open = false, className = "run-steps-done" } = {}) {
    if (!Array.isArray(rawSteps) || rawSteps.length === 0) return null;
    const normalized = rawSteps.map((entry, idx) => normalizeStep(entry, idx)).filter(Boolean);
    if (normalized.length === 0) return null;

    const failedCount = normalized.filter((step) => step.status === "failed").length;

    const details = doc.createElement("details");
    details.className = className;
    if (failedCount > 0) details.classList.add("has-failed");
    if (open) details.open = true;

    const summary = doc.createElement("summary");
    summary.className = "run-steps-done-summary";

    const label = doc.createElement("span");
    label.className = "run-steps-done-label";
    label.textContent = uiText`${normalized.length}단계 작업함`;

    const chevron = doc.createElement("span");
    chevron.className = "run-steps-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.append(createSvg(doc, "run-steps-chevron-svg", ["M6 3.5 10.5 8 6 12.5"]));

    summary.append(label);

    if (failedCount > 0) {
      const failPill = doc.createElement("span");
      failPill.className = "run-steps-fail-pill";
      failPill.textContent = uiText`실패 ${failedCount}건`;
      summary.append(failPill);
    }

    summary.append(chevron);

    const list = doc.createElement("ul");
    list.className = "run-steps-list";
    for (const step of normalized) {
      list.append(createStepRow(doc, step));
    }

    details.append(summary, list);
    return details;
  }

  return {
    LIVE_VISIBLE_LIMIT,
    STEP_TYPES,
    stepTypeLabel,
    stepStatusLabel,
    normalizeStep,
    upsertStep,
    createStepRow,
    createLiveStepsView,
    createCompletedStepsView,
  };
});
