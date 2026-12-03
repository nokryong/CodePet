(function attachUiI18n(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./ui-messages"));
  } else {
    const api = factory(root.codepetUiMessages);
    api.setLocale([root.codepetSystemLocale || root.settingsApi?.locale || "ko"]);
    root.codepetI18n = api;
    root.uiText = api.t;
    document.documentElement.lang = api.locale;
    document.title = api.t(document.title);
    api.translateMarkup(document.body);
    const cssMessages = {
      "--ui-sessions-empty": "아직 대화가 없어요.\n새 스레드로 시작해 보세요.",
      "--ui-chat-welcome": "무엇이든 물어보세요",
      "--ui-chat-composer-hint": "@로 에이전트를 지정하고 Enter로 보내요. 파일은 끌어다 놓으면 첨부돼요.",
      "--ui-live-history-empty": "지난 대화가 여기에 쌓여요.",
      "--ui-loading-accounts": "계정 정보를 불러오는 중이에요.",
      "--ui-loading-usage": "사용량을 불러오는 중이에요.",
    };
    for (const [property, message] of Object.entries(cssMessages)) {
      document.documentElement.style.setProperty(property, JSON.stringify(api.t(message)).replaceAll("\\n", "\\a "));
    }
  }
})(globalThis, (messages) => {
  const UI_LANGUAGES = Object.freeze(["system", "ko", "en", "ja", "zh-Hans", "zh-Hant"]);
  const translationIndex = { en: 0, ja: 1, "zh-Hans": 2, "zh-Hant": 3 };
  const attributes = ["title", "aria-label", "aria-description", "placeholder", "alt", "data-label"];
  let locale = "ko";

  function normalizeUiLanguage(value) {
    return UI_LANGUAGES.includes(value) ? value : "system";
  }

  function resolvePreferredLocales(uiLanguage, systemLanguages) {
    const normalized = normalizeUiLanguage(uiLanguage);
    return normalized === "system" ? (Array.isArray(systemLanguages) ? systemLanguages : []) : [normalized];
  }

  function selectLocale(preferred) {
    for (const tag of preferred || []) {
      try {
        const { language, script, region } = new Intl.Locale(tag.replaceAll("_", "-"));
        if (language === "zh") {
          if (script === "Hant" || (!script && ["TW", "HK", "MO"].includes(region))) return "zh-Hant";
          return "zh-Hans";
        }
        if (["ko", "en", "ja"].includes(language)) return language;
      } catch {
        // Skip malformed locale tags and try the next system preference.
      }
    }
    return "en";
  }

  function setLocale(preferred) {
    locale = selectLocale(preferred);
  }

  function rendererArguments() {
    return [`--codepet-ui-locale=${locale}`];
  }

  function translate(message) {
    return locale !== "ko" && Object.hasOwn(messages, message)
      ? messages[message][translationIndex[locale]] || message
      : message;
  }

  function t(source, ...values) {
    if (typeof source === "string") return translate(source);
    const key = source.reduce((result, part, index) => index === 0 ? part : result + `{${index - 1}}` + part, "");
    return translate(key).replace(/\{(\d+)\}/g, (token, index) =>
      Object.hasOwn(values, index) ? String(values[index]) : token);
  }

  // Run only on trusted app templates, before they contain chat or account data.
  function translateMarkup(container) {
    if (locale === "ko") return;
    const document = container.ownerDocument || container;
    const walker = document.createTreeWalker(container, 4); // NodeFilter.SHOW_TEXT
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest("script, style, code")) continue;
      const original = node.data.trim();
      const translated = translate(original);
      if (translated !== original) node.data = node.data.replace(original, () => translated);
    }
    for (const element of container.querySelectorAll(attributes.map((name) => `[${name}]`).join(", "))) {
      for (const name of attributes) {
        const value = element.getAttribute(name);
        if (value !== null) element.setAttribute(name, translate(value));
      }
    }
  }

  return {
    UI_LANGUAGES,
    get locale() { return locale; },
    normalizeUiLanguage,
    rendererArguments,
    resolvePreferredLocales,
    selectLocale,
    setLocale,
    t,
    translateMarkup,
  };
});
