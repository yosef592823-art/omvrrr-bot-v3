import makeWASocket, { useMultiFileAuthState, fetchLatestBaileysVersion, Browsers, jidNormalizedUser } from "@whiskeysockets/baileys";
import pino from "pino";
import path from "path";
import fs from "fs";
import { spawn } from "child_process";

const cooldowns = new Map();
const activePairings = new Map();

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
  const candidates = [sender, msg?.key?.participant, msg?.key?.participantAlt, msg?.participant, !String(from || "").endsWith("@g.us") ? from : "", msg?.key?.remoteJid, msg?.key?.remoteJidAlt].filter(Boolean);
  for (const cand of candidates) { const direct = extractPhoneFromJid(cand); if (direct) return normalizePhone(direct); }
  for (const cand of candidates) {
    const norm = jidNormalizedUser(String(cand));
    if (!norm.endsWith("@lid")) continue;
    if (typeof resolveLid === "function") { try { const resolved = await Promise.race([resolveLid(norm), new Promise((r) => setTimeout(() => r(norm), 3000))]); const fromResolved = extractPhoneFromJid(resolved); if (fromResolved) return normalizePhone(fromResolved); } catch (_) {} }
    const lidMapping = sock?.signalRepository?.lidMapping;
    if (lidMapping && typeof lidMapping.getPNForLID === "function") { try { const pn = await Promise.race([lidMapping.getPNForLID(norm), new Promise((r) => setTimeout(() => r(null), 2500))]); const fromPn = extractPhoneFromJid(pn); if (fromPn) return normalizePhone(fromPn); } catch (_) {} }
  }
  return "";
}

function spawnMainBotProcess(phone, sessionDir) {
  const indexPath = path.resolve("index.js");
  if (!fs.existsSync(indexPath)) return;
  const child = spawn(process.execPath, [indexPath], { stdio: "inherit", detached: true, env: { ...process.env, SESSION_ID: phone, SESSION_DIR: sessionDir }, cwd: process.cwd() });
  child.unref();
}

async function generateMainPairingCode(phone) {
  if (activePairings.has(phone)) throw new Error("يوجد طلب ربط جارٍ لهذا الرقم بالفعل، انتظر قليلاً.");
  const sessionDir = path.resolve("sessions", phone);
  fs.mkdirSync(sessionDir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
  const { version } = await fetchLatestBaileysVersion();
  const pairSock = makeWASocket({ version, logger: pino({ level: "silent" }), printQRInTerminal: false, browser: Browsers.macOS("Desktop"), auth: state, markOnlineOnConnect: false, syncFullHistory: false });
  activePairings.set(phone, pairSock);
  const cleanup = () => { activePairings.delete(phone); try { pairSock.end?.(); } catch (_) {} };
  pairSock.ev.on("creds.update", saveCreds);
  pairSock.ev.on("connection.update", async ({ connection }) => { if (connection === "open") { try { await saveCreds(); } catch (_) {} cleanup(); setTimeout(() => spawnMainBotProcess(phone, sessionDir), 1500); } });
  setTimeout(() => { if (activePairings.get(phone) === pairSock) cleanup(); }, 65000);
  await new Promise((r) => setTimeout(r, 1800));
  const raw = await pairSock.requestPairingCode(phone);
  const formatted = String(raw || "").replace(/[^0-9A-Za-z]/g, "").match(/.{1,4}/g)?.join("-") || String(raw || "");
  if (!formatted) { cleanup(); throw new Error("لم يتم إرجاع رمز اقتران من واتساب"); }
  return formatted;
}

export default {
  name: ["كود", "بوت"],
  description: "يربط رقمك كبوت أساسي مثل الموقع",
  category: "البوتات الأساسية",
  ownerOnly: false,
  async run({ sock, from, sender, senderNum, react, reply, msg, resolveLid, args }) {
    try { await react("🔑"); } catch (_) {}
    let phone = await resolveSenderPhone({ sock, from, sender, senderNum, msg, resolveLid });
    if (args?.[0]) { const manual = normalizePhone(args[0]); if (manual) phone = manual; }
    if (!phone || phone.length < 8) return await reply({ text: "⚠️ لم أستطع اكتشاف رقمك تلقائياً.\n\nاكتب رقمك مع رمز الدولة هكذا: *.كود 201279140557*" });
    if (cooldowns.has(phone)) { const diff = Date.now() - cooldowns.get(phone); const restante = Math.ceil((60000 - diff) / 1000); if (diff < 60000) return await reply({ text: "🌾 طلبت كوداً مؤخراً لهذا الرقم.\nانتظر *" + restante + " ثانية* قبل طلب آخر." }); }
    cooldowns.set(phone, Date.now());
    await reply({ text: "⚔️ *ربط بوت أساسي*\n\n📋 *التعليمات:*\n ✦ افتح واتساب على هاتفك\n ✦ اذهب إلى *الأجهزة المرتبطة*\n ✦ اضغط *ربط جهاز*\n ✦ اضغط *الربط برقم الهاتف*\n ✦ أدخل الكود الذي سيصلك الآن\n ✦ لديك *60 ثانية* قبل انتهاء صلاحيته\n\n⏳ _جاري توليد الكود..._" });
    try {
      const code = await generateMainPairingCode(phone);
      await sock.sendMessage(from, { text: " + code + " });
      try { await react("✅"); } catch (_) {}
    } catch (e) {
      cooldowns.delete(phone);
      try { await react("❌"); } catch (_) {}
      await reply({ text: "❌ خطأ في توليد الكود:\n" + (e?.message || "تعذر توليد الكود") });
    }
  },
};