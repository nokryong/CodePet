const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const manifest = require("../src/chat-icon/emoticons/manifest.json");
const artwork = require("../src/chat-artwork");
const chatCss = require("./helpers/chat-css").readChatCss();
const {
  EMOTICON_KEYS,
  EMOTICON_MEANINGS,
  MAX_EMOTICONS_PER_MESSAGE,
  availableEmoticonKeys,
  emoticonPromptRules,
  extractEmoticons,
} = require("../src/chat/chat-emoticons");

const addedKeys = [
  "ㄹㅇ이가", "잘자", "개꿀쌉야르", "엉엉슨", "어흐",
  "요이", "싸늘", "메롱", "그건말이죠", "별눈로우앵글",
];
const legacyKeys = EMOTICON_KEYS.filter((key) => !addedKeys.includes(key));
const additional = ["deepseek", "exaone", "nokryong", "pepper", "songyi"];

test("기존 15개와 디시콘 10개의 이모티콘 키를 제공한다", () => {
  assert.equal(legacyKeys.length, 15);
  assert.deepEqual(EMOTICON_KEYS.slice(legacyKeys.length), addedKeys);
  assert.ok(EMOTICON_KEYS.includes("검토완료"));
  assert.ok(EMOTICON_KEYS.includes("몰루"));
  assert.ok(EMOTICON_KEYS.includes("우헤헤"));
  assert.ok(EMOTICON_KEYS.includes("주인님"));
  assert.ok(EMOTICON_KEYS.includes("멍청"));
});

test("모든 이모티콘 키에 구체적인 사용 의미가 정의되어 있다", () => {
  assert.deepEqual(Object.keys(EMOTICON_MEANINGS), EMOTICON_KEYS);
  assert.match(EMOTICON_MEANINGS["몰루"], /부족|유보/);
  assert.match(EMOTICON_MEANINGS["주인님"], /사용자/);
  assert.match(EMOTICON_MEANINGS["멍청"], /사용자를 모욕.*사용 금지/);
});

test("모든 캐릭터는 new 폴더의 WebP 25종만 사용하고 이전 PNG 참조도 같은 파일을 연다", () => {
  const root = path.join(__dirname, "../src/chat-icon/emoticons");
  const folders = ["gpt", "gemini", "claude", ...additional].sort();
  assert.deepEqual(fs.readdirSync(root).sort(), ["manifest.json", "new"]);
  assert.deepEqual(fs.readdirSync(path.join(root, "new")).sort(), folders);
  for (const folder of folders) {
    const dir = path.join(root, "new", folder);
    assert.deepEqual(fs.readdirSync(dir).sort(), Object.values(manifest).sort());
    for (const key of EMOTICON_KEYS) {
      const file = key + ".webp";
      assert.equal(manifest[key], file);
      const url = "./chat-icon/emoticons/new/" + folder + "/" + encodeURIComponent(file);
      assert.equal(artwork.emoticonUrl(folder, file), url);
      assert.equal(artwork.emoticonUrl(folder, key + ".png", "classic"), url);
      const bytes = fs.readFileSync(path.join(dir, file));
      assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
      assert.equal(bytes.toString("ascii", 8, 16), "WEBPVP8L");
      const size = bytes.readUInt32LE(21);
      const width = (size & 0x3fff) + 1;
      assert.equal(((size >>> 14) & 0x3fff) + 1, width, file);
      assert.ok(additional.includes(folder) ? width === 312 : [200, 312].includes(width), file);
    }
  }
  assert.equal(artwork.characterFor("local", "grok"), "codex");
  assert.equal(artwork.characterFor("agy", "claude"), "agy");
  assert.equal(artwork.emoticonUrl("default", "25-reviewed.png"), null);
  assert.equal(artwork.emoticonUrl("grok", "검토완료.png"), null);
  assert.equal(artwork.emoticonUrl("../gpt", "검토완료.png"), null);
  assert.equal(artwork.emoticonUrl("gpt", "../주인님.png"), null);
});

