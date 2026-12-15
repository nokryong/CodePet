const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { zstdCompressSync } = require("node:zlib");
const { DatabaseSync } = require("node:sqlite");
const { CodexChatRuntime } = require("../src/chat/codex-chat-runtime");
const { readHistory } = require("../src/usage-history-reader");
const { createUsageHistory } = require("../src/usage-history");
const { summarize } = require("../src/usage-history-report");

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-stats-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "custom-store");
  const now = new Date(2025, 0, 6, 16, 30).getTime(); // Monday, local time.
  const timestamp = new Date(now).toISOString();
  return { home, root, env: {}, now, timestamp };
}

function write(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = rows.map(row => typeof row === "string" ? row : JSON.stringify(row)).join("\n");
  fs.writeFileSync(file, file.endsWith(".zst") ? zstdCompressSync(Buffer.from(text)) : text);
}

function assistant(timestamp, id, output = 20) {
  return { timestamp, type: "assistant", requestId: "request-" + id, message: {
    id, content: "PRIVATE_MESSAGE", usage: { input_tokens: 10, output_tokens: output,
      cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
  } };
}

test("Codex merges migrated, archived and zstd records and honors the active runtime identity", async t => {
  const options = fixture(t);
  const { home, root, timestamp } = options;
  const runtime = new CodexChatRuntime({ root: path.join(root, "runtime", "codex") });
  const profile = path.join(home, ".codepet", "codex-switch", "profiles", "account-A");
  fs.mkdirSync(profile, { recursive: true });
  options.profiles = { codex: [{ key: "account-A", label: "Work" }] };
  const dir = runtime.homeFor(path.join(home, ".codex"), "account-A");
  const usage = { input_tokens: 100, cached_input_tokens: 80, output_tokens: 13, reasoning_output_tokens: 10 };
  const total = { ...usage, total_tokens: 113 };
  const rec = { timestamp, type: "token_usage_record", payload: { thread_id: "child", response_id: "r1", usage } };
  const snapshot = { timestamp, type: "event_msg", payload: { type: "token_count", info: {
    total_token_usage: total, last_token_usage: usage,
  } } };
  const rows = [
    { type: "session_meta", payload: { id: "child", forked_from_id: "parent" } },
    { type: "session_meta", payload: { id: "parent" } },
    { ...rec, payload: { thread_id: "parent", response_id: "skip", usage } },
    { timestamp, type: "event_msg", payload: { type: "thread_settings_applied", thread_id: "child" } },
    rec, snapshot, snapshot,
    { timestamp, type: "event_msg", payload: { type: "token_count", info: { total_token_usage:
      { input_tokens: 140, cached_input_tokens: 110, output_tokens: 17, total_tokens: 157 } } } },
    { ...rec, payload: { thread_id: "child", response_id: "compact", usage } },
    { type: "compacted", payload: { compaction_response_id: "compact" } },
    { ...rec, payload: { thread_id: "child", response_id: "unfinished", usage } },
  ];
  write(path.join(dir, "sessions/2025/01/06/rollout-chat.jsonl.zst"), rows);
  write(path.join(home, ".codex/archived_sessions/rollout-original.jsonl"), [rows[0], snapshot]);
  write(path.join(profile, "sessions/rollout-moved.jsonl"), rows);
  const data = await readHistory(options);
  assert.equal(data.providers[0].skipped, 0);
  const report = summarize(data);
  assert.deepEqual(report.totals, { input: 50, cacheRead: 190, cacheWrite: 0, output: 30, total: 270 });
  assert.equal(report.accounts.length, 1);
  assert.equal(report.accounts[0].label, "Work");
  assert.equal(JSON.stringify(data).includes("account-A"), false);
});

test("Claude counts repeated content once, includes subagents and keeps shared logs unattributed", async t => {
  const options = fixture(t);
  const { home, timestamp } = options;
  const custom = path.join(home, "custom");
  options.env.CLAUDE_CONFIG_DIR = custom;
  options.profiles = { claude: [{ key: "saved", label: "Personal" }] };
  const row = assistant(timestamp, "message1");
  write(path.join(home, ".codepet/claude-switch/chat/saved/projects/p/1.jsonl"), [row, row, assistant(timestamp, "message1", 25)]);
  write(path.join(home, ".claude/projects/p/1.jsonl"), [row]);
  write(path.join(custom, "projects/p/1/subagents/agent-a.jsonl"), [
    { type: "user", timestamp, message: row.message }, assistant(timestamp, "message2"), '{"usage":',
  ]);
  const data = await readHistory(options);
  const report = summarize(data, { providerId: "claude" });
  assert.equal(report.skipped, 1);
  assert.equal(report.accounts.length, 2);
  assert.equal(report.accounts.find(a => a.label === "Personal").total, 105);
  assert.equal(report.accounts.find(a => a.label === null).total, 100);
  assert.equal(summarize(data, { accountId: "claude:shared" }).totals.total, 100);
  assert.equal(report.totals.total, 205);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_MESSAGE|message1|request-/);
});

function integer(n) {
  const bytes = [];
  while (n >= 128) { bytes.push(128 + n % 128); n = Math.floor(n / 128); }
  return Buffer.from([...bytes, n]);
}
function field(key, value) {
  if (typeof value === "number") return Buffer.concat([integer(key * 8), integer(value)]);
  const data = Buffer.from(value);
  return Buffer.concat([integer(key * 8 + 2), integer(data.length), data]);
}

