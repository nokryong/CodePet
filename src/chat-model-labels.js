(function attachChatModelLabels(root) {
  const labels = Object.freeze({
    default: uiText("CLI 설정"),
    minimal: uiText("최소"),
    low: uiText("낮음"),
    medium: uiText("중간"),
    high: uiText("높음"),
    xhigh: uiText("매우 높음"),
    max: uiText("최대"),
    ultra: uiText("극대"),
  });
  root.chatModelLabels = {
    effortLabel: (value) => Object.hasOwn(labels, value) ? labels[value] : value,
  };
})(globalThis);
