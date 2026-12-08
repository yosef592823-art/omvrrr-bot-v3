process.on("unhandledRejection", (e) => console.error("[PAIR_WEB UNHANDLED_REJECTION]", e));
process.on("uncaughtException", (e) => console.error("[PAIR_WEB UNCAUGHT]", e));

import http from "http";
import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import makeWASocket, {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  Browsers,
} from "@whiskeysockets/baileys";
import QRCode from "qrcode";

const PORT = Number(process.env.PORT || 8080);
const BASE_SESSIONS_DIR = path.resolve("sessions");
const MAIN_AUTH_DIR = path.join(BASE_SESSIONS_DIR, "main");
const CODE_TTL_MS = 45000;
const RESPAWN_COOLDOWN_MS = 10000;
const WA_BROWSER = Browsers.ubuntu("Chrome");

fs.mkdirSync(MAIN_AUTH_DIR, { recursive: true });

let sock = null;
let socketConnected = false;
let mainInitTimer = null;
let mainStarting = false;

let latestQrDataUrl = null;
let latestPairingCode = null;
let latestPairingExpiresAt = 0;
let activePhone = null;
let statusText = "كود";
let mainBotStarted = false;
let mainBotHandedOff = false;
let lastMainExitAt = 0;

let extraQrSession = null;
let qrStartPromise = null;
const pairLocks = new Map();
const extraSessions = new Map();
const extraBotProcesses = new Map();
const extraLastExitAt = new Map();

function createSocketConfig(version, state) {
  return {
    version,
    auth: state,
    printQRInTerminal: false,
    browser: WA_BROWSER,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    keepAliveIntervalMs: 15000,
  };
}

function hasValidCreds(dir) {
  try {
    if (!fs.existsSync(dir)) return false;

    const authDbPath = path.join(dir, "auth.db");
    if (fs.existsSync(authDbPath)) {
      const stat = fs.statSync(authDbPath);
      if (stat && stat.isFile() && stat.size > 0) {
        return true;
      }
    }

    const credsPath = path.join(dir, "creds.json");
    if (fs.existsSync(credsPath)) {
      const raw = fs.readFileSync(credsPath, "utf8");
      if (!raw || !raw.trim()) return false;
      const parsed = JSON.parse(raw);
      return Boolean(parsed && typeof parsed === "object" && (parsed.me || parsed.registered !== undefined));
    }

    return false;
  } catch (_) {
    return false;
  }
}

function sanitizePhone(raw) {
  return String(raw || "").replace(/\D/g, "");
}

function formatPairingCode(code) {
  const clean = String(code || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return clean || null;
}

function cleanDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {}
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (_) {}
}

function getStatusCode(lastDisconnect) {
  return (
    lastDisconnect?.error?.output?.statusCode ||
    lastDisconnect?.error?.statusCode ||
    lastDisconnect?.error?.data?.statusCode ||
    null
  );
}

function setPairingCodeValue(code, phone = null) {
  latestPairingCode = code || null;
  latestPairingExpiresAt = code ? Date.now() + CODE_TTL_MS : 0;
  if (phone) activePhone = phone;
}

function clearPairingCodeValue() {
  latestPairingCode = null;
  latestPairingExpiresAt = 0;
  if (activePhone && extraSessions.has(activePhone)) {
    const entry = extraSessions.get(activePhone);
    if (entry) entry.pairingCode = null;
  }
}

function consumeCurrentPairingCode() {
  if (!latestPairingCode) return null;
  if (Date.now() > latestPairingExpiresAt) {
    clearPairingCodeValue();
    return null;
  }
  return latestPairingCode;
}

