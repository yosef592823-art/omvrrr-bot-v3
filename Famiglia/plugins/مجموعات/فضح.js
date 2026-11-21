import { downloadMediaMessage } from "@whiskeysockets/baileys";

function unwrapQuoted(quoted) {
  let cur = quoted;
  for (let i = 0; i < 6 && cur; i++) {
    cur =
      cur.ephemeralMessage?.message ||
      cur.viewOnceMessageV2?.message ||
      cur.viewOnceMessage?.message ||
      cur.viewOnceMessageV2Extension?.message ||
      cur;
  }
  return cur;
}

function extractMedia(quoted) {
  const message = unwrapQuoted(quoted);
  if (!message) return null;
  const key = ["imageMessage", "videoMessage", "audioMessage"].find((k) => Boolean(message?.[k]));
  if (!key) return null;
  const isViewOnce = Boolean(
    quoted?.viewOnceMessageV2 ||
    quoted?.viewOnceMessage ||
    quoted?.viewOnceMessageV2Extension ||
    quoted?.ephemeralMessage?.message?.viewOnceMessageV2 ||
    quoted?.ephemeralMessage?.message?.viewOnceMessage ||
    message?.[key]?.viewOnce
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
  if (store?.messages?.[remoteJid]) {
    const bucket = store.messages[remoteJid];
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

async function tryDownload(sock, from, msg, contextInfo, quoted, key, media) {
  const id = contextInfo?.stanzaId || msg.key?.id;
  const remoteJid = contextInfo?.remoteJid || from;
  const keyObj = {
    remoteJid,
    id,
    fromMe: false,
    ...(contextInfo?.participant ? { participant: contextInfo.participant } : {}),
  };
  const opts = { logger: console, reuploadRequest: sock.updateMediaMessage };

  const candidates = [];
  const stored = await findFromStores(sock, remoteJid, id) || await findFromStores(sock, from, id);
  if (stored?.message) candidates.push(stored);
  candidates.push({ key: keyObj, message: { [key]: media } });
  candidates.push({ key: keyObj, message: quoted });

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
  category: "المجموعات",
  ownerOnly: false,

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

      console.log("FADH_DEBUG:", {
        quotedKeys: Object.keys(quoted || {}),
        unwrappedKeys: Object.keys(found.unwrappedMessage || {}),
        key: found.key,
        hasUrl: Boolean(found.media?.url),
        hasDirectPath: Boolean(found.media?.directPath),
        hasMediaKey: Boolean(found.media?.mediaKey),
        stanzaId: contextInfo?.stanzaId,
      });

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
      await reply({ text: T.error(error.message) });
    }
  },
};
