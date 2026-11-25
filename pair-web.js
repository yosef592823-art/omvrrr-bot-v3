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

fs.mkdirSync(MAIN_AUTH_DIR, { recursive: true });

let sock = null;
let socketConnected = false;
let latestQrDataUrl = null;
let latestPairingCode = null;
let activePhone = null;
let statusText = "جاهز لطلب كود الربط";
let mainBotStarted = false;
let mainBotHandedOff = false;

let extraQrSession = null;
const extraSessions = new Map();
const extraBotProcesses = new Map();

function sanitizePhone(input) {
  return String(input || "").replace(/[^0-9]/g, "");
}

function formatPairingCode(rawCode) {
  const cleaned = String(rawCode || "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase();
  if (!cleaned) return "";
  return cleaned.match(/.{1,4}/g)?.join("-") || cleaned;
}

function listSavedNumbers() {
  const numbers = [];
  try {
    if (fs.existsSync(path.join(MAIN_AUTH_DIR, "creds.json"))) {
      numbers.push({
        id: "main",
        label: "MAIN",
        connected: Boolean(socketConnected || mainBotStarted || mainBotHandedOff),
      });
    }
    const entries = fs.readdirSync(BASE_SESSIONS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== "main" && /^\d{7,}$/.test(entry.name)) {
        const hasCreds = fs.existsSync(path.join(BASE_SESSIONS_DIR, entry.name, "creds.json"));
        const live = extraSessions.get(entry.name);
        const proc = extraBotProcesses.get(entry.name);
        numbers.push({
          id: entry.name,
          label: `+${entry.name}`,
          connected: Boolean(live?.connected || proc || hasCreds),
        });
      }
    }
  } catch (_) {}
  return numbers;
}

function spawnBotForSession(sessionId, sessionDir) {
  if (!fs.existsSync("index.js")) return;
  if (sessionId === "main") {
    if (mainBotStarted) return;
    mainBotStarted = true;
    mainBotHandedOff = true;
    statusText = "تم الربط! جاري تشغيل البوت...";
    const ch = spawn(process.execPath, ["index.js"], {
      stdio: "inherit",
      env: {
        ...process.env,
        SESSION_ID: "main",
        SESSION_DIR: sessionDir,
      },
      cwd: process.cwd(),
    });
    ch.on("exit", (code) => {
      mainBotStarted = false;
      statusText = `توقف البوت (${code})`;
    });
    return;
  }

  if (extraBotProcesses.has(sessionId)) return;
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
  ch.on("exit", () => {
    extraBotProcesses.delete(sessionId);
  });
}

async function startExtraQrSession() {
  if (extraQrSession?.sock) {
    try {
      if (typeof extraQrSession.sock.end === "function") extraQrSession.sock.end(undefined);
    } catch (_) {}
  }

  const tempId = `qr_${Date.now()}`;
  const dir = path.join(BASE_SESSIONS_DIR, tempId);
  fs.mkdirSync(dir, { recursive: true });

  const qrState = {
    id: tempId,
    dir,
    sock: null,
    qr: null,
    status: "جاري توليد الباركود...",
  };
  extraQrSession = qrState;

  const { state, saveCreds } = await useMultiFileAuthState(dir);
  const { version } = await fetchLatestBaileysVersion();

  const qrSock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    browser: Browsers.macOS("Desktop"),
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  qrState.sock = qrSock;
  qrSock.ev.on("creds.update", saveCreds);

  qrSock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (extraQrSession !== qrState) return;

    if (qr) {
      qrState.qr = await QRCode.toDataURL(qr);
      qrState.status = "جاهز لمسح الباركود";
    }

    if (connection === "open") {
      qrState.qr = null;
      qrState.status = "تم الربط! جاري تشغيل البوت...";
      try {
        await saveCreds();
      } catch (_) {}
      const meNum = String(qrSock.user?.id || "").split(":")[0].split("@")[0];
      const finalId = meNum && /^\d{7,}$/.test(meNum) ? meNum : tempId;
      const finalDir = path.join(BASE_SESSIONS_DIR, finalId);
      try {
        if (typeof qrSock.end === "function") qrSock.end(undefined);
      } catch (_) {}
      try {
        if (finalId !== tempId && fs.existsSync(dir)) {
          fs.cpSync(dir, finalDir, { recursive: true });
          fs.rmSync(dir, { recursive: true, force: true });
        }
      } catch (_) {}
      extraQrSession = null;
      setTimeout(() => {
        spawnBotForSession(finalId, finalDir);
      }, 1500);
    }

    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut;
      if (loggedOut) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch (_) {}
        extraQrSession = null;
      } else if (qrState.qr) {
        setTimeout(() => {
          if (extraQrSession === qrState) startExtraQrSession().catch(() => {});
        }, 2500);
      }
    }
  });
}

