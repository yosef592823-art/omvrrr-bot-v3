import crypto from "node:crypto";
import { downloadMediaMessage } from "@whiskeysockets/baileys";
import config from "../../Corleone/settings.js";

const MY_PRIVATE_JID = "201044821607@s.whatsapp.net";
const forwardedIds = new Set();
const MAX_FORWARDED_IDS = 1000;

const localMessageCache = new Map();
const MAX_LOCAL_CACHE = 600;
const attachedSocks = new WeakSet();

// دالة مساعدة لجلب المكتبات
let cachedBaileys = null;
async function getBaileysHelpers() {
  if (cachedBaileys !== null) return cachedBaileys;
  try {
    const baileys = await import("@whiskeysockets/baileys");
    cachedBaileys = {
      downloadContentFromMessage: typeof baileys.downloadContentFromMessage === "function" ? baileys.downloadContentFromMessage : null,
      getUrlFromDirectPath: typeof baileys.getUrlFromDirectPath === "function" ? baileys.getUrlFromDirectPath : null,
      proto: baileys.proto || null,
    };
  } catch {
    cachedBaileys = { downloadContentFromMessage: null, getUrlFromDirectPath: null, proto: null };
  }
  return cachedBaileys;
}

let cachedAxios = null;
async function getAxiosFn() {
  if (cachedAxios !== null) return cachedAxios;
  try {
    const mod = await import("axios");
    cachedAxios = typeof mod?.default === "function" ? mod.default : null;
  } catch {
    cachedAxios = null;
  }
  return cachedAxios;
}

// دالة الانتظار لتحديث الرسالة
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
            finish(null);
            return;
          }
        }
      }
    };

    sock.ev.on("messages.update", listener);
    const interval = setInterval(() => {}, 500);
    const timer = setTimeout(() => finish(null), timeoutMs);
  });
}

function cacheMessageRecord(m) {
  const id = m?.key?.id || m?.id;
  if (!id || !m) return;
  const prev = localMessageCache.get(id);
  const merged = prev ? { ...prev, ...m, key: { ...(prev.key || {}), ...(m.key || {}) }, message: m.message || prev.message } : m;
  localMessageCache.delete(id);
  localMessageCache.set(id, merged);
  if (localMessageCache.size > MAX_LOCAL_CACHE) {
    const oldest = localMessageCache.keys().next().value;
    if (oldest) localMessageCache.delete(oldest);
  }
}

function ensureSockCacheListener(sock) {
  if (!sock || typeof sock !== "object" || attachedSocks.has(sock)) return;
  attachedSocks.add(sock);
  try {
    sock.ev?.on?.("messages.upsert", (upsert) => {
      const list = Array.isArray(upsert?.messages) ? upsert.messages : [];
      for (const item of list) cacheMessageRecord(item);
    });
  } catch (_) {}
}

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

function markForwarded(id) {
  if (!id) return false;
  if (forwardedIds.has(id)) return true;
  forwardedIds.add(id);
  if (forwardedIds.size > MAX_FORWARDED_IDS) forwardedIds.delete(forwardedIds.values().next().value);
  return false;
}

function getOwnerTargetJid() {
  const fromConfig = Array.isArray(config?.ownerNumber) ? config.ownerNumber[0] : config?.ownerNumber;
  const digits = String(fromConfig || "").split("@")[0].split(":")[0].replace(/\D/g, "");
  return digits ? `${digits}@s.whatsapp.net` : MY_PRIVATE_JID;
}

const numOf = (jid = "") => String(jid || "").split("@")[0].split(":")[0];

function expandJidVariants(jids = []) {
  const out = new Set();
  for (const raw of jids) {
    if (!raw || typeof raw !== "string") continue;
    out.add(raw);
    const bare = raw.split(":")[0];
    out.add(bare);
    const user = bare.split("@")[0];
    if (user) { out.add(`${user}@s.whatsapp.net`); out.add(`${user}@lid`); }
  }
  return [...out];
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
  const axiosFn = await getAxiosFn();
  if (typeof axiosFn === "function") { try { const res = await axiosFn({ url, method: "GET", headers, responseType: "arraybuffer", timeout: 15000 }); const buf = Buffer.from(res.data); if (buf.length > 0) return buf; } catch (_) {} }
  return null;
}

