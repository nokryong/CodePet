const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { findAarPath, verifyProxyLibraries } = require("../scripts/build-android-apk");

const ROOT = path.resolve(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

test("Android 매니페스트와 네트워크 보안 설정은 필요한 권한과 127.0.0.1 전용 평문만 허용한다", () => {
  const manifest = read("android/AndroidManifest.xml");
  const netsec = read("android/res/xml/network_security_config.xml");

  assert.match(manifest, /package="app\.codepet\.remote"/);
  assert.match(manifest, /android:minSdkVersion="26"/);
  assert.match(manifest, /android:icon="@drawable\/ic_launcher"/);
  assert.match(manifest, /android:roundIcon="@drawable\/ic_launcher"/);
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android:extractNativeLibs="true"/);
  assert.match(manifest, /FOREGROUND_SERVICE_DATA_SYNC/);
  assert.match(manifest, /POST_NOTIFICATIONS/);
  assert.match(manifest, /android:foregroundServiceType="dataSync"/);

  assert.match(netsec, /base-config\s+cleartextTrafficPermitted="false"/);
  assert.match(netsec, /<domain[^>]*>127\.0\.0\.1<\/domain>/);
});

test("Android Java 소스는 tsnet AAR·appassets origin·보안 제약과 JS 브리지를 연결한다", () => {
  const nodeMgr = read("android/src/app/codepet/remote/RemoteNodeManager.java");
  assert.match(nodeMgr, /safe\.put\("peers", parsed\.optJSONArray\("peers"\)\)/);
  const loader = read("android/src/app/codepet/remote/LocalAssetLoader.java");
  const activity = read("android/src/app/codepet/remote/MainActivity.java");
  const service = read("android/src/app/codepet/remote/RemoteConnectionService.java");
  const webApp = read("src/remote-web/app.js");

  assert.match(nodeMgr, /Mobile\.newClient\(/);
  assert.match(nodeMgr, /current\.status\(\)/);
  assert.match(nodeMgr, /current\.openProxy\(host,\s*port\)/);
  assert.match(nodeMgr, /"login\.tailscale\.com"\.equals\(uri\.getHost\(\)\)/);

  assert.match(loader, /APP_HOST\s*=\s*"appassets\.androidplatform\.net"/);
  assert.match(loader, /assetPath\.contains\("\.\."\)/);

  assert.match(activity, /addJavascriptInterface\(new AndroidBridge\(\),\s*"CodePetAndroid"\)/);
  assert.match(activity, /setAllowFileAccess\(false\)/);
  assert.match(activity, /setAllowContentAccess\(false\)/);
  assert.match(activity, /public String connectTailnet\(String host,\s*int port\)/);
  assert.match(activity, /public void openTailnetLogin\(\)/);
  assert.match(activity, /public void notify\(String title,\s*String body,\s*String sessionId\)/);
  assert.match(activity, /public void onConnectionState\(String state\)/);
  assert.match(activity, /onShowFileChooser\(WebView view,\s*ValueCallback<Uri\[\]> callback,/);
  assert.match(activity, /Intent\.ACTION_OPEN_DOCUMENT/);
  assert.match(activity, /"content"\.equals\(uri\.getScheme\(\)\)/);
  assert.match(activity, /checkUriPermission\(uri, Process\.myPid\(\), Process\.myUid\(\), Intent\.FLAG_GRANT_READ_URI_PERMISSION\)/);
  assert.match(activity, /pending\.onReceiveValue\(images\)/);

  assert.match(service, /FOREGROUND_SERVICE_TYPE_DATA_SYNC/);
  assert.match(service, /CHANNEL_ALERTS/);

  // WebView JS 쪽 호출 메서드 일치 확인
  assert.match(webApp, /androidBridge\?\.connectTailnet/);
  assert.match(webApp, /androidBridge\?\.openTailnetLogin/);
  assert.match(webApp, /androidBridge\?\.notify/);
  assert.match(webApp, /androidBridge\?\.onConnectionState/);
  assert.match(activity, /public void checkAppUpdate\(\)/);
});

test("Android 시스템 테마는 기기 라이트·다크 모드를 따르고 앱을 켠 채 바꿔도 화면에 전달된다", () => {
  const light = read("android/res/values/styles.xml");
  const dark = read("android/res/values-night/styles.xml");
  const activity = read("android/src/app/codepet/remote/MainActivity.java");
  const manifest = read("android/AndroidManifest.xml");
  const webApp = read("src/remote-web/app.js");

  // WebView reports prefers-color-scheme from the activity theme, so the default theme must be light.
  assert.match(light, /parent="@android:style\/Theme\.Material\.Light\.NoActionBar"/);
  assert.match(light, /android:windowLightStatusBar">true</);
  assert.match(dark, /parent="@android:style\/Theme\.Material\.NoActionBar"/);
  assert.match(dark, /android:windowLightStatusBar">false</);

  // uiMode is handled in place, so the activity must push night-mode changes to the page itself.
  assert.match(manifest, /android:configChanges="[^"]*uiMode/);
  assert.match(activity, /public void onConfigurationChanged\(Configuration newConfig\)/);
  assert.match(activity, /Configuration\.UI_MODE_NIGHT_MASK\) == Configuration\.UI_MODE_NIGHT_YES/);
  assert.match(activity, /window\.codepetRemote\?\.onSystemTheme\?\.\(\)/);
  assert.match(activity, /@JavascriptInterface\s+public boolean isSystemDark\(\)/);
  assert.match(activity, /@JavascriptInterface\s+public void setSystemBarsDark\(boolean dark\)\s*\{\s*runOnUiThread/);
  assert.match(activity, /APPEARANCE_LIGHT_STATUS_BARS/);

  assert.match(webApp, /bridge\.isSystemDark\(\)/);
  assert.match(webApp, /onSystemTheme: \(\) => applyThemeMode\(loadThemeMode\(\)\)/);
  assert.match(webApp, /CodePetAndroid\?\.setSystemBarsDark\?\.\(isDark\)/);
});

test("Android updater stages the official APK in a native install session with user confirmation", () => {
  const activity = read("android/src/app/codepet/remote/MainActivity.java");
  const installer = read("android/src/app/codepet/remote/RemoteApkInstaller.java");
  const releases = read("android/src/app/codepet/remote/RemoteAppUpdates.java");
  const webApp = read("src/remote-web/app.js");
  const manifest = read("android/AndroidManifest.xml");
  assert.match(manifest, /android.permission.REQUEST_INSTALL_PACKAGES/);
  assert.match(manifest, /RemoteApkInstaller\$ResultReceiver"\s+android:exported="false"/);
  assert.doesNotMatch(activity, /openAppUpdate|onAppUpdateDownloadError/);
  assert.match(activity, /installAppUpdate\(String version, boolean openSettings\)/);
  assert.match(webApp, /androidBridge\.installAppUpdate\(updateVersion, false\)/);
  assert.match(installer, /canRequestPackageInstalls\(\)/);
  assert.match(installer, /setAppPackageName\(context\.getPackageName\(\)\)/);
  assert.match(installer, /USER_ACTION_REQUIRED/);
  assert.match(installer, /RemoteApkCache\.open\(context, apk\)[\s\S]*session\.commit\(callback\.getIntentSender\(\)\)/);
  assert.match(installer, /STATUS_PENDING_USER_ACTION/);
  assert.match(releases, /"sha256:\[0-9a-f\]\{64\}"/);
  assert.match(releases, /received != size \|\| !hash\.contentEquals\(actual\)/);
});

test("the scheduled Android updater prepares and verifies the APK without starting an installer", () => {
  const manifest = read("android/AndroidManifest.xml");
  const activity = read("android/src/app/codepet/remote/MainActivity.java");
  const job = read("android/src/app/codepet/remote/RemoteUpdateJob.java");
  const cache = read("android/src/app/codepet/remote/RemoteApkCache.java");
  assert.match(manifest, /android.permission.RECEIVE_BOOT_COMPLETED/);
  assert.match(manifest, /\.RemoteUpdateJob"[\s\S]*android.permission.BIND_JOB_SERVICE/);
  assert.match(activity, /RemoteUpdateJob\.schedule\(this\)/);
  assert.match(job, /NETWORK_TYPE_UNMETERED/);
  assert.match(job, /\.setPeriodic\(TimeUnit\.HOURS\.toMillis\(6\)\)/);
  assert.match(job, /latestApk\(RemoteAppUpdates\.fetchReleases\(network\), version\)/);
  assert.match(job, /RemoteApkCache\.prepare\(this, apk, network\)/);
  assert.doesNotMatch(job, /startActivity|PackageInstaller/);
  assert.match(cache, /apk\.downloadTo\(destination, network\)[\s\S]*verifyPackage\(context, apk\.version, partial\)[\s\S]*Files\.move/);
  assert.match(cache, /archive\.getLongVersionCode\(\) <= installed\.getLongVersionCode\(\)/);
  assert.match(cache, /getApkContentsSigners\(\)/);
  assert.match(cache, /Arrays\.asList\(actual\)\)\.equals\(new HashSet<>\(Arrays\.asList\(expected\)\)\)/);
});

test("Android build rejects a missing explicit AAR and stale proxies on either ABI", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-proxy-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(findAarPath(path.join(dir, "missing.aar")), null);
  const files = ["arm64-v8a", "x86_64"].map(abi => {
    fs.mkdirSync(path.join(dir, abi));
    return path.join(dir, abi, "libgojni.so");
  });
  const current = "GET, POST, PATCH, DELETE";
  for (const file of files) fs.writeFileSync(file, current);
  for (const file of files) {
    fs.writeFileSync(file, "GET, POST");
    assert.throws(() => verifyProxyLibraries(dir), /PATCH and DELETE/);
    fs.writeFileSync(file, current);
  }
  verifyProxyLibraries(dir);
});

test("빌드된 APK에는 웹 자산·다국어·DEX·ARM64/x86-64 네이티브 라이브러리가 포함되고 mock-server는 제외된다", (t) => {
  const apkPath = process.env.CODEPET_ANDROID_TEST_APK || path.join(ROOT, "artifacts", "CodePet-Remote-debug.apk");
  if (!fs.existsSync(apkPath)) {
    if (process.env.CODEPET_ANDROID_TEST_APK) assert.fail("CODEPET_ANDROID_TEST_APK does not exist");
    t.skip("CodePet-Remote-debug.apk not built yet");
    return;
  }
  const listing = execFileSync("jar", ["tf", apkPath], { encoding: "utf8" });
  const entries = new Set(listing.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  assert.ok(entries.has("AndroidManifest.xml"));
  assert.ok(entries.has("classes.dex"));
  const { WEB_ASSET_FILES, SHARED_ASSET_FILES } = require("../src/remote/web-assets");
  for (const file of [...WEB_ASSET_FILES, ...SHARED_ASSET_FILES]) assert.ok(entries.has("assets/" + file), file);
  assert.ok(entries.has("assets/index.html"));
  assert.ok(entries.has("assets/app.js"));
  assert.deepEqual([...entries].filter(name => name.startsWith("assets/device-room")), []);
  assert.ok(entries.has("assets/app-update.js"));
  assert.ok(entries.has("assets/ui-messages.js"));
  assert.ok(entries.has("assets/ui-i18n.js"));
  assert.ok(entries.has("assets/avatar-claude.png"));
  assert.ok(entries.has("assets/avatar-gpt.png"));
  assert.ok(entries.has("assets/avatar-gemini.png"));
  for (const { file } of require("../src/remote-web/protocol-client").BUNDLED_EMOTES) {
    assert.ok(entries.has("assets/" + file), file);
  }
  assert.ok([...entries].some((entry) => /^res\/drawable-nodpi(?:-v\d+)?\/ic_launcher_art\.png$/.test(entry)));
  assert.ok(entries.has("lib/arm64-v8a/libgojni.so"));
  assert.ok(entries.has("lib/x86_64/libgojni.so"));
  assert.equal(entries.has("assets/mock-server.js"), false);
  if (process.env.CODEPET_ANDROID_TEST_APK) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-apk-test-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    execFileSync("jar", ["xf", path.resolve(apkPath), "lib/arm64-v8a/libgojni.so", "lib/x86_64/libgojni.so"], { cwd: dir });
    verifyProxyLibraries(path.join(dir, "lib"));
  }
});

test("APK 빌드 스크립트는 서명 암호를 명령줄 pass: 대신 env: 방식으로 전달한다", () => {
  const script = read("scripts/build-android-apk.js");
  assert.doesNotMatch(script, /`pass:/);
  assert.doesNotMatch(script, /"pass:/);
  assert.match(script, /"--ks-pass",\s*"env:CODEPET_ANDROID_SIGN_STORE_PASS"/);
  assert.match(script, /"--key-pass",\s*"env:CODEPET_ANDROID_SIGN_KEY_PASS"/);
  assert.match(script, /"-storepass:env",\s*"CODEPET_ANDROID_SIGN_STORE_PASS"/);
});

test("Android 런처 아이콘은 데스크톱 build/icon.png 기반 adaptive-icon으로 구성된다", () => {
  const launcher = read("android/res/drawable/ic_launcher.xml");
  const foreground = read("android/res/drawable/ic_launcher_foreground.xml");
  const colors = read("android/res/values/colors.xml");
  const script = read("scripts/build-android-apk.js");

  assert.match(launcher, /<adaptive-icon\b/);
  assert.match(launcher, /@color\/ic_launcher_background/);
  assert.match(launcher, /@drawable\/ic_launcher_foreground/);
  assert.match(foreground, /<inset\b/);
  assert.match(foreground, /android:drawable="@drawable\/ic_launcher_art"/);
  assert.match(colors, /name="ic_launcher_background"/);
  assert.match(script, /path\.join\(ROOT,\s*"build",\s*"icon\.png"\)/);
  assert.match(script, /ic_launcher_art\.png/);
});
