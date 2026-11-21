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

const PORT = Number(process.env.PORT || 3000);
const AUTH_DIR = path.resolve("sessions/main");
const CREDS_FILE = path.join(AUTH_DIR, "creds.json");

let sock = null;
let socketConnected = false;
let latestQrDataUrl = null;
let latestPairingCode = null;
let statusText = "جاري تهيئة الاتصال...";
let botProcess = null;
let botHandedOff = false;
let isClosingSocket = false;
let retryTimer = null;

function hasSavedSession() {
  try {
    return fs.existsSync(CREDS_FILE) && fs.statSync(CREDS_FILE).size > 0;
  } catch {
    return false;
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

function scheduleRetry(fn, delay) {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(fn, delay);
}

async function closePairingSocket() {
  if (isClosingSocket) return;
  isClosingSocket = true;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  const current = sock;
  sock = null;
  socketConnected = false;
  if (current) {
    try {
      current.ev.removeAllListeners("connection.update");
      current.ev.removeAllListeners("creds.update");
    } catch (_) {}
    try {
      if (typeof current.end === "function") {
        current.end(undefined);
      }
    } catch (_) {}
  }
  isClosingSocket = false;
}

function startBotOnce() {
  if (botProcess || !fs.existsSync("index.js")) return;
  botHandedOff = true;
  statusText = "البوت الرئيسي يعمل الآن";

  const childEnv = {
    ...process.env,
    BOT_CHILD_PROCESS: "1",
    PORT: String(PORT + 1),
  };

  botProcess = spawn(process.execPath, ["index.js"], {
    stdio: "inherit",
    env: childEnv,
    cwd: process.cwd(),
  });

  botProcess.on("exit", (code) => {
    botProcess = null;
    if (!hasSavedSession()) {
      botHandedOff = false;
      statusText = "تم فصل الجلسة، أعد الربط";
      scheduleRetry(initSocket, 2000);
    } else {
      statusText = `إعادة تشغيل البوت (${code ?? 0})...`;
      scheduleRetry(startBotOnce, 2500);
    }
  });
}

async function initSocket() {
  if (botHandedOff || botProcess || isClosingSocket) return;

  if (hasSavedSession()) {
    statusText = "تم العثور على جلسة محفوظة، جاري تشغيل البوت...";
    startBotOnce();
    return;
  }

  try {
    socketConnected = false;
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();

    sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      browser: Browsers.ubuntu("Chrome"),
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
      if (botHandedOff || isClosingSocket) return;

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
        botHandedOff = true;
        statusText = "تم الربط! جاري تسليم الجلسة للبوت...";
        try {
          await saveCreds();
        } catch (_) {}
        await closePairingSocket();
        setTimeout(() => {
          startBotOnce();
        }, 1500);
        return;
      }

      if (connection === "close") {
        socketConnected = false;
        if (botHandedOff || isClosingSocket) return;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        statusText = loggedOut ? "تم تسجيل الخروج" : "إعادة الاتصال...";
        if (!loggedOut) {
          scheduleRetry(initSocket, 2500);
        }
      }
    });
  } catch (e) {
    socketConnected = false;
    if (botHandedOff || isClosingSocket) return;
    statusText = `خطأ: ${e.message}`;
    scheduleRetry(initSocket, 4000);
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
      max-width: 320px;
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
      <button type="button" class="tab active" id="tabCode" onclick="setMode('code')">الكود</button>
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
    function setMode(m) {
      mode = m;
      document.getElementById("tabCode").classList.toggle("active", m === "code");
      document.getElementById("tabQr").classList.toggle("active", m === "qr");
      document.getElementById("codePanel").style.display = m === "code" ? "block" : "none";
      document.getElementById("qrPanel").style.display = m === "qr" ? "block" : "none";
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
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    return res.end(
      JSON.stringify({
        status: statusText,
        qr: latestQrDataUrl,
        pairingCode: latestPairingCode,
      })
    );
  }
  if (req.method === "POST" && req.url === "/api/pair") {
    let body = "";
    req.on("data", (ch) => (body += ch));
    req.on("end", async () => {
      try {
        const clean = String(JSON.parse(body || "{}").phone || "").replace(
          /[^0-9]/g,
          ""
        );
        if (clean.length < 7) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
          return res.end(JSON.stringify({ error: "رقم غير صالح" }));
        }
        if (!sock || typeof sock.requestPairingCode !== "function" || !socketConnected) {
          res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
          return res.end(JSON.stringify({ error: "الاتصال غير جاهز بعد، انتظر ثواني" }));
        }
        const rawCode = await sock.requestPairingCode(clean);
        const formattedCode =
          String(rawCode || "")
            .replace(/[^A-Za-z0-9]/g, "")
            .toUpperCase()
            .match(/.{1,4}/g)
            ?.join("-") || String(rawCode || "");
        latestPairingCode = formattedCode;
        statusText = `تم إنشاء الكود للرقم +${clean}`;
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, code: formattedCode }));
      } catch (e) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(htmlPage);
});

if (process.env.BOT_CHILD_PROCESS !== "1") {
  server.listen(PORT, () => {
    console.log(`PAIR_WEB_RUNNING on http://localhost:${PORT}`);
    initSocket();
  });
}