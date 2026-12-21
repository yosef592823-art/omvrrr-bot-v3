import fs from "fs";
import path from "path";
import { jidNormalizedUser } from "@whiskeysockets/baileys";

const BASE_SESSIONS_DIR = process.env.SESSIONS_ROOT
  ? path.resolve(process.env.SESSIONS_ROOT)
  : path.resolve("sessions");

const PAUSED_USERS_FILE = path.join(BASE_SESSIONS_DIR, "paused-phones.json");
const PAUSED_GROUPS_FILE = path.join(BASE_SESSIONS_DIR, "paused-groups.json");

function normalizePhone(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (/^01[0125]\d{8}$/.test(d)) d = "20" + d;
  return d.length >= 7 ? d : "";
}

function extractDigits(val) {
  return String(val || "").split(":")[0].split("@")[0].replace(/\D/g, "");
}

function loadSet(filePath, normalizer = extractDigits) {
  try {
    if (!fs.existsSync(filePath)) return new Set();
    const arr = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return new Set(Array.isArray(arr) ? arr.map(normalizer).filter(Boolean) : []);
  } catch (_) {
    return new Set();
  }
}

function saveSet(filePath, set) {
  fs.mkdirSync(BASE_SESSIONS_DIR, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify([...set], null, 2));
}

export function loadPausedPhones() {
  return loadSet(PAUSED_USERS_FILE, extractDigits);
}

export function loadPausedGroups() {
  return loadSet(PAUSED_GROUPS_FILE, (jid) => String(jid || "").trim());
}

export function isPhonePaused(phoneOrCandidates) {
  const paused = loadPausedPhones();
  const list = Array.isArray(phoneOrCandidates) ? phoneOrCandidates : [phoneOrCandidates];
  for (const item of list) {
    const d = extractDigits(item);
    const n = normalizePhone(item);
    if ((d && paused.has(d)) || (n && paused.has(n))) return true;
  }
  return false;
}

export function isGroupPaused(groupJid) {
  const id = String(groupJid || "").trim();
  if (!id || !id.endsWith("@g.us")) return false;
  return loadPausedGroups().has(id);
}

async function resolveLidToPhone(jid, { sock, resolveLid }) {
  const raw = String(jid || "");
  const norm = raw ? jidNormalizedUser(raw) : "";
  if (!norm) return "";
  if (!norm.endsWith("@lid")) return normalizePhone(norm) || extractDigits(norm);

  if (typeof resolveLid === "function") {
    try {
      const res = await Promise.race([
        resolveLid(norm),
        new Promise((r) => setTimeout(() => r(norm), 2000)),
      ]);
      const resNorm = jidNormalizedUser(String(res || ""));
      if (resNorm && !resNorm.endsWith("@lid")) {
        return normalizePhone(resNorm) || extractDigits(resNorm);
      }
    } catch (_) {}
  }

  const lidMapping = sock?.signalRepository?.lidMapping;
  if (lidMapping && typeof lidMapping.getPNForLID === "function") {
    try {
      const pn = await Promise.race([
        lidMapping.getPNForLID(norm),
        new Promise((r) => setTimeout(() => r(null), 2000)),
      ]);
      if (pn) return normalizePhone(pn) || extractDigits(pn);
    } catch (_) {}
  }

  return extractDigits(norm);
}

async function formatPausedUserForDisplay(rawId, { sock, resolveLid }) {
  const str = String(rawId || "").trim();
  if (!str) return "";

  const digits = extractDigits(str);
  const normalized = normalizePhone(str);

  if (normalized && !str.endsWith("@lid")) {
    return normalized;
  }

  const lidJid = str.includes("@") ? jidNormalizedUser(str) : `${digits}@lid`;
  if (typeof resolveLid === "function") {
    try {
      const resolved = await Promise.race([
        resolveLid(lidJid),
        new Promise((r) => setTimeout(() => r(null), 1500)),
      ]);
      const resStr = String(resolved || "");
      const resNorm = normalizePhone(resStr);
      if (resNorm && !resStr.endsWith("@lid")) {
        return resNorm;
      }
    } catch (_) {}
  }

  const lidMapping = sock?.signalRepository?.lidMapping;
  if (lidMapping && typeof lidMapping.getPNForLID === "function") {
    try {
      const pn = await Promise.race([
        lidMapping.getPNForLID(lidJid),
        new Promise((r) => setTimeout(() => r(null), 1500)),
      ]);
      const pnNorm = normalizePhone(pn);
      if (pnNorm) return pnNorm;
    } catch (_) {}
  }

  return normalized || digits || str;
}

function isSessionLinker({ sock, msg, sender, senderNum, isOwner }) {
  if (isOwner || msg?.key?.fromMe) return true;

  const allowedDigits = new Set(
    [
      extractDigits(sock?.user?.id),
      extractDigits(sock?.user?.lid),
      extractDigits(sock?.__num),
      extractDigits(process.env.PHONE_NUMBER),
    ].filter(Boolean)
  );

  const sessionDir = String(process.env.SESSION_DIR || "");
  const dirBase = path.basename(sessionDir);
  if (/^\d{7,}$/.test(dirBase)) {
    allowedDigits.add(dirBase);
  }

  const senderDigits = extractDigits(sender);
  const senderNumDigits = normalizePhone(senderNum);
  return (
    (senderDigits && allowedDigits.has(senderDigits)) ||
    (senderNumDigits && allowedDigits.has(senderNumDigits))
  );
}

function getContextInfo(msg) {
  return (
    msg?.message?.extendedTextMessage?.contextInfo ||
    msg?.message?.imageMessage?.contextInfo ||
    msg?.message?.videoMessage?.contextInfo ||
    msg?.message?.audioMessage?.contextInfo ||
    msg?.message?.documentMessage?.contextInfo ||
    {}
  );
}

