document.title = uiText("CodePet 남은 한도");
const api = window.usageApi;
// Same theme, accent and type settings as the settings and chat windows.
let latestAppearance = null;
function applyAppearance(appearance) {
  latestAppearance = appearance || {};
  globalThis.codepetTheme?.applyThemeToDocument(document.documentElement, latestAppearance);
}
api?.onAppearance?.(applyAppearance);
window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
  if (latestAppearance) applyAppearance(latestAppearance);
});
const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};
const remainingPercent = (used) => typeof used === "number" && Number.isFinite(used) ? Math.round(100 - Math.max(0, Math.min(100, used))) : null;
const tone = (value) => value == null ? "" : value <= 10 ? "critical" : value <= 30 ? "warning" : "";
function resetLabel(value) {
  if (!value) return uiText("초기화 시각 미제공");
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : uiText`${date.toLocaleString(globalThis.codepetI18n.locale, { month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit" })} 초기화`;
}
function intervalLabel(ms) {
  const minutes = Math.round((Number(ms) || 0) / 60000);
  return minutes >= 1 ? uiText`${minutes}분마다 자동 갱신` : uiText("자동 갱신");
}
const openOptionalProviders = new Set();
function windowSortOrder(label) {
  const text = String(label || "").trim();
  if (text === uiText("5시간") || text === "5시간") return 0;
  if (text === uiText("7일") || text === "7일") return 1;
  return 2;
}
function orderGauges(gauges) {
  const groupRank = new Map();
  return gauges
    .map((gauge, index) => {
      const group = String(gauge?.groupLabel || "");
      if (!groupRank.has(group)) groupRank.set(group, groupRank.size);
      return { gauge, index, groupOrder: groupRank.get(group), winOrder: windowSortOrder(gauge?.label) };
    })
    .sort((a, b) => a.groupOrder - b.groupOrder || a.winOrder - b.winOrder || a.index - b.index)
    .map(({ gauge }) => gauge);
}
function gaugeDisplayLabel(gauge, { includeGroup = true } = {}) {
  const group = String(gauge?.groupLabel || "").trim();
  const label = globalThis.codepetQuotaDisplay.displayLabel(gauge?.label, uiText);
  if (includeGroup && group) return label ? `${group} · ${label}` : group;
  return label || group;
}
function createGaugeElement(row, gauge, { includeGroup = true } = {}) {
  const value = remainingPercent(gauge.usedPercent);
  const group = element("div", `gauge ${tone(value)}`);
  const label = element("div", "usage-row");
  const visibleLabel = gaugeDisplayLabel(gauge, { includeGroup });
  const fullLabel = gaugeDisplayLabel(gauge, { includeGroup: true });
  const name = element("span", "", visibleLabel);
  name.title = fullLabel;
  label.append(name, element("strong", "", value == null ? "—" : uiText`${value}% 남음`));
  group.append(label);
  if (value != null) {
    const bar = element("progress", "usage-track"); bar.max = 100; bar.value = value; bar.setAttribute("aria-label", uiText`${row.label} ${fullLabel} 남은 한도`);
    group.append(bar);
  }
  group.append(element("small", "", resetLabel(gauge.resetText)));
  return group;
}
let activeTab = "limits";
let latestQuotaData = null;
let statsLoading = false;
let statsLoadedOnce = false;
let statsGeneratedAt = null;
const statsView = globalThis.codepetUsageStatsView?.createStatsDashboard?.({
  doc: document,
  container: document.getElementById("stats-root"),
  uiText,
  onRetry: () => { void loadStats(true); },
});

function updateFooterAndControls() {
  const refreshBtn = document.getElementById("refresh");
  const statusEl = document.getElementById("status");
  const titleEl = document.getElementById("section-title");
  if (activeTab === "stats") {
    if (titleEl) titleEl.textContent = uiText("최근 90일 로컬 사용량");
    if (refreshBtn) refreshBtn.disabled = statsLoading;
    if (statusEl) {
      statusEl.textContent = statsLoading
        ? uiText("통계 집계 중…")
        : statsGeneratedAt
          ? uiText`${new Date(statsGeneratedAt).toLocaleTimeString(globalThis.codepetI18n.locale, { hour: "2-digit", minute: "2-digit" })} 기준`
          : uiText("로컬 기록 기반");
    }
    return;
  }
  if (titleEl) titleEl.textContent = uiText("현재 로그인 계정");
  const loading = Boolean(latestQuotaData?.providers?.some((p) => p.loading));
  if (refreshBtn) refreshBtn.disabled = loading;
  if (statusEl && latestQuotaData) {
    statusEl.textContent = loading ? uiText("한도 확인 중…") : intervalLabel(latestQuotaData.intervalMs);
  }
}

async function loadStats(force = false) {
  if (!api?.history || !statsView) return;
  if (statsLoading) return;
  if (statsLoadedOnce && !force) return;
  statsLoading = true;
  statsView.setLoading();
  updateFooterAndControls();
  try {
    const snapshot = await api.history();
    if (snapshot?.ok) {
      statsLoadedOnce = true;
      statsGeneratedAt = snapshot.generatedAt || Date.now();
      statsView.setSnapshot(snapshot);
    } else {
      statsView.setError();
    }
  } catch {
    statsView.setError();
  } finally {
    statsLoading = false;
    updateFooterAndControls();
  }
}

