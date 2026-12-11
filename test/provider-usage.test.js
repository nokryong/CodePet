const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
test('AGY JSON percentages and fractions preserve distinct primary and optional groups', () => {
  const { parseAgyUsageJson, parseAgyUsage } = require('../src/provider-usage');
  const payload = { groups: [
    { name: 'Claude and GPT models', buckets: [{ window: 'weekly', remaining_fraction: 0.2 }] },
    { name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: 0.6 }, { window: '5 hours', remaining_percent: 80 }] },
  ] };
  const gauges = parseAgyUsageJson(payload);
  assert.deepEqual(gauges.map(({ usedPercent, optional, groupLabel }) => ({ usedPercent, optional, groupLabel })), [
    { usedPercent: 20, optional: false, groupLabel: '' }, { usedPercent: 40, optional: false, groupLabel: '' },
    { usedPercent: 80, optional: true, groupLabel: 'Claude and GPT models' },
  ]);
  assert.deepEqual(parseAgyUsage(JSON.stringify(payload)), gauges);
  assert.deepEqual(parseAgyUsageJson('{broken'), []);
});
const {
  clearUsageCache,
  fetchAntigravityUsage,
  fetchClaudeUsage,
  normalizeClaudeUsage,
  parseAgyUsage,
  parseAgyUsageJson,
} = require("../src/provider-usage");

const { remainingQuotaPercent } = require("../src/usage-monitor");
const invalidQuotaTypes = [false, true, "   ", "\t\n", "", null, undefined, {}, [], NaN, Infinity, -Infinity, "NaN", "Infinity", "invalid"];
const fractionKeys = ["remaining_fraction", "remainingFraction"];
const percentKeys = ["remaining_percent", "remainingPercent"];
const quotaPayload = bucket => ({ groups: [{ name: "Gemini Models", buckets: [{ window: "weekly", ...bucket }] }] });

test("AGY JSON rejects coerced, blank and out-of-range quota fields as unknown", () => {
  for (const [keys, invalid] of [
    [fractionKeys, [...invalidQuotaTypes, -0.1, 1.5, 101, "-0.1", "1.5"]],
    [percentKeys, [...invalidQuotaTypes, -0.1, 100.1, 101, "-0.1", "101"]],
  ]) {
    for (const key of keys) for (const value of invalid) {
      const payload = quotaPayload({ [key]: value });
      const gauges = parseAgyUsageJson(payload);
      assert.deepEqual(gauges, [], `${key}: ${String(value)}`);
      assert.equal(remainingQuotaPercent(gauges), null);
      assert.equal(remainingQuotaPercent(gauges, { includeOptional: true }), null);
      assert.deepEqual(parseAgyUsage(JSON.stringify(payload)), []);
    }
  }
});

test("AGY JSON falls back to a valid percentage when the fraction is invalid", () => {
  for (const fractionKey of fractionKeys) for (const percentKey of percentKeys) {
    for (const invalid of [...invalidQuotaTypes, -0.1, 1.5, 101]) {
      for (const percent of [0, "0", 63.5, " 63.5 ", 100, "100"]) {
        const payload = quotaPayload({ [fractionKey]: invalid, [percentKey]: percent });
        const gauges = parseAgyUsageJson(payload);
        assert.equal(gauges.length, 1, `${fractionKey}: ${String(invalid)}`);
        assert.equal(gauges[0].usedPercent, Math.round(100 - Number(percent)));
        assert.equal(remainingQuotaPercent(gauges), 100 - Math.round(100 - Number(percent)));
        assert.deepEqual(parseAgyUsage(JSON.stringify(payload)), gauges);
      }
    }
  }
});

test("AGY JSON accepts bounded numeric strings and gives a valid fraction priority", () => {
  for (const fractionKey of fractionKeys) for (const percentKey of percentKeys) {
    for (const fraction of [0, "0", 0.25, " 0.25 ", "1e-1", 1, "1"]) {
      const gauges = parseAgyUsageJson(quotaPayload({ [fractionKey]: fraction, [percentKey]: false }));
      assert.equal(gauges.length, 1);
      assert.equal(gauges[0].usedPercent, Math.round(100 - Number(fraction) * 100));
    }
    const gauges = parseAgyUsageJson(quotaPayload({ [fractionKey]: 0.75, [percentKey]: 5 }));
    assert.equal(remainingQuotaPercent(gauges), 75);
  }
  const optional = { groups: [{ name: "Claude and GPT models", buckets: [{ window: "weekly", remaining_fraction: false, remaining_percent: "40" }] }] };
  const gauges = parseAgyUsageJson(optional);
  assert.equal(gauges[0].optional, true);
  assert.equal(remainingQuotaPercent(gauges), null);
  assert.equal(remainingQuotaPercent(gauges, { includeOptional: true }), 40);
});

