globalThis.messageCache = globalThis.messageCache || new Map();
const CACHE = globalThis.messageCache;
const SEEN = globalThis.__antideleteSeen || (globalThis.__antideleteSeen = new Map());
const SOCKS = globalThis.__antideleteSocks || (globalThis.__antideleteSocks = new Map());
const HOOKED = globalThis.__antideleteHooked || (globalThis.__antideleteHooked = new WeakSet());
const MEDIA = {
  imageMessage: { field: "image", kind: "image", mime: "image/jpeg", label: "\u{1F5BC}\uFE0F \u0635\u0648\u0631\u0629" },
  videoMessage: { field: "video", kind: "video", mime: "video/mp4", label: "\u{1F3A5} \u0641\u064A\u062F\u064A\u0648" },
  audioMessage: { field: "audio", kind: "audio", mime: "audio/ogg; codecs=opus", label: "\u{1F3B5} \u0635\u0648\u062A" },
  documentMessage: { field: "document", kind: "document", mime: "application/octet-stream", label: "\u{1F4C4} \u0645\u0644\u0641" },
  stickerMessage: { field: "sticker", kind: "sticker", mime: "image/webp", label: "\u{1F3B4} \u0645\u0644\u0635\u0642" }
};
function num(j) { return j ? String(j).split("@")[0].split(":")[0].replace(/[^0-9]/g, "") : ""; }
function regSock(sock, label) {
  if (!sock) return;
  for (const k of [label, num(sock?.user?.id), num(sock?.user?.lid), "default"].filter(Boolean)) SOCKS.set(k, sock);
  globalThis.__lastSock = sock;
}
function pickSock(sock, label, chat) {
  if (sock && typeof sock.sendMessage === "function") { regSock(sock, label); return sock; }
  if (label && SOCKS.get(label)?.sendMessage) return SOCKS.get(label);
  if (chat && SOCKS.get(num(chat))?.sendMessage) return SOCKS.get(num(chat));
  for (const [, v] of [...SOCKS.entries()].reverse()) if (v?.sendMessage) return v;
  return globalThis.__lastSock || null;
}
function unwrap(m, d = 0) {
  if (!m || typeof m !== "object" || d > 8) return m;
  const n = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m.viewOnceMessageV2Extension?.message || m.documentWithCaptionMessage?.message || m.editedMessage?.message || m.protocolMessage?.editedMessage || null;
  return n ? unwrap(n, d + 1) : m;
}
function getText(o, d = 0) {
  if (!o || typeof o !== "object" || d > 7) return "";
  if (typeof o.text === "string" && o.text) return o.text;
  if (typeof o.conversation === "string" && o.conversation) return o.conversation;
  for (const k of ["extendedTextMessage", "imageMessage", "videoMessage", "documentMessage"]) {
    if (o[k]?.text) return o[k].text;
    if (o[k]?.caption) return o[k].caption;
  }
  for (const k of ["message", "msg", "rawMsg", "ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2", "viewOnceMessageV2Extension", "editedMessage", "documentWithCaptionMessage"]) {
    if (o[k]) { const r = getText(o[k], d + 1); if (r) return r; }
  }
  return "";
}
function getMedia(o, d = 0) {
  if (!o || typeof o !== "object" || d > 8) return null;
  for (const k of Object.keys(MEDIA)) {
    const v = o[k];
    if (v && typeof v === "object" && (v.url || v.mediaKey || v.directPath || v.fileSha256 || v.mimetype || Buffer.isBuffer(v))) return { type: k, data: v };
  }
  for (const k of Object.keys(o)) {
    if (k === "protocolMessage") continue;
    const r = getMedia(o[k], d + 1);
    if (r) return r;
  }
  return null;
}
function findCached(id) {
  if (!id) return null;
  if (CACHE.has(id)) return CACHE.get(id);
  for (const k of Object.getOwnPropertyNames(globalThis)) {
    const v = globalThis[k];
    if (v instanceof Map) {
      if (v.has(id)) return v.get(id);
      for (const [mk, mv] of v.entries()) if (String(mk).endsWith(":" + id) || String(mk) === String(id)) return mv;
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
        const buf = await toBuf(await b.downloadContentFromMessage(data, meta.kind));
        if (buf?.length) return buf;
      }
      if (typeof b.downloadMediaMessage === "function") {
        for (const s of srcs) {
          if (!s || typeof s !== "object") continue;
          const m = getMedia(s) || (data ? { type, data } : null);
          if (!m) continue;
          const key = s?.key || { remoteJid: s?.remoteJid, id, participant: s?.participant };
          for (const c of [{ key, message: { [m.type]: m.data } }, s?.message ? { key, message: s.message } : null, s].filter(Boolean)) {
            try {
              const buf = await b.downloadMediaMessage(c, "buffer", {}, { logger: console, reuploadRequest: sock?.updateMediaMessage });
              if (buf?.length) return buf;
            } catch (_) {}
          }
        }
      }
    } catch (_) {}
    return null;
  };
  return await Promise.race([work(), new Promise((r) => setTimeout(() => r(null), 5000))]);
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
    const rec = {
      id,
      remoteJid: msg?.key?.remoteJid || "",
      fromMe: Boolean(msg?.key?.fromMe),
      participant: msg?.key?.participant || msg?.participant || "",
      rawMsg: msg,
      mediaType: m?.type || null,
      mediaData: m?.data || null,
      text,
      buffer: null,
      mimetype: m?.data?.mimetype || (m ? MEDIA[m.type].mime : null),
      caption: m?.data?.caption || "",
      fileName: m?.data?.fileName || "file"
    };
    CACHE.set(id, rec);
    if (m?.data) {
      const buf = await dlMedia(sock || globalThis.__lastSock || null, id, m.type, m.data, [msg, { key: msg?.key, message: u }]);
      if (buf?.length) { rec.buffer = buf; CACHE.set(id, rec); }
    }
    if (CACHE.size > 4000) CACHE.delete(CACHE.keys().next().value);
  } catch (_) {}
}
function isRevoke(msg) {
  const pm = msg?.message?.protocolMessage || msg?.protocolMessage;
  if (!pm) return false;
  return pm.type === 0 || pm.type === "REVOKE" || pm.type === "MESSAGE_DELETE" || Boolean(pm.key?.id);
}
function card(s, dl, chatLabel, body) {
  const line = "\u2500".repeat(15);
  return [
    "\u{1F926}\u{1F3FB}\u200D\u2642\uFE0F Sender : @" + s,
    "\u{1F4A8} Delete By : @" + dl,
    chatLabel ? "\u{1F4AC} Chat : " + chatLabel : "",
    line,
    body,
    line,
    "Powered by omvrrr"
  ].filter(Boolean).join("\n");
}
async function sendPrivateOnly(sock, from, payload) {
  if (!sock || typeof sock.sendMessage !== "function") return false;
  const ownNum = num(sock?.user?.id || globalThis.__lastSock?.user?.id);
  const targets = [...new Set([ownNum ? ownNum + "@s.whatsapp.net" : "", sock?.user?.id, sock?.user?.lid, globalThis.__lastSock?.user?.id].filter(Boolean))];
  for (const j of targets) {
    try { await sock.sendMessage(j, payload); return true; } catch (_) {}
  }
  return false;
}
export async function onDelete({ sock, deleted, cached, msgStore, botLabel }) {
  try {
    const pm = deleted?.message?.protocolMessage || deleted?.protocolMessage || {};
    const key = pm.key?.id ? pm.key : (deleted?.key || {});
    const from = key.remoteJid || deleted?.key?.remoteJid || deleted?.remoteJid || "";
    const targetId = key.id || deleted?.key?.id || "";
    if (!from || !targetId) return false;
    const active = pickSock(sock, botLabel, from);
    const dk = (botLabel || num(active?.user?.id) || "all") + ":" + from + ":" + targetId;
    const now = Date.now();
    if (SEEN.has(dk) && now - SEEN.get(dk) < 4000) return true;
    SEEN.set(dk, now);
    const storeItem = (msgStore && typeof msgStore.entries === "function")
      ? Array.from(msgStore.entries()).reverse().find(([k]) => String(k).endsWith(":" + targetId) || String(k) === String(targetId))?.[1]
      : null;
    const item = findCached(targetId);
    const txt = getText(item) || getText(cached) || getText(storeItem) || getText(deleted) || item?.caption || "";
    const m = (item?.mediaType && MEDIA[item.mediaType] ? { type: item.mediaType, data: item.mediaData || getMedia(item)?.data } : null)
      || getMedia(item?.rawMsg) || getMedia(item) || getMedia(cached?.message || cached) || getMedia(storeItem?.message || storeItem) || getMedia(deleted);
    let buf = Buffer.isBuffer(item?.buffer) ? item.buffer : null;
    if (!buf && m?.type) buf = await dlMedia(active, targetId, m.type, m.data, [item?.rawMsg, item, cached?.message, cached, storeItem?.message, storeItem, deleted]);
    const ownNum = num(active?.user?.id || globalThis.__lastSock?.user?.id);
    const rawSender = item?.participant || cached?.participant || key.participant || (item?.fromMe || deleted?.key?.fromMe ? ownNum : from);
    const rawDeleter = deleted?.key?.participant || deleted?.participant || key.participant || (deleted?.key?.fromMe ? ownNum : from);
    const sNum = num(rawSender) || ownNum || "\u0645\u062C\u0647\u0648\u0644";
    const dNum = num(rawDeleter) || sNum;
    const chatLabel = from.endsWith("@g.us") ? "Group" : (num(from) ? "@" + num(from) : "Private");
    const mentions = [...new Set([rawSender, rawDeleter, ownNum ? ownNum + "@s.whatsapp.net" : ""].filter((j) => j && String(j).includes("@")))];
    if (buf?.length && m?.type && MEDIA[m.type]) {
      const meta = MEDIA[m.type];
      const payload = { [meta.field]: buf, mimetype: item?.mimetype || m.data?.mimetype || meta.mime, mentions };
      if (meta.field !== "sticker") payload.caption = card(sNum, dNum, chatLabel, txt);
      if (m.type === "documentMessage") payload.fileName = item?.fileName || m.data?.fileName || "file";
      if (await sendPrivateOnly(active, from, payload)) return true;
    }
    await sendPrivateOnly(active, from, { text: card(sNum, dNum, chatLabel, txt || (m?.type ? "[" + MEDIA[m.type].label + "]" : "Message")), mentions });
    return true;
  } catch (_) { return false; }
}
export async function registerAntifeatures(sock, botLabel) {
  if (!sock?.ev || typeof sock.ev.on !== "function") return true;
  regSock(sock, botLabel);
  if (HOOKED.has(sock)) return true;
  HOOKED.add(sock);
  sock.ev.on("messages.upsert", async (m) => {
    try {
      regSock(sock, botLabel);
      for (const msg of (Array.isArray(m?.messages) ? m.messages : [])) {
        if (!msg) continue;
        if (isRevoke(msg)) await onDelete({ sock, deleted: msg, botLabel });
        else await cacheMediaMessage(msg, sock);
      }
    } catch (_) {}
  });
  sock.ev.on("messages.update", async (updates) => {
    try {
      regSock(sock, botLabel);
      for (const u of (Array.isArray(updates) ? updates : [])) {
        if (!u?.key) continue;
        if (u.update?.message === null || isRevoke(u.update) || isRevoke(u)) {
          await onDelete({ sock, deleted: { key: u.key, message: u.update?.message || u.message }, botLabel });
        }
      }
    } catch (_) {}
  });
  return true;
}
export async function runAntifeatures(sock, msg) {
  if (sock) regSock(sock);
  if (msg) { if (isRevoke(msg)) await onDelete({ sock, deleted: msg }); else await cacheMediaMessage(msg, sock); }
  return true;
}
export async function runAllUsersAntifeatures(sock, msg) {
  if (sock) regSock(sock);
  if (msg) { if (isRevoke(msg)) await onDelete({ sock, deleted: msg }); else await cacheMediaMessage(msg, sock); }
  return true;
}
export const antifeatureModules = {};
export default { name: "\u0645\u0636\u0627\u062F-\u062D\u0630\u0641", flag: "antidelete", onDelete, cacheMediaMessage, registerAntifeatures, runAntifeatures, runAllUsersAntifeatures, antifeatureModules };