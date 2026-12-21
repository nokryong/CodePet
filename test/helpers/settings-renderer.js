const fs = require("node:fs");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "..", "src");

function settingsCssFiles() {
  const html = fs.readFileSync(path.join(SRC, "settings.html"), "utf8");
  return [...html.matchAll(/href="[.][/](settings(?:-[a-z-]+)?[.]css)"/g)].map((match) => match[1]);
}

function readSettingsCss() {
  return settingsCssFiles().map((file) => fs.readFileSync(path.join(SRC, file), "utf8")).join("\n");
}

function settingsJsFiles() {
  const html = fs.readFileSync(path.join(SRC, "settings.html"), "utf8");
  return [...html.matchAll(/src="[.][/](settings(?:-[a-z-]+)?[.]js)"/g)].map((match) => match[1]);
}

function readSettingsJs() {
  return settingsJsFiles().map((file) => fs.readFileSync(path.join(SRC, file), "utf8")).join("\n");
}

module.exports = { settingsCssFiles, readSettingsCss, settingsJsFiles, readSettingsJs };
