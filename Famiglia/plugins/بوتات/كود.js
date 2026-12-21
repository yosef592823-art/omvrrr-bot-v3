import makeWASocket, {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  Browsers,
  jidNormalizedUser,
} from "@whiskeysockets/baileys";
import pino from "pino";
import path from "path";
import fs from "fs";

const cooldowns = new Map();
const activePairings = new Map();
const WA_BROWSER = Browsers.ubuntu("Chrome");
const SOCKET_LOGGER = pino({ level: "silent" });
const CODE_TTL_MS = 90000;
const BASE_SESSIONS_DIR = process.env.SESSIONS_ROOT
  ? path.resolve(process.env.SESSIONS_ROOT)
  : path.resolve(fs.existsSync("/app/sessions") ? "/app/sessions" : "sessions");

function normalizePhone(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (/^01[0125]\d{8}$/.test(d)) d = "20" + d;
  return d.length >= 8 ? d : "";
}

function extractPhoneFromJid(jid) {
  if (!jid) return "";
  const str = String(jid);
  if (str.endsWith("@lid")) return "";
  const norm = jidNormalizedUser(str);
  if (norm.endsWith("@lid")) return "";
  const num = norm.split("@")[0].split(":")[0].replace(/\D/g, "");
  return num.length >= 8 ? num : "";
}

async function resolveSenderPhone({ sock, from, sender, senderNum, msg, resolveLid }) {
  const directNum = normalizePhone(senderNum);
  if (directNum) return directNum;

  const candidates = [
    sender,
    msg?.key?.participant,
    msg?.key?.participantAlt,
    msg?.participant,
    !String(from || "").endsWith("@g.us") ? from : "",
    msg?.key?.remoteJid,
    msg?.key?.remoteJidAlt,
  ].filter(Boolean);

  for (const cand of candidates) {
    const direct = extractPhoneFromJid(cand);
    if (direct) return normalizePhone(direct);
  }

  for (const cand of candidates) {
    const norm = jidNormalizedUser(String(cand));
    if (!norm.endsWith("@lid")) continue;

    if (typeof resolveLid === "function") {
      try {
        const resolved = await Promise.race([
          resolveLid(norm),
          new Promise((r) => setTimeout(() => r(norm), 3000)),
        ]);
        const fromResolved = extractPhoneFromJid(resolved);
        if (fromResolved) return normalizePhone(fromResolved);
      } catch (_) {}
    }

    const lidMapping = sock?.signalRepository?.lidMapping;
    if (lidMapping && typeof lidMapping.getPNForLID === "function") {
      try {
        const pn = await Promise.race([
          lidMapping.getPNForLID(norm),
          new Promise((r) => setTimeout(() => r(null), 2500)),
        ]);
        const fromPn = extractPhoneFromJid(pn);
        if (fromPn) return normalizePhone(fromPn);
      } catch (_) {}
    }
  }

  return "";
}

function getStatusCode(lastDisconnect) {
  return (
    lastDisconnect?.error?.output?.statusCode ||
    lastDisconnect?.error?.statusCode ||
    lastDisconnect?.error?.data?.statusCode ||
    null
  );
}

function closeSockSafely(targetSock) {
  if (!targetSock) return;
  try {
    targetSock.ev?.removeAllListeners?.("connection.update");
    targetSock.ev?.removeAllListeners?.("creds.update");
  } catch (_) {}
  try {
    targetSock.end?.(undefined);
  } catch (_) {}
  try {
    targetSock.ws?.close?.();
  } catch (_) {}
}

