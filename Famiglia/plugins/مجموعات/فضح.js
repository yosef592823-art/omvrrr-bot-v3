import crypto from "node:crypto";
import { downloadMediaMessage, proto as baileysProto } from "@whiskeysockets/baileys";
import config from "../../Corleone/settings.js";

// استيراد مكتبات متعددة للمساعدة في محاولة استخراج الوسائط
let outlawHelpers = null;
let redxHelpers = null;
let stdBaileys = null;

async function loadHelpers() {
  if (!outlawHelpers) {
    try {
      const mod = await import("@outlaw1/baileys");
      outlawHelpers = mod;
      console.log("[فضح] تم تحميل @outlaw1/baileys بنجاح");
    } catch (e) {
      console.warn(`[فضح] تعذر تحميل @outlaw1/baileys: ${e.message}`);
    }
  }
  if (!redxHelpers) {
    try {
      const mod = await import("@redxmini/redx-baileys");
      redxHelpers = mod;
      console.log("[فضح] تم تحميل @redxmini/redx-baileys بنجاح");
    } catch (e) {
      // تجاهل الخطأ، المكتبة قد لا تكون مثبتة
    }
  }
  if (!stdBaileys) {
    try {
      stdBaileys = await import("@whiskeysockets/baileys");
    } catch (e) {
      console.warn(`[فضح] تعذر تحميل @whiskeysockets/baileys: ${e.message}`);
    }
  }
}

// دالة الانتظار الذكية: تستمع لتحديثات الرسالة من الهاتف
function waitForMediaUpdate(sock, msgId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let isDone = false;
    const finish = (result) => {
      if (isDone) return;
      isDone = true;
      sock.ev.off("messages.update", listener);
      clearInterval(interval);
      clearTimeout(timer);
      resolve(result);
    };

    const listener = (updates) => {
      const list = Array.isArray(updates) ? updates : [];
      for (const upd of list) {
        if (upd.key?.id === msgId) {
          const msg = upd.update?.message;
          if (msg) {
            const media = msg.imageMessage || msg.videoMessage || msg.audioMessage;
            if (media && (media.url || media.directPath || media.mediaKey)) {
              finish(msg);
              return;
            }
          }
          const stubParams = upd.update?.messageStubParameters;
          if (stubParams?.includes('view_once_unavailable')) {
            console.warn(`[فضح] الوسائط غير متاحة لهذا الجهاز (ID: ${msgId})`);
            finish(null);
            return;
          }
        }
      }
    };

    sock.ev.on("messages.update", listener);

    const interval = setInterval(() => {
      // لا يوجد كاش محلي هنا، نعتمد فقط على الحدث
    }, 500);

    const timer = setTimeout(() => finish(null), timeoutMs);
  });
}

