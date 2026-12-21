(function attachSettingsAccountsUsage(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.settingsAccountsUsage = api;
})(globalThis, () => {
  const defaultUiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;
  const defaultI18n = typeof module === "object" && module.exports ? require("./ui-i18n") : null;
  const defaultQuotaDisplay = typeof module === "object" && module.exports ? require("./quota-display") : null;

  function createSettingsAccountsUsage(ctx) {
    const {
      api,
      embedded,
      $,
      $$,
      createElement,
      setButtonBusy,
      showError,
      responseError,
      hasPendingKey,
      queueSettingsSave,
    } = ctx;
    const uiText = ctx.uiText || defaultUiText;
    const i18n = ctx.codepetI18n || globalThis.codepetI18n || defaultI18n;
    const quotaDisplay = ctx.codepetQuotaDisplay || globalThis.codepetQuotaDisplay || defaultQuotaDisplay;
    const openOptionalUsageProviders = new Set();

    function accountInitial(account, provider) {
      const source = account.email || account.label || provider.label || "C";
      return source.trim().slice(0, 1).toLocaleUpperCase("ko") || "C";
    }

    function createEmptyState(title) {
      const empty = createElement("div", "empty-state");
      empty.appendChild(createElement("strong", "", title));
      return empty;
    }

    async function runAccountAction(input, sourceButton) {
      const busyLabel = input.action === "switch"
        ? uiText("전환 중…")
        : input.action === "delete"
          ? uiText("삭제 중…")
          : uiText("여는 중…");
      setButtonBusy(sourceButton, true, busyLabel);
      try {
        const response = await api.account(input);
        if (!response?.ok) throw new Error(responseError(response, uiText("계정 작업에 실패했습니다.")));
        ctx.setState(response.data);
        renderAccounts();
        renderUsage();
      } catch (error) {
        showError(error.message || String(error));
      } finally {
        setButtonBusy(sourceButton, false);
      }
    }

    function createProviderGroup(provider) {
      const group = createElement("section", "provider-group");
      const heading = createElement("header", "provider-heading");
      const title = createElement("div", "provider-title");
      title.append(
        createElement("span", "provider-mark", provider.label.slice(0, 1)),
        createElement("h2", "", provider.label)
      );

      const addButton = createElement("button", "button", uiText("계정 추가"));
      addButton.type = "button";
      addButton.addEventListener("click", () =>
        runAccountAction({ provider: provider.id, action: "login" }, addButton)
      );
      heading.append(title, addButton);
      group.appendChild(heading);

      const list = createElement("div", "stack-list");
      if (!provider.accounts?.length) {
        list.appendChild(createEmptyState(uiText("저장된 계정 없음")));
      }

      for (const account of provider.accounts || []) {
        const row = createElement("article", "list-row");
        const identity = createElement("div", "list-identity");
        identity.appendChild(
          createElement("span", "account-avatar", accountInitial(account, provider))
        );

        const copy = createElement("div", "list-copy");
        const titleRow = createElement("span");
        titleRow.appendChild(createElement("strong", "", account.email || account.label));
        if (account.active) titleRow.appendChild(createElement("span", "active-chip", uiText("현재")));
        copy.appendChild(titleRow);
        if (account.plan) copy.appendChild(createElement("small", "", account.plan));
        identity.appendChild(copy);

        const actions = createElement("div", "list-actions");
        const switchButton = createElement("button", "button", account.active ? uiText("사용 중") : uiText("전환"));
        switchButton.type = "button";
        switchButton.disabled = account.active;
        switchButton.addEventListener("click", () =>
          runAccountAction(
            { provider: provider.id, action: "switch", profileKey: account.key },
            switchButton
          )
        );
        actions.appendChild(switchButton);

        const deleteButton = createElement("button", "button danger-button", uiText("삭제"));
        deleteButton.type = "button";
        deleteButton.disabled = account.active;
        deleteButton.addEventListener("click", async () => {
          const accountLabel = account.email || account.label || provider.label;
          if (!(await globalThis.codepetDialog.confirm(uiText`"${accountLabel}" 저장 계정을 삭제할까요?`,
            { confirmLabel: uiText("삭제"), danger: true }))) return;
          runAccountAction(
            { provider: provider.id, action: "delete", profileKey: account.key },
            deleteButton
          );
        });
        actions.appendChild(deleteButton);
        row.append(identity, actions);
        list.appendChild(row);
      }
      group.appendChild(list);
      return group;
    }

    function renderAccounts() {
      const container = $("#provider-groups");
      container.replaceChildren();
      for (const provider of ctx.getState()?.providers || []) {
        container.appendChild(createProviderGroup(provider));
      }
    }

    function clampPercent(value) {
      return Math.min(100, Math.max(0, Number(value) || 0));
    }

    function resetLabel(value) {
      if (!value) return "—";
      const date = new Date(value);
      if (Number.isNaN(date.getTime()) || !/^\d{4}-\d{2}-\d{2}T/.test(String(value))) {
        return String(value);
      }
      return uiText`${new Intl.DateTimeFormat(i18n.locale, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }).format(date)} 초기화`;
    }

    function usageWindowSortOrder(label) {
      const text = String(label || "").trim();
      if (text === uiText("5시간") || text === "5시간") return 0;
      if (text === uiText("7일") || text === "7일") return 1;
      return 2;
    }

    function orderUsageGauges(gauges) {
      const groupRank = new Map();
      return gauges
        .map((gauge, index) => {
          const group = String(gauge?.groupLabel || "");
          if (!groupRank.has(group)) groupRank.set(group, groupRank.size);
          return { gauge, index, groupOrder: groupRank.get(group), winOrder: usageWindowSortOrder(gauge?.label) };
        })
        .sort((a, b) => a.groupOrder - b.groupOrder || a.winOrder - b.winOrder || a.index - b.index)
        .map(({ gauge }) => gauge);
    }

    function usageGaugeLabel(gauge, { includeGroup = true } = {}) {
      const group = String(gauge?.groupLabel || "").trim();
      const label = quotaDisplay.displayLabel(gauge?.label, uiText);
      if (includeGroup && group) return label ? `${group} · ${label}` : group;
      return label || group;
    }

    function createUsageGauge(gauge, { includeGroup = true } = {}) {
      const used = clampPercent(gauge.usedPercent);
      const remaining = Math.round(100 - used);
      const container = createElement("div", "usage-gauge");
      const row = createElement("div", "usage-row");
      const name = createElement("span", "", usageGaugeLabel(gauge, { includeGroup }));
      name.title = usageGaugeLabel(gauge, { includeGroup: true });
      row.append(
        name,
        createElement("strong", "", uiText`${remaining}% 남음`)
      );
      const track = createElement("div", "usage-track");
      const fill = createElement("i", used >= 90 ? "is-danger" : used >= 70 ? "is-warn" : "");
      fill.style.width = `${remaining}%`;
      track.appendChild(fill);
      container.append(row, track, createElement("small", "", resetLabel(gauge.resetText)));
      return container;
    }

    function syncTaskbarControls(batch) {
      const state = ctx.getState();
      const group = $("#taskbar-widget-options");
      if (!group) return;
      group.hidden = !state?.taskbarWidget;
      if (group.hidden) return;
      for (const input of $$("[data-taskbar-pref]")) {
        const key = input.dataset.taskbarPref;
        if ((!batch || Object.hasOwn(batch, key)) && !hasPendingKey(key)) input.checked = state.taskbarWidget[key] === true;
      }
    }

    function renderUsage() {
      if (embedded && $("#usage").hidden) return;
      syncTaskbarControls();
      const container = $("#usage-cards");
      container.replaceChildren();
      for (const item of ctx.getState()?.usage || []) {
        const card = createElement("article", "usage-card");
        const heading = createElement("header", "usage-card-heading");
        heading.append(
          createElement("span", "provider-mark", item.label.slice(0, 1)),
          createElement("h2", "", item.label)
        );
        card.appendChild(heading);

        if (item.error) {
          card.appendChild(createElement("p", "usage-error", item.error));
        } else if (!item.gauges?.length) {
          card.appendChild(createElement("p", "usage-error", uiText("한도 정보 없음")));
        } else {
          const primaryGauges = orderUsageGauges(item.gauges.filter((gauge) => !gauge.optional));
          const optionalGauges = orderUsageGauges(item.gauges.filter((gauge) => gauge.optional));
          const labelPrimaryAsGemini = item.id === "agy" && optionalGauges.length > 0;
          for (const gauge of primaryGauges) {
            const displayGauge = labelPrimaryAsGemini && !String(gauge?.groupLabel || "").trim()
              ? { ...gauge, groupLabel: "Gemini" }
              : gauge;
            card.appendChild(createUsageGauge(displayGauge, { includeGroup: true }));
          }
          if (optionalGauges.length) {
            const providerKey = item.id || item.label;
            const details = createElement("details", "usage-optional");
            details.open = openOptionalUsageProviders.has(providerKey);
            details.addEventListener("toggle", () => {
              if (details.open) openOptionalUsageProviders.add(providerKey);
              else openOptionalUsageProviders.delete(providerKey);
            });
            details.appendChild(createElement("summary", "usage-optional-toggle", uiText("Claude·GPT (Sonnet·Opus 공유)")));
            const list = createElement("div", "usage-optional-list");
            const distinctGroups = new Set(optionalGauges.map((gauge) => String(gauge?.groupLabel || "").trim()).filter(Boolean));
            const showOptionalGroup = distinctGroups.size > 1;
            for (const gauge of optionalGauges) list.appendChild(createUsageGauge(gauge, { includeGroup: showOptionalGroup }));
            details.appendChild(list);
            card.appendChild(details);
          }
        }
        container.appendChild(card);
      }
    }

    function registerProviderControls() {
      $("#refresh-accounts").addEventListener("click", async (event) => {
        const button = event.currentTarget;
        setButtonBusy(button, true, uiText("확인 중…"));
        try {
          const response = await api.get();
          if (!response?.ok) throw new Error(responseError(response, uiText("계정을 확인하지 못했습니다.")));
          ctx.setState(response.data);
          renderAccounts();
          renderUsage();
        } catch (error) {
          showError(error.message || String(error));
        } finally {
          setButtonBusy(button, false);
        }
      });

      for (const input of $$("[data-taskbar-pref]")) {
        input.addEventListener("change", () => {
          void queueSettingsSave({ [input.dataset.taskbarPref]: input.checked });
        });
      }
      $("#refresh-usage").addEventListener("click", async (event) => {
        const button = event.currentTarget;
        setButtonBusy(button, true, uiText("확인 중…"));
        try {
          const response = await api.usage();
          if (!response?.ok) throw new Error(responseError(response, uiText("사용량을 확인하지 못했습니다.")));
          ctx.setState(response.data);
          renderAccounts();
          renderUsage();
        } catch (error) {
          showError(error.message || String(error));
        } finally {
          setButtonBusy(button, false);
        }
      });
    }

    return {
      accountInitial,
      createEmptyState,
      createProviderGroup,
      renderAccounts,
      runAccountAction,
      clampPercent,
      resetLabel,
      usageWindowSortOrder,
      orderUsageGauges,
      usageGaugeLabel,
      createUsageGauge,
      syncTaskbarControls,
      renderUsage,
      registerProviderControls,
    };
  }

  return { createSettingsAccountsUsage };
});
