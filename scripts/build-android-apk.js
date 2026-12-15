const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const ANDROID_DIR = path.join(ROOT, "android");
const REMOTE_WEB_DIR = path.join(ROOT, "src", "remote-web");
const APP_ICON_PATH = path.join(ROOT, "build", "icon.png");
const WEB_ASSET_FILES = [
  "index.html",
  "styles.css",
  "protocol-client.js",
  "markdown-lite.js",
  "state.js",
  "app-update.js",
  "app.js",
];
const SHARED_ASSET_FILES = ["ui-messages.js", "ui-i18n.js"];
const AVATAR_ASSET_SOURCES = [
  { src: path.join(ROOT, "src", "chat-icon", "emoticons", "new", "claude", "검토완료.webp"), dest: "avatar-claude.webp" },
  { src: path.join(ROOT, "src", "chat-icon", "emoticons", "new", "gpt", "검토완료.webp"), dest: "avatar-gpt.webp" },
  { src: path.join(ROOT, "src", "chat-icon", "emoticons", "new", "gemini", "검토완료.webp"), dest: "avatar-gemini.webp" },
];
const BUNDLED_EMOTE_SLUGS = [
  ["검토완료", "reviewed"],
  ["내가볼게", "onit"],
  ["파일줘봐", "files"],
  ["이건웃기네", "funny"],
  ["수정완료", "fixed"],
  ["몰루", "shrug"],
  ["주인님", "master"],
];
const EMOTE_ASSET_SOURCES = ["claude", "gpt", "gemini"].flatMap((folder) =>
  BUNDLED_EMOTE_SLUGS.map(([key, slug]) => ({
    src: path.join(ROOT, "src", "chat-icon", "emoticons", "new", folder, `${key}.webp`),
    dest: `emote-${folder}-${slug}.webp`,
  }))
);

function isWin() {
  return process.platform === "win32";
}

function exe(name) {
  return isWin() ? `${name}.exe` : name;
}

function bat(name) {
  return isWin() ? `${name}.bat` : name;
}

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function newestDir(parent, prefix = "") {
  if (!parent || !fs.existsSync(parent)) return null;
  const entries = fs.readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  return entries.length ? path.join(parent, entries[0]) : null;
}

function findJdkBin() {
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(path.join(process.env.JAVA_HOME, "bin"));
  if (isWin()) {
    for (const base of ["C:\\Program Files\\Eclipse Adoptium", "C:\\Program Files\\Java", "C:\\Program Files\\Microsoft"]) {
      const dir = newestDir(base, "jdk");
      if (dir) candidates.push(path.join(dir, "bin"));
    }
  }
  for (const bin of candidates) {
    if (fs.existsSync(path.join(bin, exe("javac")))) return bin;
  }
  return "";
}

function findAndroidSdk() {
  return firstExisting([
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Android", "Sdk"),
    path.join(os.homedir(), "AppData", "Local", "Android", "Sdk"),
    path.join(os.homedir(), "Library", "Android", "sdk"),
    path.join(os.homedir(), "Android", "Sdk"),
  ]);
}

function findAarPath(override) {
  const file = override || process.env.CODEPET_REMOTE_AAR ||
    path.join(ROOT, "native", "remote-tsnet", "codepet-remote.aar");
  return fs.existsSync(file) ? path.resolve(file) : null;
}

// The WebView makes a CORS preflight against the proxy bundled in the AAR.
// An old proxy can still pair and chat, but cannot save room settings.
function verifyProxyLibraries(dir) {
  for (const abi of ["arm64-v8a", "x86_64"]) {
    const file = path.join(dir, abi, "libgojni.so");
    if (!fs.existsSync(file) || !fs.readFileSync(file).includes("GET, POST, PATCH, DELETE")) {
      throw new Error(`Missing or incompatible Android proxy for ${abi}. Rebuild the AAR from native/remote-tsnet/mobile with PATCH and DELETE support.`);
    }
  }
}

