import config from "./settings.js";
import { log } from "./logger.js";
import { getPlugins, loadPlugins } from "./pluginLoader.js";
import { db } from "../database/db.js";
import { runAntifeatures, runAllUsersAntifeatures } from "./مضاد/index.js";
import { handleCommandXp } from "./xp.js";
import { announceLevelUp } from "./levelCard.js";
import { claimOnce, getLiveSock } from "./subbotManager.js";
import { extractButtonId } from "./buttons.js";
import { autoForwardViewOnce } from "../plugins/مجموعات/فضح.js";
import { isPhonePaused } from "../plugins/بوتات/تحكم_الارقام.js";

const GROUP_TTL = 5 * 60 * 1000;
const MAX_GROUP_CACHE = 100;
const MAX_LOCK_MAP = 500;
const groupCache = new Map();

function setGroupCacheEntry(jid, value) {
  if (groupCache.has(jid)) groupCache.delete(jid);
  groupCache.set(jid, value);
  while (groupCache.size > MAX_GROUP_CACHE) {
    groupCache.delete(groupCache.keys().next().value);
  }
}

export function clearGroupCache(jid = "") {
  if (jid) {
    groupCache.delete(String(jid));
  } else {
    groupCache.clear();
  }
}

function unwrapMessage(m) {
  let msg = m;
  for (let i = 0; i < 6; i++) {
    if (!msg) break;
    if (msg.ephemeralMessage?.message) {
      msg = msg.ephemeralMessage.message;
      continue;
    }
    if (msg.viewOnceMessage?.message) {
      msg = msg.viewOnceMessage.message;
      continue;
    }
    if (msg.viewOnceMessageV2?.message) {
      msg = msg.viewOnceMessageV2.message;
      continue;
    }
    if (msg.viewOnceMessageV2Extension?.message) {
      msg = msg.viewOnceMessageV2Extension.message;
      continue;
    }
    if (msg.documentWithCaptionMessage?.message) {
      msg = msg.documentWithCaptionMessage.message;
      continue;
    }
    break;
  }
  return msg;
}

function extractText(m) {
  const content = unwrapMessage(m?.message);
  if (!content) return "";
  if (typeof content.conversation === "string") return content.conversation;
  if (typeof content.extendedTextMessage?.text === "string") return content.extendedTextMessage.text;
  if (typeof content.imageMessage?.caption === "string") return content.imageMessage.caption;
  if (typeof content.videoMessage?.caption === "string") return content.videoMessage.caption;
  if (typeof content.documentMessage?.caption === "string") return content.documentMessage.caption;
  if (typeof content.buttonsResponseMessage?.selectedButtonId === "string")
    return content.buttonsResponseMessage.selectedButtonId;
  if (typeof content.listResponseMessage?.singleSelectReply?.selectedRowId === "string")
    return content.listResponseMessage.singleSelectReply.selectedRowId;
  if (typeof content.templateButtonReplyMessage?.selectedId === "string")
    return content.templateButtonReplyMessage.selectedId;
  if (content.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson) {
    try {
      const parsed = JSON.parse(content.interactiveResponseMessage.nativeFlowResponseMessage.paramsJson);
      if (parsed?.id) return String(parsed.id);
    } catch {}
  }
  return "";
}

function normalizeJid(jid = "") {
  return String(jid || "").replace(/:\d+(?=@)/, "");
}

function extractPhone(jid = "") {
  return normalizeJid(jid).split("@")[0].replace(/[^0-9]/g, "");
}

function matchPlugin(plugins, cmdName) {
  const target = String(cmdName || "").trim().toLowerCase();
  if (!target || !plugins) return null;

  if (plugins instanceof Map) {
    if (plugins.has(target)) {
      const direct = plugins.get(target);
      if (direct && typeof direct.run === "function") return direct;
    }
    for (const [, p] of plugins.entries()) {
      if (!p || typeof p.run !== "function") continue;
      const names = Array.isArray(p.name)
        ? p.name
        : typeof p.name === "string"
        ? [p.name]
        : Array.isArray(p.command)
        ? p.command
        : typeof p.command === "string"
        ? [p.command]
        : [];
      if (names.some((n) => String(n || "").trim().toLowerCase() === target)) {
        return p;
      }
    }
    return null;
  }

  const list = Array.isArray(plugins) ? plugins : Object.values(plugins);
  for (const p of list) {
    if (!p || typeof p.run !== "function") continue;
    const names = Array.isArray(p.name)
      ? p.name
      : typeof p.name === "string"
      ? [p.name]
      : Array.isArray(p.command)
      ? p.command
      : typeof p.command === "string"
      ? [p.command]
      : [];

    for (const n of names) {
      if (String(n || "").trim().toLowerCase() === target) {
        return p;
      }
    }
  }
  return null;
}

