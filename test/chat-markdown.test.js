const test = require("node:test");
const assert = require("node:assert/strict");
const { tokenizeBlocks, tokenizeInline, tokenizePlain } = require("../src/chat-markdown");
const { parseMentions } = require("../src/chat/chat-mention");

test("문단과 코드 펜스를 분리하고 언어를 보존한다", () => {
  const blocks = tokenizeBlocks("설명입니다.\n\n```js\nconst a = 1;\nconsole.log(a);\n```\n끝.");
  assert.deepEqual(blocks.map((block) => block.type), ["paragraph", "fence", "paragraph"]);
  assert.equal(blocks[1].lang, "js");
  assert.equal(blocks[1].code, "const a = 1;\nconsole.log(a);");
});

test("닫히지 않은 펜스도 끝까지 코드로 취급한다", () => {
  const blocks = tokenizeBlocks("```python\nprint(1)");
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, "fence");
  assert.equal(blocks[0].code, "print(1)");
});

test("순서/비순서 목록", () => {
  const blocks = tokenizeBlocks("- 하나\n- 둘\n\n1. 첫째\n2. 둘째");
  assert.equal(blocks[0].type, "list");
  assert.equal(blocks[0].ordered, false);
  assert.equal(blocks[0].items.length, 2);
  assert.equal(blocks[1].ordered, true);
});

test("1~3단계 제목을 각각의 블록으로 토큰화한다", () => {
  const blocks = tokenizeBlocks("# 큰 제목\n## 중간 **굵게**\n### 작은 제목\n#### 일반 문단");
  assert.deepEqual(blocks.map((block) => block.type), [
    "heading", "heading", "heading", "paragraph",
  ]);
  assert.deepEqual(blocks.slice(0, 3).map((block) => block.level), [1, 2, 3]);
  assert.deepEqual(blocks[1].tokens.map((token) => token.type), ["text", "bold"]);
  assert.equal(blocks[3].lines[0][0].text, "#### 일반 문단");
});

test("이어진 인용구 줄과 빈 인용구 줄을 하나의 블록으로 묶는다", () => {
  const blocks = tokenizeBlocks("> 첫 줄\n> 둘째 *기울임*\n>\n> 마지막\n\n본문");
  assert.deepEqual(blocks.map((block) => block.type), ["quote", "paragraph"]);
  assert.equal(blocks[0].lines.length, 4);
  assert.deepEqual(blocks[0].lines[1].map((token) => token.type), ["text", "italic"]);
  assert.deepEqual(blocks[0].lines[2], []);
});

test("인라인 코드/굵게/링크/멘션 토큰", () => {
  const tokens = tokenizeInline("`code` **bold** https://example.com/x @claude 끝");
  assert.deepEqual(tokens.map((token) => token.type), [
    "code", "text", "bold", "text", "link", "text", "mention", "text",
  ]);
  assert.equal(tokens[0].text, "code");
  assert.equal(tokens[2].text, "bold");
  assert.equal(tokens[4].href, "https://example.com/x");
  assert.equal(tokens[6].text, "@claude");
});

test("이름 있는 링크/기울임/취소선을 인라인 토큰으로 만든다", () => {
  const tokens = tokenizeInline(
    "[문서](https://example.com/docs) *별표* _밑줄_ ~~삭제~~"
  );
  assert.deepEqual(tokens.map((token) => token.type), [
    "link", "text", "italic", "text", "italic", "text", "strike",
  ]);
  assert.deepEqual(tokens[0], {
    type: "link",
    href: "https://example.com/docs",
    text: "문서",
  });
  assert.equal(tokens[2].text, "별표");
  assert.equal(tokens[4].text, "밑줄");
  assert.equal(tokens[6].text, "삭제");
});

test("인라인 코드 안의 마크다운 표시는 추가 해석하지 않는다", () => {
  assert.deepEqual(tokenizeInline("`*기울임 아님* ~~취소 아님~~`"), [{
    type: "code",
    text: "*기울임 아님* ~~취소 아님~~",
  }]);
});

test("지원하지 않는 스킴은 링크로 인식하지 않는다", () => {
  const source = "[위험](javascript:alert(1)) [네트워크](file://server/share/file.png)";
  const tokens = tokenizeInline(source);
  assert.ok(tokens.every((token) => token.type === "text"));
  assert.equal(tokens.map((token) => token.text).join(""), source);
});

