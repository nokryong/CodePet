const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");

function remoteStatus(line) {
  if (line.length > 4096) return null;
  let data;
  try { data = JSON.parse(line); } catch { return null; }
  if (typeof data?.state !== "string" || !/^[A-Za-z][A-Za-z0-9]{0,47}$/.test(data.state)) return null;
  const status = { state: data.state };
  if (data.state === "NeedsLogin" && typeof data.authUrl === "string") {
    try {
      const url = new URL(data.authUrl);
      if (url.origin === "https://login.tailscale.com" && !url.username && !url.password) status.authUrl = url.href;
    } catch {}
  }
  if (data.state === "Running" && typeof data.host === "string" && typeof data.login === "string"
      && data.host.endsWith(".ts.net") && data.login.length <= 320) {
    status.host = data.host;
    status.login = data.login;
  }
  return status;
}

function createRemoteSidecarFactory({ stateDir, resourcesPath = process.resourcesPath,
  platform = process.platform, arch = process.arch, executable = process.env.CODEPET_REMOTE_SIDECAR,
  spawnProcess = spawn, fetchImpl = globalThis.fetch } = {}) {
  const binary = executable || (resourcesPath && path.join(resourcesPath, "codepet-remote", `${platform}-${arch}`,
    platform === "win32" ? "codepet-remote.exe" : "codepet-remote"));
  if (!stateDir || !binary || !path.isAbsolute(binary) || !fs.existsSync(binary)) return null;

  return ({ bridgePort, secret, hostname }) => {
    const sidecar = new EventEmitter();
    let child = null;
    let clientPort = null;
    sidecar.hasDesktopClient = () => clientPort !== null;
    sidecar.requestDesktop = (pathname, options) => {
      if (!clientPort || !/^\/(?:peers$|pc\/)/.test(pathname)) return null;
      const headers = new Headers(options.headers);
      headers.set("X-CodePet-Sidecar", secret);
      return fetchImpl(`http://127.0.0.1:${clientPort}${pathname}`, { ...options, headers, redirect: "error" });
    };
    sidecar.start = async () => {
      if (child) return;
      const processHandle = spawnProcess(binary, ["--state-dir", stateDir, "--hostname", hostname,
        "--bridge-port", String(bridgePort)], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, CODEPET_REMOTE_BRIDGE_SECRET: secret },
      });
      child = processHandle;
      const lines = readline.createInterface({ input: processHandle.stdout });
      lines.on("line", (line) => {
        if (child !== processHandle) return;
        const status = remoteStatus(line);
        if (!status) return;
        clientPort = null;
        if (status.state === "Running") {
          const { clientPort: port } = JSON.parse(line);
          if (Number.isInteger(port) && port > 0 && port <= 65535) clientPort = port;
        }
        sidecar.emit("status", status);
      });
      processHandle.once("close", (code, signal) => {
        lines.close();
        if (child !== processHandle) return;
        child = null;
        clientPort = null;
        sidecar.emit("status", { state: "Stopped" });
        sidecar.emit("error", new Error(`CodePet remote connection exited (${code ?? signal}).`));
      });
      await new Promise((resolve, reject) => {
        processHandle.once("spawn", resolve);
        processHandle.on("error", (error) => {
          if (!processHandle.pid) {
            if (child === processHandle) child = null;
            reject(error);
          } else if (child === processHandle) {
            sidecar.emit("error", error);
          }
        });
      });
    };

    sidecar.stop = async () => {
      const current = child;
      child = null;
      clientPort = null;
      if (!current) return;
      await new Promise((resolve) => {
        const timer = setTimeout(() => current.kill("SIGKILL"), 1500);
        current.once("close", () => { clearTimeout(timer); resolve(); });
        current.kill("SIGTERM");
      });
    };
    return sidecar;
  };
}

module.exports = { createRemoteSidecarFactory };