function collectFiles(dir, ext) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, ext));
    else if (!ext || entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

function run(command, args, options = {}) {
  const isBatch = isWin() && /\.(bat|cmd)$/i.test(command);
  if (isBatch) {
    return execFileSync(process.env.ComSpec || "cmd.exe", ["/c", command, ...args], {
      stdio: "pipe",
      ...options,
    }).toString("utf8");
  }
  return execFileSync(command, args, {
    stdio: "pipe",
    ...options,
  }).toString("utf8");
}

function ensureKeystore(jdkBin) {
  if (process.env.CODEPET_ANDROID_KEYSTORE) {
    if (!fs.existsSync(process.env.CODEPET_ANDROID_KEYSTORE)) {
      throw new Error("The configured CodePet Android signing key was not found.");
    }
    return {
      path: process.env.CODEPET_ANDROID_KEYSTORE,
      alias: process.env.CODEPET_ANDROID_KEY_ALIAS || "codepet",
      storePass: process.env.CODEPET_ANDROID_STORE_PASS || "",
      keyPass: process.env.CODEPET_ANDROID_KEY_PASS || process.env.CODEPET_ANDROID_STORE_PASS || "",
    };
  }
  const dir = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), ".android"),
    process.env.LOCALAPPDATA ? "CodePetRemoteDev" : ""
  );
  fs.mkdirSync(dir, { recursive: true });
  const ksPath = path.join(dir, "codepet-debug.keystore");
  if (!fs.existsSync(ksPath)) {
    const keytool = jdkBin ? path.join(jdkBin, exe("keytool")) : exe("keytool");
    run(keytool, [
      "-genkeypair",
      "-v",
      "-keystore", ksPath,
      "-storepass:env", "CODEPET_ANDROID_SIGN_STORE_PASS",
      "-alias", "androiddebugkey",
      "-keypass:env", "CODEPET_ANDROID_SIGN_KEY_PASS",
      "-keyalg", "RSA",
      "-keysize", "2048",
      "-validity", "10000",
      "-dname", "CN=CodePet Debug,O=CodePet,C=KR",
    ], {
      env: {
        ...process.env,
        CODEPET_ANDROID_SIGN_STORE_PASS: "android",
        CODEPET_ANDROID_SIGN_KEY_PASS: "android",
      },
    });
  }
  return {
    path: ksPath,
    alias: "androiddebugkey",
    storePass: "android",
    keyPass: "android",
  };
}