function jsonResponse(value, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => value,
  };
}

test("AGY CLI 한도는 5시간부터 정렬하고 Claude/GPT만 선택 표시로 구분한다", () => {
  const sample = [
    "Claude and GPT models\t7-Day Limit Remaining\t12%\t2026-11-25T10:00:00Z",
    "Gemini Models\tWeekly Limit Remaining\t56%\t2026-11-25T07:32:02Z",
    "Claude and GPT models\t5-hour Limit\t100%",
    "Gemini Models\tFive Hour Limit Remaining\t96%\t2026-11-20T10:55:49Z",
    "Gemini 4 Argon\tGemini 4 Argon Weekly Limit\t49%\t2026-11-25T07:35:20Z",
    "Gemini 4 Argon\tGemini 4 Argon Preview Limit\t5%",
    "Invalid row without percentage",
  ].join("\n");

  assert.deepEqual(parseAgyUsage(sample), [
    { label: "5시간", groupLabel: "", optional: false, usedPercent: 4, resetText: "2026-11-20T10:55:49Z" },
    { label: "7일", groupLabel: "", optional: false, usedPercent: 44, resetText: "2026-11-25T07:32:02Z" },
    { label: "7일", groupLabel: "Gemini 4 Argon", optional: false, usedPercent: 51, resetText: "2026-11-25T07:35:20Z" },
    { label: "Preview Limit", groupLabel: "Gemini 4 Argon", optional: false, usedPercent: 95, resetText: "" },
    { label: "5시간", groupLabel: "Claude and GPT models", optional: true, usedPercent: 0, resetText: "" },
    { label: "7일", groupLabel: "Claude and GPT models", optional: true, usedPercent: 88, resetText: "2026-11-25T10:00:00Z" },
  ]);
});

test("AGY 사용량은 직접 API 호출 없이 공식 agy CLI 실행 결과를 캐싱해 반환한다", async (t) => {
  clearUsageCache();
  t.after(() => clearUsageCache());
  let calls = 0;
  const result = await fetchAntigravityUsage({
    commandPath: "C:\\agy\\bin\\agy.exe",
    accountHint: "agy@example.com",
    probeModels: async () => ({ models: [{ id: "gemini-4" }] }),
    runCli: async (commandPath, needsShell) => {
      calls += 1;
      assert.equal(commandPath, "C:\\agy\\bin\\agy.exe");
      assert.equal(needsShell, false);
      return {
        code: 0,
        stdout: "Gemini Models\tWeekly Limit Remaining\t75%\t2026-11-25T07:32:02Z\n",
        stderr: "",
        timedOut: false,
      };
    },
  });
  assert.deepEqual(result.gauges, [
    { label: "7일", groupLabel: "", optional: false, usedPercent: 25, resetText: "2026-11-25T07:32:02Z" },
  ]);
  await fetchAntigravityUsage({
    commandPath: "C:\\agy\\bin\\agy.exe",
    accountHint: "agy@example.com",
    runCli: async () => { throw new Error("Cache should avoid extra CLI invocation"); },
  });
  assert.equal(calls, 1);
});

test("AGY 인증 실패 뒤 자동 조회는 멈추고 직접 새로고침하면 다시 조회한다", async (t) => {
  t.after(() => clearUsageCache());
  let authenticated = false;
  let probes = 0;
  let reads = 0;
  const options = {
    commandPath: "fixture-agy",
    ttl: 0,
    probeModels: async () => {
      probes++;
      return { authenticationRequired: !authenticated, models: authenticated ? [{ id: "gemini-4" }] : [] };
    },
    runCli: async () => {
      reads++;
      return { code: 0, stdout: "Gemini Models\tWeekly Limit Remaining\t75%" };
    },
  };
  await assert.rejects(fetchAntigravityUsage(options), { status: 401 });
  await assert.rejects(fetchAntigravityUsage(options), { status: 401 });
  assert.deepEqual([probes, reads], [1, 0]);
  authenticated = true;
  const usage = await fetchAntigravityUsage({ ...options, force: true });
  assert.equal(usage.gauges[0].usedPercent, 25);
  assert.deepEqual([probes, reads], [2, 1]);
});

