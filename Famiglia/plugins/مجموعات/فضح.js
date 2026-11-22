import { downloadMediaMessage } from "@whiskeysockets/baileys";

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

function extractMedia(quoted) {
  const message = unwrapQuoted(quoted);
  if (!message) return null;
  const key = ["imageMessage", "videoMessage", "audioMessage"].find((k) => Boolean(message?.[k]));
  if (!key) return null;

  const isViewOnce = Boolean(
    hasViewOnceWrapper(quoted) ||
      hasViewOnceWrapper(message) ||
      message?.[key]?.viewOnce === true
  );

  if (!isViewOnce) return null;
  return { key, media: message[key], unwrappedMessage: message };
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

function hasDownloadableMedia(msgObj, key) {
  const m = unwrapQuoted(msgObj?.message || msgObj);
  const media = m?.[key];
  return Boolean(media && (media.url || media.directPath));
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
  if (stored?.message && hasDownloadableMedia(stored, key)) {
    candidates.push(stored);
  }

  if (media?.url || media?.directPath) {
    candidates.push({ key: keyObj, message: { [key]: media } });
  }

  const unwrappedQuoted = unwrapQuoted(quoted);
  if (unwrappedQuoted?.[key] && (unwrappedQuoted[key].url || unwrappedQuoted[key].directPath)) {
    candidates.push({ key: keyObj, message: unwrappedQuoted });
  }

  if (!candidates.length && typeof sock.updateMediaMessage === "function") {
    try {
      const baseStub = stored?.message ? stored : { key: keyObj, message: quoted };
      const refreshed = await sock.updateMediaMessage(baseStub);
      if (refreshed?.message && hasDownloadableMedia(refreshed, key)) {
        candidates.push(refreshed);
      }
    } catch (_) {}
  }

  if (!candidates.length) {
    throw new Error("تعذر الوصول لرابط الوسائط (قد تكون الرسالة قديمة أو غير مخزنة في الذاكرة)");
  }

  const opts = {
    logger: console,
    ...(typeof sock.updateMediaMessage === "function" ? { reuploadRequest: sock.updateMediaMessage } : {}),
  };

  let lastErr = null;
  for (const stub of candidates) {
    try {
      const buf = await downloadMediaMessage(stub, "buffer", {}, opts);
      if (buf?.length) return buf;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("تعذر تحميل الوسائط");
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

      const buffer = await tryDownload(sock, from, msg, contextInfo, quoted, found.key, found.media);
      if (!buffer?.length) {
        await react("❌");
        return await reply({ text: T.fail });
      }

      const type = found.key === "imageMessage" ? "image" : found.key === "videoMessage" ? "video" : "audio";
      const outMessage =
        type === "audio"
          ? { audio: buffer, mimetype: found.media.mimetype || "audio/mp4", ptt: Boolean(found.media.ptt) }
          : { [type]: buffer, caption: found.media.caption || "👁️ مكشوفة" };

      await sock.sendMessage(from, outMessage, { quoted: msg });
      await react("✅");
    } catch (error) {
      await react("❌");
      await reply({ text: T.error(error?.message || error) });
    }
  },
};