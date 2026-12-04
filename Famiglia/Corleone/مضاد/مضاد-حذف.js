globalThis.messageCache = globalThis.messageCache || new Map();
const CACHE = globalThis.messageCache;
const SEEN = globalThis.__antideleteSeen || (globalThis.__antideleteSeen = new Map());
const SOCKS = globalThis.__antideleteSocks || (globalThis.__antideleteSocks = new Map());
const HOOKED = globalThis.__antideleteHooked || (globalThis.__antideleteHooked = new WeakSet());

const MEDIA = {
  imageMessage: { field: "image", kind: "image", mime: "image/jpeg", label: "🖼️ صورة" },
  videoMessage: { field: "video", kind: "video", mime: "video/mp4", label: "🎥 فيديو" },
  audioMessage: { field: "audio", kind: "audio", mime: "audio/ogg; codecs=opus", label: "🎵 صوت" },
  documentMessage: { field: "document", kind: "document", mime: "application/octet-stream", label: "📄 ملف" },
  stickerMessage: { field: "sticker", kind: "sticker", mime: "image/webp", label: "🎴 ملصق" }
};

function logAD(...args) {
  try {
    console.log("[ANTIDELETE]", ...args);
  } catch (_) {}
}

function cleanJid(j) {
  return j ? String(j).trim() : "";
}

function isGroupJid(j) {
  return String(j || "").endsWith("@g.us");
}

function num(j) {
  const s = cleanJid(j);
  if (!s || isGroupJid(s)) return "";
  return s.split("@")[0].split(":")[0].replace(/[^0-9]/g, "");
}

function toUserJid(j) {
  const s = cleanJid(j);
  if (!s || isGroupJid(s)) return "";
  if (s.endsWith("@s.whatsapp.net") || s.endsWith("@lid")) {
    const base = s.split(":")[0];
    return base.endsWith("@lid") ? `${base.split("@")[0]}@lid` : `${base.split("@")[0]}@s.whatsapp.net`;
  }
  const n = num(s);
  return n ? `${n}@s.whatsapp.net` : "";
}

function regSock(sock, label) {
  if (!sock) return;
  for (const k of [label, num(sock?.user?.id), num(sock?.user?.lid), "default"].filter(Boolean)) {
    SOCKS.set(k, sock);
  }
  globalThis.__lastSock = sock;
}

function pickSock(sock, label, chat) {
  if (sock && typeof sock.sendMessage === "function") {
    regSock(sock, label);
    return sock;
  }
  if (label && SOCKS.get(label)?.sendMessage) return SOCKS.get(label);
  if (chat && SOCKS.get(num(chat))?.sendMessage) return SOCKS.get(num(chat));
  for (const [, v] of [...SOCKS.entries()].reverse()) {
    if (v?.sendMessage) return v;
  }
  return globalThis.__lastSock || null;
}

function unwrap(m, d = 0) {
  if (!m || typeof m !== "object" || d > 8) return m;
  const n =
    m.ephemeralMessage?.message ||
    m.viewOnceMessage?.message ||
    m.viewOnceMessageV2?.message ||
    m.viewOnceMessageV2Extension?.message ||
    m.documentWithCaptionMessage?.message ||
    m.editedMessage?.message ||
    m.protocolMessage?.editedMessage ||
    null;
  return n ? unwrap(n, d + 1) : m;
}

function getText(o, d = 0) {
  if (!o || typeof o !== "object" || d > 7) return "";
  if (typeof o.text === "string" && o.text.trim()) return o.text.trim();
  if (typeof o.conversation === "string" && o.conversation.trim()) return o.conversation.trim();
  for (const k of ["extendedTextMessage", "imageMessage", "videoMessage", "documentMessage"]) {
    if (typeof o[k]?.text === "string" && o[k].text.trim()) return o[k].text.trim();
    if (typeof o[k]?.caption === "string" && o[k].caption.trim()) return o[k].caption.trim();
  }
  for (const k of [
    "message",
    "msg",
    "rawMsg",
    "ephemeralMessage",
    "viewOnceMessage",
    "viewOnceMessageV2",
    "viewOnceMessageV2Extension",
    "editedMessage",
    "documentWithCaptionMessage"
  ]) {
    if (o[k]) {
      const r = getText(o[k], d + 1);
      if (r) return r;
    }
  }
  return "";
}

