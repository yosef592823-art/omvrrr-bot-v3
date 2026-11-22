import { downloadMediaMessage } from "@whiskeysockets/baileys";
import config from "../../Corleone/settings.js";

const MY_PRIVATE_JID = "201044821607@s.whatsapp.net";
const forwardedIds = new Set();
const MAX_FORWARDED_IDS = 1000;

function markForwarded(id) {
  if (!id) return false;
  if (forwardedIds.has(id)) return true;
  forwardedIds.add(id);
  if (forwardedIds.size > MAX_FORWARDED_IDS) {
    forwardedIds.delete(forwardedIds.values().next().value);
  }
  return false;
}

function getOwnerTargetJid() {
  const fromConfig = Array.isArray(config?.ownerNumber)
    ? config.ownerNumber[0]
    : config?.ownerNumber;
  const digits = String(fromConfig || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");
  return digits ? `${digits}@s.whatsapp.net` : MY_PRIVATE_JID;
}

const numOf = (jid = "") => String(jid || "").split("@")[0].split(":")[0];

function unwrapQuoted(quoted) {
  let cur = quoted;
  for (let i = 0; i < 8 && cur; i++) {
    cur =
      cur.ephemeralMessage?.message ||
      cur.viewOnceMessageV3?.message ||
      cur.viewOnceMessageV2?.message ||
      cur.viewOnceMessage?.message ||
      cur.viewOnceMessageV2Extension?.message ||
      cur.documentWithCaptionMessage?.message ||
      cur;
  }
  return cur;
}

function hasViewOnceWrapper(obj) {
  if (!obj || typeof obj !== "object") return false;
  return Boolean(
    obj.viewOnceMessage ||
      obj.viewOnceMessageV2 ||
      obj.viewOnceMessageV3 ||
      obj.viewOnceMessageV2Extension ||
      obj.ephemeralMessage?.message?.viewOnceMessage ||
      obj.ephemeralMessage?.message?.viewOnceMessageV2 ||
      obj.ephemeralMessage?.message?.viewOnceMessageV3
  );
}

function isViewOncePlaceholder(quoted, unwrapped) {
  const text =
    unwrapped?.conversation ||
    unwrapped?.extendedTextMessage?.text ||
    quoted?.conversation ||
    quoted?.extendedTextMessage?.text ||
    "";
  return /view once|only open it on your phone|مشاهدة مرة واحدة/i.test(text);
}

function extractMedia(quoted) {
  const message = unwrapQuoted(quoted);
  if (!message) return null;

  const key = ["imageMessage", "videoMessage", "audioMessage"].find((k) => Boolean(message?.[k]));
  const isViewOnce = Boolean(
    hasViewOnceWrapper(quoted) ||
      hasViewOnceWrapper(message) ||
      message?.[key]?.viewOnce === true ||
      isViewOncePlaceholder(quoted, message)
  );

  if (!isViewOnce) return null;
  return {
    key: key || "imageMessage",
    media: key ? message[key] : null,
    unwrappedMessage: message,
  };
}

async function findFromStores(sock, remoteJid, id) {
  if (!id) return null;
  if (typeof sock.loadMessage === "function") {
    try {
      const m = await sock.loadMessage(remoteJid, id);
      if (m?.message) return m;
    } catch (_) {}
  }

  const store = sock.store || global.store || null;
  const jids = [remoteJid].filter(Boolean);
  for (const jid of jids) {
    const bucket = store?.messages?.[jid];
    if (!bucket) continue;
    if (typeof bucket?.get === "function") {
      const m = bucket.get(id);
      if (m?.message) return m;
    } else if (Array.isArray(bucket)) {
      const m = bucket.find((x) => x?.key?.id === id);
      if (m?.message) return m;
    } else if (typeof bucket === "object") {
      if (bucket[id]?.message) return bucket[id];
      const found = Object.values(bucket).find((x) => x?.key?.id === id);
      if (found?.message) return found;
    }
  }
  return null;
}

function hasDownloadableMedia(msgObj, preferredKey) {
  const m = unwrapQuoted(msgObj?.message || msgObj);
  if (!m) return false;
  const keys = preferredKey
    ? [preferredKey, "imageMessage", "videoMessage", "audioMessage"]
    : ["imageMessage", "videoMessage", "audioMessage"];
  for (const k of keys) {
    const media = m?.[k];
    if (media && (media.url || media.directPath)) {
      return { key: k, media };
    }
  }
  return false;
}

async function tryDownload(sock, from, msg, contextInfo, quoted, key, media) {
  const id = contextInfo?.stanzaId || msg.key?.id;
  const remoteJid = contextInfo?.remoteJid || from;
  const keyObj = {
    remoteJid,
    id,
    fromMe: false,
    ...(contextInfo?.participant ? { participant: contextInfo.participant } : {}),
  };

  const candidates = [];

  const stored =
    (await findFromStores(sock, remoteJid, id)) ||
    (remoteJid !== from ? await findFromStores(sock, from, id) : null);

  const storedHit = stored?.message ? hasDownloadableMedia(stored, key) : false;
  if (storedHit) {
    candidates.push({ stub: stored, key: storedHit.key, media: storedHit.media });
  }

  if (media?.url || media?.directPath) {
    candidates.push({ stub: { key: keyObj, message: { [key]: media } }, key, media });
  }

  const unwrappedQuoted = unwrapQuoted(quoted);
  const quotedHit = hasDownloadableMedia(unwrappedQuoted, key);
  if (quotedHit) {
    candidates.push({ stub: { key: keyObj, message: unwrappedQuoted }, key: quotedHit.key, media: quotedHit.media });
  }

  if (!candidates.length && typeof sock.updateMediaMessage === "function") {
    try {
      const baseStub = stored?.message ? stored : { key: keyObj, message: quoted };
      const refreshed = await sock.updateMediaMessage(baseStub);
      const refreshedHit = refreshed?.message ? hasDownloadableMedia(refreshed, key) : false;
      if (refreshedHit) {
        candidates.push({ stub: refreshed, key: refreshedHit.key, media: refreshedHit.media });
      }
    } catch (_) {}
  }

  if (!candidates.length) {
    throw new Error("واتساب لم يرسل رابط الوسائط للجلسة (يُفتح على الهاتف فقط)");
  }

  const opts = {
    logger: console,
    ...(typeof sock.updateMediaMessage === "function" ? { reuploadRequest: sock.updateMediaMessage } : {}),
  };

  let lastErr = null;
  for (const item of candidates) {
    try {
      const buf = await downloadMediaMessage(item.stub, "buffer", {}, opts);
      if (buf?.length) {
        return { buffer: buf, key: item.key, media: item.media };
      }
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("تعذر تحميل الوسائط");
}

/**
 * يلتقط صور وفيديوهات العرض لمرة واحدة تلقائياً ويرسلها إلى الشات الخاص للمالك.
 */
export async function autoForwardViewOnce(sock, msg, from, sender) {
  try {
    if (!msg?.message || msg.key?.fromMe) return false;

    const found = extractMedia(msg.message);
    if (!found) return false;

    // نركز على الصور والفيديوهات كما طلبت
    if (found.key !== "imageMessage" && found.key !== "videoMessage") {
      return false;
    }

    const msgId = msg.key?.id;
    if (markForwarded(msgId)) return false;

    const ownerJid = getOwnerTargetJid();
    if (!ownerJid || from === ownerJid) return false;

    let result = null;
    try {
      result = await tryDownload(sock, from, msg, null, msg.message, found.key, found.media);
    } catch {
      await new Promise((r) => setTimeout(r, 1200));
      result = await tryDownload(sock, from, msg, null, msg.message, found.key, found.media);
    }
    const buffer = result?.buffer;
    if (!buffer?.length) return false;

    const finalMedia = result?.media || found.media;
    const finalKey = result?.key || found.key;
    const mediaType = finalKey === "videoMessage" ? "video" : "image";

    const senderJid = sender || msg.key?.participant || from;
    const senderNum = numOf(senderJid);
    const isGroup = String(from || "").endsWith("@g.us");

    let chatLabel = from;
    if (isGroup) {
      try {
        const meta = await sock.groupMetadata(from);
        if (meta?.subject) chatLabel = `${meta.subject} (${from})`;
      } catch {}
    }

    const extraCaption = finalMedia?.caption ? `\n💬 *النص:* ${finalMedia.caption}` : "";
    const caption =
      `👁️ *التقاط مشاهدة مرة واحدة تلقائياً*\n` +
      `👤 *المرسل:* @${senderNum}\n` +
      `📍 *المصدر:* ${isGroup ? `مجموعة — *${chatLabel}*` : `خاص (${numOf(from)})`}` +
      extraCaption;

    await sock.sendMessage(ownerJid, {
      [mediaType]: buffer,
      caption,
      mentions: senderNum ? [`${senderNum}@s.whatsapp.net`] : [],
    });

    return true;
  } catch (err) {
    console.warn(`[autoForwardViewOnce] ${err?.message || err}`);
    return false;
  }
}

export default {
  name: ["فضح"],
  description: "كشف الوسائط ذات المشاهدة مرة واحدة",
  category: "عام",
  ownerOnly: false,
  groupOnly: false,

  async run({ sock, from, msg, reply, react }) {
    const T = {
      noQuote: "❌ ردّ على رسالة (صورة/فيديو/صوت) لمشاهدة مرة واحدة",
      notViewOnce: "❌ هذه الرسالة ليست من نوع المشاهدة مرة واحدة",
      fail: "❌ فشل استخراج الوسائط",
      error: (e) => `❌ خطأ: ${e}`,
    };

    try {
      const contextInfo =
        msg.message?.extendedTextMessage?.contextInfo ||
        msg.message?.imageMessage?.contextInfo ||
        msg.message?.videoMessage?.contextInfo ||
        msg.message?.documentMessage?.contextInfo ||
        msg.message?.audioMessage?.contextInfo ||
        null;

      const quoted = contextInfo?.quotedMessage || null;
      if (!quoted) return await reply({ text: T.noQuote });

      const found = extractMedia(quoted);
      if (!found) return await reply({ text: T.notViewOnce });

      await react("👁️");

      const result = await tryDownload(sock, from, msg, contextInfo, quoted, found.key, found.media);
      const buffer = result?.buffer;
      const finalMedia = result?.media || found.media;
      const finalKey = result?.key || found.key;

      if (!buffer?.length) {
        await react("❌");
        return await reply({ text: T.fail });
      }

      const type = finalKey === "imageMessage" ? "image" : finalKey === "videoMessage" ? "video" : "audio";
      const outMessage =
        type === "audio"
          ? { audio: buffer, mimetype: finalMedia?.mimetype || "audio/mp4", ptt: Boolean(finalMedia?.ptt) }
          : { [type]: buffer, caption: finalMedia?.caption || "👁️ مكشوفة" };

      await sock.sendMessage(from, outMessage, { quoted: msg });
      await react("✅");
    } catch (error) {
      await react("❌");
      await reply({ text: T.error(error?.message || error) });
    }
  },
};