function listSavedNumbers() {
  const numbers = [];
  try {
    if (hasValidCreds(MAIN_AUTH_DIR)) {
      numbers.push({
        id: "main",
        label: "MAIN",
        connected: Boolean(socketConnected || mainBotStarted || mainBotHandedOff),
      });
    }
    const entries = fs.readdirSync(BASE_SESSIONS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== "main" && /^\d{7,}$/.test(entry.name)) {
        const sessionPath = path.join(BASE_SESSIONS_DIR, entry.name);
        const hasCreds = hasValidCreds(sessionPath);
        const live = extraSessions.get(entry.name);
        const proc = extraBotProcesses.get(entry.name);
        if (hasCreds || live || proc) {
          numbers.push({
            id: entry.name,
            label: `+${entry.name}`,
            connected: Boolean(live?.connected || proc || hasCreds),
          });
        }
      }
    }
  } catch (_) {}
  return numbers;
}

function safeCloseSocket(targetSock) {
  if (!targetSock) return;
  try {
    targetSock.ev?.removeAllListeners?.("connection.update");
    targetSock.ev?.removeAllListeners?.("creds.update");
  } catch (_) {}
  try {
    if (typeof targetSock.end === "function") {
      targetSock.end(undefined);
    }
  } catch (_) {}
  try {
    if (targetSock.ws && typeof targetSock.ws.close === "function") {
      targetSock.ws.close();
    }
  } catch (_) {}
}

function spawnBotForSession(sessionId, sessionDir, { requireCreds = false } = {}) {
  if (!fs.existsSync("index.js")) return;
  if (requireCreds && !hasValidCreds(sessionDir)) return;

  if (sessionId === "main") {
    if (mainBotStarted) return;
    const sinceLastExit = Date.now() - lastMainExitAt;
    if (lastMainExitAt > 0 && sinceLastExit < RESPAWN_COOLDOWN_MS) return;

    mainBotStarted = true;
    mainBotHandedOff = true;
    statusText = "كود";
    const ch = spawn(process.execPath, ["index.js"], {
      stdio: "inherit",
      env: {
        ...process.env,
        SESSION_ID: "main",
        SESSION_DIR: sessionDir,
      },
      cwd: process.cwd(),
    });
    ch.on("exit", (code, signal) => {
      console.error("[CHILD EXIT]", { sessionId, code, signal });
      lastMainExitAt = Date.now();
      mainBotStarted = false;
      mainBotHandedOff = false;
      statusText = "كود";
      if (hasValidCreds(MAIN_AUTH_DIR)) {
        setTimeout(() => {
          spawnBotForSession("main", MAIN_AUTH_DIR, { requireCreds: true });
        }, RESPAWN_COOLDOWN_MS);
      } else {
        scheduleMainInit(2500);
      }
    });
    return;
  }

  if (extraBotProcesses.has(sessionId)) return;
  const prevExit = extraLastExitAt.get(sessionId) || 0;
  if (prevExit > 0 && Date.now() - prevExit < RESPAWN_COOLDOWN_MS) return;

  const ch = spawn(process.execPath, ["index.js"], {
    stdio: "inherit",
    env: {
      ...process.env,
      SESSION_ID: sessionId,
      SESSION_DIR: sessionDir,
      PHONE_NUMBER: sessionId,
    },
    cwd: process.cwd(),
  });
  extraBotProcesses.set(sessionId, ch);
  ch.on("exit", (code, signal) => {
    console.error("[CHILD EXIT]", { sessionId, code, signal });
    extraLastExitAt.set(sessionId, Date.now());
    extraBotProcesses.delete(sessionId);
  });
}

function scheduleMainInit(delayMs = 3000) {
  if (mainBotHandedOff || mainBotStarted) return;
  if (mainInitTimer) clearTimeout(mainInitTimer);
  mainInitTimer = setTimeout(() => {
    mainInitTimer = null;
    initSocket().catch(() => {});
  }, delayMs);
}

