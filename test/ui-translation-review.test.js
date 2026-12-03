const assert = require("node:assert/strict");
const test = require("node:test");
const i18n = require("../src/ui-i18n");

test("theme, quota, and sign-in labels keep their meaning across supported languages", (t) => {
  t.after(() => i18n.setLocale(["ko"]));
  const cases = [
    ["ko", /테마\s*프리셋/, /한도.*확인/, /로그인/],
    ["en", /theme\s+preset/i, /(?:checking|loading|retrieving).*(?:usage|quota|limits?)/i, /sign[ -]?in|log[ -]?in/i],
    ["ja", /テーマ\s*プリセット/, /(?:上限|利用枠|使用量).*(?:確認|取得)/, /ログイン/],
    ["zh-Hans", /主题\s*预设/, /(?:检查|查询|加载|获取).*(?:限额|配额|额度|限量)/, /登录/],
    ["zh-Hant", /主題\s*預設/, /(?:檢查|查詢|載入|取得).*(?:限額|配額|額度|限量)/, /登入|登錄/],
  ];

  for (const [locale, preset, checking, signIn] of cases) {
    i18n.setLocale([locale]);
    assert.match(i18n.t("테마 프리셋"), preset, `${locale}: theme preset`);
    assert.match(i18n.t("한도 확인 중…"), checking, `${locale}: checking quota`);
    assert.match(i18n.t("AGY 로그인이 필요합니다."), signIn, `${locale}: AGY sign-in`);
  }
});