async function resolveTarget({ sock, resolveLid, from, isGroup, args, msg }) {
  const ctx = getContextInfo(msg);

  // 1) ريبلاي على رسالة شخص -> إيقاف/تشغيل الشخص
  if (ctx.participant) {
    const rawTarget = ctx.participant;
    const rawDigits = extractDigits(rawTarget);
    const resolvedPhone = await resolveLidToPhone(rawTarget, { sock, resolveLid });
    const normalizedPhone = normalizePhone(resolvedPhone || rawTarget);
    const all = [...new Set([normalizedPhone, resolvedPhone, rawDigits].filter(Boolean))];
    return {
      type: "user",
      primary: normalizedPhone || resolvedPhone || rawDigits,
      all,
    };
  }

  // 2) منشن شخص -> إيقاف/تشغيل الشخص
  if (Array.isArray(ctx.mentionedJid) && ctx.mentionedJid[0]) {
    const rawTarget = ctx.mentionedJid[0];
    const rawDigits = extractDigits(rawTarget);
    const resolvedPhone = await resolveLidToPhone(rawTarget, { sock, resolveLid });
    const normalizedPhone = normalizePhone(resolvedPhone || rawTarget);
    const all = [...new Set([normalizedPhone, resolvedPhone, rawDigits].filter(Boolean))];
    return {
      type: "user",
      primary: normalizedPhone || resolvedPhone || rawDigits,
      all,
    };
  }

  // 3) رقم مكتوب يدويًا (لو ينتهي بـ @g.us يبقى جروب)
  if (args?.[0]) {
    const argStr = String(args.join("")).trim();
    if (argStr.endsWith("@g.us")) {
      return { type: "group", primary: argStr, all: [argStr] };
    }
    const rawDigits = extractDigits(argStr);
    const normalizedPhone = normalizePhone(argStr);
    const all = [...new Set([normalizedPhone, rawDigits].filter(Boolean))];
    if (all.length) {
      return { type: "user", primary: normalizedPhone || rawDigits, all };
    }
  }

  // 4) داخل جروب بدون ريبلاي/منشن/رقم -> إيقاف/تشغيل الجروب نفسه
  if (isGroup && String(from || "").endsWith("@g.us")) {
    return { type: "group", primary: from, all: [from] };
  }

  // 5) شات خاص -> إيقاف/تشغيل صاحب الشات
  if (!isGroup && from && !String(from).endsWith("@g.us")) {
    const rawDigits = extractDigits(from);
    const resolvedPhone = await resolveLidToPhone(from, { sock, resolveLid });
    const normalizedPhone = normalizePhone(resolvedPhone || from);
    const all = [...new Set([normalizedPhone, resolvedPhone, rawDigits].filter(Boolean))];
    return {
      type: "user",
      primary: normalizedPhone || resolvedPhone || rawDigits,
      all,
    };
  }

  return { type: "", primary: "", all: [] };
}

export default {
  name: ["وقفو", "شغلو", "الموقوفين", "الموقوفون"],
  description: "إيقاف أو تشغيل الأوامر للأفراد أو للمجموعة كاملة",
  category: "البوتات الأساسية",
  ownerOnly: false,
  async run({ sock, resolveLid, cmdName, from, isGroup, args, msg, sender, senderNum, isOwner, react, reply }) {
    const doReact = async (emoji) => {
      if (typeof react === "function") {
        await react(emoji);
        return;
      }
      if (msg?.key?.id && typeof sock?.sendMessage === "function") {
        await sock.sendMessage(from, { react: { text: emoji, key: msg.key } });
      }
    };

    if (!isSessionLinker({ sock, msg, sender, senderNum, isOwner })) {
      return await doReact("❌");
    }

    const cmd = String(cmdName || "").toLowerCase();
    const pausedUsers = loadPausedPhones();
    const pausedGroups = loadPausedGroups();

    if (cmd === "الموقوفين" || cmd === "الموقوفون") {
      const lines = [];
      if (pausedGroups.size > 0) {
        lines.push("*المجموعات الموقوفة:*");
        for (const g of pausedGroups) lines.push(`• ${g}`);
      }
      if (pausedUsers.size > 0) {
        const displayUsers = new Set();
        for (const u of pausedUsers) {
          const formatted = await formatPausedUserForDisplay(u, { sock, resolveLid });
          if (formatted) displayUsers.add(formatted);
        }
        if (displayUsers.size > 0) {
          lines.push("*الأرقام الموقوفة:*");
          for (const u of displayUsers) lines.push(`• ${u}`);
        }
      }
      if (!lines.length) return await reply("✅ لا توجد أرقام أو مجموعات موقوفة حالياً.");
      return await reply("⏸️ " + lines.join("\n"));
    }

    const target = await resolveTarget({ sock, resolveLid, from, isGroup, args, msg });
    if (!target.primary) {
      return await doReact("⚠️");
    }

    if (target.type === "group") {
      if (cmd === "وقفو") {
        pausedGroups.add(target.primary);
        saveSet(PAUSED_GROUPS_FILE, pausedGroups);
        return await doReact("⏸️");
      }
      if (cmd === "شغلو") {
        pausedGroups.delete(target.primary);
        saveSet(PAUSED_GROUPS_FILE, pausedGroups);
        return await doReact("▶️");
      }
    }

    if (cmd === "وقفو") {
      for (const id of target.all) pausedUsers.add(id);
      saveSet(PAUSED_USERS_FILE, pausedUsers);
      return await doReact("⏸️");
    }

    if (cmd === "شغلو") {
      for (const id of target.all) pausedUsers.delete(id);
      saveSet(PAUSED_USERS_FILE, pausedUsers);
      return await doReact("▶️");
    }
  },
};