test("웹 주소는 보낸 메시지와 답변에서 같은 링크를 만든다", () => {
  const cases = [
    ["www.google.com", "https://www.google.com/", "www.google.com"],
    [String.raw`www\.google.com`, "https://www.google.com/", "www.google.com"],
    ["[문서](www.example.com/docs_(v2)?q=one%20two#part)", "https://www.example.com/docs_(v2)?q=one%20two#part", "문서"],
    ["<https://example.com/page>", "https://example.com/page", "https://example.com/page"],
    ["[서버](<localhost:3000/demo>)", "http://localhost:3000/demo", "서버"],
    ["127.0.0.1:5173/a", "http://127.0.0.1:5173/a", "127.0.0.1:5173/a"],
    ["<[::1]:8080/docs>", "http://[::1]:8080/docs", "[::1]:8080/docs"],
    ["https://[::1]:8080/?list=[one]#part", "https://[::1]:8080/?list=[one]#part", "https://[::1]:8080/?list=[one]#part"],
    ["http://example.com/docs?lang=ko#intro", "http://example.com/docs?lang=ko#intro", "http://example.com/docs?lang=ko#intro"],
  ];
  for (const tokenize of [tokenizeInline, tokenizePlain]) {
    for (const [source, href, text] of cases) {
      assert.deepEqual(tokenize(source), [{ type: "link", href, text }], source);
    }
  }
});

test("문장 구두점은 웹 링크 바깥에 남기고 주소 속 괄호와 쿼리 및 앵커는 보존한다", () => {
  const url = "https://example.com/wiki/page_(test)?q=encoded%20value#part";
  assert.deepEqual(tokenizeInline(`(${url}).`), [
    { type: "text", text: "(" }, { type: "link", href: url, text: url }, { type: "text", text: ")." },
  ]);
  assert.deepEqual(tokenizePlain("www.google.com。 다음"), [
    { type: "link", href: "https://www.google.com/", text: "www.google.com" },
    { type: "text", text: "。 다음" },
  ]);
});

test("파일명과 단독 도메인, 코드, 지원하지 않는 주소는 웹 링크가 되지 않는다", () => {
  for (const source of ["README.md photo.png google.com", "./assets/www.example.com", "name@www.example.com",
    "`https://example.com/inline`", "javascript:https://example.com", "https://user@example.com/",
    "www.readme", "localhost:99999", "www.example.com:invalid"]) {
    assert.equal(tokenizeInline(source).some(({ type }) => type === "link"), false, source);
  }
  const fenced = "```\nwww.example.com\nhttps://example.com\n```";
  assert.equal(tokenizePlain(fenced).some(({ type }) => type === "link"), false);
  assert.deepEqual(tokenizeBlocks(fenced).map(({ type }) => type), ["fence"]);
});

test("링크 주소에 포함된 @이름은 에이전트 호출로 취급하지 않는다", () => {
  const agents = [
    { id: "codex", aliases: ["codex"] }, { id: "agy", aliases: ["agy"] },
  ];
  for (const url of [
    "www.example.com/search?q=@agy https://example.com/?q=@agy",
    "**https://example.com/?q=@agy**",
    "_www.example.com/search?q=@agy_",
    "~~https://example.com/?q=@agy~~",
    "**_[문서](https://example.com/?q=@agy)_**",
  ]) {
    assert.deepEqual(parseMentions(`${url} @codex`, agents), ["codex"], url);
  }
  assert.deepEqual(parseMentions("**https://example.com/?q=@agy @codex**", agents), ["codex"]);
  assert.deepEqual(parseMentions("**@agy**", agents), ["agy"]);
});

test("로컬 링크 제목과 한글, 공백, 괄호, 혼용한 Windows 구분자를 보존한다", () => {
  const sources = [
    "[그림](file:///c:/작업%20폴더/image(20261126-123633).png#L10-L20)",
    String.raw`[그림](<C:\작업 폴더/image(20261126-123633).png>)`,
    String.raw`[그림](C:/작업 폴더\image(20261126-123633).png)`,
  ];
  for (const source of sources) {
    assert.deepEqual(tokenizeInline(source), [{
      type: "local-link", text: "그림", path: String.raw`C:\작업 폴더\image(20261126-123633).png`,
    }]);
  }
  assert.deepEqual(tokenizeInline("[문서](/tmp/테스트 (2).txt)"), [{
    type: "local-link", text: "문서", path: "/tmp/테스트 (2).txt",
  }]);
});

test("꺾쇠와 일반 file URL은 클릭 가능하며 인코딩 경로를 한 번만 디코딩한다", () => {
  const tokens = tokenizeInline("(file:///C:/%ED%95%9C%EA%B8%80/file(1)%2520.png#L3), <C:/report folder/index.html>");
  assert.deepEqual(tokens.filter((token) => token.type === "local-link").map((token) => token.path), [
    String.raw`C:\한글\file(1)%20.png`, String.raw`C:\report folder\index.html`,
  ]);
  assert.equal(tokens.filter((token) => token.type === "text").map((token) => token.text).join(""), "(), ");
});

