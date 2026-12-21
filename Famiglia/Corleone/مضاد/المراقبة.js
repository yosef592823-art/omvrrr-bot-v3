import { log } from "../logger.js";

// آخر اسم/وصف معروف لكل مجموعة، لعرض التغيير بصيغة «من ← إلى».
// الجرد الجماعي (groupFetchAllParticipating) يبثّ بيانات المجموعة كاملة بلا
// `author`، فنميّزه عن التغيير الحقيقي: نحدّث الذاكرة صامتين بلا إشعار.
const known = new Map();
const groupMetaCache = new Map();
const MAX_KNOWN = 500;

const numOf = (jid = "") => String(jid).split("@")[0].split(":")[0];
const digitsOf = (jid = "") => numOf(jid).replace(/\D/g, "");
const isLidJid = (jid = "") => String(jid).includes("@lid");
const isPhoneJid = (jid = "") => String(jid).includes("@s.whatsapp.net") || String(jid).includes("@hosted");

async function lidToPhoneJid(sock, rawJid) {
  const str = String(rawJid || "").trim();
  if (!str) return "";
  if (isPhoneJid(str)) {
    const d = digitsOf(str);
    return d.length >= 7 ? `${d}@s.whatsapp.net` : str;
  }
  const d = digitsOf(str);
  if (isLidJid(str) && typeof sock?.signalRepository?.lidMapping?.getPNForLID === "function") {
    try {
      const pn = await Promise.race([
        sock.signalRepository.lidMapping.getPNForLID(`${d}@lid`),
        new Promise((r) => setTimeout(() => r(null), 2000)),
      ]);
      const pnDigits = digitsOf(pn);
      if (pnDigits.length >= 7) return `${pnDigits}@s.whatsapp.net`;
    } catch {}
  }
  return str;
}

async function getTargetJid(sock) {
  const candidates = [
    sock?.user?.id,
    sock?.user?.lid,
    process.env.PHONE_NUMBER,
  ].filter(Boolean);

  for (const raw of candidates) {
    const str = String(raw).trim();
    if (!str) continue;

    const [userPart, serverPart] = str.split("@");
    const cleanUser = String(userPart || "").split(":")[0].trim();

    if (serverPart === "s.whatsapp.net" || serverPart === "hosted") {
      const digits = cleanUser.replace(/\D/g, "");
      if (digits.length >= 7) return `${digits}@s.whatsapp.net`;
    }

    if (serverPart === "lid") {
      const resolved = await lidToPhoneJid(sock, `${cleanUser}@lid`);
      if (isPhoneJid(resolved)) return resolved;
      if (cleanUser) return `${cleanUser}@lid`;
    }

    const digits = cleanUser.replace(/\D/g, "");
    if (digits.length >= 7) return `${digits}@s.whatsapp.net`;
  }

  return "";
}

async function getGroupLabel(sock, groupJid) {
  const cached = known.get(groupJid);
  if (cached?.subject) return cached.subject;
  try {
    const meta = await sock.groupMetadata(groupJid);
    if (meta?.subject) return meta.subject;
  } catch {}
  return groupJid;
}

async function resolveParticipantJid(sock, groupJid, rawJid) {
  if (!rawJid) return null;
  const targetDigits = digitsOf(rawJid);

  if (groupJid && typeof sock?.groupMetadata === "function") {
    try {
      const now = Date.now();
      let meta = groupMetaCache.get(groupJid);
      if (!meta || now - meta.ts > 60000) {
        const fetched = await sock.groupMetadata(groupJid);
        if (fetched?.participants) {
          meta = { ts: now, participants: fetched.participants };
          groupMetaCache.set(groupJid, meta);
        }
      }
      const participants = meta?.participants || [];
      for (const p of participants) {
        const ids = [p?.jid, p?.phoneNumber, p?.id, p?.lid].filter(Boolean);
        const matched =
          ids.includes(rawJid) ||
          (targetDigits && ids.some((id) => digitsOf(id) === targetDigits));
        if (!matched) continue;

        const phoneCandidate = [p?.jid, p?.phoneNumber, p?.id].find((id) => isPhoneJid(id));
        if (phoneCandidate) {
          const d = digitsOf(phoneCandidate);
          if (d.length >= 7) return `${d}@s.whatsapp.net`;
        }
        const lidCandidate = [p?.lid, p?.id].find((id) => isLidJid(id));
        if (lidCandidate) {
          return await lidToPhoneJid(sock, lidCandidate);
        }
      }
    } catch {}
  }

  return await lidToPhoneJid(sock, rawJid);
}

/** يجلب صورة المجموعة المراقَبة، ويعود إلى صور البوت عند تعذّرها. */
async function groupImage(sock, groupJid) {
  const urls = [];
  try {
    const url = await sock.profilePictureUrl(groupJid, "image");
    if (url) urls.push(url);
  } catch {}

  if (Array.isArray(global.botImages) && global.botImages.length) {
    urls.push(global.botImages[Math.floor(Math.random() * global.botImages.length)]);
  }

  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      return Buffer.from(await res.arrayBuffer());
    } catch {}
  }
  return null;
}