function setActiveTab(tab) {
  activeTab = tab === "stats" ? "stats" : "limits";
  const limitsTab = document.getElementById("tab-limits");
  const statsTab = document.getElementById("tab-stats");
  const limitsPanel = document.getElementById("panel-limits");
  const statsPanel = document.getElementById("panel-stats");
  if (limitsTab) {
    limitsTab.className = activeTab === "limits" ? "usage-tab is-active" : "usage-tab";
    limitsTab.setAttribute("aria-selected", String(activeTab === "limits"));
  }
  if (statsTab) {
    statsTab.className = activeTab === "stats" ? "usage-tab is-active" : "usage-tab";
    statsTab.setAttribute("aria-selected", String(activeTab === "stats"));
  }
  if (limitsPanel) limitsPanel.hidden = activeTab !== "limits";
  if (statsPanel) statsPanel.hidden = activeTab !== "stats";
  updateFooterAndControls();
  if (activeTab === "stats" && !statsLoadedOnce) void loadStats(false);
}

function render(data) {
  if (!data) return;
  latestQuotaData = data;
  const rows = data.providers.filter((p) => p.connected);
  const loading = data.providers.some((p) => p.loading);
  const container = document.getElementById("providers");
  container.replaceChildren();
  if (!rows.length) container.append(element("p", "empty", loading ? uiText("로그인 상태 확인 중…") : uiText("로그인된 서비스가 없습니다.")));
  for (const row of rows) {
    const card = element("article", "usage-card");
    const heading = element("header", "usage-card-heading");
    const identity = element("div", "card-identity");
    identity.append(element("h2", "", row.label));
    if (row.account) identity.append(element("small", "", row.account));
    heading.append(element("span", "provider-mark", row.label.slice(0, 1)), identity);
    if (row.plan) heading.append(element("span", "count-label", row.plan));
    card.append(heading);
    const primaryGauges = orderGauges((row.gauges || []).filter((gauge) => !gauge.optional));
    const optionalGauges = orderGauges((row.gauges || []).filter((gauge) => gauge.optional));
    const labelPrimaryAsGemini = row.id === "agy" && optionalGauges.length > 0;
    for (const gauge of primaryGauges) {
      const displayGauge = labelPrimaryAsGemini && !String(gauge?.groupLabel || "").trim()
        ? { ...gauge, groupLabel: "Gemini" }
        : gauge;
      card.append(createGaugeElement(row, displayGauge, { includeGroup: true }));
    }
    if (optionalGauges.length) {
      const providerKey = row.id || row.label;
      const details = element("details", "usage-optional");
      details.open = openOptionalProviders.has(providerKey);
      details.addEventListener("toggle", () => {
        if (details.open) openOptionalProviders.add(providerKey);
        else openOptionalProviders.delete(providerKey);
      });
      details.append(element("summary", "usage-optional-toggle", uiText("Claude·GPT (Sonnet·Opus 공유)")));
      const list = element("div", "usage-optional-list");
      const distinctGroups = new Set(optionalGauges.map((gauge) => String(gauge?.groupLabel || "").trim()).filter(Boolean));
      const showOptionalGroup = distinctGroups.size > 1;
      for (const gauge of optionalGauges) {
        list.append(createGaugeElement(row, gauge, { includeGroup: showOptionalGroup }));
      }
      details.append(list);
      card.append(details);
    }
    if (row.error) card.append(element("p", "usage-error", row.stale ? uiText`${row.error} · 이전 조회값` : row.error));
    if (row.updatedAt) card.append(element("p", "card-meta", uiText`${new Date(row.updatedAt).toLocaleTimeString(globalThis.codepetI18n.locale, { hour:"2-digit", minute:"2-digit" })} 기준${row.loading ? uiText(" · 갱신 중…") : ""}`));
    container.append(card);
  }
  const disconnected = data.providers.filter((p) => !p.connected && !p.loading);
  if (disconnected.length) container.append(element("p", "disconnected", disconnected.map((p) => `${p.label}: ${p.error || uiText("로그인 필요")}`).join(" · ")));
  updateFooterAndControls();
}
for (const [id, action] of [["close","close"],["accounts","settings"]]) {
  document.getElementById(id).addEventListener("click", () => api?.action(action));
}
document.getElementById("tab-limits")?.addEventListener("click", () => setActiveTab("limits"));
document.getElementById("tab-stats")?.addEventListener("click", () => setActiveTab("stats"));
document.getElementById("refresh").addEventListener("click", async () => {
  if (activeTab === "stats") {
    await loadStats(true);
    return;
  }
  const button = document.getElementById("refresh"); button.disabled = true;
  try { render(await api.refresh()); } catch { document.getElementById("status").textContent = uiText("새로고침 실패"); }
  finally { button.disabled = false; }
});
document.addEventListener("keydown", (event) => { if (event.key === "Escape") api?.action("close"); });
if (api) { api.onUpdate(render); api.get().then(render).catch(() => {}); }
