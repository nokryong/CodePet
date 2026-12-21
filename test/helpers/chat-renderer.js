const fs = require("node:fs");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "..", "src");

// chat.js를 기능별로 나눈 채팅 창 스크립트를 chat.html이 불러오는 순서대로 돌려줍니다.
// chat-state.js부터 진입점 chat.js까지가 한 묶음입니다.
function chatRendererFiles() {
  const html = fs.readFileSync(path.join(SRC, "chat.html"), "utf8");
  const scripts = [...html.matchAll(/<script src="[.][/]([^"]+[.]js)"><\/script>/g)].map((match) => match[1]);
  const first = scripts.indexOf("chat-state.js");
  const last = scripts.indexOf("chat.js");
  if (first < 0 || last < first) throw new Error("chat.html must load chat-state.js ... chat.js in order");
  return scripts.slice(first, last + 1);
}

// 나눈 파일을 이어 붙인 소스입니다. 함수 단위 추출 테스트가 파일 경계와 무관하게 동작합니다.
function readChatRenderer() {
  return chatRendererFiles().map((file) => fs.readFileSync(path.join(SRC, file), "utf8")).join("\n");
}

module.exports = { chatRendererFiles, readChatRenderer };
