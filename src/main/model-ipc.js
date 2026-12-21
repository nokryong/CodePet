const { changeLocalModels, localBaseUrl, normalizeApiKey } = require("../chat/local-models");

function registerModelIpc({
  ipcMain, uiText, checkProvider, deleteApiModelKey, listLocalModels, readApiModelKey, saveApiModelKey,
  readSettings, writeSettings, chatFeature,
}) {
  ipcMain.handle("settings:local-model", async (_event, input) => {
    try {
      const stored = readSettings().localModels;
      const previous = Array.isArray(stored) ? stored : [];
      const existing = previous.find(item => item.key === input?.key);
      if (input?.action === "list") {
        const baseUrl = localBaseUrl(input.baseUrl);
        checkProvider(baseUrl, input.preset);
        let apiKey = normalizeApiKey(input.apiKey);
        if (!apiKey && existing?.hasApiKey && existing.baseUrl === baseUrl && existing.preset === input.preset) {
          apiKey = await readApiModelKey(existing.key, undefined, baseUrl);
        }
        return { ok: true, baseUrl, models: await listLocalModels(baseUrl, { apiKey, preset: input.preset }) };
      }
      const apiKey = normalizeApiKey(input?.apiKey);
      const clearApiKey = input?.clearApiKey === true;
      if (existing && input.action === "update") {
        const changedServer = localBaseUrl(input.baseUrl ?? existing.baseUrl) !== existing.baseUrl;
        const changedPreset = existing.preset && input.preset && input.preset !== existing.preset;
        if (changedServer && (input.preset ?? existing.preset) === "exaone" && (!apiKey || clearApiKey)) {
          throw new Error(uiText("API 키를 입력해 주세요."));
        }
        if (existing.hasApiKey && !apiKey && !clearApiKey && (changedServer || changedPreset)) {
          throw new Error(uiText("서버 주소를 바꾸려면 API 키를 다시 입력하거나 저장된 키를 삭제해 주세요."));
        }
      }
      const sanitizedInput = {
        ...input,
        hasApiKey: !clearApiKey && Boolean(apiKey || (input.action === "update" && existing?.hasApiKey)),
      };
      delete sanitizedInput.apiKey;
      const localModels = changeLocalModels(previous, sanitizedInput);
      const previousKeys = new Set(previous.map(entry => entry.key));
      const addedKeys = localModels.filter(entry => !previousKeys.has(entry.key)).map(entry => entry.key);
      if (input?.action === "add" || input?.action === "addMany") {
        if (apiKey) {
          for (const key of addedKeys) await saveApiModelKey(key, apiKey, undefined, localBaseUrl(input.baseUrl));
        }
      } else if (input?.action === "update") {
        if (apiKey && !clearApiKey) await saveApiModelKey(input.key, apiKey, undefined, localBaseUrl(input.baseUrl ?? existing.baseUrl));
      }
      if (!writeSettings({ localModels })) throw new Error(uiText("모델 설정을 저장하지 못했습니다."));
      if (existing && (input.action === "remove" || (input.action === "update" && clearApiKey))) {
        await deleteApiModelKey(input.key);
      }
      chatFeature.refreshAgents();
      return { ok: true, localModels, addedCount: Math.max(0, localModels.length - previous.length) };
    } catch (error) { return { ok: false, error: error.message }; }
  });
}

module.exports = { registerModelIpc };