async function startExtraQrSession(_retry = 0) {
  if (qrStartPromise && _retry === 0) {
    return qrStartPromise;
  }

  const run = async () => {
    if (extraQrSession?.sock) {
      safeCloseSocket(extraQrSession.sock);
    }

    const tempId = extraQrSession?.id || `qr_${Date.now()}`;
    const dir = path.join(BASE_SESSIONS_DIR, tempId);
    fs.mkdirSync(dir, { recursive: true });

    const qrState = {
      id: tempId,
      dir,
      sock: null,
      qr: null,
      status: "باركود",
      restarting: false,
    };
    extraQrSession = qrState;

    const { state, saveCreds } = await useMultiFileAuthState(dir);
    const { version } = await fetchLatestBaileysVersion();

    const qrSock = makeWASocket(createSocketConfig(version, state));

    qrState.sock = qrSock;
    qrSock.ev.on("creds.update", saveCreds);

    qrSock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
      if (extraQrSession !== qrState) return;

      if (qr) {
        try {
          qrState.qr = await QRCode.toDataURL(qr);
          qrState.status = "باركود";
        } catch (_) {}
      }

      if (connection === "open") {
        qrState.qr = null;
        qrState.restarting = false;
        qrState.status = "باركود";
        try {
          await saveCreds();
          await new Promise((r) => setTimeout(r, 2500));
          await saveCreds();
        } catch (_) {}
        const meNum = String(qrSock.user?.id || "").split(":")[0].split("@")[0];
        const finalId = meNum && /^\d{7,}$/.test(meNum) ? meNum : tempId;
        const finalDir = path.join(BASE_SESSIONS_DIR, finalId);
        try {
          if (finalId !== tempId && fs.existsSync(dir)) {
            fs.cpSync(dir, finalDir, { recursive: true });
            fs.rmSync(dir, { recursive: true, force: true });
          }
        } catch (_) {}
        extraQrSession = null;
        spawnBotForSession(finalId, finalDir, { requireCreds: true });
        setTimeout(() => {
          safeCloseSocket(qrSock);
        }, 1500);
        return;
      }

      if (connection === "close") {
        const code = getStatusCode(lastDisconnect);
        const loggedOut = code === DisconnectReason.loggedOut;
        if (loggedOut) {
          try {
            fs.rmSync(dir, { recursive: true, force: true });
          } catch (_) {}
          extraQrSession = null;
          return;
        }

        if (!qrState.restarting && _retry < 3) {
          qrState.restarting = true;
          setTimeout(() => {
            if (extraQrSession === qrState) {
              startExtraQrSession(_retry + 1).catch(() => {});
            }
          }, 1800);
        }
      }
    });
  };

  qrStartPromise = run().finally(() => {
    qrStartPromise = null;
  });
  return qrStartPromise;
}

function waitForWsOpen(targetSock, timeoutMs = 25000) {
  return new Promise((resolve) => {
    if (!targetSock) return resolve(false);
    if (targetSock.ws?.readyState === 1) return resolve(true);

    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(interval);
      targetSock.ev?.off?.("connection.update", onUpdate);
      resolve(val);
    };

    const onUpdate = ({ connection }) => {
      if (connection === "open" || targetSock.ws?.readyState === 1) {
        finish(true);
      }
    };

    const interval = setInterval(() => {
      if (targetSock.ws?.readyState === 1) {
        finish(true);
      }
    }, 200);

    const timer = setTimeout(() => {
      finish(Boolean(targetSock.ws?.readyState === 1 || targetSock.user));
    }, timeoutMs);

    targetSock.ev?.on?.("connection.update", onUpdate);
  });
}

async function requestCodeWithRetry(targetSock, phone, attempts = 3) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const opened = await waitForWsOpen(targetSock, 25000);
      if (!opened && targetSock.ws?.readyState !== 1) {
        throw new Error("تعذر فتح اتصال واتساب للرقم");
      }
      await new Promise((r) => setTimeout(r, 2000 + i * 800));
      if (typeof targetSock.requestPairingCode !== "function") {
        throw new Error("تعذر طلب كود الاقتران لهذا الرقم");
      }
      const rawCode = await targetSock.requestPairingCode(phone);
      const formattedCode = formatPairingCode(rawCode);
      if (formattedCode) return formattedCode;
      lastErr = new Error("لم يتم إرجاع كود صحيح");
    } catch (e) {
      lastErr = e;
      console.error("[PAIRING_CODE_ERR]", { phone, attempt: i + 1, message: e?.message || e });
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw lastErr || new Error("Connection Closed");
}