async function startExtraNumberSession(phone) {
  const clean = sanitizePhone(phone);
  if (clean.length < 7) {
    throw new Error("رقم غير صالح");
  }
  const dir = path.join(BASE_SESSIONS_DIR, clean);
  fs.mkdirSync(dir, { recursive: true });

  if (extraSessions.has(clean)) {
    const existing = extraSessions.get(clean);
    if (existing.sock) {
      try {
        if (typeof existing.sock.end === "function") existing.sock.end(undefined);
      } catch (_) {}
    }
  }

  const entry = {
    phone: clean,
    sock: null,
    connected: false,
    qr: null,
    pairingCode: null,
    waitingPairingInput: false,
    status: "جاري إنشاء كود الربط...",
  };
  extraSessions.set(clean, entry);
  activePhone = clean;

  const { state, saveCreds } = await useMultiFileAuthState(dir);
  const { version } = await fetchLatestBaileysVersion();

  const extraSock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    browser: Browsers.macOS("Desktop"),
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  entry.sock = extraSock;
  extraSock.ev.on("creds.update", saveCreds);

  extraSock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (connection === "connecting") {
      entry.connected = true;
      if (!entry.pairingCode) {
        entry.status = "جاهز لطلب كود الربط";
      }
    }
    if (qr) {
      entry.connected = true;
      entry.qr = await QRCode.toDataURL(qr);
      if (!entry.pairingCode) {
        entry.status = "جاهز لمسح الباركود";
      }
    }
    if (connection === "open") {
      entry.connected = true;
      entry.waitingPairingInput = false;
      entry.qr = null;
      entry.pairingCode = null;
      entry.status = "تم الربط! جاري تشغيل البوت...";
      try {
        await saveCreds();
      } catch (_) {}
      try {
        if (typeof extraSock.end === "function") extraSock.end(undefined);
      } catch (_) {}
      setTimeout(() => {
        spawnBotForSession(clean, dir);
      }, 1500);
    }
    if (connection === "close") {
      entry.connected = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut;
      if (loggedOut) {
        entry.waitingPairingInput = false;
        entry.status = "تم تسجيل الخروج";
        return;
      }
      if (entry.waitingPairingInput) {
        entry.status = `أدخل الكود ${entry.pairingCode} في واتساب الآن`;
        return;
      }
      entry.status = "جاري الاتصال...";
      setTimeout(() => {
        startExtraNumberSession(clean).catch(() => {});
      }, 3000);
    }
  });

  await new Promise((r) => setTimeout(r, 3500));
  if (typeof extraSock.requestPairingCode === "function") {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const rawCode = await extraSock.requestPairingCode(clean);
        const formattedCode = formatPairingCode(rawCode);
        if (!formattedCode) throw new Error("لم يتم إرجاع كود صحيح");
        entry.pairingCode = formattedCode;
        entry.waitingPairingInput = true;
        entry.status = `أدخل الكود ${formattedCode} في واتساب`;
        latestPairingCode = formattedCode;
        statusText = `أدخل الكود ${formattedCode} في واتساب`;
        return formattedCode;
      } catch (err) {
        if (attempt === 3) throw err;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }
  throw new Error("تعذر طلب كود الاقتران لهذا الرقم");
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
  if (!current) return;
  try {
    current.ev.removeAllListeners("connection.update");
    current.ev.removeAllListeners("creds.update");
  } catch (_) {}
  try {
    if (typeof current.end === "function") {
      current.end(undefined);
    }
  } catch (_) {}
  try {
    if (current.ws && typeof current.ws.close === "function") {
      current.ws.close();
    }
  } catch (_) {}
}