export function registerGroupCacheEvents(sock) {
  if (!sock?.ev || sock.__groupCacheRegistered) return;
  sock.__groupCacheRegistered = true;

  sock.ev.on("groups.update", (updates) => {
    for (const u of updates || []) {
      if (!u?.id) continue;
      const existing = groupCache.get(u.id);
      if (existing) {
        setGroupCacheEntry(u.id, { ...existing, ...u, _ts: Date.now() });
      }
    }
  });

  sock.ev.on("group-participants.update", async ({ id }) => {
    if (!id || typeof sock.groupMetadata !== "function") return;
    try {
      const meta = await sock.groupMetadata(id);
      if (meta) setGroupCacheEntry(id, { ...meta, _ts: Date.now() });
    } catch {}
  });
}

async function getGroupMetadataCached(sock, jid) {
  const cached = groupCache.get(jid);
  if (cached && Date.now() - (cached._ts || 0) < GROUP_TTL) {
    return cached;
  }
  if (typeof sock.groupMetadata !== "function") return null;
  try {
    const meta = await sock.groupMetadata(jid);
    if (meta) setGroupCacheEntry(jid, { ...meta, _ts: Date.now() });
    return meta;
  } catch {
    return cached || null;
  }
}

export async function handleMessage(sock, msg, botLabel = "MAIN") {
  // LINKER_ONLY_GUARD_DM_AND_GROUP (allow .كود and control commands)
  const __chatJid = String(msg?.key?.remoteJid || "");
  const __incomingText = extractText(msg).trim();
  const __isKodCommand = /^[.!/#؟]?(?:كود|وقفو|شغلو|الموقوفين)(?:\s|$)/i.test(__incomingText);
  const __selfJid = String(sock?.user?.id || sock?.__num || "");
  const __selfLid = String(sock?.user?.lid || "");
  const __selfDigits = __selfJid.split(":")[0].split("@")[0].replace(/[^0-9]/g, "");
  const __selfLidDigits = __selfLid.split(":")[0].split("@")[0].replace(/[^0-9]/g, "");
  const __allowed = [__selfDigits, __selfLidDigits].filter(Boolean);
  if (!__isKodCommand) {
    if (__chatJid.endsWith("@g.us")) {
      const __rawSender = String(msg?.key?.participant || msg?.participant || "");
      const __senderDigits = __rawSender.split(":")[0].split("@")[0].replace(/[^0-9]/g, "");
      const __isLinker = Boolean(__senderDigits && __allowed.includes(__senderDigits));
      if (!__isLinker) return;
    } else if (__chatJid && __chatJid !== "status@broadcast") {
      const __rawDmSender = msg?.key?.fromMe ? (__selfJid || __selfLid || __chatJid) : __chatJid;
      const __dmDigits = String(__rawDmSender).split(":")[0].split("@")[0].replace(/[^0-9]/g, "");
      const __isDmLinker = Boolean(msg?.key?.fromMe || (__dmDigits && __allowed.includes(__dmDigits)));
      if (!__isDmLinker) return;
    }
  }
  // GLOBAL_CHAT_MSG_LOCK
  globalThis.__OMVRRR_CHAT_MSG_LOCKS__ = globalThis.__OMVRRR_CHAT_MSG_LOCKS__ || new Map();
  const __lockMap = globalThis.__OMVRRR_CHAT_MSG_LOCKS__;
  const __msgLockKey = `${__chatJid}:${String(msg?.key?.id || "")}`;
  if (msg?.key?.id) {
    const __now = Date.now();
    for (const [__k, __ts] of __lockMap.entries()) {
      if (__now - __ts > 60000) __lockMap.delete(__k);
    }
    while (__lockMap.size >= MAX_LOCK_MAP) {
      __lockMap.delete(__lockMap.keys().next().value);
    }
    if (__lockMap.has(__msgLockKey)) return;
    __lockMap.set(__msgLockKey, __now);
  }

  let from = "";
  try {
    if (!msg || !msg.message || !msg.key?.remoteJid) return;

    from = msg.key.remoteJid;
    if (from === "status@broadcast") return;

    const isGroup = from.endsWith("@g.us");
    if (config.groupsOnly && !isGroup) return;

    const rawSender = isGroup
      ? msg.key.participant || msg.participant || from
      : msg.key.fromMe
      ? sock.user?.id || from
      : from;

    const sender = normalizeJid(rawSender);
    const senderNum = extractPhone(sender);
    msg.sender = sender;

    const ownerList = [
      ...(Array.isArray(config.ownerNumber) ? config.ownerNumber : [config.ownerNumber]),
      ...(Array.isArray(config.coOwners) ? config.coOwners : []),
    ]
      .map((n) => String(n || "").replace(/[^0-9]/g, ""))
      .filter(Boolean);

    const isOwner = Boolean(senderNum && ownerList.includes(senderNum));

    const buttonId = extractButtonId?.(msg);
    const body = (buttonId || extractText(msg) || "").trim();

    if (config.readMessages && typeof sock.readMessages === "function" && msg.key?.id) {
      try {
        await sock.readMessages([msg.key]);
      } catch {}
    }

    try {
      await runAntifeatures?.(sock, msg, { from, sender, senderNum, isGroup, isOwner, body, botLabel });
    } catch (e) {
      log.warn(`[${botLabel}] خطأ في المضادات: ${e?.message || e}`);
    }

    try {
      await runAllUsersAntifeatures?.(sock, msg, { from, sender, senderNum, isGroup, isOwner, body, botLabel });
    } catch {}

    try {
      const liveSock = getLiveSock?.(botLabel);
      const activeSock = typeof liveSock?.sendMessage === "function" ? liveSock : sock;
      await autoForwardViewOnce(activeSock, msg, from, sender);
    } catch {}

    if (!body) return;

    const prefixes = Array.isArray(config.prefix)
      ? config.prefix
      : [String(config.prefix || ".")];

    const usedPrefix = prefixes.find((p) => p && body.startsWith(p));
    if (usedPrefix) console.error("[DBG-IN]", botLabel, "from="+from, "sender="+senderNum, "body="+body);
    if (!usedPrefix) return;

    const withoutPrefix = body.slice(usedPrefix.length).trim();
    if (!withoutPrefix) return;

    const parts = withoutPrefix.split(/\s+/);
    const cmdName = parts.shift() || "";
    const args = parts;
    const text = args.join(" ").trim();

    let plugins = await getPlugins();
    if (!plugins || (plugins instanceof Map && plugins.size === 0)) {
      await loadPlugins();
      plugins = await getPlugins();
    }
    const plugin = matchPlugin(plugins, cmdName);
    if (usedPrefix) console.error("[DBG-MATCH]", "cmd="+cmdName, "matched="+Boolean(plugin), "size="+(plugins?.size ?? 0));
    if (!plugin) return;

    if (!isOwner && senderNum && isPhonePaused(senderNum)) {
      return await sock.sendMessage(
        from,
        { text: "⏸️ هذا الرقم موقوف من استخدام أوامر البوت." },
        { quoted: msg }
      );
    }

    if (plugin.ownerOnly && !isOwner) {
      return await sock.sendMessage(
        from,
        { text: "❌ هذا الأمر مخصص لمالك البوت فقط." },
        { quoted: msg }
      );
    }

    if (plugin.groupOnly && !isGroup) {
      return await sock.sendMessage(
        from,
        { text: "❌ هذا الأمر يعمل داخل المجموعات فقط." },
        { quoted: msg }
      );
    }

    let groupMetadata = null;
    if (isGroup) {
      groupMetadata = await getGroupMetadataCached(sock, from);
    }

    const activeSock = sock;

    const reply = async (content, quotedMsg = msg) => {
      const payload = typeof content === "string" ? { text: content } : content;
      return await activeSock.sendMessage(from, payload, quotedMsg ? { quoted: quotedMsg } : {});
    };

    const react = async (emoji) => {
      if (!msg.key?.id || typeof activeSock.sendMessage !== "function") return;
      try {
        await activeSock.sendMessage(from, {
          react: { text: emoji || "", key: msg.key },
        });
      } catch {}
    };

    if (typeof claimOnce === "function" && msg.key?.id) {
      const claimed = await claimOnce(`${from}:${msg.key.id}`);
      if (claimed === false) return;
    }

    log.info(`[${botLabel}] تنفيذ الأمر "${usedPrefix}${cmdName}" من ${senderNum || sender}`);

    await plugin.run({
      sock: activeSock,
      from,
      msg,
      sender,
      senderNum,
      body,
      text,
      args,
      usedPrefix,
      cmdName,
      isGroup,
      isOwner,
      groupMetadata,
      db,
      reply,
      react,
    });

    try {
      const xpResult = await handleCommandXp?.(sender, from, cmdName);
      if (xpResult?.leveledUp) {
        await announceLevelUp?.(activeSock, from, sender, xpResult);
      }
    } catch {}
  } catch (err) {
    const errMsg = String(err?.message || err || "");
    log.error(`[${botLabel}] خطأ في handleMessage: ${errMsg}`, "messageHandler.js", err?.stack);
    if (/forbidden/i.test(errMsg) && from && typeof sock?.sendMessage === "function") {
      try {
        await sock.sendMessage(from, { text: "⚠️ تعذّر تنفيذ الأمر (forbidden): قد يفتقر البوت لصلاحية الإشراف أو يكون الإجراء مرفوضاً في هذه المحادثة." }, msg?.key ? { quoted: msg } : {});
      } catch {}
    }
  }
}