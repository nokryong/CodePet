const assert = require("node:assert/strict");
const test = require("node:test");
const i18n = require("../src/ui-i18n");
const messages = require("../src/ui-messages");

test("picks the first supported system language and defaults to English", () => {
  assert.equal(i18n.selectLocale(["fr-CA", "ja-JP", "en-US"]), "ja");
  assert.equal(i18n.selectLocale(["invalid tag", "ko_KR"]), "ko");
  assert.equal(i18n.selectLocale(["de-DE", "fr-FR"]), "en");
  assert.equal(i18n.selectLocale([]), "en");
});

test("resolves Chinese scripts from explicit tags or system regions", () => {
  for (const tag of ["zh-TW", "zh-HK", "zh-MO", "zh-Hant-CN"]) {
    assert.equal(i18n.selectLocale([tag]), "zh-Hant");
  }
  for (const tag of ["zh-CN", "zh-SG", "zh-Hans-TW", "zh"]) {
    assert.equal(i18n.selectLocale([tag]), "zh-Hans");
  }
});

test("passes the selected locale to renderers and preserves inserted text", (t) => {
  t.after(() => i18n.setLocale(["ko"]));
  const name = "사용자 $& {0}";
  i18n.setLocale(["en-GB"]);
  assert.deepEqual(i18n.rendererArguments(), ["--codepet-ui-locale=en"]);
  assert.equal(i18n.t`${name}에게 답장`, `Reply to ${name}`);
  assert.equal(i18n.t(name), name);
  i18n.setLocale(["ja-JP"]);
  assert.equal(i18n.t`${name}에게 답장`, `${name} に返信`);
  i18n.setLocale(["ko-KR"]);
  assert.equal(i18n.t`${name}에게 답장`, `${name}에게 답장`);
});

test("each translated message preserves all interpolation placeholders", () => {
  const placeholders = (text) => (text.match(/\{\d+\}/g) || []).sort();
  for (const [source, translations] of Object.entries(messages)) {
    assert.equal(translations.length, 4, source);
    for (const translation of translations) {
      assert.ok(translation.trim(), source);
      assert.deepEqual(placeholders(translation), placeholders(source), source);
    }
  }
});