test("AGY 세션이 조회 직전에 만료돼도 브라우저 없는 CLI 환경으로 실행한다", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet quota "));
  t.after(() => { clearUsageCache(); fs.rmSync(dir, { recursive: true, force: true }); });
  const script = path.join(dir, "agy.cjs");
  const calls = path.join(dir, "calls.txt");
  fs.writeFileSync(script, [
    "const fs = require('node:fs');",
    "const args = process.argv.slice(2).join(' ');",
    `fs.appendFileSync(${JSON.stringify(calls)}, args + '\\n');`,
    "if (args === 'models') console.log('gemini-4\\tGemini');",
    "else if (args === '-p /usage') {",
    "  const dirs = (process.env.PATH || '').split(require('node:path').delimiter).filter(Boolean);",
    "  const helpers = dirs.flatMap(dir => fs.readdirSync(dir));",
    "  if (process.env.BROWSER || helpers.some(name => !['security', 'secret-tool'].includes(name))) throw Error('Unexpected URL opener path');",
    "  console.error('Authentication required.');",
    "  process.exitCode = 1;",
    "}",
    "else throw new Error('A browser would have opened');",
  ].join("\n"), { mode: 0o700 });
  const needsShell = process.platform === "win32";
  const commandPath = path.join(dir, needsShell ? "agy.cmd" : "agy");
  if (needsShell) fs.writeFileSync(commandPath, `@echo off\r\n"${process.execPath}" "%~dp0agy.cjs" %*\r\n`);
  else fs.writeFileSync(commandPath, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o700 });
  await assert.rejects(fetchAntigravityUsage({ commandPath, needsShell }), { status: 401 });
  await assert.rejects(fetchAntigravityUsage({ commandPath, needsShell }), { status: 401 });
  assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n"), ["models", "-p /usage"]);
});

test("AGY CLI가 로그아웃 상태를 반환하면 401 오류로 알린다", async (t) => {
  clearUsageCache();
  t.after(() => clearUsageCache());
  await assert.rejects(
    () => fetchAntigravityUsage({
      commandPath: "agy",
      force: true,
      probeModels: async () => ({ models: [{ id: "gemini-4" }] }),
      runCli: async () => ({ code: 1, stdout: "", stderr: "Please sign in first", timedOut: false }),
    }),
    (error) => error.status === 401 && /로그인/.test(error.message)
  );
});

test("Claude 한도는 전체 및 모델별 창을 표시하고 범위를 보정한다", () => {
  const gauges = normalizeClaudeUsage({
    five_hour: { utilization: 50.4, resets_at: "a" },
    seven_day: { utilization: 120, resets_at: "b" },
    seven_day_sonnet: { utilization: 25, resets_at: "c" },
    seven_day_opus: { utilization: null },
  });
  assert.deepEqual(gauges.map((item) => item.label), ["5시간", "7일", "7일 · Sonnet"]);
  assert.deepEqual(gauges.map((item) => item.usedPercent), [50, 100, 25]);
});

test("Claude 사용량 cache는 계정 자격 증명별로 분리한다", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-usage-"));
  const credentialPath = path.join(home, ".claude", ".credentials.json");
  fs.mkdirSync(path.dirname(credentialPath), { recursive: true });
  const originalFetch = global.fetch;
  let calls = 0;
  t.after(() => {
    global.fetch = originalFetch;
    clearUsageCache();
    fs.rmSync(home, { recursive: true, force: true });
  });
  global.fetch = async () => {
    calls += 1;
    return jsonResponse({ five_hour: { utilization: calls * 10, resets_at: "soon" } });
  };

  fs.writeFileSync(
    credentialPath,
    JSON.stringify({ claudeAiOauth: { accessToken: "a", refreshToken: "account-a" } })
  );
  await fetchClaudeUsage({ home });
  await fetchClaudeUsage({ home });
  fs.writeFileSync(
    credentialPath,
    JSON.stringify({ claudeAiOauth: { accessToken: "b", refreshToken: "account-b" } })
  );
  await fetchClaudeUsage({ home });
  assert.equal(calls, 2);
});
