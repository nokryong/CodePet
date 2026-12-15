(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetQuotaDisplay = api;
})(globalThis, function () {
  const WEEK = /^(?:7\s*(?:일|days?|日|天)|weekly|주간|週間|每周|每週)(?=$|\s|[·(])/i;
  const HOURS = /^(?:5\s*(?:시간|hours?|時間|小时|小時)|5-hour)(?=$|\s|[·(])/i;
  const LIMIT_SUFFIX = /(?:\s+한도|\s+limit|の利用上限|\s*利用上限|\s*额度|\s*額度)$/i;
  const GENERIC_LABEL = /^(?:사용\s*한도|usage\s+limit|利用上限|使用额度|使用額度)$/i;
  const clean = value => String(value || "").trim().replace(LIMIT_SUFFIX, "").trim();

  function periodKey(value) {
    const label = clean(value);
    return WEEK.test(label) ? "weekly" : HOURS.test(label) ? "five-hour" : null;
  }

  function displayLabel(value, translate = value => value) {
    const label = clean(value);
    if (WEEK.test(label)) return label.replace(WEEK, () => translate("주간"));
    if (HOURS.test(label)) return label.replace(HOURS, () => translate("5시간"));
    return translate(String(value || "").trim());
  }

  function selectedWindow(row, period) {
    if (row?.remaining === null) return null;
    const windows = (Array.isArray(row?.windows) ? row.windows : [])
      .filter(item => Number.isFinite(item?.remaining));
    const recognized = windows.filter(item => periodKey(item.label));
    const matching = recognized.filter(item => periodKey(item.label) === period);
    const available = matching.length ? matching : recognized.length ? recognized : windows;
    const safeLabel = value => GENERIC_LABEL.test(String(value || "").trim()) ? "" : String(value || "").trim();
    if (available.length) {
      const selected = available.reduce((lowest, item) => item.remaining < lowest.remaining ? item : lowest);
      return { ...selected, label: safeLabel(selected.label) };
    }
    if (Number.isFinite(row?.remaining)) {
      return { label: safeLabel(row.window), remaining: row.remaining };
    }
    return null;
  }

  function criticalWindows(row, threshold = 10) {
    const windows = (Array.isArray(row?.windows) ? row.windows : []).filter(item => Number.isFinite(item?.remaining) && item.remaining <= threshold);
    if (windows.length) return windows;
    return Number.isFinite(row?.remaining) && row.remaining <= threshold ? [{ label: row.window || "", remaining: row.remaining }] : [];
  }

  return { periodKey, displayLabel, selectedWindow, criticalWindows };
});