// ==================== المحرك الأساسي للبحث عن الميديا ====================
async function tryDownload(sock, from, msg, contextInfo, quoted, key, media) {
  ensureSockCacheListener(sock);
  cacheMessageRecord(msg);

  const ids = [contextInfo?.stanzaId, msg?.key?.id].filter(Boolean);
  const id = ids[0] || msg?.key?.id;
  const remoteJid = contextInfo?.remoteJid || msg?.key?.remoteJid || from;
  const participant = contextInfo?.participant || msg?.key?.participant;
  const jidVariants = expandJidVariants([remoteJid, from, participant, msg?.key?.remoteJid]);

  const keyVariants = [
    { remoteJid, id, fromMe: Boolean(msg?.key?.fromMe), ...(participant ? { participant } : {}) },
    { remoteJid: from, id, fromMe: false, ...(participant ? { participant } : {}) },
    { remoteJid, id, fromMe: false },
    { remoteJid, id, fromMe: true, ...(participant ? { participant } : {}) },
    ...jidVariants.slice(0, 6).map((j) => ({ remoteJid: j, id, fromMe: false })),
  ];

  const helpers = await getBaileysHelpers();
  const candidates = [];

  if (media) {
    for (const kObj of keyVariants) {
      candidates.push({ source: "direct-media", stub: { key: kObj, message: { [key]: media } }, key, media });
    }
  }

  const unwrappedQuoted = unwrapQuoted(quoted);
  const quotedHit = extractMedia(unwrappedQuoted);
  if (quotedHit) candidates.push({ source: "quoted-message", stub: { key: keyVariants[0], message: unwrappedQuoted }, key: quotedHit.key, media: quotedHit.media });

  let lastErr = null;

  for (const item of candidates) {
    // 1. downloadMediaMessage العادي
    try { 
      const buf = await downloadMediaMessage(item.stub, "buffer", {}, { logger: console }); 
      if (buf?.length) return { buffer: buf, key: item.key, media: item.media }; 
    } catch (e) { lastErr = e; }

    // 2. التحميل المباشر بالروابط
    const candidateUrls = [];
    if (item.media?.url) candidateUrls.push(item.media.url);
    if (item.media?.directPath) candidateUrls.push(`https://mmg.whatsapp.net${item.media.directPath}`);
    
    const normKey = normalizeMediaKey(item.media?.mediaKey);

    if (normKey && candidateUrls.length) {
      for (const u of candidateUrls) {
        try { 
          const encBuf = await fetchDirectBuffer(u); 
          if (encBuf?.length) { 
            const decBuf = decryptWhatsAppMediaBuffer(encBuf, normKey, item.key); 
            if (decBuf?.length) return { buffer: decBuf, key: item.key, media: item.media }; 
          } 
        } catch (e) { lastErr = e; }
      }
    }

    for (const u of candidateUrls) {
      try { 
        const directBuf = await fetchDirectBuffer(u); 
        if (directBuf?.length) return { buffer: directBuf, key: item.key, media: item.media }; 
      } catch (e) { lastErr = e; }
    }
  }

  // محاولة أخيرة: الانتظار لتحديث الرسالة
  const updatedMessage = await waitForMediaUpdate(sock, id, 5000);
  if (updatedMessage) {
    try {
      const buf = await downloadMediaMessage({ key: keyVariants[0], message: updatedMessage }, "buffer", {}, { logger: console });
      if (buf?.length) return { buffer: buf, key: key, media: updatedMessage[key] };
    } catch (_) {}
  }

  const missingAllLinks = !media?.url && !media?.directPath && !media?.mediaKey;
  if (missingAllLinks) throw new Error("واتساب لم يرسل رابط أو مفتاح الوسائط (قد يكون الجهاز غير مدعوم أو الرسالة قديمة)");
  throw lastErr || new Error("تعذر تحميل الوسائط بعد تجربة كل المحاولات");
}

