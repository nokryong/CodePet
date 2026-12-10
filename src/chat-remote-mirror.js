(function attachChatRemoteMirror(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.chatRemoteMirror = api;
})(globalThis, () => {
  const uiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;

  // Map pcTarget.unsupported tokens (method names, IPC channels, or feature names) to UI selectors.
  const UNSUPPORTED_RULES = [
    {
      tokens: ["projectsCreate", "chat:projects:create"],
      selectors: ["#btn-new-project"],
    },
    {
      tokens: ["workspaceChoose", "workspaceClear", "chat:workspace:choose", "chooseWorkspace"],
      selectors: ["#btn-workspace"],
    },
    {
      tokens: ["sessionExport", "sessionsExport", "chat:sessions:export", "export"],
      selectors: ["#btn-export-session"],
    },
    {
      tokens: ["attachmentsAdd", "chat:attachments:add", "attachFile"],
      selectors: ["#btn-attach"],
    },
    {
      tokens: ["agentAdd", "agentsAdd", "accountsList", "chat:agents:add", "accounts"],
      selectors: ["#btn-add-agent"],
    },
    {
      tokens: ["runWorkspaceCommand", "stopWorkspaceCommand", "workspacePty", "chat:tools:terminal", "chat:tools:pty", "terminal"],
      selectors: ['.side-panel-tab[data-tab="terminal"]'],
    },
    {
      tokens: ["workspaceBrowser", "chat:tools:browser", "browser"],
      selectors: ['.side-panel-tab[data-tab="browser"]'],
    },
    {
      tokens: ["setThreadWorkspace", "worktreeAvailability", "chat:worktree:set"],
      selectors: ["#empty-thread-workspace"],
    },
    {
      tokens: ["applyWorkspaceHunk", "chat:workspace:hunk", "diffApply"],
      selectors: [".diff-hunk-btn", "[data-hunk-action]"],
    },
    {
      tokens: ["commentWorkspaceDiff", "chat:workspace:comment", "diffComment"],
      selectors: [".diff-comment-btn", "[data-diff-comment]"],
    },
    {
      tokens: ["openWorkspaceFile", "chat:tools:open-file"],
      selectors: [".file-open-btn", "[data-open-workspace-file]"],
    },
    {
      tokens: ["projectsChooseFolder", "chat:projects:choose-folder"],
      selectors: ['[data-project-action="choose-folder"]', ".project-folder-btn"],
    },
  ];

  const REMOTE_HIDDEN_SELECTORS = [
    ".titlebar",
    "#btn-minimize",
    "#btn-maximize",
    "#btn-close",
    "#sidebar-pc-switcher",
    "#btn-settings",
    "#btn-sidebar-accounts",
    "#btn-workspace-usage",
    ".sidebar-nav-row",
  ];

  function normalizePcTarget(raw) {
    if (!raw || typeof raw !== "object") {
      return { remote: false, pcName: "", unsupported: new Set() };
    }
    const remote = Boolean(raw.remote);
    const pcName = typeof raw.pcName === "string" ? raw.pcName.trim() : "";
    const unsupported = new Set();
    if (Array.isArray(raw.unsupported)) {
      for (const entry of raw.unsupported) {
        if (typeof entry === "string" && entry.trim()) {
          unsupported.add(entry.trim().toLowerCase());
        }
      }
    }
    return { remote, pcName, unsupported };
  }

  function isFeatureUnsupported(target, tokens) {
    if (!target?.remote || !(target.unsupported instanceof Set)) return false;
    const list = Array.isArray(tokens) ? tokens : [tokens];
    return list.some((token) => typeof token === "string" && target.unsupported.has(token.trim().toLowerCase()));
  }

  function queryElements(root, selector) {
    if (!root) return [];
    if (typeof root.querySelectorAll === "function") {
      return [...root.querySelectorAll(selector)];
    }
    if (selector.startsWith("#") && typeof root.getElementById === "function") {
      const found = root.getElementById(selector.slice(1));
      return found ? [found] : [];
    }
    return [];
  }

  function applyRemoteMirrorUi(options = {}) {
    const {
      doc = globalThis.document,
      bannerEl = doc?.getElementById?.("remote-mirror-banner") || null,
      bannerTextEl = doc?.getElementById?.("remote-mirror-banner-text") || null,
      pcTarget = globalThis.chatApi?.pcTarget,
      MutationObserverCtor = globalThis.MutationObserver,
      onBlocked = () => {},
    } = options;

    const target = normalizePcTarget(pcTarget);
    const tooltipText = () => uiText("원격에서는 아직 지원하지 않아요");

    if (!target.remote) {
      if (doc?.body?.classList) doc.body.classList.remove("is-remote-mirror");
      if (bannerEl) bannerEl.hidden = true;
      return {
        active: false,
        target,
        isUnsupported: () => false,
        reapply: () => {},
        dispose: () => {},
      };
    }

    if (doc?.body?.classList) doc.body.classList.add("is-remote-mirror");
    if (bannerEl) {
      bannerEl.hidden = false;
      const label = target.pcName ? uiText`${target.pcName}에서 작업 중` : uiText("원격 PC에서 작업 중");
      if (bannerTextEl) bannerTextEl.textContent = label;
      else bannerEl.textContent = label;
    }

    function markUnsupported(el) {
      if (!el) return;
      el.classList?.add("is-remote-unsupported");
      if (el.dataset) el.dataset.remoteUnsupported = "true";
      el.disabled = true;
      el.setAttribute?.("aria-disabled", "true");
      el.title = tooltipText();
    }

    function hideChromeElement(el) {
      if (!el) return;
      el.hidden = true;
      if (el.tagName === "BUTTON" || el.disabled !== undefined) {
        el.disabled = true;
      }
      el.setAttribute?.("aria-disabled", "true");
    }

    function reapply() {
      for (const selector of REMOTE_HIDDEN_SELECTORS) {
        for (const el of queryElements(doc, selector)) hideChromeElement(el);
      }
      for (const rule of UNSUPPORTED_RULES) {
        if (!isFeatureUnsupported(target, rule.tokens)) continue;
        for (const selector of rule.selectors) {
          for (const el of queryElements(doc, selector)) markUnsupported(el);
        }
      }
    }

    const handleBlockedClick = (event) => {
      const origin = event?.target;
      const blocked = typeof origin?.closest === "function"
        ? origin.closest('[data-remote-unsupported="true"]')
        : origin?.dataset?.remoteUnsupported === "true"
          ? origin
          : null;
      if (!blocked) return;
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
      event.stopPropagation?.();
      onBlocked(tooltipText());
    };

    if (doc && typeof doc.addEventListener === "function") {
      doc.addEventListener("click", handleBlockedClick, true);
    }

    let observer = null;
    if (typeof MutationObserverCtor === "function" && doc) {
      const watchTargets = [
        doc.getElementById?.("side-panel-body"),
        doc.getElementById?.("popover"),
      ].filter(Boolean);
      if (watchTargets.length > 0) {
        try {
          observer = new MutationObserverCtor(() => reapply());
          for (const node of watchTargets) {
            observer.observe(node, { childList: true, subtree: true });
          }
        } catch {
          observer = null;
        }
      }
    }

    reapply();

    return {
      active: true,
      target,
      isUnsupported: (tokens) => isFeatureUnsupported(target, tokens),
      reapply,
      dispose: () => {
        if (observer && typeof observer.disconnect === "function") observer.disconnect();
        if (doc && typeof doc.removeEventListener === "function") {
          doc.removeEventListener("click", handleBlockedClick, true);
        }
      },
    };
  }

  return {
    UNSUPPORTED_RULES,
    REMOTE_HIDDEN_SELECTORS,
    normalizePcTarget,
    isFeatureUnsupported,
    applyRemoteMirrorUi,
  };
});
