(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.codepetUsageHistory = api;
})(globalThis, function () {
  const empty = () => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 });
  function add(bucket, row) {
    for (const key of ["input", "cacheRead", "cacheWrite", "output", "total"]) bucket[key] += row[key];
  }

  // The worker has already assigned each event to its local calendar day/hour.
  // Use UTC only for arithmetic on those date labels, so DST never skips a day.
  const day = label => Date.parse(label + "T00:00:00Z");
  const shift = (label, days) => new Date(day(label) + days * 86400000).toISOString().slice(0, 10);
  const weekday = label => (new Date(day(label)).getUTCDay() + 6) % 7;
  const startOfMonth = label => label.slice(0, 7) + "-01";

  // period: today | 7d | 30d | 90d | month | previousMonth
  // providerId/accountId are optional filters. Heatmap rows run Monday to Sunday.
  function summarize(snapshot, { period = "30d", providerId, accountId } = {}) {
    if (!snapshot?.ok) return null;
    const today = snapshot.through;
    const month = startOfMonth(today);
    const last = shift(month, -1);
    const previous = startOfMonth(last);
    // Compare a partial current month with the same number of days last month.
    const previousToDate = shift(previous, Math.min(Number(today.slice(8)), Number(last.slice(8))) - 1);
    const through = period === "previousMonth" ? last : today;
    const since = { today, month, previousMonth: previous, "7d": shift(today, -6), "90d": snapshot.from };
    const from = Object.hasOwn(since, period) ? since[period] : shift(today, -29);
    const daily = new Map(), weekly = new Map();
    const heatmap = Array.from({ length: 7 }, () => Array(24).fill(0));
    const result = { from, through, totals: empty(), today: empty(), thisMonth: empty(), previousMonth: empty(), previousMonthToDate: empty(),
      providers: [], accounts: [], heatmap, skipped: 0 };
    for (let date = from; date <= through; date = shift(date, 1)) {
      daily.set(date, { date, ...empty() });
      const monday = shift(date, -weekday(date));
      if (!weekly.has(monday)) weekly.set(monday, { date: monday, ...empty() });
    }
    for (const provider of snapshot.providers) {
      if (providerId && provider.id !== providerId) continue;
      const group = { id: provider.id, ...empty(), today: 0, skipped: provider.skipped };
      result.providers.push(group);
      result.skipped += provider.skipped;
      for (const account of provider.accounts) {
        if (accountId && account.id !== accountId) continue;
        const summary = { id: account.id, providerId: provider.id, label: account.label, ...empty() };
        result.accounts.push(summary);
        for (const row of account.hours) {
          if (row.date === today) {
            add(result.today, row);
            group.today += row.total;
          }
          if (row.date >= month) add(result.thisMonth, row);
          else if (row.date >= previous) {
            add(result.previousMonth, row);
            if (row.date <= previousToDate) add(result.previousMonthToDate, row);
          }
          if (!daily.has(row.date)) continue;
          const dow = weekday(row.date);
          heatmap[dow][row.hour] += row.total;
          add(daily.get(row.date), row);
          add(weekly.get(shift(row.date, -dow)), row);
          add(group, row);
          add(summary, row);
          add(result.totals, row);
        }
      }
    }
    result.daily = [...daily.values()];
    result.weekly = [...weekly.values()];
    return result;
  }

  return { summarize };
});
