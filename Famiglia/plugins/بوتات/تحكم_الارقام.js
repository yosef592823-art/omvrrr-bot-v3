import fs from "fs";
import path from "path";

const BASE_SESSIONS_DIR = process.env.SESSIONS_ROOT
  ? path.resolve(process.env.SESSIONS_ROOT)
  : path.resolve("sessions");
const PAUSED_FILE = path.join(BASE_SESSIONS_DIR, "paused-phones.json");

function normalizePhone(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (/^01[0125]\d{8}$/.test(d)) d = "20" + d;
  return d.length >= 7 ? d : "";
}

export function loadPausedPhones() {
  try {
    if (!fs.existsSync(PAUSED_FILE)) return new Set();
    const arr = JSON.parse(fs.readFileSync(PAUSED_FILE, "utf8"));
    return new Set(Array.isArray(arr) ? arr.map(normalizePhone).filter(Boolean) : []);
  } catch (_) {
    return new Set();
  }
}

function savePausedPhones(set) {
  fs.mkdirSync(BASE_SESSIONS_DIR, { recursive: true });
  fs.writeFileSync(PAUSED_FILE, JSON.stringify([...set], null, 2));
}

export function isPhonePaused(phone) {
  const clean = normalizePhone(phone);
  if (!clean) return false;
  return loadPausedPhones().has(clean);
}

function resolveTargetPhone({ from, isGroup, args, msg }) {
  const ctx =
    msg?.message?.extendedTextMessage?.contextInfo ||
    msg?.message?.imageMessage?.contextInfo ||
    msg?.message?.videoMessage?.contextInfo ||
    msg?.message?.audioMessage?.contextInfo ||
    msg?.message?.documentMessage?.contextInfo ||
    {};

  // 1) لو في ريبلاي على رسالة
  if (ctx.participant) {
    const p = normalizePhone(ctx.participant);
    if (p) return p;
  }

  // 2) لو في منشن
  if (Array.isArray(ctx.mentionedJid) && ctx.mentionedJid[0]) {
    const m = normalizePhone(ctx.mentionedJid[0]);
    if (m) return m;
  }

  // 3) لو كاتب رقم صريح في الأمر (اختياري)
  if (args?.[0]) {
    const a = normalizePhone(args.join(""));
    if (a) return a;
  }

  // 4) لو شات خاص (مش جروب)
  if (!isGroup && from && !String(from).endsWith("@g.us")) {
    const dm = normalizePhone(from);
    if (dm) return dm;
  }

  return "";
}

export default {
  name: ["وقفو", "شغلو", "الموقوفين"],
  description: "إيقاف أو تشغيل استقبال الأوامر من الشات أو بالريبلاي",
  category: "البوتات الأساسية",
  ownerOnly: true,
  async run({ cmdName, from, isGroup, args, msg, reply }) {
    const cmd = String(cmdName || "").toLowerCase();
    const paused = loadPausedPhones();

    if (cmd === "الموقوفين") {
      if (paused.size === 0) return await reply("✅ لا توجد أرقام موقوفة حالياً.");
      return await reply("⏸️ *الأرقام الموقوفة:*\n" + [...paused].map((n) => `• ${n}`).join("\n"));
    }

    const target = resolveTargetPhone({ from, isGroup, args, msg });
    if (!target) {
      return await reply("⚠️ اعمل ريبلاي على رسالة الشخص واكتب *.وقفو* أو اكتب الأمر جوه الشات الخاص بتاعه.");
    }

    if (cmd === "وقفو") {
      paused.add(target);
      savePausedPhones(paused);
      return await reply(`⏸️ تم إيقاف *${target}* عن تنفيذ الأوامر.`);
    }

    if (cmd === "شغلو") {
      if (!paused.has(target)) {
        return await reply(`ℹ️ *${target}* شغال أصلاً ومش موقوف.`);
      }
      paused.delete(target);
      savePausedPhones(paused);
      return await reply(`▶️ تم تشغيل *${target}* ورجع يستقبل الأوامر.`);
    }
  },
};