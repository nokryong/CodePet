const fs = require("node:fs");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "..", "src");

// chat.html이 불러오는 순서 그대로의 채팅 창 전용 스타일시트 목록입니다.
function chatCssFiles() {
  const html = fs.readFileSync(path.join(SRC, "chat.html"), "utf8");
  return [...html.matchAll(/href="[.][/](chat[a-z-]*[.]css)"/g)].map((match) => match[1]);
}

function readChatCss() {
  return chatCssFiles().map((file) => fs.readFileSync(path.join(SRC, file), "utf8")).join("");
}

module.exports = { chatCssFiles, readChatCss };
