const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

// Exercise the actual main-process handlers without starting Electron or a UI.
const source = fs.readFileSync(require.resolve("../src/main.js"), "utf8");
function declaration(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  return source.slice(start, source.indexOf("\n}", start) + 2);
}
function setup({ petVisible, taskbarVisible }) {
  const calls = { settings: [], toggle: 0, live: 0, petMenus: [] };
  const context = {
    uiText: require("../src/ui-i18n").t,
    Menu: { buildFromTemplate: (items) => ({ items, popup: (options) => calls.petMenus.push({ items, options }) }) },
    petWindow: { isDestroyed: () => false, isVisible: () => petVisible },
    tray: { getBounds: () => ({ x: 10, y: 20, width: 24, height: 24 }), setToolTip() {}, setContextMenu: (menu) => { calls.trayMenu = menu; } },
    usageWindows: { toggleBar: () => calls.toggle++ },
    openSettingsWindow: (section) => calls.settings.push(section),
    readSettings: () => ({ taskbarUsageVisible: taskbarVisible }),
    runtime: { manualPaused: false },
    liveFeature: { openWindow: () => calls.live++ },
    isCodexProxyModeEnabled: () => false, isAutoLaunchEnabled: () => false,
  };
  for (const name of ["openChatWindow", "showPetWindowFromTray", "hidePetWindowToTray", "setCodexProxyMode", "toggleManualPause", "toggleAutoLaunch", "quitApp", "applyChatAttentionBadge"]) context[name] = () => {};
  for (const name of ["buildProviderAccountSubmenu", "buildPetSelectionSubmenu", "buildManualMotionSubmenu"]) context[name] = () => [];
  vm.createContext(context);
  vm.runInContext(["buildAppMenu", "refreshTrayMenu", "showContextMenu"].map(declaration).join("\n"), context);
  return { context, calls };
}

for (const petVisible of [true, false]) {
  for (const taskbarVisible of [true, false, undefined]) {
    test(`pet and tray menus share working quota controls (pet=${petVisible}, taskbar=${taskbarVisible})`, () => {
      const { context, calls } = setup({ petVisible, taskbarVisible });
      context.refreshTrayMenu();
      context.showContextMenu();
      assert.equal(calls.petMenus.length, 1);
      assert.equal(calls.petMenus[0].options.window, context.petWindow);
      const petItems = calls.petMenus[0].items;
      assert.deepEqual(petItems.map((item) => item.label || item.type), calls.trayMenu.items.map((item) => item.label || item.type));
      for (const items of [petItems, calls.trayMenu.items]) {
        items.find((item) => item.label === "남은 한도 보기…").click();
        const toggle = items.find((item) => item.label === "작업표시줄에 표시");
        assert.equal(toggle.checked, taskbarVisible !== false);
        toggle.click();
        assert.ok(items.some((item) => item.label === "모션 실행"));
        items.find((item) => item.label === "Live 음성 대화…").click();
        assert.ok(items.some((item) => item.label === "로그인 시 자동 실행"));
        assert.ok(!items.some((item) => item.label === "마우스 따라가기"));
      }
      assert.deepEqual(calls.settings, ["usage", "usage"]);
      assert.equal(calls.toggle, 2);
      assert.equal(calls.live, 2);
    });
  }
}

test("트레이 숨기기·보이기 동작은 hideDesktopPet 설정을 영속화하고 회사 모드와 충돌하지 않는다", () => {
  const saved = {};
  let hiddenCalls = 0;
  let shownCalls = 0;
  let appearancePushes = 0;
  let chatOpens = 0;
  const context = {
    petHiddenToTray: false,
    nativePetUi: false,
    petWindow: {
      isDestroyed: () => false,
      hide: () => { hiddenCalls++; },
      showInactive: () => { shownCalls++; },
      moveTop() {},
    },
    usageWindows: { bringToFront() {} },
    chatFeature: { openWindow: () => { chatOpens++; } },
    readSettings: () => ({ ...saved }),
    writeSettings: (patch) => { Object.assign(saved, patch); return true; },
    sendAppearanceToWindows: () => { appearancePushes++; },
    stopMovementLoop() {},
    startMovementLoop() {},
    hideBubble() {},
    resendCurrentPetState() {},
    refreshPetSprite() {},
    refreshTrayMenu() {},
    createWindow() {},
  };
  vm.createContext(context);
  vm.runInContext(
    ["shouldHideDesktopPet", "shouldPersistPetVisibility", "hidePetWindowToTray", "showPetWindowFromTray"]
      .map(declaration)
      .join("\n"),
    context
  );

  // 시작 복원·회사 모드용 내부 숨김({ persist: false })은 hideDesktopPet을 덮어쓰지 않는다
  context.hidePetWindowToTray({ persist: false });
  assert.equal(context.petHiddenToTray, true);
  assert.equal(saved.hideDesktopPet, undefined);
  assert.equal(appearancePushes, 0);

  // 트레이·우클릭 메뉴 클릭(MenuItem 인자)은 hideDesktopPet을 true로 저장한다
  context.hidePetWindowToTray({ label: "CodePet 숨기기" });
  assert.equal(saved.hideDesktopPet, true);
  assert.equal(hiddenCalls, 2);
  assert.equal(appearancePushes, 1);
  assert.equal(context.shouldHideDesktopPet(), true);

  // 회사 모드가 켜진 동안에는 보이기 클릭이 채팅 창만 열고 hideDesktopPet을 해제하지 않는다
  saved.workMode = true;
  context.showPetWindowFromTray({ label: "CodePet 보이기" });
  assert.equal(chatOpens, 1);
  assert.equal(saved.hideDesktopPet, true);
  assert.equal(shownCalls, 0);

  // 회사 모드가 꺼진 상태에서 보이기 클릭은 hideDesktopPet을 false로 저장하고 펫을 다시 표시한다
  saved.workMode = false;
  context.showPetWindowFromTray({ label: "CodePet 보이기" });
  assert.equal(saved.hideDesktopPet, false);
  assert.equal(context.petHiddenToTray, false);
  assert.equal(shownCalls, 1);
  assert.equal(appearancePushes, 2);
  assert.equal(context.shouldHideDesktopPet(), false);
});

test("account notifications leave a hidden desktop pet hidden", () => {
  for (const settings of [{ hideDesktopPet: true }, { workMode: true }]) {
    const context = vm.createContext({ readSettings: () => settings,
      showPetWindowFromTray: () => assert.fail("must not change the tray preference"),
      showBubble: () => assert.fail("must not show a bubble"),
    });
    vm.runInContext(declaration("shouldHideDesktopPet") + "\n" + declaration("showCodexAccountBubble"), context);
    context.showCodexAccountBubble("account changed");
  }
});