async function startExtraNumberSession(phone, _postPairRestarts = 0, _attempt = 0) {
  const clean = sanitizePhone(phone);
  if (clean.length < 7) {
    throw new Error("رقم غير صالح");
  }
  const dir = path.join(BASE_SESSIONS_DIR, clean);

  const prevEntry = extraSessions.get(clean);
  if (prevEntry?.sock && _postPairRestarts === 0 && _attempt === 0) {
    safeCloseSocket(prevEntry.sock);
  }

  if (_postPairRestarts === 0 && _attempt === 0) {
    cleanDir(dir);
  } else {
    fs.mkdirSync(dir, { recursive: true });
  }

  const entry = {
    phone: clean,
    sock: null,
    connected: false,
    qr: null,
    pairingCode: null,
    waitingPairingInput: _postPairRestarts === 0,
    status: "كود",
  };
  extraSessions.set(clean, entry);
  activePhone = clean;

  const { state, saveCreds } = await useMultiFileAuthState(dir);
  const { version } = await fetchLatestBaileysVersion();

  const extraSock = makeWASocket(createSocketConfig(version, state));

  entry.sock = extraSock;
  extraSock.ev.on("creds.update", saveCreds);

  let earlyClose = false;
  extraSock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (extraSessions.get(clean) !== entry) return;

    if (connection === "connecting") {
      entry.connected = true;
      entry.status = "كود";
    }
    if (qr && _postPairRestarts === 0) {
      entry.connected = true;
      entry.qr = await QRCode.toDataURL(qr);
      if (!entry.pairingCode) {
        entry.status = "باركود";
      }
    }
    if (connection === "open") {
      entry.connected = true;
      entry.waitingPairingInput = false;
      entry.qr = null;
      entry.pairingCode = null;
      entry.status = "كود";
      if (activePhone === clean) clearPairingCodeValue();
      try {
        await saveCreds();
        await new Promise((r) => setTimeout(r, 2500));
        await saveCreds();
      } catch (_) {}
      spawnBotForSession(clean, dir, { requireCreds: true });
      setTimeout(() => {
        safeCloseSocket(extraSock);
      }, 1500);
      return;
    }
    if (connection === "close") {
      entry.connected = false;
      earlyClose = true;
      const code = getStatusCode(lastDisconnect);
      console.error("[EXTRA_CONN_CLOSE]", { phone: clean, code, postPairRestarts: _postPairRestarts });
      const loggedOut = code === DisconnectReason.loggedOut;
      if (loggedOut) {
        entry.waitingPairingInput = false;
        entry.pairingCode = null;
        entry.status = "كود";
        return;
      }

      if (code === 515 && _postPairRestarts < 2) {
        setTimeout(() => {
          if (extraSessions.get(clean) === entry) {
            startExtraNumberSession(clean, _postPairRestarts + 1, 0).catch(() => {});
          }
        }, 2000);
      }
    }
  });

  if (_postPairRestarts > 0) {
    return "";
  }

  try {
    const formattedCode = await requestCodeWithRetry(extraSock, clean, 3);
    entry.pairingCode = formattedCode;
    entry.waitingPairingInput = true;
    entry.status = "كود";
    setPairingCodeValue(formattedCode, clean);
    statusText = "كود";
    return formattedCode;
  } catch (err) {
    safeCloseSocket(extraSock);
    if (_attempt < 1 && (earlyClose || /closed|connection|timeout/i.test(String(err?.message || "")))) {
      await new Promise((r) => setTimeout(r, 2000));
      return startExtraNumberSession(clean, 0, _attempt + 1);
    }
    throw err;
  }
}