function buildAndroidApk({
  outPath = path.join(ROOT, "artifacts", "CodePet-Remote-debug.apk"),
  aarPath: explicitAar = null,
} = {}) {
  const sdk = findAndroidSdk();
  if (!sdk) throw new Error("Android SDK not found (set ANDROID_HOME)");
  const platformDir = firstExisting([
    path.join(sdk, "platforms", "android-35"),
    newestDir(path.join(sdk, "platforms"), "android-"),
  ]);
  const buildToolsDir = newestDir(path.join(sdk, "build-tools"));
  if (!platformDir || !buildToolsDir) {
    throw new Error(`Android platform or build-tools missing under ${sdk}`);
  }
  const androidJar = path.join(platformDir, "android.jar");
  const aapt2 = path.join(buildToolsDir, exe("aapt2"));
  const d8 = path.join(buildToolsDir, bat("d8"));
  const zipalign = path.join(buildToolsDir, exe("zipalign"));
  const apksigner = path.join(buildToolsDir, bat("apksigner"));
  const jdkBin = findJdkBin();
  const javac = jdkBin ? path.join(jdkBin, exe("javac")) : exe("javac");
  const jar = jdkBin ? path.join(jdkBin, exe("jar")) : exe("jar");
  const aarPath = findAarPath(explicitAar);
  if (!aarPath) {
    throw new Error("codepet-remote.aar not found (set CODEPET_REMOTE_AAR or run gomobile bind)");
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "codepet-apk-build-"));
  try {
    const assetsDir = path.join(workDir, "assets");
    const aarDir = path.join(workDir, "aar");
    const genDir = path.join(workDir, "gen");
    const classesDir = path.join(workDir, "classes");
    const dexDir = path.join(workDir, "dex");
    const stageDir = path.join(workDir, "stage");
    for (const dir of [assetsDir, aarDir, genDir, classesDir, dexDir, stageDir]) {
      fs.mkdirSync(dir, { recursive: true });
    }

    // 1. Copy web assets (excluding mock-server.js)
    for (const file of WEB_ASSET_FILES) {
      fs.copyFileSync(path.join(REMOTE_WEB_DIR, file), path.join(assetsDir, file));
    }
    for (const file of SHARED_ASSET_FILES) {
      fs.copyFileSync(path.join(ROOT, "src", file), path.join(assetsDir, file));
    }
    for (const entry of [...AVATAR_ASSET_SOURCES, ...EMOTE_ASSET_SOURCES]) {
      if (fs.existsSync(entry.src)) {
        fs.copyFileSync(entry.src, path.join(assetsDir, entry.dest));
      }
    }
    fs.copyFileSync(path.join(ROOT, "THIRD_PARTY_NOTICES.md"), path.join(assetsDir, "THIRD_PARTY_NOTICES.md"));

    // 2. Unpack AAR (classes.jar + jni/<abi>/*.so)
    run(jar, ["xf", aarPath], { cwd: aarDir });
    verifyProxyLibraries(path.join(aarDir, "jni"));
    const aarClassesJar = path.join(aarDir, "classes.jar");
    if (!fs.existsSync(aarClassesJar)) {
      throw new Error(`classes.jar missing inside ${aarPath}`);
    }

    // 3. Compile and link Android resources (sync launcher icon from build/icon.png)
    if (!fs.existsSync(APP_ICON_PATH)) {
      throw new Error(`CodePet app icon not found: ${APP_ICON_PATH}`);
    }
    const resDir = path.join(workDir, "res");
    fs.cpSync(path.join(ANDROID_DIR, "res"), resDir, { recursive: true });
    const nodpiDir = path.join(resDir, "drawable-nodpi");
    fs.mkdirSync(nodpiDir, { recursive: true });
    fs.copyFileSync(APP_ICON_PATH, path.join(nodpiDir, "ic_launcher_art.png"));

    const resZip = path.join(workDir, "res.zip");
    const baseApk = path.join(workDir, "base.apk");
    run(aapt2, ["compile", "--dir", resDir, "-o", resZip]);
    run(aapt2, [
      "link",
      "-o", baseApk,
      "-I", androidJar,
      "--manifest", path.join(ANDROID_DIR, "AndroidManifest.xml"),
      "-A", assetsDir,
      "--java", genDir,
      "--min-sdk-version", "26",
      "--target-sdk-version", "35",
      resZip,
    ]);

    // 4. Compile Java sources
    const javaSources = [
      ...collectFiles(genDir, ".java"),
      ...collectFiles(path.join(ANDROID_DIR, "src"), ".java"),
    ];
    const cpSep = isWin() ? ";" : ":";
    run(javac, [
      "--release", "17",
      "-encoding", "UTF-8",
      "-cp", `${androidJar}${cpSep}${aarClassesJar}`,
      "-d", classesDir,
      ...javaSources,
    ]);

    // 5. Dex app + AAR classes
    const appClassesJar = path.join(workDir, "app-classes.jar");
    run(jar, ["cf", appClassesJar, "-C", classesDir, "."]);
    run(d8, [
      "--min-api", "26",
      "--lib", androidJar,
      "--output", dexDir,
      appClassesJar,
      aarClassesJar,
    ]);

    // 6. Stage classes*.dex and lib/<abi>/*.so into base.apk (uncompressed for native libs)
    const dexFiles = fs.readdirSync(dexDir).filter((name) => name.endsWith(".dex"));
    for (const dex of dexFiles) {
      fs.copyFileSync(path.join(dexDir, dex), path.join(stageDir, dex));
    }
    const jniDir = path.join(aarDir, "jni");
    const abis = [];
    if (fs.existsSync(jniDir)) {
      const libStage = path.join(stageDir, "lib");
      fs.cpSync(jniDir, libStage, { recursive: true });
      for (const entry of fs.readdirSync(libStage, { withFileTypes: true })) {
        if (entry.isDirectory()) abis.push(entry.name);
      }
    }
    const stageEntries = fs.readdirSync(stageDir);
    run(jar, ["uf", baseApk, ...stageEntries], { cwd: stageDir });

    // 7. Zipalign and sign
    const alignedApk = path.join(workDir, "aligned.apk");
    run(zipalign, ["-f", "-p", "4", baseApk, alignedApk]);

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const ks = ensureKeystore(jdkBin);
    run(apksigner, [
      "sign",
      "--ks", ks.path,
      "--ks-key-alias", ks.alias,
      "--ks-pass", "env:CODEPET_ANDROID_SIGN_STORE_PASS",
      "--key-pass", "env:CODEPET_ANDROID_SIGN_KEY_PASS",
      "--out", outPath,
      alignedApk,
    ], {
      env: {
        ...process.env,
        CODEPET_ANDROID_SIGN_STORE_PASS: ks.storePass,
        CODEPET_ANDROID_SIGN_KEY_PASS: ks.keyPass,
      },
    });

    const verifyOutput = run(apksigner, ["verify", "--print-certs", outPath]);
    const size = fs.statSync(outPath).size;
    return {
      outPath,
      size,
      aarPath,
      abis: abis.sort(),
      dexCount: dexFiles.length,
      verifyOutput: verifyOutput.trim(),
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const outIdx = process.argv.indexOf("--out");
  const aarIdx = process.argv.indexOf("--aar");
  const result = buildAndroidApk({
    outPath: outIdx !== -1 && process.argv[outIdx + 1] ? path.resolve(process.argv[outIdx + 1]) : undefined,
    aarPath: aarIdx !== -1 && process.argv[aarIdx + 1] ? path.resolve(process.argv[aarIdx + 1]) : undefined,
  });
  console.log(JSON.stringify(result, null, 2));
}

module.exports = { buildAndroidApk, findAndroidSdk, findAarPath, verifyProxyLibraries };