test("프로필은 chat-assets의 전용 PNG만 사용한다", () => {
  const root = path.join(__dirname, "../src/chat-assets");
  assert.deepEqual(fs.readdirSync(root).sort(), artwork.avatarFolders.map(id => id + ".png").sort());
  assert.equal(artwork.avatarArtwork("grok"), null);
  assert.equal(artwork.avatarArtwork("unknown"), null);
  for (const id of Object.keys(artwork.characterNames)) {
    const folder = artwork.emoticonFolder(id);
    assert.equal(artwork.characterFor("local", id), id);
    assert.equal(artwork.characterFor("codex", "claude", id), id);
    assert.deepEqual(availableEmoticonKeys(id), EMOTICON_KEYS);
    assert.equal(extractEmoticons("[[CODEPET_EMOTE:주인님]]", 1, id).emoticons[0].folder, folder);
    const avatar = artwork.avatarArtwork(id);
    assert.deepEqual(avatar, { src: "./chat-assets/" + folder + ".png" });
    const png = fs.readFileSync(path.join(__dirname, "../src", avatar.src));
    assert.equal(png.readUInt32BE(16), 312);
    assert.equal(png.readUInt32BE(20), 312);
    assert.equal(png[25], 6);
  }
});

test("투명 이모티콘은 흰 사각 배경 없이 contain으로 표시한다", () => {
  const rule = chatCss.match(/\.message-emoticon\s*\{[^}]+\}/s)?.[0] || "";
  assert.match(rule, /object-fit:\s*contain/);
  assert.match(rule, /background:\s*transparent/);
  assert.doesNotMatch(rule, /background:\s*#fff/);
});

test("본문 사이 이모티콘 위치를 글 조각과 분리해 보존한다", () => {
  const result = extractEmoticons(
    "검토를 시작할게요.\n[[CODEPET_EMOTE:내가볼게]]\n확인 결과 문제없어요."
  );
  assert.equal(result.text, "검토를 시작할게요.\n확인 결과 문제없어요.");
  assert.deepEqual(result.emoticons, [
    { key: "내가볼게", file: "내가볼게.webp", folder: "gpt" },
  ]);
  assert.deepEqual(result.parts, [
    { type: "text", text: "검토를 시작할게요." },
    { type: "emoticon", key: "내가볼게", file: "내가볼게.webp", folder: "gpt" },
    { type: "text", text: "확인 결과 문제없어요." },
  ]);
});

test("한 답변에는 이모티콘을 최대 한 개만 허용한다", () => {
  const result = extractEmoticons(
    "본문\n[[CODEPET_EMOTE:우헤헤]]\n[[CODEPET_EMOTE:우헤헤]]\n[[CODEPET_EMOTE:하트]]\n[[CODEPET_EMOTE:좋은데]]"
  );
  assert.equal(result.emoticons.length, MAX_EMOTICONS_PER_MESSAGE);
  assert.deepEqual(result.emoticons.map((item) => item.key), ["우헤헤"]);
});

test("허용되지 않은 키와 코드 속 표기는 이미지로 처리하지 않는다", () => {
  const result = extractEmoticons(
    "`[[CODEPET_EMOTE:좋은데]]`\n```text\n[[CODEPET_EMOTE:검토완료]]\n```\n[[CODEPET_EMOTE:없는키]]"
  );
  assert.match(result.text, /`\[\[CODEPET_EMOTE:좋은데\]\]`/);
  assert.match(result.text, /```text\n\[\[CODEPET_EMOTE:검토완료\]\]\n```/);
  assert.deepEqual(result.emoticons, []);
});

test("각 서비스는 자기 캐릭터에 있는 이모티콘만 안내하고 저장한다", () => {
  for (const [agent, folder] of Object.entries({ codex: "gpt", agy: "gemini", claude: "claude" })) {
    assert.deepEqual(availableEmoticonKeys(agent), EMOTICON_KEYS);
    const rules = emoticonPromptRules(agent).join("\n");
    assert.ok(!rules.includes("작업중="));
    for (const key of EMOTICON_KEYS) {
      const item = extractEmoticons(`[[CODEPET_EMOTE:${key}]]`, 1, agent).emoticons[0];
      assert.equal(item.folder, folder);
      assert.equal(item.file, manifest[key]);
      assert.ok(rules.includes(`${key}=`));
    }
  }
  assert.deepEqual(availableEmoticonKeys("unknown"), []);
  assert.deepEqual(availableEmoticonKeys("grok"), []);
  assert.deepEqual(emoticonPromptRules("grok"), []);
  assert.deepEqual(extractEmoticons("[[CODEPET_EMOTE:검토완료]]", 1, "grok").emoticons, []);
});
