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
            label: `+${entry.name}`, connected: Boolean(live?.connected \vert{}\vert{} proc \vert{}\vert{} hasCreds), }); } } } } catch (_) {} return numbers; }  function safeCloseSocket(targetSock) { if (!targetSock) return; try { targetSock.ev?.removeAllListeners?.("connection.update"); targetSock.ev?.removeAllListeners?.("creds.update"); } catch (_) {} try { if (typeof targetSock.end === "function") { targetSock.end(undefined); } } catch (_) {} try { if (targetSock.ws && typeof targetSock.ws.close === "function") { targetSock.ws.close(); } } catch (_) {} }  function spawnBotForSession(sessionId, sessionDir, { requireCreds = false } = {}) { if (!fs.existsSync("index.js")) return; if (requireCreds && !hasValidCreds(sessionDir)) return;  if (sessionId === "main") { if (mainBotStarted) return; const sinceLastExit = Date.now() - lastMainExitAt; if (lastMainExitAt > 0 && sinceLastExit < RESPAWN_COOLDOWN_MS) return;  mainBotStarted = true; mainBotHandedOff = true; statusText = "كود"; const ch = spawn(process.execPath, ["index.js"], { stdio: "inherit", env: { ...process.env, SESSION_ID: "main", SESSION_DIR: sessionDir, }, cwd: process.cwd(), }); ch.on("exit", (code, signal) => { console.error("[CHILD EXIT]", { sessionId, code, signal }); lastMainExitAt = Date.now(); mainBotStarted = false; mainBotHandedOff = false; statusText = "كود"; if (hasValidCreds(MAIN_AUTH_DIR)) { setTimeout(() => { spawnBotForSession("main", MAIN_AUTH_DIR, { requireCreds: true }); }, RESPAWN_COOLDOWN_MS); } else { scheduleMainInit(2500); } }); return; }  if (extraBotProcesses.has(sessionId)) return; const prevExit = extraLastExitAt.get(sessionId) \vert{}\vert{} 0; if (prevExit > 0 && Date.now() - prevExit < RESPAWN_COOLDOWN_MS) return;  const ch = spawn(process.execPath, ["index.js"], { stdio: "inherit", env: { ...process.env, SESSION_ID: sessionId, SESSION_DIR: sessionDir, PHONE_NUMBER: sessionId, }, cwd: process.cwd(), }); extraBotProcesses.set(sessionId, ch); ch.on("exit", (code, signal) => { console.error("[CHILD EXIT]", { sessionId, code, signal }); extraLastExitAt.set(sessionId, Date.now()); extraBotProcesses.delete(sessionId); }); }  function scheduleMainInit(delayMs = 3000) { if (mainBotHandedOff \vert{}\vert{} mainBotStarted) return; if (mainInitTimer) clearTimeout(mainInitTimer); mainInitTimer = setTimeout(() => { mainInitTimer = null; initSocket().catch(() => {}); }, delayMs); }  async function startExtraQrSession(_retry = 0) { if (qrStartPromise && _retry === 0) { return qrStartPromise; }  const run = async () => { if (extraQrSession?.sock) { safeCloseSocket(extraQrSession.sock); }  const tempId = extraQrSession?.id \vert{}\vert{} `qr_${Date.now()}`;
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
      width: 100