// دوال مساعدة لاستخراج الوسائط من هيكل الرسالة
function findContextInfoDeep(obj, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 8) return null;
  if (obj.contextInfo && typeof obj.contextInfo === "object") return obj.contextInfo;
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object") {
      const found = findContextInfoDeep(val, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function unwrapQuoted(quoted) {
  let cur = quoted;
  for (let i = 0; i < 16 && cur; i++) {
    cur = cur.ephemeralMessage?.message || cur.viewOnceMessageV3?.message || cur.viewOnceMessageV2?.message || cur.viewOnceMessage?.message || cur.viewOnceMessageV2Extension?.message || cur.documentWithCaptionMessage?.message || cur.editedMessage?.message || cur.associatedChildMessage?.message || cur;
  }
  return cur;
}

function hasViewOnceWrapper(obj) {
  if (!obj || typeof obj !== "object") return false;
  return Boolean(obj.viewOnceMessage || obj.viewOnceMessageV2 || obj.viewOnceMessageV3 || obj.viewOnceMessageV2Extension || obj.ephemeralMessage?.message?.viewOnceMessage || obj.ephemeralMessage?.message?.viewOnceMessageV2 || obj.ephemeralMessage?.message?.viewOnceMessageV3);
}

function isViewOncePlaceholder(quoted, unwrapped) {
  const text = unwrapped?.conversation || unwrapped?.extendedTextMessage?.text || unwrapped?.placeholderMessage?.text || quoted?.conversation || quoted?.extendedTextMessage?.text || "";
  return /view once|only open it on your phone|مشاهدة مرة واحدة/i.test(text);
}

function extractMedia(quoted) {
  const message = unwrapQuoted(quoted);
  if (!message) return null;
  const key = ["imageMessage", "videoMessage", "audioMessage"].find((k) => Boolean(message?.[k]));
  const isViewOnce = Boolean(hasViewOnceWrapper(quoted) || hasViewOnceWrapper(message) || message?.[key]?.viewOnce === true || isViewOncePlaceholder(quoted, message));
  if (!isViewOnce) return null;
  return { key: key || "imageMessage", media: key ? message[key] : null, unwrappedMessage: message };
}

function normalizeMediaKey(mediaKey) {
  if (!mediaKey) return null;
  if (Buffer.isBuffer(mediaKey)) return mediaKey;
  if (mediaKey instanceof Uint8Array) return Buffer.from(mediaKey);
  if (typeof mediaKey === "string") { try { const buf = Buffer.from(mediaKey, "base64"); if (buf.length > 0) return buf; } catch (_) {} }
  if (typeof mediaKey === "object") { const vals = Object.values(mediaKey).filter((n) => typeof n === "number"); if (vals.length > 0) return Buffer.from(vals); }
  return null;
}

function mediaKeyToContentType(key) { if (key === "videoMessage") return "video"; if (key === "audioMessage") return "audio"; return "image"; }
function hkdfInfoForKey(key) { if (key === "videoMessage") return Buffer.from("WhatsApp Video Keys"); if (key === "audioMessage") return Buffer.from("WhatsApp Audio Keys"); return Buffer.from("WhatsApp Image Keys"); }

function decryptWhatsAppMediaBuffer(encBuffer, rawMediaKey, msgKey) {
  const mediaKey = normalizeMediaKey(rawMediaKey);
  if (!mediaKey || mediaKey.length < 32 || !Buffer.isBuffer(encBuffer) || encBuffer.length <= 10) return null;
  const info = hkdfInfoForKey(msgKey);
  const expanded = crypto.hkdfSync("sha256", mediaKey, Buffer.alloc(0), info, 112);
  const expandedBuf = Buffer.from(expanded);
  const iv = expandedBuf.subarray(0, 16); const cipherKey = expandedBuf.subarray(16, 48); const macKey = expandedBuf.subarray(48, 80);
  const fileData = encBuffer.subarray(0, encBuffer.length - 10); const mac = encBuffer.subarray(encBuffer.length - 10);
  const computedMac = crypto.createHmac("sha256", macKey).update(Buffer.concat([iv, fileData])).digest().subarray(0, 10);
  if (!crypto.timingSafeEqual(mac, computedMac)) return null;
  const decipher = crypto.createDecipheriv("aes-256-cbc", cipherKey, iv);
  return Buffer.concat([decipher.update(fileData), decipher.final()]);
}

async function fetchDirectBuffer(url) {
  const headers = { "User-Agent": "WhatsApp/2.24.20.78 A", Accept: "*/*" };
  if (typeof fetch === "function") { try { const resp = await fetch(url, { headers }); if (resp?.ok) { const ab = await resp.arrayBuffer(); const buf = Buffer.from(ab); if (buf.length > 0) return buf; } } catch (_) {} }
  try {
    const mod = await import("axios");
    const axiosFn = typeof mod?.default === "function" ? mod.default : null;
    if (axiosFn) { try { const res = await axiosFn({ url, method: "GET", headers, responseType: "arraybuffer", timeout: 15000 }); const buf = Buffer.from(res.data); if (buf.length > 0) return buf; } catch (_) {} }
  } catch (_) {}
  return null;
}

// ==================== دوال استخراج الوسائط المتعددة ====================

/**
 * المحاولة 1: استخدام sock.rvo() من مكتبة @outlaw1/baileys
 */
async function tryRvo(sock, quotedMessage) {
  if (!outlawHelpers || typeof sock.rvo !== "function") return null;
  try {
    console.log("[فضح] محاولة استخدام sock.rvo()...");
    const result = await sock.rvo(quotedMessage);
    if (result?.buffer) {
      console.log("[فضح] ✅ نجح sock.rvo()");
      return { buffer: result.buffer, key: result.type === "video" ? "videoMessage" : "imageMessage", media: result };
    }
  } catch (e) {
    console.warn(`[فضح] فشل sock.rvo(): ${e.message}`);
  }
  return null;
}

/**
 * المحاولة 2: استخدام updateMediaMessage ثم downloadMediaMessage
 */
async function tryUpdateMediaMessage(sock, keyObj, messageObj) {
  if (typeof sock.updateMediaMessage !== "function") return null;
  try {
    console.log("[فضح] محاولة استخدام updateMediaMessage...");
    const updated = await sock.updateMediaMessage({ key: keyObj, message: messageObj });
    if (updated?.message) {
      const hit = extractMedia(updated.message);
      if (hit?.media) {
        const buf = await downloadMediaMessage(updated, "buffer", {}, { reuploadRequest: sock.updateMediaMessage });
        if (buf?.length) {
          console.log("[فضح] ✅ نجح updateMediaMessage");
          return { buffer: buf, key: hit.key, media: hit.media };
        }
      }
    }
  } catch (e) {
    console.warn(`[فضح] فشل updateMediaMessage: ${e.message}`);
  }
  return null;
}

/**
 * المحاولة 3: انتظار تحديث الرسالة عبر messages.update
 */
async function tryWaitForUpdate(sock, msgId, keyObj) {
  console.log("[فضح] محاولة الانتظار لتحديث الرسالة...");
  // إرسال طلب إعادة إرسال إذا كان proto متاحاً
  const proto = baileysProto || redxHelpers?.proto || outlawHelpers?.proto;
  if (proto?.Message?.PeerDataOperationRequestMessage?.PeerDataOperationRequestType?.PLACEHOLDER_MESSAGE_RESEND) {
    try {
      const resendType = proto.Message.PeerDataOperationRequestMessage.PeerDataOperationRequestType.PLACEHOLDER_MESSAGE_RESEND;
      await sock.relayMessage(sock.user?.id || keyObj.remoteJid, {
        peerDataOperationRequestMessage: {
          peerDataOperationRequestType: resendType,
          placeholderMessageResendRequest: [{ messageKey: keyObj }],
        },
      }, { messageId: `RESEND_${Date.now()}` });
    } catch (e) {
      console.warn(`[فضح] فشل إرسال طلب إعادة الإرسال: ${e.message}`);
    }
  }

  const updatedMessage = await waitForMediaUpdate(sock, msgId, 15000);
  if (updatedMessage) {
    const hit = extractMedia(updatedMessage);
    if (hit?.media) {
      const buf = await downloadMediaMessage({ key: keyObj, message: updatedMessage }, "buffer", {}, { reuploadRequest: sock.updateMediaMessage });
      if (buf?.length) {
        console.log("[فضح] ✅ نجح الانتظار للتحديث");
        return { buffer: buf, key: hit.key, media: hit.media };
      }
    }
  }
  return null;
}

/**
 * المحاولة 4: التحميل المباشر باستخدام URL/directPath/mediaKey
 */
async function tryDirectDownload(media, key) {
  if (!media) return null;
  console.log("[فضح] محاولة التحميل المباشر (URL/directPath)...");
  const helpers = stdBaileys || redxHelpers || outlawHelpers;
  if (!helpers) return null;

  // بناء قائمة الروابط المحتملة
  const urls = [];
  const pushUrl = (u) => { if (u && /^https?:\/\//i.test(String(u)) && !urls.includes(String(u))) urls.push(String(u)); };
  pushUrl(media.url); pushUrl(media.downloadUrl); pushUrl(media.mediaUrl); pushUrl(media.staticUrl);

  // بناء روابط من directPath
  if (media.directPath) {
    const dp = String(media.directPath).startsWith("/") ? String(media.directPath) : `/${String(media.directPath)}`;
    if (typeof helpers.getUrlFromDirectPath === "function") {
      try { pushUrl(helpers.getUrlFromDirectPath(dp)); } catch (_) {}
    }
    pushUrl(`https://mmg.whatsapp.net${dp}`);
    pushUrl(`https://web.whatsapp.net${dp}`);
    pushUrl(`https://media.whatsapp.net${dp}`);
  }

  // محاولة التحميل المباشر وفك التشفير
  const normKey = normalizeMediaKey(media.mediaKey);
  for (const url of urls) {
    // 1. محاولة fetch/axios المباشر
    const directBuf = await fetchDirectBuffer(url);
    if (directBuf?.length) {
      // إذا كان لدينا مفتاح، نحاول فك التشفير
      if (normKey) {
        const decBuf = decryptWhatsAppMediaBuffer(directBuf, normKey, key);
        if (decBuf?.length) {
          console.log("[فضح] ✅ نجح التحميل المباشر (مع فك التشفير)");
          return { buffer: decBuf, key, media };
        }
      }
      // إذا لم يكن هناك مفتاح، قد يكون الملف غير مشفر (نادراً)
      console.log("[فضح] ✅ نجح التحميل المباشر (بدون فك تشفير)");
      return { buffer: directBuf, key, media };
    }

    // 2. محاولة downloadContentFromMessage إذا كانت الدالة متاحة
    if (normKey && typeof helpers.downloadContentFromMessage === "function") {
      try {
        const stream = await helpers.downloadContentFromMessage({ ...media, mediaKey: normKey, url }, mediaKeyToContentType(key));
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        const buf = Buffer.concat(chunks);
        if (buf?.length) {
          console.log("[فضح] ✅ نجح downloadContentFromMessage");
          return { buffer: buf, key, media };
        }
      } catch (e) {
        console.warn(`[فضح] فشل downloadContentFromMessage: ${e.message}`);
      }
    }
  }

  return null;
}

// ==================== الدالة الرئيسية ====================

export default {
  name: ["فضح"],
  description: "كشف الوسائط ذات المشاهدة مرة واحدة (محاولة متعددة الطرق)",
  category: "عام",
  ownerOnly: false,
  groupOnly: false,
  async run({ sock, from, msg, reply, react }) {
    await loadHelpers();

    const T = {
      noQuote: "❌ ردّ على رسالة (صورة/فيديو/صوت) لمشاهدة مرة واحدة",
      notViewOnce: "❌ هذه الرسالة ليست من نوع المشاهدة مرة واحدة",
      fail: "❌ فشل استخراج الوسائط بجميع الطرق المتاحة.",
      error: (e) => `❌ خطأ: ${e}`,
    };

    try {
      const contextInfo = findContextInfoDeep(msg.message) || null;
      const quoted = contextInfo?.quotedMessage || null;
      if (!quoted) return await reply({ text: T.noQuote });

      const found = extractMedia(quoted);
      if (!found) return await reply({ text: T.notViewOnce });

      const msgId = contextInfo?.stanzaId || msg?.key?.id;
      const remoteJid = contextInfo?.remoteJid || msg?.key?.remoteJid || from;
      const participant = contextInfo?.participant || msg?.key?.participant;
      const keyObj = { remoteJid, id: msgId, fromMe: Boolean(msg?.key?.fromMe), ...(participant ? { participant } : {}) };

      await react("⏳");

      let result = null;

      // 1. محاولة sock.rvo() (إذا كانت المكتبة تدعمها)
      result = await tryRvo(sock, quoted);
      if (result) { await react("✅"); return sendResult(sock, from, msg, result); }

      // 2. محاولة updateMediaMessage
      result = await tryUpdateMediaMessage(sock, keyObj, quoted);
      if (result) { await react("✅"); return sendResult(sock, from, msg, result); }

      // 3. محاولة الانتظار لتحديث الرسالة
      result = await tryWaitForUpdate(sock, msgId, keyObj);
      if (result) { await react("✅"); return sendResult(sock, from, msg, result); }

      // 4. محاولة التحميل المباشر
      if (found.media) {
        result = await tryDirectDownload(found.media, found.key);
        if (result) { await react("✅"); return sendResult(sock, from, msg, result); }
      }

      // 5. محاولة أخيرة: استخدام downloadMediaMessage مباشرة على الرسالة الأصلية
      try {
        const buf = await downloadMediaMessage({ key: keyObj, message: quoted }, "buffer", {}, { reuploadRequest: sock.updateMediaMessage });
        if (buf?.length) {
          console.log("[فضح] ✅ نجح downloadMediaMessage المباشر (احتياطي)");
          await react("✅");
          return sendResult(sock, from, msg, { buffer: buf, key: found.key, media: found.media });
        }
      } catch (e) {
        console.warn(`[فضح] فشل downloadMediaMessage الاحتياطي: ${e.message}`);
      }

      // إذا وصلنا إلى هنا، فشلت كل المحاولات
      await react("❌");
      return await reply({ text: T.fail });

    } catch (error) {
      console.error(`[فضح] خطأ غير متوقع: ${error.stack || error.message}`);
      await react("❌");
      await reply({ text: T.error(error?.message || error) });
    }
  },
};

// دالة مساعدة لإرسال النتيجة النهائية
async function sendResult(sock, from, originalMsg, result) {
  const type = result.key === "imageMessage" ? "image" : result.key === "videoMessage" ? "video" : "audio";
  const outMessage = type === "audio"
    ? { audio: result.buffer, mimetype: result.media?.mimetype || "audio/mp4", ptt: Boolean(result.media?.ptt) }
    : { [type]: result.buffer, caption: result.media?.caption || "👁️ مكشوفة" };
  await sock.sendMessage(from, outMessage, { quoted: originalMsg });
}