test("일반 절대 경로와 꺾쇠로 감싼 POSIX 경로도 링크가 된다", () => {
  const sources = [
    [String.raw`보고서: (C:\작업\보고서(1).txt#L7-L9), 다음`, String.raw`C:\작업\보고서(1).txt`],
    ["보고서: /tmp/한글(1).txt. 다음", "/tmp/한글(1).txt"],
    ["/tmp/project", "/tmp/project"],
    ["폴더는 /tmp/project/ 입니다.", "/tmp/project"],
    ["파일: </tmp/한글 문서(2).txt> 입니다.", "/tmp/한글 문서(2).txt"],
    ["/tmp/100%20real.txt", "/tmp/100%20real.txt"],
  ];
  for (const [source, path] of sources) {
    for (const tokenize of [tokenizeInline, tokenizePlain]) {
      assert.deepEqual(tokenize(source).filter((token) => token.type === "local-link").map((token) => token.path), [path], source);
    }
  }
  const source = "보고서: (/tmp/a(2).txt), 다음.";
  assert.equal(tokenizeInline(source).map((token) => token.text).join(""), source);
});

test("상대 경로, 명령, 마크업, 코드에는 일반 경로 링크를 만들지 않는다", () => {
  const sources = [
    "src/report.txt ./src/report.txt ../a/b.txt",
    "/help", "먼저 /help 를 입력하세요.",
    "</div>", "열기: /tmp/my document.txt",
    "https://example.com/tmp/report.txt", "[웹](https://example.com/tmp/report.txt)",
    "`/tmp/report.txt`",
  ];
  for (const source of sources) {
    assert.equal(tokenizeInline(source).some((token) => token.type === "local-link"), false, source);
  }
  assert.equal(tokenizePlain("~~~\n/tmp/report.txt\n~~~").some((token) => token.type === "local-link"), false);
  assert.deepEqual(parseMentions("동작 /tmp/@agy.txt @codex", [
    { id: "codex", aliases: ["codex"] }, { id: "agy", aliases: ["agy"] },
  ]), ["codex"]);
  assert.deepEqual(parseMentions("동작\n/tmp/@agy\n@codex", [
    { id: "codex", aliases: ["codex"] }, { id: "agy", aliases: ["agy"] },
  ]), ["codex"]);
});

test("인라인 코드와 펜스의 로컬 경로는 링크나 호출로 처리하지 않는다", () => {
  const link = "[그림](<C:/@agy test/사진.png>)";
  const source = ["`" + link + "`", "```text", link, "```", link + " @codex"].join("\r\n");
  const blocks = tokenizeBlocks(source);
  assert.equal(blocks[0].lines[0][0].type, "code");
  assert.equal(blocks[1].code, link);
  assert.equal(blocks[2].lines[0][0].type, "local-link");
  assert.equal(tokenizePlain(source).filter((token) => token.type === "local-link").length, 1);
  assert.deepEqual(parseMentions(source, [
    { id: "codex", aliases: ["codex"] }, { id: "agy", aliases: ["agy"] },
  ]), ["codex"]);
});

test("안쪽에 백틱이 있는 인라인 코드와 긴 펜스에도 링크를 만들지 않는다", () => {
  const link = "[그림](<C:/@agy/사진.png>)";
  const inline = "``예시 ` " + link + "``";
  assert.equal(tokenizeInline(inline)[0].type, "code");
  const source = [inline, "", "````text", "```", link, "````", "~~~", link, "~~~", "@codex"].join("\n");
  const blocks = tokenizeBlocks(source);
  assert.equal(blocks[1].code, "```\n" + link);
  assert.equal(blocks[2].code, link);
  assert.equal(tokenizePlain(source).some((token) => token.type === "local-link"), false);
  assert.deepEqual(parseMentions(source, [{ id: "codex", aliases: ["codex"] }, { id: "agy", aliases: ["agy"] }]), ["codex"]);
});

test("HTML 마크업은 일반 텍스트 토큰으로만 나온다 (XSS 안전)", () => {
  const payload = '<img src=x onerror=alert(1)> <script>alert(2)</script>';
  const blocks = tokenizeBlocks(payload);
  assert.equal(blocks.length, 1);
  for (const lineTokens of blocks[0].lines) {
    for (const token of lineTokens) {
      assert.equal(token.type, "text");
    }
  }
  // 토큰을 모두 이어 붙이면 원문 그대로다(변조/해석 없음).
  const joined = blocks[0].lines[0].map((token) => token.text).join("");
  assert.equal(joined, payload);
});

test("빈 입력은 빈 블록 배열", () => {
  assert.deepEqual(tokenizeBlocks(""), []);
  assert.deepEqual(tokenizeInline(""), []);
});