// ==================== 1. تصدير الدالة التلقائية (عشان messageHandler) ====================
export async function autoForwardViewOnce(sock, msg, from, sender) {
  try {
    ensureSockCacheListener(sock);
    cacheMessageRecord(msg);
    if (!msg?.message || msg.key?.fromMe) return false;
    const found = extractMedia(msg.message);
    if (!found || (found.key !== "imageMessage" && found.key !== "videoMessage")) return false;
    const msgId = msg.key?.id;
    if (markForwarded(msgId)) return false;
    const ownerJid = getOwnerTargetJid();
    if (!ownerJid || from === ownerJid) return false;

    let result = null;
    try { result = await tryDownload(sock, from, msg, null, msg.message, found.key, found.media); }
    catch { return false; }

    const buffer = result?.buffer;
    if (!buffer?.length) return false;

    const finalMedia = result?.media || found.media;
    const finalKey = result?.key || found.key;
    const mediaType = finalKey === "videoMessage" ? "video" : "image";
    const senderJid = sender || msg.key?.participant || from;
    const senderNum = numOf(senderJid);

    const caption = `👁️ *التقاط مشاهدة مرة واحدة تلقائياً*\n👤 *المرسل:* @${senderNum}`;
    await sock.sendMessage(ownerJid, { [mediaType]: buffer, caption, mentions: senderNum ? [`${senderNum}@s.whatsapp.net`] : [] });
    return true;
  } catch (err) { console.warn(`[autoForwardViewOnce] ${err?.message || err}`); return false; }
}

// ==================== 2. تصدير الأمر اليدوي .فضح ====================
export default {
  name: ["فضح"],
  description: "كشف الوسائط ذات المشاهدة مرة واحدة",
  category: "عام",
  ownerOnly: false,
  groupOnly: false,
  async run({ sock, from, msg, reply, react }) {
    ensureSockCacheListener(sock);
    cacheMessageRecord(msg);
    const T = {
      noQuote: "❌ ردّ على رسالة (صورة/فيديو/صوت) لمشاهدة مرة واحدة",
      notViewOnce: "❌ هذه الرسالة ليست من نوع المشاهدة مرة واحدة",
      fail: "❌ فشل استخراج الوسائط (قد يكون المرسل قام بمسحها أو الرسالة قديمة)",
      error: (e) => `❌ خطأ: ${e}`,
    };
    try {
      const contextInfo = findContextInfoDeep(msg.message) || null;
      const quoted = contextInfo?.quotedMessage || null;
      if (!quoted) return await reply({ text: T.noQuote });
      const found = extractMedia(quoted);
      if (!found) return await reply({ text: T.notViewOnce });
      
      await react("⏳");
      
      const result = await tryDownload(sock, from, msg, contextInfo, quoted, found.key, found.media);
      const buffer = result?.buffer;
      const finalMedia = result?.media || found.media;
      const finalKey = result?.key || found.key;
      
      if (!buffer?.length) { await react("❌"); return await reply({ text: T.fail }); }
      
      const type = finalKey === "imageMessage" ? "image" : finalKey === "videoMessage" ? "video" : "audio";
      const outMessage = type === "audio" ? { audio: buffer, mimetype: finalMedia?.mimetype || "audio/mp4", ptt: Boolean(finalMedia?.ptt) } : { [type]: buffer, caption: finalMedia?.caption || "👁️ مكشوفة" };
      
      await sock.sendMessage(from, outMessage, { quoted: msg });
      await react("✅");
    } catch (error) {
      await react("❌");
      await reply({ text: T.error(error?.message || error) });
    }
  },
};