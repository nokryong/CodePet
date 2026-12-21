const { formatActivityTitle } = require("../activity-title");
const { rateWindowLabel } = require("../codex-usage-label");

function createProviderWatchers({
  desktop, uiText, BUBBLE_ACTIONS, MOVEMENT_CONFIG, BUBBLE_CONFIG, activeActivityBubbles, codexWatcher,
  pauseAutoMovement, resumeAutoMovement, playReaction, isAnyProviderWorking, showBubble,
  showWatcherActivityBubble, showActiveActivityBubble, restoreActiveActivityBubble, hideBubble,
  truncateForBubble, formatResetInfo, getResetAtSec, showCodexActivityBubble, removeCodexActivityBubble,
  suppressSuccessNotification,
}) {
  // 사용률이 이 값을 넘으면 펫이 자발적으로 경고 말풍선을 띄웁니다.
  const USAGE_WARN_THRESHOLD_PERCENT = 90;
  // 같은 초기화 주기 안에서 경고를 반복하지 않도록 마지막으로 경고한 resets_at을 기억합니다.
  const usageWarnedResets = { primary: null, secondary: null };

  function didTaskFail(result) {
    return Boolean(
      result?.success === false ||
      result?.error ||
      ["aborted", "failed", "error"].includes(result?.reason)
    );
  }

  function registerCodexWatcher() {
    codexWatcher.on("working-changed", (isWorking, result, context) => {
      if (isWorking) {
        // 요청을 처음 받으면 검토 모션으로 시작하고, 뒤의 세부 이벤트에서 읽기/쓰기를 구분합니다.
        pauseAutoMovement("codex", "review");
        if (context?.activityChange === "removed") {
          removeCodexActivityBubble(context.threadId);
          // stale/dropped rollout은 task-finished가 오지 않으므로 남은 목록을 바로 다시 그립니다.
          if (activeActivityBubbles.size > 0) showActiveActivityBubble();
          return;
        }
        if (activeActivityBubbles.refresh(context?.threadId, context)) {
          showActiveActivityBubble();
          return;
        }
        showCodexActivityBubble({
          kind: "activity",
          title: uiText("Codex 작업 중"),
          busy: true,
          text: uiText("Codex가 작업을 시작했어요."),
          statusText: uiText("Codex가 작업 중입니다."),
        }, context);
        return;
      }

      removeCodexActivityBubble(context?.threadId);
      if (activeActivityBubbles.size === 0) {
        if (desktop.pendingBubbleData?.activitySource === "active") hideBubble();
      } else if (desktop.pendingBubbleData?.activitySource === "active") {
        showActiveActivityBubble({ force: true });
      }
      if (!isAnyProviderWorking()) resumeAutoMovement("codex", MOVEMENT_CONFIG.idleAfterReactionMs);
    });

    // 전역 working 상태와 별개로 세션별 완료를 받아야 동시에 실행한 작업도 정확한 채팅으로 열 수 있습니다.
    codexWatcher.on("task-finished", (result) => {
      removeCodexActivityBubble(result?.threadId);
      const failed = didTaskFail(result);
      if (!failed && suppressSuccessNotification()) return;
      playReaction(failed ? "failed" : "jumping");

      const primaryAction = result?.threadId
        ? {
            id: BUBBLE_ACTIONS.OPEN_CODEX_THREAD,
            payload: { threadId: result.threadId },
          }
        : null;

      const completionVisible = showWatcherActivityBubble({
        kind: "activity",
        title: formatActivityTitle(failed ? uiText("작업 실패") : uiText("작업 완료"), result),
        busy: false,
        text: failed
          ? uiText("작업 중 문제가 발생했어요.")
          : truncateForBubble(result?.message) || uiText("Codex 작업이 끝났어요."),
        statusText: failed ? uiText("Codex 작업 중 문제가 발생했습니다.") : uiText("Codex 작업이 완료됐습니다."),
        primaryAction,
        clickHint: primaryAction ? uiText("클릭해서 Codex에서 열기") : null,
      });

      if (completionVisible) {
        desktop.bubbleHideTimer = setTimeout(() => {
          restoreActiveActivityBubble();
        }, BUBBLE_CONFIG.doneAutoHideMs);
      }
    });

    codexWatcher.on("user-message", (message, context) => {
      if (!codexWatcher.working) return;
      pauseAutoMovement("codex", "review");
      showCodexActivityBubble({
        kind: "activity",
        title: uiText("요청 확인 중"),
        busy: true,
        text: uiText`요청: ${truncateForBubble(message)}`,
        statusText: uiText("사용자 요청을 확인하고 있습니다."),
      }, context);
    });

    codexWatcher.on("agent-message", (message, context) => {
      if (!codexWatcher.working) return;
      pauseAutoMovement("codex", "running");
      showCodexActivityBubble({
        kind: "activity",
        title: uiText("응답 작성 중"),
        busy: true,
        text: truncateForBubble(message),
        statusText: uiText("Codex가 응답을 작성하고 있습니다."),
      }, context);
    });

    // 파일 수정/웹 검색 같은 도구 사용을 실시간으로 보여줍니다.
    codexWatcher.on("tool-activity", (activity) => {
      if (!codexWatcher.working) return;

      let title;
      let text;
      let statusText;
      let petState = "review";
      if (activity.kind === "patch") {
        const prefix = activity.success ? uiText("파일 수정") : uiText("파일 수정 실패");
        title = activity.success ? uiText("파일 수정 중") : uiText("파일 수정 실패");
        text = `${prefix}: ${truncateForBubble(activity.files.join(", "))}`;
        statusText = activity.success
          ? uiText("Codex가 파일을 수정하고 있습니다.")
          : uiText("Codex가 파일을 수정하지 못했습니다.");
        petState = activity.success ? "running" : "failed";
      } else if (activity.kind === "search") {
        title = uiText("자료 확인 중");
        text = activity.query ? uiText`웹 검색: ${truncateForBubble(activity.query)}` : uiText("웹 검색 중");
        statusText = uiText("Codex가 자료를 확인하고 있습니다.");
      } else if (activity.kind === "read") {
        title = uiText("파일 확인 중");
        text = activity.command ? uiText`읽기: ${truncateForBubble(activity.command)}` : uiText("파일을 읽고 있어요.");
        statusText = uiText("Codex가 파일을 확인하고 있습니다.");
      } else if (activity.kind === "image") {
        title = uiText("이미지 생성 중");
        text = uiText("이미지를 생성하고 있어요.");
        statusText = uiText("Codex가 이미지를 생성하고 있습니다.");
        petState = "running";
      } else if (activity.kind === "test") {
        title = uiText("테스트 중");
        text = activity.command ? uiText`테스트 실행: ${truncateForBubble(activity.command)}` : uiText("테스트 실행 중");
        statusText = uiText("Codex가 테스트를 실행하고 있습니다.");
        petState = "running";
      } else if (activity.kind === "build") {
        title = uiText("빌드 중");
        text = activity.command ? uiText`빌드 실행: ${truncateForBubble(activity.command)}` : uiText("빌드 실행 중");
        statusText = uiText("Codex가 빌드를 실행하고 있습니다.");
        petState = "running";
      } else if (activity.kind === "command") {
        title = uiText("명령 실행 중");
        text = activity.command ? uiText`명령 실행: ${truncateForBubble(activity.command)}` : uiText("명령 실행 중");
        statusText = uiText("Codex가 명령을 실행하고 있습니다.");
        petState = "running";
      } else {
        return;
      }

      if (activity.success === false) petState = "failed";
      pauseAutoMovement("codex", petState);
      if (petState === "failed") playReaction("failed");
      showCodexActivityBubble({ kind: "activity", title, busy: true, text, statusText }, activity);
    });

    codexWatcher.on("waiting", (waiting) => {
      if (!codexWatcher.working) return;

      const needsApproval = waiting?.kind === "approval";
      const primaryAction = waiting?.threadId
        ? {
            id: BUBBLE_ACTIONS.OPEN_CODEX_THREAD,
            payload: { threadId: waiting.threadId },
          }
        : null;
      pauseAutoMovement("codex", "waiting");
      showCodexActivityBubble({
        kind: "activity",
        title: needsApproval ? uiText("승인 대기") : uiText("입력 대기"),
        busy: true,
        text: needsApproval
          ? uiText("Codex가 작업 실행 승인을 기다리고 있어요.")
          : uiText("Codex가 사용자 입력을 기다리고 있어요."),
        statusText: needsApproval
          ? uiText("Codex가 승인을 기다리고 있습니다.")
          : uiText("Codex가 사용자 입력을 기다리고 있습니다."),
        primaryAction,
        clickHint: primaryAction ? uiText("클릭해서 Codex에서 열기") : null,
      }, waiting);
    });

    // usage-updated 이벤트는 세션/로그에서 나온 값이라 계정 전환 직후 이전 계정 기록일 수 있습니다.
    // 한도 경고는 더블클릭 직접 조회 결과에만 연결합니다.
  }

  // 한도 사용률이 기준을 넘으면 초기화 주기당 한 번만 경고 말풍선을 띄웁니다.
  function maybeWarnUsage(usage) {
    const rateLimits = usage?.rateLimits;
    if (!rateLimits) return;

    for (const [index, window] of (rateLimits.windows || [rateLimits.primary, rateLimits.secondary]).entries()) {
      if (!window) continue;
      if (!(Number(window.used_percent) >= USAGE_WARN_THRESHOLD_PERCENT)) continue;
      const resetAtSec = getResetAtSec(window);
      const key = `${window.source || "main"}:${window.window_key || index}`;
      if (usageWarnedResets[key] === resetAtSec) continue;

      usageWarnedResets[key] = resetAtSec;

      // 작업 중이 아닐 때만 쓰러지는 모션을 재생합니다.
      // 작업 중에 재생하면 반응이 끝난 뒤 review 모션으로 돌아오지 않기 때문입니다.
      if (!codexWatcher.working) {
        playReaction("failed");
      }

      showBubble({
        kind: "activity",
        title: uiText("⚠️ Codex 한도 임박"),
        busy: false,
        text: uiText`${rateWindowLabel(window)}를 ${Math.round(window.used_percent)}% 사용했어요.\n${formatResetInfo(resetAtSec)}`,
      });
      desktop.bubbleHideTimer = setTimeout(() => {
        restoreActiveActivityBubble();
      }, BUBBLE_CONFIG.usageAutoHideMs);
      return; // 한 번에 하나만 경고합니다.
    }
  }

  function registerExternalWatcher(watcher, providerLabel) {
    const show = (title, text, context, state = "review") => {
      pauseAutoMovement("codex", state);
      showCodexActivityBubble({
        kind: "activity",
        title: `${providerLabel} ${title}`,
        busy: true,
        text: truncateForBubble(text),
        statusText: uiText`${providerLabel} 작업 중입니다.`,
      }, context);
    };
    watcher.on("working-changed", (working, _result, context) => {
      if (context?.activityChange === "removed") {
        activeActivityBubbles.remove(context.threadId);
        if (!isAnyProviderWorking()) {
          resumeAutoMovement("codex", MOVEMENT_CONFIG.idleAfterReactionMs);
        }
        return;
      }
      if (working) show(uiText("작업 중"), uiText("작업을 시작했어요."), context);
    });
    watcher.on("user-message", (message, context) => show(uiText("요청 확인 중"), uiText`요청: ${message}`, context));
    watcher.on("agent-message", (message, context) => show(uiText("응답 작성 중"), message, context, "running"));
    watcher.on("tool-activity", (activity, context) => {
      const title = activity.kind === "patch"
        ? uiText("파일 수정 중")
        : ["read", "search"].includes(activity.kind)
          ? uiText("자료 확인 중")
          : uiText("명령 실행 중");
      const state = activity.success === false
        ? "failed"
        : ["read", "search"].includes(activity.kind)
          ? "review"
          : "running";
      show(title, activity.command || title, context, state);
      if (state === "failed") playReaction("failed");
    });
    watcher.on("task-finished", (result) => {
      activeActivityBubbles.remove(result.threadId);
      const failed = didTaskFail(result);
      if (!failed && suppressSuccessNotification()) return;
      playReaction(failed ? "failed" : "jumping");
      const visible = showWatcherActivityBubble({
        kind: "activity",
        title: `${providerLabel} ${failed ? uiText("작업 실패") : uiText("작업 완료")}`,
        busy: false,
        text: result.message || (failed
          ? uiText`${providerLabel} 작업 중 문제가 발생했어요.`
          : uiText`${providerLabel} 작업이 끝났어요.`),
        statusText: failed
          ? uiText`${providerLabel} 작업 중 문제가 발생했습니다.`
          : uiText`${providerLabel} 작업이 완료됐습니다.`,
      });
      if (visible) desktop.bubbleHideTimer = setTimeout(restoreActiveActivityBubble, BUBBLE_CONFIG.doneAutoHideMs);
    });
  }

  return {
    registerCodexWatcher, maybeWarnUsage, registerExternalWatcher,
  };
}

module.exports = { createProviderWatchers };