test("GFM tables parse alignment, escaped pipes and pipes inside inline code", () => {
  const backslash = String.fromCharCode(92);
  const blocks = tokenizeBlocks(["앞", "| 이름 | 값 |", "|:--|--:|", "| a | `x|y` |", `| b ${backslash}| c | 2 |`, "뒤"].join("\n"));
  assert.deepEqual(blocks.map((block) => block.type), ["paragraph", "table", "paragraph"]);
  const table = blocks[1];
  assert.deepEqual(table.align, ["left", "right"]);
  assert.deepEqual(table.rows[0][1], [{ type: "code", text: "x|y" }]);
  assert.deepEqual(table.rows[1][0], [{ type: "text", text: "b | c" }]);
});

test("a pipe line without a divider row stays a paragraph", () => {
  assert.deepEqual(tokenizeBlocks("a | b\nc | d").map((block) => block.type), ["paragraph"]);
});

test("nested formatting keeps link masking and plain rendering contracts", () => {
  const source = "**_[Doc](https://example.com/?q=@agy)_**";
  assert.equal(tokenizeInline(source)[0].children[0].children[0].href, "https://example.com/?q=@agy");
  assert.deepEqual(tokenizePlain(source), [{ type: "text", text: "_[Doc](https://example.com/?q=@agy)_" }]);
  assert.deepEqual(parseMentions(source + " @codex", [
    { id: "agy", aliases: ["agy"] }, { id: "codex", aliases: ["codex"] }
  ]), ["codex"]);
});

test("nested markup is bounded under repeated formatting and malformed link patterns", () => {
  const source = ("~~**_[doc](https://example.com/path)_**~~\n" + "**[bad](https://example.com/**\n").repeat(1000);
  const tokens = tokenizeInline(source);
  let links = 0;
  function inspect(items, depth = 0) {
    assert.ok(depth <= 8);
    for (const token of items) {
      if (token.type === "link") {
        assert.equal(token.href, "https://example.com/path");
        links++;
      }
      if (token.children) inspect(token.children, depth + 1);
    }
  }
  inspect(tokens);
  assert.equal(links, 1000);
});

test("a large unmatched bracket run inside bold remains bounded literal content", () => {
  const text = "[".repeat(60 * 1024);
  assert.deepEqual(tokenizeInline("**" + text + "**"), [{ type: "bold", text }]);
});

test("angle links preserve case, punctuation and formatting delimiters in their exact targets", () => {
  const web = tokenizeInline("**<HTTPS://example.com/*>**")[0];
  assert.equal(web.type, "bold");
  assert.equal(web.children[0].href, "https://example.com/*");
  const local = tokenizeInline("~~<C:/tmp/memo~v1.txt>~~")[0];
  assert.equal(local.type, "strike");
  assert.equal(local.children[0].path, "C:/tmp/memo~v1.txt".replaceAll("/", String.fromCharCode(92)));
});

test("thousands of unmatched named destinations stay literal without repeated suffix scans", () => {
  const source = "[x](".repeat(15000) + ")";
  assert.deepEqual(tokenizeInline("**" + source + "**"), [{ type: "bold", text: source }]);
});

test("bare link interiors preserve exact destinations alongside emphasis and plain text", () => {
  const cases = [
    ["**https://example.com/*path**", "https://example.com/*path", "bold"],
    ["**URL https://example.com/*path**", "https://example.com/*path", "bold"],
    ["_https://example.com/path_foo_", "https://example.com/path_foo", "italic"],
    ["~~https://example.com/path~foo~~", "https://example.com/path~foo", "strike"],
  ];
  for (const [source, href, type] of cases) {
    const tokens = tokenizeInline(source);
    assert.equal(tokens[0].type, type, source);
    assert.equal(tokens[0].children.find(t => t.type === "link").href, href, source);
  }
  const bare = "https://example.com/*path";
  for (const source of [bare, "**" + bare]) {
    assert.deepEqual(tokenizeInline(source).filter(t => t.type === "link").map(t => t.href), [bare], source);
  }
  assert.deepEqual(tokenizePlain("[**Label**](https://example.com)"), [{
    type: "link", href: "https://example.com/", text: "**Label**",
  }]);
});

test("repeated bold bare links and truncated named links never activate partial destinations", () => {
  const source = ("**https://example.com/*path**\n**[bad](https://example.com/**\n").repeat(1000);
  let links = 0;
  function inspect(tokens) {
    for (const token of tokens) {
      if (token.type === "link") { assert.equal(token.href, "https://example.com/*path"); links++; }
      if (token.children) inspect(token.children);
    }
  }
  inspect(tokenizeInline(source));
  assert.equal(links, 1000);
});
