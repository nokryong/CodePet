(function attachSettingsRemoteAccess(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.settingsRemoteAccess = api;
})(globalThis, () => {
  const uiText = typeof module === "object" && module.exports ? require("./ui-i18n").t : globalThis.uiText;
  const qrModule = typeof module === "object" && module.exports ? require("./qr-svg") : globalThis.codepetQrSvg;

  function formatCountdown(remainingMs) {
    const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  }

  function formatCode(code) {
    const clean = String(code || "").trim().toUpperCase();
    return clean.length === 8 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
  }

  function defaultFormatDateTime(ts) {
    if (!ts) return "";
    try {
      const locale = globalThis.codepetI18n?.locale || "ko";
      return new Date(ts).toLocaleString(locale, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return String(ts);
    }
  }

  function normalizeRemoteStatus(raw) {
    const data = raw && typeof raw === "object" ? (raw.status && typeof raw.status === "object" ? raw.status : raw) : {};
    return {
      enabled: Boolean(data.enabled),
      running: Boolean(data.running),
      readOnly: Boolean(data.readOnly),
      pcId: typeof data.pcId === "string" ? data.pcId : "",
      pcName: typeof data.pcName === "string" ? data.pcName : "",
      bridgePort: Number.isInteger(data.bridgePort) ? data.bridgePort : null,
      tailnet: data.tailnet && typeof data.tailnet === "object"
        ? {
          state: String(data.tailnet.state || "Starting"),
          host: typeof data.tailnet.host === "string" ? data.tailnet.host : null,
          login: typeof data.tailnet.login === "string" ? data.tailnet.login : null,
          authUrl: typeof data.tailnet.authUrl === "string" && data.tailnet.authUrl ? data.tailnet.authUrl : null,
        }
        : null,
      pairing: data.pairing && typeof data.pairing === "object" && data.pairing.code
        ? {
          code: String(data.pairing.code),
          expiresAt: Number(data.pairing.expiresAt) || 0,
          qr: String(data.pairing.qr || ""),
        }
        : null,
      devices: Array.isArray(data.devices) ? data.devices : [],
      error: typeof data.error === "string" && data.error.trim() ? data.error.trim() : null,
    };
  }

  function mountRemoteAccessSettings(container, options = {}) {
    if (!container) return { reload: async () => {}, dispose: () => {} };
    const {
      api = globalThis.settingsApi?.remote || globalThis.chatApi?.remote || null,
      qrSvg = qrModule || globalThis.codepetQrSvg || null,
      copyText = async (text) => {
        if (globalThis.navigator?.clipboard?.writeText) await globalThis.navigator.clipboard.writeText(text);
      },
      formatDateTime = defaultFormatDateTime,
      now = Date.now,
      showError = () => {},
    } = options;

    const doc = container.ownerDocument || globalThis.document;
    let disposed = false;
    let busy = false;
    let localError = "";
    let showDisableConfirm = false;
    let forgetDevicesChecked = false;
    let copyState = "";
    let status = normalizeRemoteStatus({ enabled: false });
    let countdownTimer = null;
    const revokingIds = new Set();

    const toggleEl = container.querySelector("#remote-access-toggle");
    const summaryEl = container.querySelector("#remote-access-summary");
    const openDesktopEl = container.querySelector("#remote-desktop-open");
    const dialogHost = container.querySelector("#remote-access-dialog");
    const statusHost = container.querySelector("#remote-access-status");
    const pairingHost = container.querySelector("#remote-access-pairing");
    const devicesHost = container.querySelector("#remote-access-devices");

    function el(tag, className, text) {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }

    function stopCountdown() {
      if (countdownTimer !== null) {
        clearInterval(countdownTimer);
        countdownTimer = null;
      }
    }

    function syncCountdown() {
      stopCountdown();
      if (disposed || !status.pairing || !status.pairing.expiresAt) return;
      countdownTimer = setInterval(() => {
        if (disposed || !status.pairing) {
          stopCountdown();
          return;
        }
        const remain = status.pairing.expiresAt - now();
        const countdownEl = pairingHost?.querySelector(".remote-pairing-countdown");
        if (remain <= 0) {
          stopCountdown();
          void reload();
          return;
        }
        if (countdownEl) {
          countdownEl.textContent = uiText`남은 시간 ${formatCountdown(remain)}`;
        }
      }, 1000);
    }

    function applyPayload(payload) {
      if (!payload || typeof payload !== "object") return;
      if (payload.ok === false) {
        localError = payload.error || uiText("원격 접속 상태를 확인하지 못했어요.");
        return;
      }
      localError = "";
      status = normalizeRemoteStatus(payload);
      if (!status.enabled) showDisableConfirm = false;
      syncCountdown();
    }

    function headlineText() {
      if (!api || typeof api.getStatus !== "function") return uiText("원격 접속 기능을 준비하는 중이에요.");
      if (!status.enabled) return uiText("꺼짐 · 원격 접속을 받지 않아요.");
      if (status.tailnet?.authUrl) return uiText("Tailscale 로그인이 필요해요.");
      if (status.tailnet?.state === "Running") {
        return status.tailnet.login
          ? uiText`켜짐 · ${status.tailnet.login} 계정으로 연결됨`
          : uiText("켜짐 · 어디서나 연결할 수 있어요.");
      }
      if (status.tailnet) return uiText("켜짐 · 내장 원격 연결을 준비하는 중이에요.");
      if (status.running && status.bridgePort) {
        return uiText`켜짐 · 이 PC 안(127.0.0.1:${status.bridgePort})에서 대기 중이에요.`;
      }
      return uiText("원격 접속을 시작하는 중이에요.");
    }

    function renderDisableDialog() {
      if (!dialogHost) return;
      if (!showDisableConfirm) {
        dialogHost.hidden = true;
        dialogHost.replaceChildren();
        return;
      }
      dialogHost.hidden = false;
      const box = el("div", "memory-sync-notice");
      box.append(
        el("strong", "memory-sync-notice-title", uiText("원격 접속을 끌까요?")),
        el("p", "memory-sync-notice-copy", uiText("연결된 기기 목록을 유지하면 다음에 다시 켤 때 바로 이어서 접속할 수 있어요."))
      );

      const checkLabel = el("label", "memory-sync-checkbox");
      const checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "remote-forget-devices";
      checkbox.checked = forgetDevicesChecked;
      checkbox.disabled = busy;
      checkbox.addEventListener("change", () => {
        forgetDevicesChecked = checkbox.checked;
      });
      checkLabel.append(checkbox, el("span", "", uiText("연결된 기기 목록도 함께 모두 해제")));
      box.append(checkLabel);

      const actions = el("div", "memory-sync-actions");
      const offBtn = el("button", "button button-compact button-danger", uiText("원격 접속 끄기"));
      offBtn.type = "button";
      offBtn.disabled = busy;
      offBtn.addEventListener("click", () => void runDisable(forgetDevicesChecked));

      const cancelBtn = el("button", "button button-compact", uiText("취소"));
      cancelBtn.type = "button";
      cancelBtn.disabled = busy;
      cancelBtn.addEventListener("click", () => {
        showDisableConfirm = false;
        forgetDevicesChecked = false;
        render();
      });
      actions.append(offBtn, cancelBtn);
      box.append(actions);
      dialogHost.replaceChildren(box);
    }

    function renderStatusArea() {
      if (!statusHost) return;
      const children = [];

      if (status.enabled && status.tailnet?.authUrl) {
        const loginBox = el("div", "memory-sync-auth remote-login-box");
        loginBox.append(
          el("span", "memory-sync-auth-label", uiText("브라우저에서 Tailscale(GitHub) 로그인을 완료해 주세요."))
        );
        const loginBtn = el("button", "button button-compact button-primary remote-open-login-btn", uiText("Tailscale 로그인 열기"));
        loginBtn.type = "button";
        loginBtn.disabled = busy || typeof api?.openLogin !== "function";
        loginBtn.addEventListener("click", () => void runOpenLogin());
        loginBox.append(loginBtn);
        children.push(loginBox);
      }

      if (status.enabled && (status.tailnet?.host || status.tailnet?.login)) {
        const meta = el("div", "memory-sync-meta");
        if (status.tailnet.login) {
          meta.append(el("span", "memory-sync-account", uiText`원격 계정: ${status.tailnet.login}`));
        }
        if (status.tailnet.host) {
          meta.append(el("span", "memory-sync-time", status.tailnet.host));
        }
        children.push(meta);
      }

      const activeError = localError || status.error;
      if (activeError) {
        const err = el("p", "memory-sync-error", activeError);
        err.setAttribute("role", "alert");
        children.push(err);
      }

      statusHost.hidden = children.length === 0;
      statusHost.replaceChildren(...children);
    }

    function renderPairingArea() {
      if (!pairingHost) return;
      if (!status.enabled) {
        pairingHost.hidden = true;
        pairingHost.replaceChildren();
        return;
      }
      pairingHost.hidden = false;

      if (!status.pairing) {
        const row = el("div", "remote-pairing-bar");
        const copy = el("div", "remote-pairing-copy");
        copy.append(
          el("strong", "", uiText("기기 짝짓기")),
          el("small", "", uiText("QR 코드나 8자리 일회용 코드로 폰과 PC를 연결해요.")),
          el("small", "", uiText("연결한 기기에서 에이전트에 전체 권한을 줄 수 있어요. 신뢰하는 기기만 연결하세요."))
        );
        const startBtn = el("button", "button button-compact button-primary remote-start-pairing-btn", uiText("새 기기 연결 (QR)"));
        startBtn.type = "button";
        startBtn.disabled = busy || status.readOnly || typeof api?.startPairing !== "function";
        startBtn.addEventListener("click", () => void runStartPairing());
        row.append(copy, startBtn);
        pairingHost.replaceChildren(row);
        return;
      }

      const box = el("div", "remote-pairing-card");
      const qrWrap = el("div", "remote-qr-wrap");
      if (status.pairing.qr && typeof qrSvg?.renderQrSvgElement === "function") {
        try {
          const svg = qrSvg.renderQrSvgElement(status.pairing.qr, doc, { pixelSize: 176 });
          svg.setAttribute("aria-label", uiText("원격 연결 QR 코드"));
          qrWrap.append(svg);
        } catch {
          qrWrap.append(el("p", "memory-sync-notice-copy", uiText("QR 코드를 표시하지 못했어요. 아래 8자리 코드를 입력해 주세요.")));
        }
      }

      const info = el("div", "remote-pairing-info");
      info.append(
        el("strong", "", uiText("폰으로 QR을 스캔하거나 연결할 PC에 코드를 입력하세요.")),
        el("code", "memory-sync-code remote-pairing-code", formatCode(status.pairing.code))
      );

      const remain = Math.max(0, (status.pairing.expiresAt || 0) - now());
      info.append(el("span", "remote-pairing-countdown", uiText`남은 시간 ${formatCountdown(remain)}`));

      const actions = el("div", "memory-sync-actions");
      const copyCodeBtn = el("button", "button button-compact", copyState === "code" ? uiText("복사됨") : uiText("코드 복사"));
      copyCodeBtn.type = "button";
      copyCodeBtn.addEventListener("click", async () => {
        try {
          await copyText(status.pairing.code);
          copyState = "code";
          renderPairingArea();
        } catch {}
      });

      const copyQrBtn = el("button", "button button-compact", copyState === "qr" ? uiText("복사됨") : uiText("QR 데이터 복사"));
      copyQrBtn.type = "button";
      copyQrBtn.addEventListener("click", async () => {
        try {
          await copyText(status.pairing.qr);
          copyState = "qr";
          renderPairingArea();
        } catch {}
      });

      const cancelBtn = el("button", "button button-compact remote-cancel-pairing-btn", uiText("취소"));
      cancelBtn.type = "button";
      cancelBtn.disabled = busy || typeof api?.cancelPairing !== "function";
      cancelBtn.addEventListener("click", () => void runCancelPairing());

      actions.append(copyCodeBtn, copyQrBtn, cancelBtn);
      info.append(actions);

      box.append(qrWrap, info);
      pairingHost.replaceChildren(box);
    }

    function renderDevicesArea() {
      if (!devicesHost) return;
      if (!status.enabled && status.devices.length === 0) {
        devicesHost.hidden = true;
        devicesHost.replaceChildren();
        return;
      }
      devicesHost.hidden = false;

      const head = el("div", "memory-sync-projects-head");
      head.append(
        el("strong", "", uiText`연결된 기기 (${status.devices.length})`),
        el("small", "", uiText("연결을 해제한 기기는 즉시 접속이 차단돼요."))
      );

      if (status.devices.length === 0) {
        devicesHost.replaceChildren(head, el("p", "memory-sync-projects-empty", uiText("아직 연결된 기기가 없어요.")));
        return;
      }

      const list = el("div", "memory-sync-project-list remote-device-list");
      for (const device of status.devices) {
        const row = el("div", "settings-row remote-device-row");
        const copy = el("div", "row-copy");
        copy.append(el("strong", "", device.name || device.id));
        if (device.connected) copy.append(el("small", "", uiText("현재 접속 중")));
        if (device.createdAt) copy.append(el("small", "", uiText`연결 등록: ${formatDateTime(device.createdAt)}`));
        const lastSeen = device.lastSeenAt || device.lastSeen;
        copy.append(el("small", "", lastSeen
          ? uiText`최근 접속: ${formatDateTime(lastSeen)}`
          : uiText("접속 기록 없음")));
        if (typeof api?.setToolApprovalAccess === "function") {
          const label = el("label", "remote-device-access");
          const select = el("select", "compact-select");
          const saved = device.canEnableFullAccess ? "full" : device.canEnableAutoApprove ? "auto" : "manual";
          for (const [mode, text] of Object.entries(globalThis.codepetToolApproval.labels(uiText))) {
            select.append(new Option(text, mode));
          }
          select.value = saved;
          select.disabled = busy || status.readOnly || revokingIds.has(device.id);
          select.addEventListener("change", async () => {
            const mode = select.value;
            select.disabled = true;
            try {
              if (mode !== "manual" && !await globalThis.codepetDialog.confirm(
                uiText`${device.name}에서 설정할 수 있는 도구 승인 범위를 변경할까요?` + "\n" +
                globalThis.codepetToolApproval.description(uiText, mode),
                { confirmLabel: globalThis.codepetToolApproval.labels(uiText)[mode] }
              )) { select.value = saved; return; }
              await runDeviceAction(device.id, () => api.setToolApprovalAccess(device.id, mode));
            } finally { select.disabled = busy || status.readOnly || revokingIds.has(device.id); }
          });
          label.append(el("span", "", uiText("허용할 도구 승인 범위")), select);
          copy.append(label);
        } else if (typeof api?.setAutoApproveAccess === "function") {
          const label = el("label", "remote-device-access");
          const allow = el("input", "remote-device-approval");
          allow.type = "checkbox";
          allow.checked = device.canEnableAutoApprove === true;
          allow.disabled = busy || status.readOnly || revokingIds.has(device.id);
          allow.addEventListener("change", async () => {
            if (allow.checked && !(await globalThis.codepetDialog.confirm(uiText`${device.name}에서 쓰기 권한이 있는 방의 도구 자동 승인을 켤 수 있도록 허용할까요?`
              + "\n" + uiText("작업 폴더 안에서 CLI가 허용하는 편집과 명령을 자동으로 진행합니다. 추가 권한은 따로 확인합니다.")))) {
              allow.checked = false;
              return;
            }
            void runDeviceAction(device.id, () => api.setAutoApproveAccess(device.id, allow.checked));
          });
          label.append(allow, el("span", "", uiText("이 기기에서 자동 승인 켜기 허용")));
          copy.append(label);
        }
        if (typeof api?.setHostAccess === "function") {
          const label = el("label", "remote-device-access");
          const box = el("input", "remote-device-approval");
          box.type = "checkbox";
          box.checked = device.canManageHost === true;
          box.disabled = busy || status.readOnly || revokingIds.has(device.id);
          box.addEventListener("change", async () => {
            if (box.checked && !(await globalThis.codepetDialog.confirm(uiText("이 기기에서 PC의 폴더 탐색, 터미널 명령 실행, 브라우저 제어, 설정 변경과 업데이트 설치를 허용할까요?")))) {
              box.checked = false;
              return;
            }
            void runDeviceAction(device.id, () => api.setHostAccess(device.id, box.checked));
          });
          label.append(box, el("span", "", uiText("PC 관리 및 터미널 허용")));
          copy.append(label);
        }
        const revokeBtn = el("button", "button button-compact button-danger remote-revoke-btn", uiText("연결 해제"));
        revokeBtn.type = "button";
        revokeBtn.dataset.deviceId = device.id;
        revokeBtn.disabled = busy || status.readOnly || revokingIds.has(device.id) || typeof api?.revoke !== "function";
        revokeBtn.addEventListener("click", () => void runDeviceAction(device.id, () => api.revoke(device.id)));
        row.append(copy, revokeBtn);
        list.append(row);
      }

      devicesHost.replaceChildren(head, list);
    }

    function render() {
      if (disposed) return;
      const supported = Boolean(api && typeof api.getStatus === "function");
      if (toggleEl) {
        toggleEl.checked = status.enabled;
        toggleEl.disabled = !supported || busy || status.readOnly;
      }
      if (summaryEl) summaryEl.textContent = headlineText();
      if (openDesktopEl) openDesktopEl.disabled = status.readOnly || typeof api?.openDesktop !== "function";
      renderDisableDialog();
      renderStatusArea();
      renderPairingArea();
      renderDevicesArea();
    }

    async function runEnable() {
      if (disposed || busy || typeof api?.enable !== "function") return;
      busy = true;
      localError = "";
      render();
      try {
        const res = await api.enable();
        if (disposed) return;
        applyPayload(res);
        if (res?.ok === false) showError(localError);
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("원격 접속을 켜지 못했어요.");
        showError(localError);
      } finally {
        busy = false;
        if (!disposed) render();
      }
    }

    async function runDisable(forgetDevices) {
      if (disposed || busy || typeof api?.disable !== "function") return;
      busy = true;
      localError = "";
      render();
      try {
        const res = await api.disable({ forgetDevices: Boolean(forgetDevices) });
        if (disposed) return;
        applyPayload(res);
        if (res?.ok === false) showError(localError);
        else {
          showDisableConfirm = false;
          forgetDevicesChecked = false;
        }
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("원격 접속을 끄지 못했어요.");
        showError(localError);
      } finally {
        busy = false;
        if (!disposed) render();
      }
    }

    async function runStartPairing() {
      if (disposed || busy || typeof api?.startPairing !== "function") return;
      busy = true;
      copyState = "";
      localError = "";
      render();
      try {
        const res = await api.startPairing();
        if (disposed) return;
        applyPayload(res);
        if (res?.ok === false) showError(localError);
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("짝짓기 코드를 만들지 못했어요.");
        showError(localError);
      } finally {
        busy = false;
        if (!disposed) render();
      }
    }

    async function runCancelPairing() {
      if (disposed || busy || typeof api?.cancelPairing !== "function") return;
      busy = true;
      copyState = "";
      localError = "";
      render();
      try {
        const res = await api.cancelPairing();
        if (disposed) return;
        applyPayload(res);
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("짝짓기를 취소하지 못했어요.");
      } finally {
        busy = false;
        if (!disposed) render();
      }
    }

    async function runDeviceAction(deviceId, action) {
      if (disposed || revokingIds.has(deviceId)) return;
      revokingIds.add(deviceId);
      localError = "";
      render();
      try {
        const res = await action();
        if (disposed) return;
        applyPayload(res);
        if (res?.ok === false) showError(localError);
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("설정을 변경하지 못했어요.");
        showError(localError);
      } finally {
        revokingIds.delete(deviceId);
        if (!disposed) render();
      }
    }

    async function runOpenLogin() {
      if (disposed || typeof api?.openLogin !== "function") return;
      try {
        const res = await api.openLogin();
        if (disposed) return;
        if (res?.ok === false) {
          localError = res.error || uiText("로그인 주소를 열지 못했어요.");
          showError(localError);
          render();
        }
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("로그인 주소를 열지 못했어요.");
        showError(localError);
        render();
      }
    }

    async function reload() {
      if (disposed || typeof api?.getStatus !== "function") {
        render();
        return;
      }
      try {
        const res = await api.getStatus();
        if (disposed) return;
        applyPayload(res);
      } catch (error) {
        if (disposed) return;
        localError = error?.message || uiText("원격 접속 상태를 확인하지 못했어요.");
      }
      render();
    }

    openDesktopEl?.addEventListener("click", async () => {
      try {
        const result = await api.openDesktop();
        if (result?.ok === false) showError(result.error);
      } catch (error) {
        showError(error?.message || uiText("원격 창을 열지 못했어요."));
      }
    });
    toggleEl?.addEventListener("change", () => {
      if (busy) {
        render();
        return;
      }
      if (toggleEl.checked && !status.enabled) {
        void runEnable();
      } else if (!toggleEl.checked && status.enabled) {
        if (status.devices.length > 0) {
          showDisableConfirm = true;
          forgetDevicesChecked = false;
          render();
        } else {
          void runDisable(false);
        }
      }
    });

    const unsubscribe = typeof api?.onStatus === "function"
      ? api.onStatus((next) => {
        if (disposed) return;
        applyPayload(next);
        render();
      })
      : () => {};

    render();
    void reload();

    return {
      reload,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        stopCountdown();
        if (typeof unsubscribe === "function") unsubscribe();
      },
    };
  }

  return {
    formatCountdown,
    formatCode,
    normalizeRemoteStatus,
    mountRemoteAccessSettings,
  };
});