function findBg() {
  const f = fs
    .readdirSync(process.cwd())
    .find((x) => /^(bg|صورةويب)\.(jpe?g|png|webp)$/i.test(x));
  if (!f) return null;
  const mime = /png/i.test(f)
    ? "image/png"
    : /webp/i.test(f)
    ? "image/webp"
    : "image/jpeg";
  return { full: path.resolve(f), mime };
}

async function closePairingSocket() {
  const current = sock;
  sock = null;
  socketConnected = false;
  safeCloseSocket(current);
}

async function initSocket() {
  if (mainBotHandedOff || mainBotStarted || mainStarting) return;
  mainStarting = true;
  try {
    if (sock) {
      await closePairingSocket();
    }
    socketConnected = false;
    const { state, saveCreds } = await useMultiFileAuthState(MAIN_AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();

    const currentSock = makeWASocket(createSocketConfig(version, state));

    sock = currentSock;
    currentSock.ev.on("creds.update", saveCreds);

    currentSock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
      if (mainBotHandedOff || sock !== currentSock) return;

      if (connection === "connecting") {
        socketConnected = true;
        statusText = "كود";
      }

      if (qr) {
        socketConnected = true;
        try {
          latestQrDataUrl = await QRCode.toDataURL(qr);
          if (!latestPairingCode) {
            statusText = "باركود";
          }
        } catch (_) {}
      }

      if (connection === "open") {
        latestQrDataUrl = null;
        clearPairingCodeValue();
        statusText = "كود";
        try {
          await saveCreds();
          await new Promise((r) => setTimeout(r, 2500));
          await saveCreds();
        } catch (_) {}
        spawnBotForSession("main", MAIN_AUTH_DIR, { requireCreds: true });
        setTimeout(() => {
          closePairingSocket().catch(() => {});
        }, 1500);
        return;
      }

      if (connection === "close") {
        socketConnected = false;
        if (sock === currentSock) {
          sock = null;
        }
        safeCloseSocket(currentSock);
        if (mainBotHandedOff) return;
        const statusCode = getStatusCode(lastDisconnect);
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        statusText = "كود";
        if (!loggedOut) {
          scheduleMainInit(5000);
        }
      }
    });
  } catch (_) {
    socketConnected = false;
    await closePairingSocket();
    if (mainBotHandedOff) return;
    statusText = "كود";
    scheduleMainInit(6000);
  } finally {
    mainStarting = false;
  }
}

const htmlPage = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>3MUVRR BOT</title>
  <style>
    body {
      font-family: Tahoma, Arial, sans-serif;
      background-color: #111;
      background-image: url('/bg');
      background-position: center;
      background-size: cover;
      background-repeat: no-repeat;
      background-attachment: fixed;
      color: #fff;
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 100vh;
      margin: 0;
      padding: 10px;
      box-sizing: border-box;
    }
    .card {
      background: rgba(153, 27, 27, 0.78);
      border: 1px solid rgba(254, 202, 202, 0.45);
      border-radius: 14px;
      padding: 13px;
      width: 100%;
      max-width: 350px;
      box-shadow: 0 16px 32px rgba(0, 0, 0, 0.5);
      text-align: center;
    }
    h2 {
      margin: 0 0 7px;
      font-size: 16px;
      color: #fef2f2;
    }
    .status {
      background: rgba(69, 10, 10, 0.75);
      padding: 6px 8px;
      border-radius: 8px;
      margin-bottom: 9px;
      font-size: 11.5px;
      color: #fecaca;
    }
    .tabs {
      display: flex;
      gap: 6px;
      margin-bottom: 9px;
    }
    .tab {
      flex: 1;
      padding: 7px;
      border: 1px solid rgba(254, 202, 202, 0.35);
      border-radius: 8px;
      background: rgba(69, 10, 10, 0.65);
      color: #fecaca;
      font-weight: bold;
      font-size: 12px;
      cursor: pointer;
    }
    .tab.active {
      background: #dc2626;
      color: #fff;
      border-color: #fca5a5;
    }
    .box {
      background: rgba(69, 10, 10, 0.68);
      border: 1px solid rgba(254, 202, 202, 0.25);
      border-radius: 10px;
      padding: 9px;
    }
    input {
      width: 100%;
      box-sizing: border-box;
      padding: 8px;
      border-radius: 8px;
      border: 1px solid rgba(254, 202, 202, 0.35);
      background: rgba(24, 24, 27, 0.85);
      color: #fff;
      font-size: 12.5px;
      margin-bottom: 7px;
      text-align: left;
      direction: ltr;
    }
    .btn {
      width: 100%;
      padding: 8px;
      border: none;
      border-radius: 8px;
      background: #ef4444;
      color: #fff;
      font-weight: bold;
      font-size: 12.5px;
      cursor: pointer;
    }
    .btn:hover {
      background: #b91c1c;
    }
    .code-box {
      margin-top: 7px;
      padding: 7px;
      background: rgba(20, 83, 45, 0.92);
      border: 1px solid #4ade80;
      border-radius: 8px;
      font-size: 16px;
      letter-spacing: 3px;
      font-weight: bold;
      color: #f0fdf4;
      display: none;
    }
    .qr-hint {
      font-size: 12px;
      color: #fecaca;
      padding: 12px 4px;
    }
    img.qr {
      width: 140px;
      height: 140px;
      border-radius: 8px;
      background: #fff;
      padding: 5px;
      display: none;
      margin: 0 auto;
    }
  </style>