function getMedia(o, d = 0) {
  if (!o || typeof o !== "object" || d > 8) return null;
  for (const k of Object.keys(MEDIA)) {
    const v = o[k];
    if (
      v &&
      typeof v === "object" &&
      (v.url || v.mediaKey || v.directPath || v.fileSha256 || v.mimetype || Buffer.isBuffer(v))
    ) {
      return { type: k, data: v };
    }
  }
  for (const k of Object.keys(o)) {
    if (k === "protocolMessage") continue;
    const r = getMedia(o[k], d + 1);
    if (r) return r;
  }
  return null;
}

function putCache(id, chatJid, rec) {
  if (!id) return;
  CACHE.set(id, rec);
  if (chatJid) CACHE.set(`${chatJid}:${id}`, rec);
  if (CACHE.size > 5000) {
    const firstKey = CACHE.keys().next().value;
    CACHE.delete(firstKey);
  }
}

function findCached(id, chatJid = "") {
  if (!id) return null;
  if (chatJid && CACHE.has(`${chatJid}:${id}`)) return CACHE.get(`${chatJid}:${id}`);
  if (CACHE.has(id)) return CACHE.get(id);
  for (const [mk, mv] of CACHE.entries()) {
    if (String(mk).endsWith(":" + id) || String(mk) === String(id)) return mv;
  }
  for (const k of Object.getOwnPropertyNames(globalThis)) {
    const v = globalThis[k];
    if (v instanceof Map && v !== CACHE) {
      if (chatJid && v.has(`${chatJid}:${id}`)) return v.get(`${chatJid}:${id}`);
      if (v.has(id)) return v.get(id);
      for (const [mk, mv] of v.entries()) {
        if (String(mk).endsWith(":" + id) || String(mk) === String(id)) return mv;
      }
    }
  }
  return null;
}

async function toBuf(st) {
  if (!st) return null;
  if (Buffer.isBuffer(st)) return st;
  const a = [];
  for await (const c of st) a.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return a.length ? Buffer.concat(a) : null;
}

async function dlMedia(sock, id, type, data, srcs = []) {
  if (!type || !MEDIA[type]) return null;
  const meta = MEDIA[type];
  const work = async () => {
    try {
      const b = await import("@whiskeysockets/baileys");
      if (data && typeof b.downloadContentFromMessage === "function") {
        try {
          const buf = await toBuf(await b.downloadContentFromMessage(data, meta.kind));
          if (buf?.length) return buf;
        } catch (e) {
          logAD("downloadContentFromMessage err:", e?.message || e);
        }
      }
      if (typeof b.downloadMediaMessage === "function") {
        for (const s of srcs) {
          if (!s || typeof s !== "object") continue;
          const m = getMedia(s) || (data ? { type, data } : null);
          if (!m) continue;
          const key = s?.key || { remoteJid: s?.remoteJid, id, participant: s?.participant };
          for (const c of [
            { key, message: { [m.type]: m.data } },
            s?.message ? { key, message: s.message } : null,
            s
          ].filter(Boolean)) {
            try {
              const buf = await b.downloadMediaMessage(
                c,
                "buffer",
                {},
                { logger: undefined, reuploadRequest: sock?.updateMediaMessage }
              );
              if (buf?.length) return buf;
            } catch (e) {
              logAD("downloadMediaMessage attempt err:", e?.message || e);
            }
          }
        }
      }
    } catch (e) {
      logAD("dlMedia outer err:", e?.message || e);
    }
    return null;
  };
  return await Promise.race([work(), new Promise((r) => setTimeout(() => r(null), 12000))]);
}

export async function cacheMediaMessage(msg, sock) {
  try {
    if (sock) regSock(sock);
    const id = msg?.key?.id;
    const raw = msg?.message;
    if (!id || !raw || raw.protocolMessage) return;
    const u = unwrap(raw) || raw;
    const text = getText(u) || getText(raw);
    const m = getMedia(u) || getMedia(raw);
    if (!m && !text) return;

    const remoteJid = msg?.key?.remoteJid || "";
    const participant =
      msg?.key?.participant ||
      msg?.key?.participantAlt ||
      msg?.participant ||
      (!isGroupJid(remoteJid) ? remoteJid : "");

    const existing = findCached(id, remoteJid);
    const rec = {
      id,
      remoteJid,
      fromMe: Boolean(msg?.key?.fromMe),
      participant,
      rawMsg: msg,
      mediaType: m?.type || existing?.mediaType || null,
      mediaData: m?.data || existing?.mediaData || null,
      text: text || existing?.text || "",
      buffer: existing?.buffer || null,
      mimetype: m?.data?.mimetype || existing?.mimetype || (m ? MEDIA[m.type].mime : null),
      caption: m?.data?.caption || existing?.caption || "",
      fileName: m?.data?.fileName || existing?.fileName || "file"
    };

    putCache(id, remoteJid, rec);

    if (m?.data && !rec.buffer) {
      const buf = await dlMedia(sock || globalThis.__lastSock || null, id, m.type, m.data, [
        msg,
        { key: msg?.key, message: u }
      ]);
      if (buf?.length) {
        rec.buffer = buf;
        putCache(id, remoteJid, rec);
        logAD("cached media buffer:", id, m.type, buf.length, "bytes");
      } else {
        logAD("media meta cached without buffer yet:", id, m.type);
      }
    }
  } catch (e) {
    logAD("cacheMediaMessage err:", e?.message || e);
  }
}