async function waitForSocketReady(targetSock, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ws = targetSock?.ws;
    if (ws && (ws.readyState === 1 || ws.isOpen)) {
      await new Promise((r) => setTimeout(r, 2500));
      return true;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

function hasCreds(dir) {
  try {
    return (
      fs.existsSync(path.join(dir, "creds.json")) ||
      (fs.existsSync(path.join(dir, "auth.db")) && fs.statSync(path.join(dir, "auth.db")).size > 4096)
    );
  } catch (_) {
    return false;
  }
}

function prepareFreshSessionDir(sessionDir) {
  try {
    if (fs.existsSync(sessionDir) && !hasCreds(sessionDir)) {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    }
  } catch (_) {}
  fs.mkdirSync(sessionDir, { recursive: true });
}

async function attachPairingSocket(phone, sessionDir, stateObj, attempt = 0, requestCode = false) {
  const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
  const { version } = await fetchLatestBaileysVersion();

  const pairSock = makeWASocket({
    version,
    logger: SOCKET_LOGGER,
    printQRInTerminal: false,
    browser: WA_BROWSER,
    auth: state,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    keepAliveIntervalMs: 15000,
  });

  const prevSock = stateObj.sock;
  if (prevSock && prevSock !== pairSock) {
    closeSockSafely(prevSock);
  }
  stateObj.sock = pairSock;
  pairSock.ev.on("creds.update", saveCreds);

  pairSock.ev.on("connection.update", async ({ connection, lastDisconnect }) => {
    if (stateObj.closed || stateObj.sock !== pairSock) return;

    if (connection === "open") {
      stateObj.closed = true;
      clearTimeout(stateObj.timer);
      activePairings.delete(phone);
      try {
        await saveCreds();
        await new Promise((r) => setTimeout(r, 2000));
        await saveCreds();
      } catch (_) {}
      setTimeout(() => closeSockSafely(pairSock), 2000);
      return;
    }

    if (connection === "close") {
      const code = getStatusCode(lastDisconnect);
      closeSockSafely(pairSock);

      if (code === DisconnectReason.loggedOut) {
        stateObj.closed = true;
        clearTimeout(stateObj.timer);
        activePairings.delete(phone);
        try {
          fs.rmSync(sessionDir, { recursive: true, force: true });
        } catch (_) {}
        return;
      }

      const needsRestart = code === DisconnectReason.restartRequired || code === 515;
      if (needsRestart && attempt < 2 && !stateObj.closed && !stateObj.codeRequested) {
        setTimeout(() => {
          if (stateObj.closed) return;
          attachPairingSocket(phone, sessionDir, stateObj, attempt + 1, false).catch(() => {});
        }, 1800);
      }
    }
  });

  if (requestCode) {
    const ready = await waitForSocketReady(pairSock, 20000);
    if (!ready || typeof pairSock.requestPairingCode !== "function") {
      stateObj.closed = true;
      clearTimeout(stateObj.timer);
      activePairings.delete(phone);
      closeSockSafely(pairSock);
      throw new Error("تعذر طلب رمز الاقتران لهذا الرقم.");
    }

    stateObj.codeRequested = true;
    const raw = await pairSock.requestPairingCode(phone);
    const cleanCode = String(raw || "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
    if (!cleanCode) {
      stateObj.closed = true;
      clearTimeout(stateObj.timer);
      activePairings.delete(phone);
      closeSockSafely(pairSock);
      throw new Error("لم يتم إرجاع رمز اقتران من واتساب.");
    }
    return cleanCode;
  }

  return null;
}

async function generateMainPairingCode(phone) {
  const existing = activePairings.get(phone);
  if (existing && !existing.closed && existing.code) {
    return existing.code;
  }

  const sessionDir = path.join(BASE_SESSIONS_DIR, phone);
  prepareFreshSessionDir(sessionDir);

  const stateObj = {
    sock: null,
    closed: false,
    codeRequested: false,
    code: null,
    timer: null,
  };
  activePairings.set(phone, stateObj);

  stateObj.timer = setTimeout(() => {
    if (activePairings.get(phone) === stateObj) {
      stateObj.closed = true;
      activePairings.delete(phone);
      closeSockSafely(stateObj.sock);
    }
  }, CODE_TTL_MS);

  try {
    const code = await attachPairingSocket(phone, sessionDir, stateObj, 0, true);
    stateObj.code = code;
    return code;
  } catch (e) {
    stateObj.closed = true;
    clearTimeout(stateObj.timer);
    activePairings.delete(phone);
    closeSockSafely(stateObj.sock);
    throw e;
  }
}

export default {
  name: ["كود", "بوت"],
  description: "يربط رقم أي مستخدم كبوت رئيسي مثل الموقع",
  category: "البوتات الأساسية",
  ownerOnly: false,
  async run({ sock, from, sender, senderNum, react, reply, msg, resolveLid, args }) {
    try {
      await react("🔑");
    } catch (_) {}

    let phone = "";
    if (args?.[0]) {
      phone = normalizePhone(args.join(""));
    }
    if (!phone) {
      phone = await resolveSenderPhone({ sock, from, sender, senderNum, msg, resolveLid });
    }

    if (!phone || phone.length < 8) {
      return await reply({
        text: "⚠️ لم أستطع اكتشاف رقمك تلقائياً.\n\nاكتب رقمك مع رمز الدولة هكذا: *.كود 201279140557*",
      });
    }

    if (cooldowns.has(phone)) {
      const diff = Date.now() - cooldowns.get(phone);
      const restante = Math.ceil((60000 - diff) / 1000);
      if (diff < 60000) {
        return await reply({
          text: "🌾 طلبت كوداً مؤخراً لهذا الرقم.\nانتظر *" + restante + " ثانية* قبل طلب آخر.",
        });
      }
    }

    cooldowns.set(phone, Date.now());
    await reply({
      text:
        "⚔️ *ربط بوت أساسي*\n\n" +
        "📋 *التعليمات:*\n" +
        " ✦ افتح واتساب على هاتفك\n" +
        " ✦ اذهب إلى *الأجهزة المرتبطة*\n" +
        " ✦ اضغط *ربط جهاز*\n" +
        " ✦ اضغط *الربط برقم الهاتف*\n" +
        " ✦ أدخل الكود الذي سيصلك الآن\n" +
        " ✦ لديك *60 ثانية* قبل انتهاء صلاحيته\n\n" +
        "⏳ _جاري توليد الكود..._",
    });

    try {
      const code = await generateMainPairingCode(phone);
      await sock.sendMessage(from, { text: code });
      try {
        await react("✅");
      } catch (_) {}
    } catch (e) {
      cooldowns.delete(phone);
      try {
        await react("❌");
      } catch (_) {}
      await reply({ text: "❌ خطأ في توليد الكود:\n" + (e?.message || "تعذر توليد الكود") });
    }
  },
};