async function initSocket() {
  if (mainBotHandedOff || mainBotStarted) return;
  try {
    socketConnected = false;
    const { state, saveCreds } = await useMultiFileAuthState(MAIN_AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();

    sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      browser: Browsers.macOS("Desktop"),
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
      if (mainBotHandedOff) return;

      if (connection === "connecting") {
        socketConnected = true;
        statusText = "جاهز لطلب كود الربط";
      }

      if (qr) {
        socketConnected = true;
        latestQrDataUrl = await QRCode.toDataURL(qr);
        if (!latestPairingCode) {
          statusText = "جاهز للربط بالكود أو الباركود";
        }
      }

      if (connection === "open") {
        latestQrDataUrl = null;
        latestPairingCode = null;
        statusText = "جاهز لطلب كود الربط";
        try {
          await saveCreds();
        } catch (_) {}
        await closePairingSocket();
        setTimeout(() => {
          spawnBotForSession("main", MAIN_AUTH_DIR);
        }, 1500);
        return;
      }

      if (connection === "close") {
        socketConnected = false;
        if (mainBotHandedOff) return;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        statusText = loggedOut ? "تم تسجيل الخروج" : "جاري الاتصال...";
        if (!loggedOut) {
          setTimeout(initSocket, 2500);
        }
      }
    });
  } catch (e) {
    socketConnected = false;
    if (mainBotHandedOff) return;
    statusText = `خطأ: ${e.message}`;
    setTimeout(initSocket, 4000);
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
    <div class="status" id="status">جاري التحميل...</div>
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
      <div class="qr-hint" id="qrHint">بانتظار توليد الباركود...</div>
      <img class="qr" id="qrImg" alt="QR Code" />
    </div>
  </div>
  <script>
    let mode = "code";
    let qrRequestedOnce = false;
    function setMode(m) {
      mode = m;
      document.getElementById("tabCode").classList.toggle("active", m === "code");
      document.getElementById("tabQr").classList.toggle("active", m === "qr");
      document.getElementById("codePanel").style.display = m === "code" ? "block" : "none";
      document.getElementById("qrPanel").style.display = m === "qr" ? "block" : "none";
      if (m === "qr" && !qrRequestedOnce) {
        qrRequestedOnce = true;
        fetch("/api/qr", { method: "POST" }).catch(() => {});
      }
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
        const d = await r.json();
        if (!r.ok) alert(d.error || "تعذر إنشاء الكود");
        await refreshState();
      } finally {
        btn.disabled = false;
        btn.innerText = "طلب كود الربط";
      }
    }
    async function refreshState() {
      try {
        const r = await fetch("/api/state");
        const d = await r.json();
        document.getElementById("status").innerText = d.status;
        const cb = document.getElementById("codeBox");
        if (d.pairingCode) {
          cb.style.display = "block";
          cb.innerText = d.pairingCode;
        } else {
          cb.style.display = "none";
        }
        const qi = document.getElementById("qrImg");
        const qh = document.getElementById("qrHint");
        if (d.qr) {
          qi.style.display = "block";
          qi.src = d.qr;
          qh.style.display = "none";
        } else {
          qi.style.display = "none";
          qh.style.display = "block";
        }
      } catch (_) {}
    }
    refreshState();
    setInterval(refreshState, 2000);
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
    const activeExtra = activePhone ? extraSessions.get(activePhone) : null;
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    return res.end(
      JSON.stringify({
        status: extraQrSession?.status || activeExtra?.status || statusText,
        qr: extraQrSession?.qr || activeExtra?.qr || latestQrDataUrl,
        pairingCode: activeExtra?.pairingCode || latestPairingCode,
        sessions: listSavedNumbers(),
      })
    );
  }
  if (req.method === "POST" && req.url === "/api/qr") {
    startExtraQrSession()
      .then(() => {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true }));
      })
      .catch((e) => {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: e.message }));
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

        if (
          sock &&
          typeof sock.requestPairingCode === "function" &&
          socketConnected &&
          !fs.existsSync(path.join(MAIN_AUTH_DIR, "creds.json"))
        ) {
          const rawCode = await sock.requestPairingCode(clean);
          const formattedCode = formatPairingCode(rawCode);
          latestPairingCode = formattedCode;
          activePhone = null;
          statusText = `أدخل الكود ${formattedCode} في واتساب`;
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          return res.end(JSON.stringify({ ok: true, code: formattedCode }));
        }

        const code = await startExtraNumberSession(clean);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ ok: true, code, multiSession: true }));
      } catch (e) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(htmlPage);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`PAIR_WEB_RUNNING on http://0.0.0.0:${PORT}`);
  initSocket();
  for (const s of listSavedNumbers()) {
    if (s.id !== "main" && /^\d{7,}$/.test(s.id)) {
      spawnBotForSession(s.id, path.join(BASE_SESSIONS_DIR, s.id));
    }
  }
});