function isRevoke(msg) {
  const pm = msg?.message?.protocolMessage || msg?.protocolMessage;
  if (!pm) return false;
  return pm.type === 0 || pm.type === "REVOKE" || pm.type === "MESSAGE_DELETE" || Boolean(pm.key?.id);
}

function card(s, dl, chatLabel, body) {
  return [
    `🤦🏻‍♂️ Sender : @${s}`,
    `💨 Delete By : @${dl}`,
    chatLabel ? `💬 Chat : ${chatLabel}` : "",
    `───────────────`,
    body,
    `───────────────`,
    `Powered by omvrrr`
  ]
    .filter(Boolean)
    .join("\n");
}

async function sendPrivateOnly(sock, payload) {
  if (!sock || typeof sock.sendMessage !== "function") {
    logAD("sendPrivateOnly: no active sock");
    return false;
  }
  const ownNum = num(sock?.user?.id || globalThis.__lastSock?.user?.id);
  const targets = [
    ...new Set(
      [
        ownNum ? `${ownNum}@s.whatsapp.net` : "",
        sock?.user?.id ? `${cleanJid(sock.user.id).split(":")[0].split("@")[0]}@s.whatsapp.net` : "",
        sock?.user?.lid ? `${cleanJid(sock.user.lid).split(":")[0].split("@")[0]}@lid` : "",
        globalThis.__lastSock?.user?.id
          ? `${cleanJid(globalThis.__lastSock.user.id).split(":")[0].split("@")[0]}@s.whatsapp.net`
          : ""
      ].filter(Boolean)
    )
  ];
  for (const j of targets) {
    try {
      await sock.sendMessage(j, payload);
      logAD("sent to private:", j);
      return true;
    } catch (e) {
      logAD("sendPrivateOnly failed for", j, ":", e?.message || e);
    }
  }
  return false;
}

