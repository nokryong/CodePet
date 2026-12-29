// Packaged on Android and served by the desktop remote window. Keep server files private.
const WEB_ASSET_FILES = [
  "index.html", "styles.css", "styles-rooms.css", "styles-chat.css", "styles-composer-sheets.css",
  "styles-features.css", "styles-workspace.css", "protocol-client.js", "markdown-lite.js", "state.js",
  "app-update.js", "host-tools.js", "app-ui.js", "app-rooms.js", "app-room-settings.js",
  "app-chat-render.js", "app-sheets.js", "app-workspace.js", "app-connection.js", "app.js",
];
const SHARED_ASSET_FILES = ["ui-messages.js", "ui-i18n.js", "tool-approval-select.js"];

module.exports = { WEB_ASSET_FILES, SHARED_ASSET_FILES };
