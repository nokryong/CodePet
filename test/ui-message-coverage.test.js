const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const messages = require("../src/ui-messages");

const SRC = path.join(__dirname, "..", "src");
const HANGUL = /[가-힣]/;

function sourceFiles(dir, extension) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(file, extension);
    return entry.name.endsWith(extension) && entry.name !== "ui-messages.js" ? [file] : [];
  });
}

// uiText`…${값}…` 호출을 메시지 키("…{0}…")로 바꿉니다.
function templateKey(source, start) {
  let key = "";
  let index = start;
  let count = 0;
  while (source[index] !== "`") {
    if (source[index] === "\\") {
      key += source[index + 1] === "n" ? "\n" : source[index + 1];
      index += 2;
    } else if (source.startsWith("${", index)) {
      index = skipExpression(source, index + 2);
      key += `{${count++}}`;
    } else {
      key += source[index++];
    }
  }
  return key;
}

function skipExpression(source, start) {
  let index = start;
  for (let depth = 1; depth > 0; index++) {
    if (source[index] === "{") depth++;
    else if (source[index] === "}") depth--;
    else if (source[index] === "`") {
      index++;
      while (source[index] !== "`") {
        if (source[index] === "\\") index += 2;
        else if (source.startsWith("${", index)) index = skipExpression(source, index + 2);
        else index++;
      }
    }
  }
  return index;
}

test("코드와 화면의 한국어 UI 문구는 모두 번역표에 있다", () => {
  const missing = [];
  for (const file of sourceFiles(SRC, ".js")) {
    const source = fs.readFileSync(file, "utf8").replace(/\r/g, "");
    for (const match of source.matchAll(/uiText\(\s*("(?:[^"\\]|\\.)*")/g)) {
      const key = JSON.parse(match[1]);
      if (HANGUL.test(key) && !Object.hasOwn(messages, key)) missing.push(`${path.basename(file)}: ${key}`);
    }
    for (const match of source.matchAll(/uiText`/g)) {
      const key = templateKey(source, match.index + match[0].length);
      if (HANGUL.test(key) && !Object.hasOwn(messages, key)) missing.push(`${path.basename(file)}: ${key}`);
    }
  }
  for (const file of sourceFiles(SRC, ".html")) {
    const source = fs.readFileSync(file, "utf8")
      .replace(/<script[\s\S]*?<\/script>/g, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replaceAll("&amp;", "&");
    const texts = [...source.matchAll(/>([^<>]*[가-힣][^<>]*)</g)].map((match) => match[1].trim());
    const attributes = [...source.matchAll(/\s(?:title|aria-label|aria-description|placeholder|alt|data-label)="([^"]*[가-힣][^"]*)"/g)]
      .map((match) => match[1]);
    for (const key of [...texts, ...attributes]) {
      // 언어 선택지의 "한국어"는 모든 언어에서 원어로 표시합니다.
      if (key !== "한국어" && !Object.hasOwn(messages, key)) missing.push(`${path.basename(file)}: ${key}`);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

test("번역에는 다른 언어의 문자가 섞이지 않는다", () => {
  for (const [source, [en, ja, hans, hant]] of Object.entries(messages)) {
    for (const translation of [en, ja, hans, hant]) assert.doesNotMatch(translation, HANGUL, source);
    assert.doesNotMatch(en, /[぀-ヿ㐀-鿿]/u, source);
    assert.doesNotMatch(hans + hant, /[぀-ヿ]/u, source);
  }
});

test("번역은 원문의 앞뒤 공백과 줄바꿈 위치를 유지한다", () => {
  const edges = (text) => [text.match(/^\s*/)[0], text.match(/\s*$/)[0]];
  for (const [source, translations] of Object.entries(messages)) {
    for (const translation of translations) assert.deepEqual(edges(translation), edges(source), source);
  }
});
