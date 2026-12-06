import { downloadContentFromMessage, jidNormalizedUser } from "@whiskeysockets/baileys";

const MAX_ITEM_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_BYTES = 120 * 1024 * 1024;
const MAX_ITEMS = 40;
const TTL_MS = 12 * 60 * 60 * 1000;

const WRAPPERS = [
  "ephemeralMessage",
  "viewOnceMessageV3",
  "viewOnceMessageV2Extension",
  "viewOnceMessageV2",
  "viewOnceMessage",
  "documentWithCaptionMessage",
];

const TYPES = [
  { key: "imageMessage", type: "image", label: "صورة" },
  { key: "videoMessage", type: "video", label: "فيديو" },
  { key: "audioMessage", type: "audio", label: "رسالة صوتية" },
];

const cache = new Map();
const sentAutoIds = new Set();
let totalBytes = 0;

const drop = (id) => {
  const e = cache.get(id);
  if (!e) return;
  totalBytes -= e.buf.length;
  cache.delete(id);
};

const prune = () => {
  const now = Date.now();
  for (const [id, e] of cache) if (now - e.ts > TTL_MS) drop(id);
  while ((cache.size > MAX_ITEMS || totalBytes > MAX_TOTAL_BYTES) && cache.size) {
    drop(cache.keys().next().value);
  }
  if (sentAutoIds.size > 500) {
    const first = sentAutoIds.values().next().value;
    sentAutoIds.delete(first);
  }
};

function findViewOnceMedia(message) {
  let cur = message;
  let sawViewOnceWrapper = false;
  for (let i = 0; i < 6 && cur; i++) {
    let next = null;
    for (const w of WRAPPERS) {
      if (cur[w]?.message) {
        if (w.startsWith("viewOnce")) sawViewOnceWrapper = true;
        next = cur[w].message;
        break;
      }
    }
    if (!next) break;
    cur = next;
  }
  if (!cur) return null;
  for (const { key, type, label } of TYPES) {
    const obj = cur[key];
    if (obj && (obj.viewOnce || sawViewOnceWrapper)) return { key, type, label, obj };
  }
  return null;
}

function resolveSelfJid(sock) {
  const rawId = sock?.user?.id || sock?.user?.lid || "";
  if (!rawId) return null;
  try {
    return jidNormalizedUser(rawId);
  } catch {
    const clean = String(rawId).split(":")[0].split("@")[0];
    return clean ? `${clean}@s.whatsapp.net` : null;
  }
}

function resolveSenderJid(msg) {
  const raw =
    msg?.key?.participant ||
    msg?.participant ||
    (msg?.key?.fromMe ? null : msg?.key?.remoteJid) ||
    "";
  if (!raw) return null;
  try {
    return jidNormalizedUser(raw);
  } catch {
    return String(raw);
  }
}

function buildViewOnceCardCaption({ senderJid, remoteJid, mediaLabel, origCaption }) {
  const senderNumber = String(senderJid || "").split("@")[0] || "مجهول";
  const isGroup = String(remoteJid || "").endsWith("@g.us");
  const sourceLabel = isGroup ? "مجموعة" : "خاص";

  const lines = [
    "╭───〔 👁️ لقطة View Once 〕───╮",
    "",
    `👤 *المرسل:* @${senderNumber}`,
    `📦 *النوع:* ${mediaLabel}`,
    `📍 *المصدر:* ${sourceLabel}`,
  ];

  if (origCaption && String(origCaption).trim()) {
    lines.push(`📝 *النص المرفق:* ${String(origCaption).trim()}`);
  }

  lines.push("", "╰─────────────────────────╯");
  return lines.join("\n");
}

async function sendToSelfChat(sock, entry) {
  const selfJid = resolveSelfJid(sock);
  if (!selfJid || !sock?.sendMessage) return;

  if (sentAutoIds.has(entry.id)) return;
  sentAutoIds.add(entry.id);

  const caption = buildViewOnceCardCaption({
    senderJid: entry.sender,
    remoteJid: entry.chat,
    mediaLabel: entry.label,
    origCaption: entry.caption,
  });

  const mentions = entry.sender ? [entry.sender] : [];

  if (entry.type === "audio") {
    await sock.sendMessage(selfJid, {
      audio: entry.buf,
      mimetype: entry.mimetype || "audio/ogg; codecs=opus",
      ptt: entry.ptt,
      mentions,
    });
    await sock.sendMessage(selfJid, {
      text: caption,
      mentions,
    });
    return;
  }

  await sock.sendMessage(selfJid, {
    [entry.type]: entry.buf,
    mimetype:
      entry.mimetype || (entry.type === "video" ? "video/mp4" : "image/jpeg"),
    caption,
    mentions,
  });
}

async function captureAndForward(sock, msg) {
  const id = msg?.key?.id;
  if (!id || cache.has(id) || !msg.message) return;
  if (msg.key?.fromMe) return;

  const media = findViewOnceMedia(msg.message);
  if (!media) return;
  if (Number(media.obj.fileLength) > MAX_ITEM_BYTES) return;

  if (!media.obj.mediaKey || !(media.obj.url || media.obj.directPath)) {
    console.warn(
      `[ViewOnceCache] ⚠️ وصلت ${media.label} مرة واحدة من ${
        msg.key.participant || msg.key.remoteJid
      } بس واتساب مبعتش بياناتها للبوت`
    );
    return;
  }

  const clean = { ...media.obj };
  delete clean.viewOnce;

  try {
    const stream = await downloadContentFromMessage(clean, media.type);
    const chunks = [];
    let size = 0;
    for await (const c of stream) {
      size += c.length;
      if (size > MAX_ITEM_BYTES) return;
      chunks.push(c);
    }

    const buf = Buffer.concat(chunks);
    if (buf.length < 100) return;

    const sender = resolveSenderJid(msg);
    const entry = {
      id,
      buf,
      type: media.type,
      label: media.label,
      mimetype:
        media.obj.mimetype ||
        (media.type === "audio"
          ? "audio/ogg; codecs=opus"
          : media.type === "video"
          ? "video/mp4"
          : "image/jpeg"),
      ptt: media.type === "audio" ? media.obj.ptt !== false : false,
      caption: media.obj.caption || "",
      chat: msg.key.remoteJid,
      sender,
      ts: Date.now(),
    };

    cache.set(id, entry);
    totalBytes += buf.length;
    console.log(
      `[ViewOnceCache] ✅ اتحفظت ${media.label} مرة واحدة (${Math.round(buf.length / 1024)}KB)`
    );
    prune();

    await sendToSelfChat(sock, entry);
  } catch (e) {
    console.error("[ViewOnceCache] فشل حفظ/إرسال ميديا المرة الواحدة:", e?.message);
  }
}

export function getViewOnce(id) {
  if (!id) return null;
  prune();
  return cache.get(id) || null;
}

export function attachViewOnceSocket(sock) {
  if (!sock?.ev?.on || sock.__voCacheHooked) return;
  sock.__voCacheHooked = true;
  sock.ev.on("messages.upsert", ({ messages, type }) => {
    if (type !== "notify") return;
    for (const msg of messages || []) {
      captureAndForward(sock, msg).catch(() => {});
    }
  });
}

export default { attachViewOnceSocket, getViewOnce };