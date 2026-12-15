// Local token usage statistics dashboard renderer for the usage window.
// Uses DOM APIs, pure SVG geometry and CSS classes only (no innerHTML or inline styles).
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetUsageStatsView = api;
})(globalThis, function () {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const PROVIDER_LABELS = Object.freeze({ codex: "Codex", claude: "Claude", agy: "AGY" });
  const PERIOD_OPTIONS = Object.freeze([
    { id: "today", label: "오늘" },
    { id: "7d", label: "7일" },
    { id: "30d", label: "30일" },
    { id: "90d", label: "90일" },
    { id: "month", label: "이번 달" },
    { id: "previousMonth", label: "지난달" },
  ]);
  const WEEKDAY_KEYS = Object.freeze(["월", "화", "수", "목", "금", "토", "일"]);

  function providerLabel(id) {
    return PROVIDER_LABELS[id] || String(id || "");
  }

  function formatCompact(value, locale) {
    const num = Number(value) || 0;
    try {
      return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: num >= 1000 ? 1 : 0 }).format(num);
    } catch {
      return String(Math.round(num));
    }
  }

  function formatFull(value, locale) {
    const num = Number(value) || 0;
    try {
      return new Intl.NumberFormat(locale).format(num);
    } catch {
      return String(Math.round(num));
    }
  }

  function formatShortDate(isoDate, locale) {
    if (!isoDate) return "";
    const parsed = Date.parse(`${isoDate}T00:00:00Z`);
    if (Number.isNaN(parsed)) return isoDate;
    try {
      return new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric", timeZone: "UTC" }).format(new Date(parsed));
    } catch {
      return isoDate.slice(5);
    }
  }

  function monthDeltaInfo(thisMonthTotal, previousMonthTotal, uiText) {
    if (!previousMonthTotal && !thisMonthTotal) return { label: uiText("기록 없음"), tone: "neutral" };
    if (!previousMonthTotal) return { label: uiText("지난달 같은 기간 기록 없음"), tone: "neutral" };
    const ratio = Math.round(((thisMonthTotal - previousMonthTotal) / previousMonthTotal) * 100);
    if (ratio === 0) return { label: uiText("지난달 같은 기간과 동일"), tone: "neutral" };
    return ratio > 0
      ? { label: uiText`지난달 같은 기간보다 +${ratio}%`, tone: "up" }
      : { label: uiText`지난달 같은 기간보다 ${ratio}%`, tone: "down" };
  }

  function heatmapLevel(value, max) {
    if (!value || !max) return 0;
    const ratio = value / max;
    if (ratio >= 0.75) return 4;
    if (ratio >= 0.5) return 3;
    if (ratio >= 0.22) return 2;
    return 1;
  }

  function listAccounts(snapshot, providerId) {
    if (!snapshot?.ok) return [];
    const list = [];
    for (const provider of snapshot.providers || []) {
      if (providerId && provider.id !== providerId) continue;
      for (const account of provider.accounts || []) {
        list.push({ id: account.id, providerId: provider.id, label: account.label || null });
      }
    }
    return list;
  }

  function accountDisplayName(account, { includeProvider = true, uiText }) {
    const base = account.label || uiText("계정 미확인");
    return includeProvider ? `${providerLabel(account.providerId)} · ${base}` : base;
  }

  function createStatsDashboard({
    doc = globalThis.document,
    container,
    uiText,
    getLocale = () => globalThis.codepetI18n?.locale || "ko",
    summarize = (snapshot, filters) => globalThis.codepetUsageHistory?.summarize(snapshot, filters),
    onRetry = () => {},
  }) {
    const state = {
      status: "idle", // idle | loading | ready | error
      refreshing: false,
      snapshot: null,
      period: "30d",
      providerId: "",
      accountId: "",
      granularity: "daily", // daily | weekly
      selectedBarIndex: -1,
      selectedCell: null,
    };

    const el = (tag, className, text) => {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    };

    const svgEl = (tag, attrs = {}) => {
      const node = typeof doc.createElementNS === "function" ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
      return node;
    };

    function formatBreakdown(bucket, locale) {
      return uiText`입력 ${formatCompact(bucket.input, locale)} · 캐시 ${formatCompact(bucket.cacheRead + bucket.cacheWrite, locale)} · 출력 ${formatCompact(bucket.output, locale)}`;
    }

    function renderLoading() {
      const box = el("section", "stats-state-card");
      box.setAttribute("role", "status");
      const spinner = el("span", "stats-spinner");
      spinner.setAttribute("aria-hidden", "true");
      box.append(
        spinner,
        el("strong", "stats-state-title", uiText("로컬 사용량 기록을 집계하고 있어요…")),
        el("p", "stats-state-note", uiText("처음 열 때는 최근 90일 기록을 읽어 잠시 걸릴 수 있어요."))
      );
      container.replaceChildren(box);
    }

    function renderError() {
      const box = el("section", "stats-state-card");
      box.append(
        el("strong", "stats-state-title", uiText("사용량 통계를 불러오지 못했어요.")),
        el("p", "stats-state-note", uiText("잠시 뒤 다시 시도해 주세요."))
      );
      const retry = el("button", "stats-retry-btn", uiText("다시 시도"));
      retry.type = "button";
      retry.addEventListener("click", () => onRetry());
      box.append(retry);
      container.replaceChildren(box);
    }

    function buildFilterControls() {
      const wrap = el("div", "stats-controls");

      const periodRow = el("div", "stats-period-row");
      periodRow.setAttribute("role", "group");
      periodRow.setAttribute("aria-label", uiText("집계 기간"));
      for (const option of PERIOD_OPTIONS) {
        const btn = el("button", state.period === option.id ? "stats-chip is-active" : "stats-chip", uiText(option.label));
        btn.type = "button";
        btn.setAttribute("aria-pressed", String(state.period === option.id));
        btn.addEventListener("click", () => {
          if (state.period === option.id) return;
          state.period = option.id;
          state.selectedBarIndex = -1;
          render();
        });
        periodRow.append(btn);
      }

      const selectRow = el("div", "stats-select-row");
      const providerSelect = el("select", "stats-select");
      providerSelect.setAttribute("aria-label", uiText("에이전트 필터"));
      providerSelect.append(el("option", "", uiText("전체 에이전트")));
      providerSelect.children[0].value = "";
      for (const provider of state.snapshot?.providers || []) {
        const opt = el("option", "", providerLabel(provider.id));
        opt.value = provider.id;
        providerSelect.append(opt);
      }
      providerSelect.value = state.providerId;
      providerSelect.addEventListener("change", () => {
        state.providerId = providerSelect.value;
        const available = listAccounts(state.snapshot, state.providerId);
        if (!available.some((item) => item.id === state.accountId)) state.accountId = "";
        state.selectedBarIndex = -1;
        state.selectedCell = null;
        render();
      });

      const availableAccounts = listAccounts(state.snapshot, state.providerId);
      const accountSelect = el("select", "stats-select");
      accountSelect.setAttribute("aria-label", uiText("계정 필터"));
      const allAcc = el("option", "", uiText("전체 계정"));
      allAcc.value = "";
      accountSelect.append(allAcc);
      for (const acc of availableAccounts) {
        const opt = el("option", "", accountDisplayName(acc, { includeProvider: !state.providerId, uiText }));
        opt.value = acc.id;
        accountSelect.append(opt);
      }
      if (!availableAccounts.some((item) => item.id === state.accountId)) state.accountId = "";
      accountSelect.value = state.accountId;
      accountSelect.disabled = availableAccounts.length === 0;
      accountSelect.addEventListener("change", () => {
        state.accountId = accountSelect.value;
        state.selectedBarIndex = -1;
        state.selectedCell = null;
        render();
      });

      selectRow.append(providerSelect, accountSelect);
      wrap.append(periodRow, selectRow);
      return wrap;
    }

    function buildSummaryCards(summary, locale) {
      const grid = el("section", "stats-kpi-grid");

      const totalCard = el("article", "stats-kpi-card");
      totalCard.append(
        el("span", "stats-kpi-label", uiText("기간 합계")),
        (() => {
          const val = el("strong", "stats-kpi-value", formatCompact(summary.totals.total, locale));
          val.title = uiText`${formatFull(summary.totals.total, locale)} 토큰`;
          return val;
        })(),
        el("small", "stats-kpi-sub", formatBreakdown(summary.totals, locale))
      );

      const todayCard = el("article", "stats-kpi-card");
      todayCard.append(
        el("span", "stats-kpi-label", uiText("오늘 사용량")),
        (() => {
          const val = el("strong", "stats-kpi-value", formatCompact(summary.today.total, locale));
          val.title = uiText`${formatFull(summary.today.total, locale)} 토큰`;
          return val;
        })(),
        el("small", "stats-kpi-sub", `${formatShortDate(summary.from, locale)} – ${formatShortDate(summary.through, locale)}`)
      );

      grid.append(totalCard, todayCard);

      const compareCard = el("article", "stats-card stats-compare-card");
      // 이번 달은 아직 진행 중이므로 지난달 전체가 아니라 같은 날짜까지와 비교합니다.
      const delta = monthDeltaInfo(summary.thisMonth.total, summary.previousMonthToDate.total, uiText);
      const compareHead = el("div", "stats-card-head");
      compareHead.append(
        el("h2", "", uiText("이번 달 vs 지난달")),
        el("span", `stats-delta-badge is-${delta.tone}`, delta.label)
      );
      const maxMonth = Math.max(summary.thisMonth.total, summary.previousMonth.total, 1);
      const compareRows = el("div", "stats-compare-rows");
      for (const [label, bucket] of [[uiText("이번 달"), summary.thisMonth],
        [uiText("지난달 같은 기간"), summary.previousMonthToDate], [uiText("지난달 전체"), summary.previousMonth]]) {
        const row = el("div", "stats-compare-row");
        const top = el("div", "stats-compare-meta");
        const amount = el("strong", "", formatCompact(bucket.total, locale));
        amount.title = uiText`${formatFull(bucket.total, locale)} 토큰`;
        top.append(el("span", "", label), amount);
        const bar = el("progress", "usage-track");
        bar.max = maxMonth;
        bar.value = bucket.total;
        bar.setAttribute("aria-label", `${label} ${formatFull(bucket.total, locale)}`);
        row.append(top, bar);
        compareRows.append(row);
      }
      compareCard.append(compareHead, compareRows);

      return [grid, compareCard];
    }

    function buildTrendCard(summary, locale) {
      const card = el("section", "stats-card");
      const head = el("div", "stats-card-head");
      head.append(el("h2", "", uiText("사용량 추이")));
      const toggle = el("div", "stats-segmented");
      toggle.setAttribute("role", "group");
      toggle.setAttribute("aria-label", uiText("추이 단위"));
      for (const [id, label] of [["daily", "일별"], ["weekly", "주별"]]) {
        const btn = el("button", state.granularity === id ? "stats-seg-btn is-active" : "stats-seg-btn", uiText(label));
        btn.type = "button";
        btn.setAttribute("aria-pressed", String(state.granularity === id));
        btn.addEventListener("click", () => {
          if (state.granularity === id) return;
          state.granularity = id;
          state.selectedBarIndex = -1;
          render();
        });
        toggle.append(btn);
      }
      head.append(toggle);
      card.append(head);

      const series = state.granularity === "weekly" ? summary.weekly : summary.daily;
      if (!series.length || series.every((entry) => !entry.total)) {
        card.append(el("p", "stats-empty-inline", uiText("선택한 기간에 기록이 없어요.")));
        return card;
      }

      const maxVal = Math.max(...series.map((entry) => entry.total), 1);
      const peakIndex = series.reduce((best, entry, idx) => (entry.total >= series[best].total ? idx : best), 0);
      const activeIndex = state.selectedBarIndex >= 0 && state.selectedBarIndex < series.length ? state.selectedBarIndex : peakIndex;

      const width = 320;
      const height = 88;
      const padTop = 8;
      const padBottom = 4;
      const plotHeight = height - padTop - padBottom;
      const step = width / series.length;
      const gap = series.length > 35 ? 1 : series.length > 14 ? 2 : 4;
      const barWidth = Math.max(2, Math.min(28, step - gap));

      const svg = svgEl("svg", {
        class: "stats-chart",
        viewBox: `0 0 ${width} ${height}`,
        role: "img",
        "aria-label": state.granularity === "weekly" ? uiText("주별 사용량 추이") : uiText("일별 사용량 추이"),
      });

      const detail = el("p", "stats-detail-line");
      const updateDetail = (index) => {
        const item = series[index];
        if (!item) return;
        const dateLabel = state.granularity === "weekly"
          ? uiText`${formatShortDate(item.date, locale)} 주`
          : formatShortDate(item.date, locale);
        detail.textContent = `${dateLabel} · ${formatCompact(item.total, locale)} (${formatBreakdown(item, locale)})`;
        detail.title = `${item.date} · ${uiText`${formatFull(item.total, locale)} 토큰`}`;
      };

      const bars = [];
      series.forEach((entry, index) => {
        const x = index * step + (step - barWidth) / 2;
        const barH = entry.total > 0 ? Math.max(3, Math.round((entry.total / maxVal) * plotHeight)) : 1.5;
        const y = height - padBottom - barH;
        const barClass = entry.total > 0
          ? (index === activeIndex ? "stats-bar is-active" : "stats-bar")
          : "stats-bar is-zero";
        const rect = svgEl("rect", {
          class: barClass,
          x: x.toFixed(2),
          y: y.toFixed(2),
          width: barWidth.toFixed(2),
          height: barH.toFixed(2),
          rx: barWidth >= 4 ? "2" : "1",
        });
        const title = svgEl("title");
        title.textContent = `${entry.date}: ${uiText`${formatFull(entry.total, locale)} 토큰`}`;
        rect.append(title);

        const hit = svgEl("rect", {
          class: "stats-bar-hit",
          x: (index * step).toFixed(2),
          y: "0",
          width: step.toFixed(2),
          height: String(height),
        });
        const select = () => {
          state.selectedBarIndex = index;
          bars.forEach((node, i) => {
            const cls = series[i].total > 0
              ? (i === index ? "stats-bar is-active" : "stats-bar")
              : "stats-bar is-zero";
            node.setAttribute("class", cls);
          });
          updateDetail(index);
        };
        hit.addEventListener("mouseenter", select);
        hit.addEventListener("click", select);

        bars.push(rect);
        svg.append(rect, hit);
      });

      const axis = el("div", "stats-axis");
      const first = series[0];
      const mid = series[Math.floor(series.length / 2)];
      const last = series[series.length - 1];
      axis.append(
        el("span", "", formatShortDate(first.date, locale)),
        series.length > 2 ? el("span", "", formatShortDate(mid.date, locale)) : el("span", "", ""),
        el("span", "", formatShortDate(last.date, locale))
      );

      updateDetail(activeIndex);
      card.append(svg, axis, detail);
      return card;
    }

    function buildBreakdownCard(summary, locale) {
      const card = el("section", "stats-card");
      const head = el("div", "stats-card-head");
      head.append(el("h2", "", uiText("에이전트 · 계정별 사용량")));
      card.append(head);

      const providers = [...summary.providers].sort((a, b) => b.total - a.total);
      const grandTotal = Math.max(summary.totals.total, 1);
      const provList = el("div", "stats-rank-list");
      for (const provider of providers) {
        const share = summary.totals.total > 0 ? Math.round((provider.total / grandTotal) * 100) : 0;
        const row = el("div", "stats-rank-row");
        const top = el("div", "stats-rank-top");
        const left = el("span", "stats-rank-name");
        left.append(el("span", "stats-provider-badge", providerLabel(provider.id).slice(0, 1)), el("span", "", providerLabel(provider.id)));
        const right = el("span", "stats-rank-value", `${formatCompact(provider.total, locale)} (${share}%)`);
        right.title = uiText`${formatFull(provider.total, locale)} 토큰`;
        top.append(left, right);
        const bar = el("progress", "usage-track");
        bar.max = grandTotal;
        bar.value = provider.total;
        bar.setAttribute("aria-label", `${providerLabel(provider.id)} ${share}%`);
        const sub = el("small", "stats-rank-sub", uiText`오늘 ${formatCompact(provider.today, locale)} · ${formatBreakdown(provider, locale)}`);
        row.append(top, bar, sub);
        provList.append(row);
      }
      card.append(provList);

      const accounts = [...summary.accounts].filter((item) => item.total > 0).sort((a, b) => b.total - a.total);
      if (accounts.length) {
        const subTitle = el("h3", "stats-subhead", uiText("계정별 내역"));
        const accList = el("ul", "stats-account-list");
        for (const acc of accounts) {
          const item = el("li", "stats-account-row");
          const nameWrap = el("span", "stats-account-name");
          const label = accountDisplayName(acc, { includeProvider: !state.providerId, uiText });
          nameWrap.textContent = label;
          nameWrap.title = label;
          if (!acc.label) nameWrap.className = "stats-account-name is-unassigned";
          const val = el("strong", "stats-account-val", formatCompact(acc.total, locale));
          val.title = uiText`${formatFull(acc.total, locale)} 토큰`;
          item.append(nameWrap, val);
          accList.append(item);
        }
        card.append(subTitle, accList);
        if (accounts.some((item) => !item.label)) {
          card.append(el("p", "stats-footnote", uiText("계정을 확인할 수 없는 과거 기록은 별도로 분류했어요.")));
        }
      }
      return card;
    }

    function buildHeatmapCard(summary, locale) {
      const card = el("section", "stats-card");
      const head = el("div", "stats-card-head");
      head.append(el("h2", "", uiText("요일 · 시간대 활동")));
      const legend = el("div", "heatmap-legend");
      legend.setAttribute("aria-hidden", "true");
      legend.append(el("span", "", uiText("적음")));
      for (let level = 0; level <= 4; level += 1) legend.append(el("i", `heatmap-swatch level-${level}`));
      legend.append(el("span", "", uiText("많음")));
      head.append(legend);
      card.append(head);

      let maxVal = 0;
      let peak = { day: 0, hour: 0, value: 0 };
      for (let d = 0; d < 7; d += 1) {
        for (let h = 0; h < 24; h += 1) {
          const v = summary.heatmap[d]?.[h] || 0;
          if (v > maxVal) {
            maxVal = v;
            peak = { day: d, hour: h, value: v };
          }
        }
      }

      const detail = el("p", "stats-detail-line");
      const showCellDetail = (d, h) => {
        const value = summary.heatmap[d]?.[h] || 0;
        const dayText = uiText(WEEKDAY_KEYS[d]);
        detail.textContent = value > 0
          ? uiText`${dayText} ${h}시 · ${formatCompact(value, locale)} 토큰`
          : uiText`${dayText} ${h}시 · 기록 없음`;
        detail.title = `${dayText} ${h}:00 · ${uiText`${formatFull(value, locale)} 토큰`}`;
      };

      const grid = el("div", "heatmap-grid");
      grid.setAttribute("role", "grid");
      grid.setAttribute("aria-label", uiText("요일 · 시간대 활동"));

      const hoursRow = el("div", "heatmap-hours");
      hoursRow.setAttribute("aria-hidden", "true");
      hoursRow.append(el("span", "heatmap-corner", ""));
      for (let h = 0; h < 24; h += 1) {
        hoursRow.append(el("span", "heatmap-hour", h % 6 === 0 || h === 23 ? String(h) : ""));
      }
      grid.append(hoursRow);

      for (let d = 0; d < 7; d += 1) {
        const row = el("div", "heatmap-row");
        row.setAttribute("role", "row");
        const dayLabel = uiText(WEEKDAY_KEYS[d]);
        row.append(el("span", "heatmap-day", dayLabel));
        for (let h = 0; h < 24; h += 1) {
          const val = summary.heatmap[d]?.[h] || 0;
          const level = heatmapLevel(val, maxVal);
          const cell = el("button", `heatmap-cell level-${level}`);
          cell.type = "button";
          cell.setAttribute("aria-label", uiText`${dayLabel} ${h}시 · ${formatFull(val, locale)} 토큰`);
          cell.title = `${dayLabel} ${h}:00 · ${uiText`${formatFull(val, locale)} 토큰`}`;
          const select = () => {
            state.selectedCell = { day: d, hour: h };
            showCellDetail(d, h);
          };
          cell.addEventListener("mouseenter", select);
          cell.addEventListener("focus", select);
          cell.addEventListener("click", select);
          row.append(cell);
        }
        grid.append(row);
      }

      if (maxVal > 0) {
        const target = state.selectedCell || peak;
        showCellDetail(target.day, target.hour);
      } else {
        detail.textContent = uiText("선택한 기간에 기록이 없어요.");
      }

      card.append(grid, detail);
      return card;
    }

    function render() {
      if (!container) return;
      if (state.status === "loading" && !state.snapshot) {
        renderLoading();
        return;
      }
      if (state.status === "error" && !state.snapshot) {
        renderError();
        return;
      }
      if (!state.snapshot?.ok) {
        renderLoading();
        return;
      }

      const locale = getLocale();
      const summary = summarize(state.snapshot, {
        period: state.period,
        providerId: state.providerId || undefined,
        accountId: state.accountId || undefined,
      });
      if (!summary) {
        renderError();
        return;
      }

      const nodes = [];
      if (state.refreshing) {
        const banner = el("p", "stats-notice", uiText("통계를 다시 집계하고 있어요…"));
        banner.setAttribute("role", "status");
        nodes.push(banner);
      }
      if (summary.skipped > 0) {
        const warn = el("p", "stats-notice is-warning", uiText`읽지 못한 기록 ${summary.skipped}건은 집계에서 제외했어요.`);
        warn.setAttribute("role", "status");
        nodes.push(warn);
      }
      nodes.push(buildFilterControls());
      nodes.push(...buildSummaryCards(summary, locale));
      nodes.push(buildTrendCard(summary, locale));
      nodes.push(buildBreakdownCard(summary, locale));
      nodes.push(buildHeatmapCard(summary, locale));
      container.replaceChildren(...nodes);
    }

    return {
      state,
      setLoading() {
        if (state.snapshot?.ok) state.refreshing = true;
        else state.status = "loading";
        render();
      },
      setSnapshot(snapshot) {
        state.refreshing = false;
        if (snapshot?.ok) {
          state.snapshot = snapshot;
          state.status = "ready";
        } else if (!state.snapshot) {
          state.status = "error";
        }
        render();
      },
      setError() {
        state.refreshing = false;
        if (!state.snapshot) state.status = "error";
        render();
      },
      render,
    };
  }

  return {
    PERIOD_OPTIONS,
    WEEKDAY_KEYS,
    providerLabel,
    formatCompact,
    formatFull,
    monthDeltaInfo,
    heatmapLevel,
    createStatsDashboard,
  };
});
