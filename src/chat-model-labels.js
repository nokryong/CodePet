(function attachChatModelLabels(root) {
  const labels = Object.freeze({
    default: "CLI 설정",
    minimal: "최소",
    low: "낮음",
    medium: "중간",
    high: "높음",
    xhigh: "매우 높음",
    max: "최대",
    ultra: "극대",
  });
  root.chatModelLabels = {
    effortLabel: (value) => Object.hasOwn(labels, value) ? labels[value] : value,
  };
})(globalThis);