</head>
<body>
  <div class="card">
    <h2>3MUVRR BOT</h2>
    <div class="status" id="status">كود</div>
    <div class="tabs">
      <button type="button" class="tab active" id="tabCode" onclick="setMode('code')">طلب كود الربط</button>
      <button type="button" class="tab" id="tabQr" onclick="setMode('qr')">الباركود</button>
    </div>
    <div class="box" id="codePanel">
      <input id="phone" type="text" placeholder="رقم الهاتف: 201012345678" />
      <button type="button" class="btn" id="btn" onclick="requestCode()">طلب كود الربط</button>
      <div class="code-box" id="codeBox"></div>
    </div>
    <div class="box" id="qrPanel" style="display:none">
      <div class="qr-hint" id="qrHint">جاري تجهيز الباركود...</div>
      <img class="qr" id="qrImg" alt="QR Code" />
    </div>
  </div>
  <script>
    let mode = "code";
    let qrRequestedOnce = false;
    let hideCodeTimer = null;

    function showCodeOnce(code) {
      const cb = document.getElementById("codeBox");
      if (!code) {
        cb.style.display = "none";
        cb.innerText = "";
        return;
      }
      cb.style.display = "block";
      cb.innerText = code;
      if (hideCodeTimer) clearTimeout(hideCodeTimer);
      hideCodeTimer = setTimeout(() => {
        cb.style.display = "none";
        cb.innerText = "";
      }, 45000);
    }

    async function triggerQrRequest() {
      try {
        await fetch("/api/qr", { method: "POST" });
      } catch (_) {}
    }

    function setMode(m) {
      mode = m;
      document.getElementById("tabCode").classList.toggle("active", m === "code");
      document.getElementById("tabQr").classList.toggle("active", m === "qr");
      document.getElementById("codePanel").style.display = m === "code" ? "block" : "none";
      document.getElementById("qrPanel").style.display = m === "qr" ? "block" : "none";
      document.getElementById("status").innerText = m === "qr" ? "باركود" : "كود";
      if (m === "qr" && !qrRequestedOnce) {
        qrRequestedOnce = true;
        triggerQrRequest();
      }
      refreshQrOnly();
    }

    async function requestCode() {
      const raw = document.getElementById("phone").value.replace(/[^0-9]/g, "");
      if (raw.length < 7) return alert("اكتب رقم هاتف صحيح مع كود الدولة");
      const btn = document.getElementById("btn");
      btn.disabled = true;
      btn.innerText = "جاري الإنشاء...";
      try {
        const r = await fetch("/api/pair", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: raw }),
        });
        const text = await r.text();
        let d = {};
        try { d = JSON.parse(text); } catch (_) {}
        if (!r.ok) {
          alert(d.error || "تعذر إنشاء الكود، حاول مرة أخرى");
        } else if (d.code) {
          showCodeOnce(d.code);
        }
        await refreshQrOnly();
      } catch (_) {
        alert("انقطع الاتصال مؤقتاً، أعد المحاولة");
      } finally {
        btn.disabled = false;
        btn.innerText = "طلب كود الربط";
      }
    }

    async function refreshQrOnly() {
      try {
        const r = await fetch("/api/state", { cache: "no-store" });
        if (!r.ok) return;
        const d = await r.json();
        document.getElementById("status").innerText = mode === "qr" ? "باركود" : "كود";
        const qi = document.getElementById("qrImg");
        const qh = document.getElementById("qrHint");
        if (d.qr) {
          qi.style.display = "block";
          qi.src = d.qr;
          qh.style.display = "none";
        } else {
          qi.style.display = "none";
          qh.style.display = "block";
          qh.innerText = mode === "qr" ? "جاري تجهيز الباركود..." : "باركود";
        }
      } catch (_) {}
    }

    refreshQrOnly();
    setInterval(refreshQrOnly, 2000);
  </script>