test("AGY reads SQLite metadata only, deduplicates step/generation/retry IDs and keeps real retries", async t => {
  const options = fixture(t);
  const dir = path.join(options.home, ".gemini/antigravity-cli/conversations");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "demo.db");
  const db = new DatabaseSync(file);
  const at = field(1, Math.floor(options.now / 1000));
  const common = Buffer.concat([field(2, 60), field(3, 15), field(4, 20), field(5, 30), field(9, 7), field(10, 8)]);
  const usage = Buffer.concat([common, field(11, "same"), field(7, "alias")]);
  const step = Buffer.concat([field(1, at), field(9, Buffer.concat([common, field(7, "alias")]))]);
  const model = Buffer.concat([field(4, usage), field(9, field(4, at)), field(17, field(2, usage)),
    field(17, field(2, Buffer.concat([field(2, 5), field(11, "retry")])))]);
  db.exec("CREATE TABLE gen_metadata(idx INTEGER, data BLOB); CREATE TABLE steps(idx INTEGER, metadata BLOB)");
  db.prepare("INSERT INTO gen_metadata VALUES (1, ?)").run(field(1, model));
  db.prepare("INSERT INTO steps VALUES (1, ?)").run(step);
  db.close();
  const before = fs.readFileSync(file);
  fs.copyFileSync(file, path.join(dir, "copy.db"));
  fs.writeFileSync(path.join(dir, "broken.db"), "not sqlite");
  const report = summarize(await readHistory(options), { providerId: "agy" });
  assert.equal(report.skipped, 1);
  assert.deepEqual(report.totals, { input: 65, cacheWrite: 20, cacheRead: 30, output: 15, total: 130 });
  assert.deepEqual(fs.readFileSync(file), before);
});

test("daily, weekly, monthly and Monday-first hour buckets use local calendar boundaries", async t => {
  const options = fixture(t);
  const { home, timestamp } = options;
  const dates = [timestamp, new Date(2025, 0, 5, 23, 59), new Date(2024, 11, 31, 23, 59),
    new Date(2024, 11, 1), new Date(2024, 9, 8), new Date(2025, 0, 7)];
  write(path.join(home, ".claude/projects/p/sample.jsonl"), dates.map((date, i) => assistant(date, "id" + i)));
  const data = await readHistory(options);
  const report = summarize(data, { period: "7d" });
  assert.equal(report.from, "2024-12-31");
  assert.equal(report.daily.length, 7);
  assert.deepEqual(report.weekly.map(w => [w.date, w.total]), [["2024-12-30", 200], ["2025-01-06", 100]]);
  assert.equal(report.daily[3].total, 0);
  assert.equal(report.heatmap[0][16], 100);
  assert.equal(report.heatmap[6][23], 100);
  assert.equal(report.today.total, 100);
  assert.equal(report.previousMonth.total, 200);
  // Today is January 6, so only December 1–6 counts toward the month-to-date comparison.
  assert.equal(report.previousMonthToDate.total, 100);
  assert.equal(report.thisMonth.total, 200);
  assert.equal(summarize(data, { period: "previousMonth" }).daily.length, 31);
  assert.equal(summarize(data, { period: "month" }).totals.total, 200);
  assert.equal(summarize(data, { period: "today" }).totals.total, 100);
  assert.equal(summarize(data, { period: "90d" }).totals.total, 400);
  assert.equal(summarize(data, { period: "90d" }).daily.length, 90);
  assert.equal(summarize({ ok: false }), null);
});

test("worker coalesces requests, refreshes changed logs and stores no conversation text, paths or profile labels", async t => {
  const options = fixture(t);
  const { home, timestamp } = options;
  const file = path.join(home, ".codepet/claude-switch/chat/saved-key/projects/p/session.jsonl");
  write(file, [assistant(timestamp, "secret-id")]);
  const cacheFile = path.join(home, "history.sqlite");
  const history = createUsageHistory({ workerOptions: options, cacheFile,
    getProfiles: () => ({ claude: [{ key: "saved-key", label: "Demo label", secret: "raw-auth" }] }) });
  t.after(() => history.dispose());
  const job = history.load();
  assert.equal(job, history.load());
  const data = await job;
  assert.equal(summarize(data).accounts[0].label, "Demo label");
  assert.equal(summarize(data).totals.total, 100);
  assert.doesNotMatch(JSON.stringify(data), /raw-auth|saved-key|secret-id|PRIVATE_MESSAGE/);
  assert.doesNotMatch(fs.readFileSync(cacheFile).toString("utf8"), /saved-key|Demo label|PRIVATE_MESSAGE|secret-id|session\.jsonl/);
  fs.appendFileSync(file, "\n" + JSON.stringify(assistant(timestamp, "second-id")));
  assert.equal(summarize(await history.load()).totals.total, 200);
  fs.unlinkSync(file);
  assert.equal(summarize(await history.load()).totals.total, 0);
  const db = new DatabaseSync(cacheFile, { readOnly: true });
  try { assert.equal(db.prepare("SELECT COUNT(*) AS n FROM counts_v1").get().n, 0); }
  finally { db.close(); }
});