/** يرسل نص المراقبة مع صورة المجموعة إن توفّرت، وإلا نصاً فقط إلى الشات الخاص بالرقم المرتبط. */
async function sendMonitor(sock, groupJid, text, mentions) {
  const destJid = await getTargetJid(sock);
  if (!destJid) {
    log.warn(`[المراقبة] تعذر تحديد destJid للإرسال في ${groupJid}`);
    return false;
  }

  const groupLabel = await getGroupLabel(sock, groupJid);
  const fullText = `${text}\n📌 المجموعة: *${groupLabel}*`;
  const cleanMentions = [...new Set((mentions || []).filter(Boolean))];

  const image = await groupImage(sock, groupJid);
  if (image) {
    try {
      await sock.sendMessage(destJid, { image, caption: fullText, mentions: cleanMentions });
      return true;
    } catch (err) {
      log.warn(`[المراقبة] فشل إرسال الصورة لـ ${destJid}، محاولة إرسال نص: ${err?.message || err}`);
    }
  }

  try {
    await sock.sendMessage(destJid, { text: fullText, mentions: cleanMentions });
    return true;
  } catch (err) {
    log.warn(`[المراقبة] فشل إرسال النص لـ ${destJid}: ${err?.message || err}`);
    return false;
  }
}

function jidOf(p) {
  if (!p) return null;
  if (typeof p === "string") return p;
  return p.jid || p.phoneNumber || p.id || p.lid || p.participant || p.participantAlt || null;
}

function remember(groupJid, patch) {
  const cur = { ...(known.get(groupJid) || {}) };
  if (patch.subject !== undefined) cur.subject = patch.subject;
  if (patch.desc !== undefined) cur.desc = patch.desc;
  known.set(groupJid, cur);
  if (known.size > MAX_KNOWN) known.delete(known.keys().next().value);
  return cur;
}

export default {
  name: "المراقبة",
  flag: "monitor",

  async onGroupUpdate({ sock, groupJid, update, botLabel }) {
    const prev = { ...(known.get(groupJid) || {}) };
    const after = remember(groupJid, update);

    // بلا فاعل = جرد جماعي لا تغيير حقيقي.
    if (!update.author) return false;

    const lines = [];

    if (update.subject !== undefined && update.subject !== prev.subject) {
      lines.push(prev.subject ? `📝 *الاسم:* ${prev.subject} ← ${after.subject}` : `📝 *الاسم:* ${after.subject}`);
    }

    if (update.desc !== undefined && update.desc !== prev.desc) {
      const to = (after.desc || "").trim() || "(فارغ)";
      lines.push(prev.desc !== undefined ? `📄 *الوصف:* ${(prev.desc || "").trim() || "(فارغ)"} ← ${to}` : `📄 *الوصف:* ${to}`);
    }

    if (!lines.length) return false;

    const resolvedAuthor = (await resolveParticipantJid(sock, groupJid, update.author)) || update.author;

    const sent = await sendMonitor(
      sock,
      groupJid,
      `👁️ *مراقبة المجموعة*\n👤 بواسطة: @${numOf(resolvedAuthor)}\n\n${lines.join("\n")}`,
      [resolvedAuthor],
    );
    log.info(`[${botLabel}] المراقبة: تغيير في ${groupJid} (sent=${sent})`);
    return sent;
  },

  async onPromote({ sock, groupJid, participants, actor, botLabel }) {
    const rawList = [...new Set((participants || []).map(jidOf).filter(Boolean))];
    if (!rawList.length) return false;

    const list = await Promise.all(
      rawList.map(async (j) => (await resolveParticipantJid(sock, groupJid, j)) || j),
    );
    const resolvedActor = actor ? (await resolveParticipantJid(sock, groupJid, actor)) || actor : null;

    const who = list.map((j) => `@${numOf(j)}`).join("، ");
    const sent = await sendMonitor(
      sock,
      groupJid,
      `👁️ *مراقبة المجموعة*\n⬆️ *ترقية إلى مشرف*\n👤 الأعضاء: ${who}${resolvedActor ? `\n🛡️ بواسطة: @${numOf(resolvedActor)}` : ""}`,
      resolvedActor ? [...list, resolvedActor] : list,
    );
    log.info(`[${botLabel}] المراقبة: ترقية في ${groupJid} (sent=${sent})`);
    return sent;
  },

  async onDemote({ sock, groupJid, participants, actor, botLabel }) {
    const rawList = [...new Set((participants || []).map(jidOf).filter(Boolean))];
    if (!rawList.length) return false;

    const list = await Promise.all(
      rawList.map(async (j) => (await resolveParticipantJid(sock, groupJid, j)) || j),
    );
    const resolvedActor = actor ? (await resolveParticipantJid(sock, groupJid, actor)) || actor : null;

    const who = list.map((j) => `@${numOf(j)}`).join("، ");
    const sent = await sendMonitor(
      sock,
      groupJid,
      `👁️ *مراقبة المجموعة*\n⬇️ *خفض من الإشراف*\n👤 الأعضاء: ${who}${resolvedActor ? `\n🛡️ بواسطة: @${numOf(resolvedActor)}` : ""}`,
      resolvedActor ? [...list, resolvedActor] : list,
    );
    log.info(`[${botLabel}] المراقبة: خفض في ${groupJid} (sent=${sent})`);
    return sent;
  },
};