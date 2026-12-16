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

test("캐릭터별로 사용 가능한 이모티콘을 정사각형 RGBA PNG로 제공한다", () => {
  const assetRoot = path.join(__dirname, "..", "src", "chat-icon", "emoticons");

  for (const folder of ["gpt", "claude", "gemini", "grok"]) {
    const folderPath = path.join(assetRoot, folder);
    const keys = folder === "grok" ? legacyKeys : EMOTICON_KEYS;
    const expectedFiles = keys.map((key) => manifest[key]).sort();
    const actualFiles = fs.readdirSync(folderPath).filter((file) => file.endsWith(".png")).sort();
    assert.deepEqual(actualFiles, expectedFiles, `${folder} 이모티콘 파일 구성이 다릅니다.`);

    for (const file of actualFiles) {
      const png = fs.readFileSync(path.join(folderPath, file));
      assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      const width = png.readUInt32BE(16);
      assert.ok([200, 256].includes(width), `${folder}/${file}의 이미지 너비가 올바르지 않습니다.`);
      assert.equal(png.readUInt32BE(20), width);
      assert.equal(png[25], 6, `${folder}/${file}은 RGBA PNG가 아닙니다.`);
    }
  }
});

test("추가 캐릭터는 new 폴더에만 25종을 두고 두 설정에서 같은 그림을 사용한다", () => {
  const root = path.join(__dirname, "../src/chat-icon/emoticons");
  for (const folder of additional) {
    assert.equal(fs.existsSync(path.join(root, folder)), false);
    const dir = path.join(root, "new", folder);
    assert.deepEqual(fs.readdirSync(dir).sort(), EMOTICON_KEYS.map(key => key + ".webp").sort());
    for (const key of EMOTICON_KEYS) {
      const file = key + ".webp";
      const url = "./chat-icon/emoticons/new/" + folder + "/" + encodeURIComponent(file);
      for (const pack of ["classic", "new"]) assert.equal(artwork.emoticonUrl(folder, manifest[key], pack), url);
      const bytes = fs.readFileSync(path.join(dir, file));
      assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
      assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
      // A lossless WebP stores width and height minus one in consecutive 14-bit fields.
      assert.equal(bytes.toString("ascii", 12, 16), "VP8L");
      const size = bytes.readUInt32LE(21);
      assert.equal((size & 0x3fff) + 1, 312, file);
      assert.equal(((size >>> 14) & 0x3fff) + 1, 312, file);
    }
  }
});

test("새 팩과 기존 팩의 모든 캐릭터 그림과 이전 대화의 공용 그림을 찾는다", () => {
  for (const character of ["codex", "claude", "agy"]) {
    const folder = artwork.emoticonFolder(character);
    let replacements = 0;
    for (const file of Object.values(manifest)) {
      const url = artwork.emoticonUrl(folder, file);
      const classic = artwork.emoticonUrl(folder, file, "classic");
      for (const source of [url, classic]) {
        assert.ok(fs.existsSync(path.join(__dirname, "../src", decodeURIComponent(source))), source);
      }
      if (url === classic) continue;
      replacements++;
      const bytes = fs.readFileSync(path.join(__dirname, "../src", decodeURIComponent(url)));
      assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
      assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
    }
    assert.equal(replacements, 7);
    assert.equal(artwork.characterFor("local", character), character);
  }
  assert.equal(artwork.characterFor("local", "grok"), "codex");
  assert.equal(artwork.characterFor("agy", "claude"), "agy");
  assert.equal(artwork.emoticonUrl("default", "25-reviewed.png"), "./chat-icon/emoticons/default/25-reviewed.png");
  assert.equal(artwork.emoticonUrl("grok", "검토완료.png"), artwork.emoticonUrl("grok", "검토완료.png", "classic"));
  assert.equal(artwork.emoticonUrl("../gpt", "검토완료.png"), null);
  assert.equal(artwork.emoticonUrl("gpt", "../주인님.png"), null);
});

test("새 팩의 프로필은 새 캐릭터 얼굴을 사용하고 기존 팩은 이전 프로필을 유지한다", () => {
  for (const [character, folder] of [["codex", "gpt"], ["claude", "claude"], ["agy", "gemini"]]) {
    const avatar = artwork.avatarArtwork(character);
    assert.equal(avatar.src, artwork.emoticonUrl(folder, manifest["검토완료"]));
    assert.match(avatar.crop, /^inset\(/);
    assert.deepEqual(artwork.avatarArtwork(character, "classic"), { src: `./chat-assets/${folder}.png`, crop: "" });
  }
  assert.deepEqual(artwork.avatarArtwork("grok"), { src: "./chat-assets/grok.png", crop: "" });
  assert.equal(artwork.avatarArtwork("unknown"), null);
  for (const id of additional) {
    assert.equal(artwork.characterFor("local", "claude", id), id);
    assert.equal(artwork.characterFor("codex", "claude", id), id);
    assert.deepEqual(availableEmoticonKeys(id), EMOTICON_KEYS);
    assert.equal(extractEmoticons("[[CODEPET_EMOTE:주인님]]", 1, id).emoticons[0].folder, id);
    const avatar = artwork.avatarArtwork(id);
    assert.deepEqual(avatar, { src: `./chat-assets/${id}.png`, crop: "" });
    assert.deepEqual(avatar, artwork.avatarArtwork(id, "classic"));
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
    { key: "내가볼게", file: "내가볼게.png", folder: "gpt" },
  ]);
  assert.deepEqual(result.parts, [
    { type: "text", text: "검토를 시작할게요." },
    { type: "emoticon", key: "내가볼게", file: "내가볼게.png", folder: "gpt" },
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
  const keys = availableEmoticonKeys("grok");
  assert.deepEqual(keys, legacyKeys);

  const rules = emoticonPromptRules("grok").join("\n");
  for (const key of keys) assert.ok(rules.includes(`${key}=`));
  for (const key of addedKeys) assert.ok(!rules.includes(`${key}=`));

  const availableKey = keys[0];
  const result = extractEmoticons(
    `[[CODEPET_EMOTE:${addedKeys[0]}]]\n[[CODEPET_EMOTE:${availableKey}]]`,
    MAX_EMOTICONS_PER_MESSAGE,
    "grok"
  );
  assert.equal(result.emoticons.length, 1);
  assert.equal(result.emoticons[0].key, availableKey);
  assert.match(result.emoticons[0].file, /\.png$/);
});