</body>
</html>`;

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url.startsWith("/bg")) {
    const bg = findBg();
    if (!bg) {
      res.writeHead(404);
      return res.end("no bg");
    }
    res.writeHead(200, { "Content-Type": bg.mime, "Cache-Control": "no-store" });
    return fs.createReadStream(bg.full).pipe(res);
  }
  if (req.method === "GET" && req.url === "/api/state") {
    const pairingCode = consumeCurrentPairingCode();
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(
      JSON.stringify({
        status: extraQrSession?.status || statusText,
        qr: extraQrSession?.qr || latestQrDataUrl,
        pairingCode,
        sessions: listSavedNumbers(),
      })
    );
  }
  if (req.method === "POST" && req.url === "/api/qr") {
    startExtraQrSession()
      .then(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: true }));
        }
      })
      .catch((e) => {
        if (!res.writableEnded) {
          res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: e.message }));
        }
      });
    return;
  }
  if (req.method === "POST" && req.url === "/api/pair") {
    let body = "";
    req.on("data", (ch) => (body += ch));
    req.on("end", async () => {
      try {
        const clean = sanitizePhone(JSON.parse(body || "{}").phone);
        if (clean.length < 7) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
          return res.end(JSON.stringify({ error: "رقم غير صالح" }));
        }

        if (!pairLocks.get(clean) && sock && typeof sock.requestPairingCode === "function" && socketConnected && !hasValidCreds(MAIN_AUTH_DIR)) {
          pairLocks.set(clean, true);
          await new Promise((r) => setTimeout(r, 2500));
          let rawCode;
          try {
            rawCode = await sock.requestPairingCode(clean);
          } finally {
            pairLocks.delete(clean);
          }
          const formattedCode = formatPairingCode(rawCode);
          setPairingCodeValue(formattedCode, null);
          statusText = "كود";
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          return res.end(JSON.stringify({ ok: true, code: formattedCode }));
        }

        const code = await startExtraNumberSession(clean);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ ok: true, code, multiSession: true }));
      } catch (e) {
        if (!res.writableEnded) {
          res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          return res.end(JSON.stringify({ error: e.message }));
        }
      }
    });
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(htmlPage);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`PAIR_WEB_RUNNING on http://0.0.0.0:${PORT}`);
  initSocket().catch(() => {});
  const extraSaved = listSavedNumbers().filter((s) => s.id !== "main" && /^\d{7,}$/.test(s.id));
  extraSaved.forEach((s, idx) => {
    setTimeout(() => {
      spawnBotForSession(s.id, path.join(BASE_SESSIONS_DIR, s.id), { requireCreds: true });
    }, 2500 * (idx + 1));
  });
});