import { log } from "../logger.js";

// آخر اسم/وصف معروف لكل مجموعة، لعرض التغيير بصيغة «من ← إلى».
// الجرد الجماعي (groupFetchAllParticipating) يبثّ بيانات المجموعة كاملة بلا
// `author`، فنميّزه عن التغيير الحقيقي: نحدّث الذاكرة صامتين بلا إشعار.
const known = new Map();
const groupMetaCache = new Map();
const pendingMerge = new Map();
const MAX_KNOWN = 500;
const MERGE_WINDOW_MS = 1500;

const numOf = (jid = "") => String(jid).split("@")[0].split(":")[0];
const digitsOf = (jid = "") => numOf(jid).replace(/\D/g, "");

async function getTargetJid(sock) {
  const rawId = String(sock?.user?.id || "").trim();

  if (rawId) {
    const [userPart, serverPart] = rawId.split("@");
    const cleanUser = String(userPart || "").split(":")[0].trim();

    if (serverPart === "s.whatsapp.net" || serverPart === "hosted") {
      const digits = cleanUser.replace(/\D/g, "");
      if (digits.length >= 7) return `${digits}@s.whatsapp.net`;
    }

    if (serverPart === "lid") {
      if (typeof sock?.signalRepository?.lidMapping?.getPNForLID === "function") {
        try {
          const pn = await sock.signalRepository.lidMapping.getPNForLID(`${cleanUser}@lid`);
          const pnDigits = String(pn || "").split("@")[0].split(":")[0].replace(/\D/g, "");
          if (pnDigits.length >= 7) return `${pnDigits}@s.whatsapp.net`;
        } catch {}
      }
      if (cleanUser) return `${cleanUser}@lid`;
    }
  }

  const envDigits = String(process.env.PHONE_NUMBER || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
  if (envDigits.length >= 7) {
    return `${envDigits}@s.whatsapp.net`;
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
  if (!groupJid || typeof sock?.groupMetadata !== "function") return rawJid;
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
    const targetDigits = digitsOf(rawJid);
    for (const p of participants) {
      const ids = [p?.id, p?.lid, p?.jid].filter(Boolean);
      if (ids.includes(rawJid)) {
        return p.id || p.lid || rawJid;
      }
      if (targetDigits && ids.some((id) => digitsOf(id) === targetDigits)) {
        return p.id || p.lid || rawJid;
      }
    }
  } catch {}
  return rawJid;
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

async function flushMergedMonitor(groupJid) {
  const entry = pendingMerge.get(groupJid);
  if (!entry) return;
  pendingMerge.delete(groupJid);
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }

  try {
    const destJid = await getTargetJid(entry.sock);
    if (!destJid) {
      log.warn(`[المراقبة] تعذر تحديد destJid للإرسال في ${groupJid}`);
      return;
    }

    const groupLabel = await getGroupLabel(entry.sock, groupJid);
    const mergedBody = entry.sections.join("\n\n");
    const fullText = `👁️ *مراقبة المجموعة*\n${mergedBody}\n📌 المجموعة: *${groupLabel}*`;
    const mentions = [...new Set(entry.mentions.filter(Boolean))];

    const image = await groupImage(entry.sock, groupJid);
    if (image) {
      try {
        await entry.sock.sendMessage(destJid, { image, caption: fullText, mentions });
        return;
      } catch {}
    }
    await entry.sock.sendMessage(destJid, { text: fullText, mentions });
  } catch (err) {
    log.warn(`[المراقبة] فشل إرسال المراقبة لـ ${groupJid}: ${err?.message || err}`);
  }
}

/** يدمج إشعارات نفس المجموعة خلال نافذة قصيرة ويرسلها إلى الشات الخاص بالرقم المرتبط. */
function queueMonitor(sock, groupJid, sectionText, mentions = []) {
  let entry = pendingMerge.get(groupJid);
  if (!entry) {
    entry = {
      sock,
      sections: [],
      mentions: [],
      timer: null,
    };
    pendingMerge.set(groupJid, entry);
  }
  entry.sock = sock;
  if (sectionText) entry.sections.push(sectionText);
  if (Array.isArray(mentions)) {
    entry.mentions.push(...mentions.filter(Boolean));
  }
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    void flushMergedMonitor(groupJid);
  }, MERGE_WINDOW_MS);
}

function jidOf(p) {
  if (!p) return null;
  if (typeof p === "string") return p;
  return p.id || p.jid || p.participant || p.participantAlt || null;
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

    queueMonitor(
      sock,
      groupJid,
      `👤 بواسطة: @${numOf(resolvedAuthor)}\n${lines.join("\n")}`,
      [resolvedAuthor],
    );
    log.info(`[${botLabel}] المراقبة: تغيير في ${groupJid}`);
    return true;
  },

  async onPromote({ sock, groupJid, participants, actor, botLabel }) {
    const rawList = [...new Set((participants || []).map(jidOf).filter(Boolean))];
    if (!rawList.length) return false;

    const list = await Promise.all(
      rawList.map(async (j) => (await resolveParticipantJid(sock, groupJid, j)) || j),
    );
    const resolvedActor = actor ? (await resolveParticipantJid(sock, groupJid, actor)) || actor : null;

    const who = list.map((j) => `@${numOf(j)}`).join("، ");
    queueMonitor(
      sock,
      groupJid,
      `⬆️ *ترقية إلى مشرف*\n👤 الأعضاء: ${who}${resolvedActor ? `\n🛡️ بواسطة: @${numOf(resolvedActor)}` : ""}`,
      resolvedActor ? [...list, resolvedActor] : list,
    );
    log.info(`[${botLabel}] المراقبة: ترقية في ${groupJid}`);
    return true;
  },

  async onDemote({ sock, groupJid, participants, actor, botLabel }) {
    const rawList = [...new Set((participants || []).map(jidOf).filter(Boolean))];
    if (!rawList.length) return false;

    const list = await Promise.all(
      rawList.map(async (j) => (await resolveParticipantJid(sock, groupJid, j)) || j),
    );
    const resolvedActor = actor ? (await resolveParticipantJid(sock, groupJid, actor)) || actor : null;

    const who = list.map((j) => `@${numOf(j)}`).join("، ");
    queueMonitor(
      sock,
      groupJid,
      `⬇️ *خفض من الإشراف*\n👤 الأعضاء: ${who}${resolvedActor ? `\n🛡️ بواسطة: @${numOf(resolvedActor)}` : ""}`,
      resolvedActor ? [...list, resolvedActor] : list,
    );
    log.info(`[${botLabel}] المراقبة: خفض في ${groupJid}`);
    return true;
  },
};