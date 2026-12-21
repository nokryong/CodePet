const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chatCssFiles } = require("./helpers/chat-css");
const { settingsCssFiles } = require("./helpers/settings-renderer");
const { THEME_PRESETS } = require("../src/appearance-settings");

const source = (file) => fs.readFileSync(path.join(__dirname, "..", "src", file), "utf8");

function luminance(hex) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("보조 텍스트 색은 모든 테마의 기본 배경에서 4.5:1 이상이다", () => {
  for (const preset of THEME_PRESETS) {
    for (const mode of ["light", "dark"]) {
      const tokens = preset[mode];
      for (const ink of ["muted", "faint"]) {
        for (const surface of ["page", "sidebar", "surface", "surfaceMuted"]) {
          const ratio = contrast(tokens[ink], tokens[surface]);
          assert.ok(ratio >= 4.5, `${preset.id}/${mode} ${ink} on ${surface}: ${ratio.toFixed(2)}`);
        }
      }
    }
  }
});

test("CSS 기본 토큰은 CodePet 기본 프리셋과 일치한다", () => {
  const preset = THEME_PRESETS.find((item) => item.id === "codepet");
  for (const [file, modes] of [["app-theme.css", ["light", "dark"]]]) {
    const css = source(file);
    for (const mode of modes) {
      assert.ok(css.includes(`--muted: ${preset[mode].muted};`), `${file} ${mode} muted`);
      assert.ok(css.includes(`--faint: ${preset[mode].faint};`), `${file} ${mode} faint`);
    }
  }
});

test("앱 창 스타일의 고정 글자 크기는 공용 토큰을 쓴다", () => {
  for (const file of [...chatCssFiles(), ...settingsCssFiles(), "live.css", "usage.css"]) {
    assert.doesNotMatch(source(file), /font-size:\s*[\d.]+px/, file);
  }
});
