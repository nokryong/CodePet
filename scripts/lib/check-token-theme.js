const assert = require("node:assert/strict");

// A hidden Electron window can stay on the first frame of a color transition.
// Finish only the token's color transition before sampling each computed style.
async function checkTokenTheme(js, selector) {
  const [light, dark] = await js(`(() => {
    const token = document.querySelector(${JSON.stringify(selector)});
    const { dataset } = document.documentElement;
    const previous = dataset.colorMode;
    try {
      return ["light", "dark"].map(mode => {
        dataset.colorMode = mode;
        for (const animation of token.getAnimations()) {
          if (animation.transitionProperty === "color") animation.finish();
        }
        return getComputedStyle(token).color;
      });
    } finally {
      if (previous === undefined) delete dataset.colorMode;
      else dataset.colorMode = previous;
    }
  })()`);
  assert.notEqual(light, dark, "token color must switch between light and dark mode");
}

module.exports = { checkTokenTheme };
