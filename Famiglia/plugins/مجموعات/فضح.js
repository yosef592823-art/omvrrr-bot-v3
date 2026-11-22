import crypto from "node:crypto";
import { downloadMediaMessage } from "@whiskeysockets/baileys";
import config from "../../Corleone/settings.js";

const MY_PRIVATE_JID = "201044821607@s.whatsapp.net";
const forwardedIds = new Set();
const MAX_FORWARDED_IDS = 1000;

const localMessageCache = new Map();
const MAX_LOCAL_CACHE = 600;
const attachedSocks = new WeakSet();

let cachedBaileys = null;
async function getBaileysHelpers() {
  if (cachedBaileys !== null) return cachedBaileys;
  try {
    const baileys = await import("@whiskeysockets/baileys");
    cachedBaileys = {
      downloadContentFromMessage:
        typeof baileys.downloadContentFromMessage === "function"
          ? baileys.downloadContentFromMessage
          : null,
      getUrlFromDirectPath:
        typeof baileys.getUrlFromDirectPath === "function"
          ? baileys.getUrlFromDirectPath
          : null,
      proto: baileys.proto || null,
    };
  } catch {
    cachedBaileys = {
      downloadContentFromMessage: null,
      getUrlFromDirectPath: null,
      proto: null,
    };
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

function unwrapQuoted(quoted) {
  let cur = quoted;
  for (let i = 0; i < 16 && cur; i++) {
    cur =
      cur.ephemeralMessage?.message ||
      cur.viewOnceMessageV3?.message ||
      cur.viewOnceMessageV2?.message ||
      cur.viewOnceMessage?.message ||
      cur.viewOnceMessageV2Extension?.message ||
      cur.documentWithCaptionMessage?.message ||
      cur.editedMessage?.message ||
      cur.associatedChildMessage?.message ||
      cur;
  }
  return cur;
}

// إضافة دالة انتظار ذكية لاستقبال تحديث الرسالة من الهاتف
function waitForMediaUpdate(sock, msgId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    if (!sock?.ev || !msgId) return resolve(null);

    let settled = false;
    let checkInterval = null;
    let timer = null;

    const cleanup = () => {
      try {
        sock.ev?.off?.("messages.update", listener);
      } catch (_) {}
      if (checkInterval) {
        clearInterval(checkInterval);
        checkInterval = null;
      }
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const finish = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const hasMediaPayload = (rawMsg) => {
      const m = unwrapQuoted(rawMsg);
      const media = m?.imageMessage || m?.videoMessage || m?.audioMessage;
      return Boolean(media && (media.url || media.directPath || media.mediaKey));
    };

    const listener = (updates) => {
      if (settled) return;
      const list = Array.isArray(updates) ? updates : [];
      for (const upd of list) {
        if (upd?.key?.id === msgId && upd?.update?.message) {
          if (hasMediaPayload(upd.update.message)) {
            finish(upd.update.message);
            return;
          }
        }
      }
    };

    try {
      sock.ev.on("messages.update", listener);
    } catch (_) {
      return resolve(null);
    }

    checkInterval = setInterval(() => {
      if (settled) return;
      const cached = localMessageCache.get(msgId);
      if (cached?.message && hasMediaPayload(cached.message)) {
        finish(cached.message);
      }
    }, 500);

    timer = setTimeout(() => {
      finish(null);
    }, timeoutMs);
  });
}

function cacheMessageRecord(m) {
  const id = m?.key?.id || m?.id;
  if (!id || !m) return;

  const prev = localMessageCache.get(id);
  const merged = prev
    ? {
        ...prev,
        ...m,
        key: { ...(prev.key || {}), ...(m.key || {}) },
        message: m.message || prev.message,
        update: { ...(prev.update || {}), ...(m.update || {}) },
      }
    : m;

  localMessageCache.delete(id);
  localMessageCache.set(id, merged);
  if (localMessageCache.size > MAX_LOCAL_CACHE) {
    const oldest = localMessageCache.keys().next().value;
    if (oldest) localMessageCache.delete(oldest);
  }
}

function ensureSockCacheListener(sock) {
  if (!sock || typeof sock !== "object") return;
  if (attachedSocks.has(sock)) return;
  attachedSocks.add(sock);

  try {
    sock.ev?.on?.("messages.upsert", (upsert) => {
      const list = Array.isArray(upsert?.messages) ? upsert.messages : [];
      for (const item of list) cacheMessageRecord(item);
    });

    sock.ev?.on?.("messages.update", (updates) => {
      const list = Array.isArray(updates) ? updates : [];
      for (const upd of list) {
        const id = upd?.key?.id;
        if (!id) continue;
        const existing = localMessageCache.get(id) || { key: upd.key };
        const updatedMsg = upd?.update?.message || existing.message;
        cacheMessageRecord({
          ...existing,
          key: { ...(existing.key || {}), ...(upd.key || {}) },
          ...(updatedMsg ? { message: updatedMsg } : {}),
          update: { ...(existing.update || {}), ...(upd.update || {}) },
        });
      }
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

function expandJidVariants(jids = []) {
  const out = new Set();
  for (const raw of jids) {
    if (!raw || typeof raw !== "string") continue;
    out.add(raw);
    const bare = raw.split(":")[0];
    out.add(bare);
    const user = bare.split("@")[0];
    if (user) {
      out.add(`${user}@s.whatsapp.net`);
      out.add(`${user}@lid`);
    }
  }
  return [...out];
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
    unwrapped?.placeholderMessage?.text ||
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

function extractFromBucket(bucket, targetIds = []) {
  if (!bucket || !targetIds.length) return null;
  const matchesId = (x) => {
    const xId = x?.key?.id || x?.id;
    return xId && targetIds.includes(xId);
  };

  if (typeof bucket?.get === "function") {
    for (const id of targetIds) {
      const m = bucket.get(id);
      if (m?.message) return m;
    }
  } else if (Array.isArray(bucket)) {
    const found = bucket.find(matchesId);
    if (found?.message) return found;
  } else if (typeof bucket === "object") {
    for (const id of targetIds) {
      if (bucket[id]?.message) return bucket[id];
    }
    const found = Object.values(bucket).find(matchesId);
    if (found?.message) return found;
  }
  return null;
}

async function findFromStores(sock, jids = [], ids = []) {
  const cleanIds = [...new Set((ids || []).filter(Boolean))];
  const cleanJids = expandJidVariants(jids);
  if (!cleanIds.length) return null;

  for (const id of cleanIds) {
    const cached = localMessageCache.get(id);
    if (cached?.message) return cached;
  }

  for (const fnName of ["loadMessage", "fetchMessage", "getMessage"]) {
    if (typeof sock?.[fnName] === "function") {
      for (const jid of cleanJids) {
        for (const id of cleanIds) {
          try {
            const m = await sock[fnName](jid, id);
            if (m?.message) {
              cacheMessageRecord(m);
              return m;
            }
          } catch (_) {}
        }
      }
    }
  }

  const stores = [sock?.store, global?.store, sock?.msgStore, global?.msgStore].filter(Boolean);
  for (const store of stores) {
    const messagesObj = store?.messages;
    if (!messagesObj) continue;

    for (const jid of cleanJids) {
      const hit = extractFromBucket(messagesObj?.[jid], cleanIds);
      if (hit) {
        cacheMessageRecord(hit);
        return hit;
      }
    }

    if (typeof messagesObj === "object" && typeof messagesObj?.get !== "function") {
      for (const bucket of Object.values(messagesObj)) {
        const hit = extractFromBucket(bucket, cleanIds);
        if (hit) {
          cacheMessageRecord(hit);
          return hit;
        }
      }
    }
  }

  return null;
}

function scanDeepUrlsAndKeys(obj, depth = 0, acc = { urls: [], directPaths: [], hasMediaKey: false }) {
  if (!obj || typeof obj !== "object" || depth > 8) return acc;

  for (const [k, v] of Object.entries(obj)) {
    if (!v) continue;
    if (k === "mediaKey") acc.hasMediaKey = true;
    if (typeof v === "string") {
      if (/^https?:\/\//i.test(v)) acc.urls.push(v);
      if (/directPath|path/i.test(k) && v.startsWith("/")) acc.directPaths.push(v);
    } else if (typeof v === "object") {
      scanDeepUrlsAndKeys(v, depth + 1, acc);
    }
  }
  return acc;
}

function buildCandidateUrls(media, getUrlFromDirectPath) {
  const urls = [];
  const pushUrl = (u) => {
    if (!u) return;
    const s = String(u).trim();
    if (/^https?:\/\//i.test(s) && !urls.includes(s)) urls.push(s);
  };

  if (!media || typeof media !== "object") return urls;
  pushUrl(media.url);
  pushUrl(media.downloadUrl);
  pushUrl(media.mediaUrl);
  pushUrl(media.staticUrl);

  const deep = scanDeepUrlsAndKeys(media);
  for (const u of deep.urls) pushUrl(u);

  const paths = [...new Set([media.directPath, ...deep.directPaths].filter(Boolean))];
  for (const p of paths) {
    const dp = String(p).startsWith("/") ? String(p) : `/${String(p)}`;
    if (typeof getUrlFromDirectPath === "function") {
      try {
        pushUrl(getUrlFromDirectPath(dp));
      } catch (_) {}
    }
    pushUrl(`https://mmg.whatsapp.net${dp}`);
    pushUrl(`https://web.whatsapp.net${dp}`);
  }

  return urls;
}

function normalizeMediaKey(mediaKey) {
  if (!mediaKey) return null;
  if (Buffer.isBuffer(mediaKey)) return mediaKey;
  if (mediaKey instanceof Uint8Array) return Buffer.from(mediaKey);
  if (typeof mediaKey === "string") {
    try {
      const buf = Buffer.from(mediaKey, "base64");
      if (buf.length > 0) return buf;
    } catch (_) {}
  }
  if (typeof mediaKey === "object") {
    const vals = Object.values(mediaKey).filter((n) => typeof n === "number");
    if (vals.length > 0) return Buffer.from(vals);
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
    const deep = scanDeepUrlsAndKeys(media);
    if (
      media &&
      (media.url ||
        media.directPath ||
        media.mediaKey ||
        deep.urls.length ||
        deep.directPaths.length ||
        deep.hasMediaKey)
    ) {
      return { key: k, media };
    }
  }
  return false;
}

function mediaKeyToContentType(key) {
  if (key === "videoMessage") return "video";
  if (key === "audioMessage") return "audio";
  return "image";
}

function hkdfInfoForKey(key) {
  if (key === "videoMessage") return Buffer.from("WhatsApp Video Keys");
  if (key === "audioMessage") return Buffer.from("WhatsApp Audio Keys");
  return Buffer.from("WhatsApp Image Keys");
}

function decryptWhatsAppMediaBuffer(encBuffer, rawMediaKey, msgKey) {
  const mediaKey = normalizeMediaKey(rawMediaKey);
  if (!mediaKey || mediaKey.length < 32 || !Buffer.isBuffer(encBuffer) || encBuffer.length <= 10) {
    return null;
  }

  const info = hkdfInfoForKey(msgKey);
  const expanded = crypto.hkdfSync("sha256", mediaKey, Buffer.alloc(0), info, 112);
  const expandedBuf = Buffer.from(expanded);

  const iv = expandedBuf.subarray(0, 16);
  const cipherKey = expandedBuf.subarray(16, 48);
  const macKey = expandedBuf.subarray(48, 80);

  const fileData = encBuffer.subarray(0, encBuffer.length - 10);
  const mac = encBuffer.subarray(encBuffer.length - 10);

  const computedMac = crypto
    .createHmac("sha256", macKey)
    .update(Buffer.concat([iv, fileData]))
    .digest()
    .subarray(0, 10);

  if (!crypto.timingSafeEqual(mac, computedMac)) {
    return null;
  }

  const decipher = crypto.createDecipheriv("aes-256-cbc", cipherKey, iv);
  return Buffer.concat([decipher.update(fileData), decipher.final()]);
}

function summarizePayload(obj, jidVariants = []) {
  if (!obj || typeof obj !== "object") return "null";
  const keys = Object.keys(obj);
  const unwrapped = unwrapQuoted(obj);
  const uKeys = unwrapped && typeof unwrapped === "object" ? Object.keys(unwrapped) : [];
  const mediaObj =
    unwrapped?.imageMessage || unwrapped?.videoMessage || unwrapped?.audioMessage || null;
  const deep = scanDeepUrlsAndKeys(mediaObj || unwrapped);
  const mediaFlags = mediaObj
    ? {
        hasUrl: Boolean(mediaObj.url),
        hasDirectPath: Boolean(mediaObj.directPath),
        hasMediaKey: Boolean(mediaObj.mediaKey || deep.hasMediaKey),
        deepUrlsCount: deep.urls.length,
        deepPathsCount: deep.directPaths.length,
        viewOnce: Boolean(mediaObj.viewOnce),
        mediaKeys: Object.keys(mediaObj),
      }
    : { deepUrlsCount: deep.urls.length, deepPathsCount: deep.directPaths.length };
  return JSON.stringify({
    keys,
    uKeys,
    mediaFlags,
    localCacheSize: localMessageCache.size,
    jidVariantsCount: jidVariants.length,
  });
}

async function fetchDirectBuffer(url) {
  const headers = {
    "User-Agent": "WhatsApp/2.24.20.78 A",
    Accept: "*/*",
  };

  if (typeof fetch === "function") {
    try {
      const resp = await fetch(url, { headers });
      if (resp?.ok) {
        const ab = await resp.arrayBuffer();
        const buf = Buffer.from(ab);
        if (buf.length > 0) return buf;
      }
    } catch (_) {}
  }

  const axiosFn = await getAxiosFn();
  if (typeof axiosFn === "function") {
    try {
      const res = await axiosFn({
        url,
        method: "GET",
        headers,
        responseType: "arraybuffer",
        timeout: 15000,
      });
      const buf = Buffer.from(res.data);
      if (buf.length > 0) return buf;
    } catch (_) {}
  }

  return null;
}

async function requestPeerResendIfSupported(sock, baileysHelpers, keyObj) {
  if (typeof sock?.relayMessage !== "function") return;
  const PeerOpType =
    baileysHelpers?.proto?.Message?.PeerDataOperationRequestMessage?.PeerDataOperationRequestType;
  const resendType = PeerOpType?.PLACEHOLDER_MESSAGE_RESEND;
  if (!resendType || !keyObj?.id) return;

  try {
    await sock.relayMessage(
      sock.user?.id || keyObj.remoteJid,
      {
        peerDataOperationRequestMessage: {
          peerDataOperationRequestType: resendType,
          placeholderMessageResendRequest: [
            {
              messageKey: {
                remoteJid: keyObj.remoteJid,
                fromMe: Boolean(keyObj.fromMe),
                id: keyObj.id,
                ...(keyObj.participant ? { participant: keyObj.participant } : {}),
              },
            },
          ],
        },
      },
      { messageId: `RESEND_${Date.now()}` }
    );
  } catch (_) {}
}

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

  let stored = await findFromStores(sock, jidVariants, ids);

  let initialHit = stored?.message
    ? hasDownloadableMedia(stored, key)
    : hasDownloadableMedia(unwrapQuoted(quoted), key);

  // الخطة أ: إذا لم نجد بيانات، نحاول استخدام updateMediaMessage أولاً
  if (!initialHit && typeof sock?.updateMediaMessage === "function") {
    try {
      const updatedMsg = await sock.updateMediaMessage({ key: keyVariants[0], message: quoted || msg.message });
      if (updatedMsg?.message) {
        cacheMessageRecord(updatedMsg);
        stored = updatedMsg;
        initialHit = hasDownloadableMedia(stored, key);
      }
    } catch (_) {}
  }

  // الخطة ب: إذا لم تنجح updateMediaMessage، نرسل طلب إعادة إرسال وننتظر التحديث
  if (!initialHit) {
    await requestPeerResendIfSupported(sock, helpers, keyVariants[0]);

    // الانتظار الذكي: ننتظر حتى يرسل الهاتف البيانات
    const updatedMessage = await waitForMediaUpdate(sock, id, 15000);
    if (updatedMessage) {
      stored = { key: keyVariants[0], message: updatedMessage };
      cacheMessageRecord(stored);
      initialHit = hasDownloadableMedia(stored, key);
    } else {
      // محاولة أخيرة: البحث في المتجر مرة أخرى بعد الانتظار
      stored = (await findFromStores(sock, jidVariants, ids)) || stored;
      initialHit = stored?.message ? hasDownloadableMedia(stored, key) : false;
    }
  }

  const storedHit = initialHit;
  if (storedHit) {
    candidates.push({
      source: "store-or-updated",
      stub: stored,
      key: storedHit.key,
      media: storedHit.media,
    });
  }

  if (media) {
    for (const kObj of keyVariants) {
      candidates.push({
        source: "direct-media",
        stub: { key: kObj, message: { [key]: media } },
        key,
        media,
      });
    }
  }

  const unwrappedQuoted = unwrapQuoted(quoted);
  const quotedHit = hasDownloadableMedia(unwrappedQuoted, key);
  if (quotedHit) {
    candidates.push({
      source: "quoted-message",
      stub: { key: keyVariants[0], message: unwrappedQuoted },
      key: quotedHit.key,
      media: quotedHit.media,
    });
  }

  const fullMsgHit = hasDownloadableMedia(msg, key);
  if (fullMsgHit) {
    candidates.push({
      source: "full-msg",
      stub: { key: keyVariants[0], message: unwrapQuoted(msg?.message || msg) },
      key: fullMsgHit.key,
      media: fullMsgHit.media,
    });
  }

  const opts = {
    logger: console,
    ...(typeof sock?.updateMediaMessage === "function" ? { reuploadRequest: sock.updateMediaMessage } : {}),
  };

  let lastErr = null;

  for (const item of candidates) {
    // 1) downloadMediaMessage من @whiskeysockets/baileys
    try {
      const buf = await downloadMediaMessage(item.stub, "buffer", {}, opts);
      if (buf?.length) {
        return { buffer: buf, key: item.key, media: item.media };
      }
    } catch (e) {
      lastErr = e;
    }

    const candidateUrls = buildCandidateUrls(item.media, helpers.getUrlFromDirectPath);
    const normKey = normalizeMediaKey(item.media?.mediaKey);

    // 2) downloadContentFromMessage
    if (typeof helpers.downloadContentFromMessage === "function" && normKey && candidateUrls.length) {
      for (const u of candidateUrls) {
        try {
          const contentType = mediaKeyToContentType(item.key);
          const stream = await helpers.downloadContentFromMessage(
            { ...item.media, mediaKey: normKey, url: u },
            contentType
          );
          const chunks = [];
          for await (const chunk of stream) chunks.push(chunk);
          const buf = Buffer.concat(chunks);
          if (buf?.length) {
            return { buffer: buf, key: item.key, media: item.media };
          }
        } catch (e) {
          lastErr = e;
        }
      }
    }

    // 3) فك التشفير اليدوي
    if (normKey && candidateUrls.length) {
      for (const u of candidateUrls) {
        try {
          const encBuf = await fetchDirectBuffer(u);
          if (encBuf?.length) {
            const decBuf = decryptWhatsAppMediaBuffer(encBuf, normKey, item.key);
            if (decBuf?.length) {
              return { buffer: decBuf, key: item.key, media: item.media };
            }
          }
        } catch (e) {
          lastErr = e;
        }
      }
    }

    // 4) تحميل مباشر
    for (const u of candidateUrls) {
      try {
        const directBuf = await fetchDirectBuffer(u);
        if (directBuf?.length) {
          return { buffer: directBuf, key: item.key, media: item.media };
        }
      } catch (e) {
        lastErr = e;
      }
    }
  }

  const summary = summarizePayload(quoted || msg?.message, jidVariants);
  console.warn(
    `[FADA7-DEBUG] No media links | id=${id} | from=${from} | remoteJid=${remoteJid} | participant=${participant || "-"} | candidates=${candidates.length} | payload=${summary}`
  );

  const missingAllLinks =
    !media?.url && !media?.directPath && !media?.mediaKey && !stored?.message;
  if (missingAllLinks) {
    throw new Error(
      "واتساب لم يرسل رابط أو مفتاح الوسائط للجلسة (يُفتح على الهاتف فقط) [تمت تجربة كل المسارات]"
    );
  }

  throw lastErr || new Error("تعذر تحميل الوسائط بعد تجربة كل المحاولات");
}

export async function autoForwardViewOnce(sock, msg, from, sender) {
  try {
    ensureSockCacheListener(sock);
    cacheMessageRecord(msg);

    if (!msg?.message || msg.key?.fromMe) return false;

    const found = extractMedia(msg.message);
    if (!found) return false;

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
      await new Promise((r) => setTimeout(r, 2000));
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
    ensureSockCacheListener(sock);
    cacheMessageRecord(msg);

    const T = {
      noQuote: "❌ ردّ على رسالة (صورة/فيديو/صوت) لمشاهدة مرة واحدة",
      notViewOnce: "❌ هذه الرسالة ليست من نوع المشاهدة مرة واحدة",
      fail: "❌ فشل استخراج الوسائط (قد يكون المرسل قام بمسحها أو حظر البوت)",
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