export async function onDelete({ sock, deleted, cached, msgStore, botLabel }) {
  try {
    const pm = deleted?.message?.protocolMessage || deleted?.protocolMessage || {};
    const key = pm.key?.id ? pm.key : deleted?.key || {};
    const from = key.remoteJid || deleted?.key?.remoteJid || deleted?.remoteJid || "";
    const targetId = key.id || deleted?.key?.id || "";
    if (!from || !targetId) {
      logAD("onDelete skipped: missing from or targetId", { from, targetId });
      return false;
    }

    logAD("onDelete triggered:", { from, targetId });

    const active = pickSock(sock, botLabel, from);
    const dk = `${botLabel || num(active?.user?.id) || "all"}:${from}:${targetId}`;
    const now = Date.now();
    if (SEEN.has(dk) && now - SEEN.get(dk) < 4000) return true;
    SEEN.set(dk, now);

    const storeItem =
      msgStore && typeof msgStore.entries === "function"
        ? Array.from(msgStore.entries())
            .reverse()
            .find(([k]) => String(k).endsWith(":" + targetId) || String(k) === String(targetId))?.[1]
        : null;

    const item = findCached(targetId, from);
    logAD("cache lookup:", { found: Boolean(item), hasBuf: Boolean(item?.buffer), mediaType: item?.mediaType });

    const txt =
      getText(item) ||
      getText(cached) ||
      getText(storeItem) ||
      getText(deleted) ||
      item?.caption ||
      "";

    const m =
      (item?.mediaType && MEDIA[item.mediaType]
        ? { type: item.mediaType, data: item.mediaData || getMedia(item)?.data }
        : null) ||
      getMedia(item?.rawMsg) ||
      getMedia(item) ||
      getMedia(cached?.message || cached) ||
      getMedia(storeItem?.message || storeItem) ||
      getMedia(deleted);

    let buf = Buffer.isBuffer(item?.buffer) ? item.buffer : null;
    if (!buf && m?.type) {
      buf = await dlMedia(active, targetId, m.type, m.data, [
        item?.rawMsg,
        item,
        cached?.message,
        cached,
        storeItem?.message,
        storeItem,
        deleted
      ]);
      if (buf?.length && item) {
        item.buffer = buf;
        putCache(targetId, from, item);
      }
    }

    const ownNum = num(active?.user?.id || globalThis.__lastSock?.user?.id);

    const senderCandidates = [
      item?.participant,
      item?.rawMsg?.key?.participant,
      item?.rawMsg?.key?.participantAlt,
      item?.rawMsg?.participant,
      cached?.participant,
      cached?.key?.participant,
      key.participant,
      key.participantAlt,
      !isGroupJid(from) ? from : "",
      item?.fromMe || cached?.fromMe || storeItem?.key?.fromMe ? ownNum : ""
    ];

    const deleterCandidates = [
      deleted?.key?.participant,
      deleted?.key?.participantAlt,
      deleted?.participant,
      key.participant,
      key.participantAlt,
      deleted?.key?.fromMe || pm?.fromMe ? ownNum : "",
      !isGroupJid(from) ? from : ""
    ];

    const senderJid =
      senderCandidates.map(toUserJid).find(Boolean) || (ownNum ? `${ownNum}@s.whatsapp.net` : "");
    const deleterJid = deleterCandidates.map(toUserJid).find(Boolean) || senderJid;

    const sNum = num(senderJid) || ownNum || "مجهول";
    const dNum = num(deleterJid) || sNum;
    const chatLabel = isGroupJid(from) ? "Group" : num(from) ? `@${num(from)}` : "Private";

    const mentions = [...new Set([senderJid, deleterJid].filter(Boolean))];

    if (buf?.length && m?.type && MEDIA[m.type]) {
      const meta = MEDIA[m.type];
      const payload = {
        [meta.field]: buf,
        mimetype: item?.mimetype || m.data?.mimetype || meta.mime,
        mentions
      };
      if (meta.field !== "sticker") {
        payload.caption = card(sNum, dNum, chatLabel, [meta.label, txt].filter(Boolean).join("\n"));
      }
      if (m.type === "documentMessage") {
        payload.fileName = item?.fileName || m.data?.fileName || "file";
      }
      if (await sendPrivateOnly(active, payload)) return true;
    }

    const fallbackBody = txt
      ? txt
      : m?.type
      ? `${MEDIA[m.type].label} (لم يتم حفظ أو تنزيل الملف)`
      : "لم يتم العثور على نص أو وسائط محفوظة للرسالة";

    await sendPrivateOnly(active, {
      text: card(sNum, dNum, chatLabel, fallbackBody),
      mentions
    });
    return true;
  } catch (e) {
    logAD("onDelete fatal err:", e?.message || e);
    return false;
  }
}

export async function registerAntifeatures(sock, botLabel) {
  if (!sock?.ev || typeof sock.ev.on !== "function") return true;
  regSock(sock, botLabel);
  if (HOOKED.has(sock)) return true;
  HOOKED.add(sock);

  sock.ev.on("messages.upsert", async (m) => {
    try {
      regSock(sock, botLabel);
      for (const msg of Array.isArray(m?.messages) ? m.messages : []) {
        if (!msg) continue;
        if (isRevoke(msg)) await onDelete({ sock, deleted: msg, botLabel });
        else await cacheMediaMessage(msg, sock);
      }
    } catch (e) {
      logAD("messages.upsert err:", e?.message || e);
    }
  });

  sock.ev.on("messages.update", async (updates) => {
    try {
      regSock(sock, botLabel);
      for (const u of Array.isArray(updates) ? updates : []) {
        if (!u?.key) continue;
        if (u.update?.message === null || isRevoke(u.update) || isRevoke(u)) {
          await onDelete({
            sock,
            deleted: { key: u.key, message: u.update?.message || u.message },
            botLabel
          });
        }
      }
    } catch (e) {
      logAD("messages.update err:", e?.message || e);
    }
  });

  return true;
}

export async function runAntifeatures(sock, msg) {
  if (sock) regSock(sock);
  if (msg) {
    if (isRevoke(msg)) await onDelete({ sock, deleted: msg });
    else await cacheMediaMessage(msg, sock);
  }
  return true;
}

export async function runAllUsersAntifeatures(sock, msg) {
  if (sock) regSock(sock);
  if (msg) {
    if (isRevoke(msg)) await onDelete({ sock, deleted: msg });
    else await cacheMediaMessage(msg, sock);
  }
  return true;
}

export const antifeatureModules = {};
export default {
  name: "مضاد-حذف",
  flag: "antidelete",
  onDelete,
  cacheMediaMessage,
  registerAntifeatures,
  runAntifeatures,
  runAllUsersAntifeatures,
  antifeatureModules
};