import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROASTS_FILE = path.resolve(__dirname, "../../Corleone/data/ta7fel.txt");

const BATCH_SIZE = 5;
const BATCH_DELAY_MS = 60;
const activeLoops = new Map();
let cachedLines = null;
let lastMtimeMs = 0;

function doubleLaughs(str) {
  return String(str || "").replace(/ه{2,}/g, (m) => m + m);
}

function getContextInfo(msg) {
  return (
    msg?.message?.extendedTextMessage?.contextInfo ||
    msg?.message?.imageMessage?.contextInfo ||
    msg?.message?.videoMessage?.contextInfo ||
    msg?.message?.audioMessage?.contextInfo ||
    msg?.message?.documentMessage?.contextInfo ||
    msg?.message?.stickerMessage?.contextInfo ||
    {}
  );
}

function resolveQuotedTarget(msg, from, args, text) {
  const ctx = getContextInfo(msg);
  if (ctx.stanzaId && ctx.quotedMessage) {
    const participantJid = ctx.participant || (String(from || "").endsWith("@g.us") ? null : from);
    const targetJid = ctx.participant || (Array.isArray(ctx.mentionedJid) && ctx.mentionedJid[0]) || (String(from || "").endsWith("@g.us") ? null : from);
    const quotedMsg = {
      key: {
        remoteJid: from,
        fromMe: false,
        id: ctx.stanzaId,
        ...(participantJid ? { participant: participantJid } : {}),
      },
      message: ctx.quotedMessage,
    };
    return { targetJid: targetJid || participantJid || from, quotedMsg };
  }
  if (Array.isArray(ctx.mentionedJid) && ctx.mentionedJid.length > 0) {
    return { targetJid: ctx.mentionedJid[0], quotedMsg: null };
  }
  const raw = (args?.[0] || text || "").replace(/[^0-9]/g, "");
  if (raw.length >= 8) {
    return { targetJid: raw + "@s.whatsapp.net", quotedMsg: null };
  }
  return { targetJid: null, quotedMsg: null };
}

function loadRoasts() {
  if (!fs.existsSync(ROASTS_FILE)) return [];
  const stat = fs.statSync(ROASTS_FILE);
  if (cachedLines && stat.mtimeMs === lastMtimeMs) return cachedLines;
  lastMtimeMs = stat.mtimeMs;
  cachedLines = fs.readFileSync(ROASTS_FILE, "utf8")
    .split(/\r?\n/)
    .map((line) => doubleLaughs(line.trim()))
    .filter(Boolean);
  return cachedLines;
}

function stopLoop(chatKey) {
  const existing = activeLoops.get(chatKey);
  if (!existing) return false;
  existing.stopped = true;
  if (existing.timer) clearTimeout(existing.timer);
  activeLoops.delete(chatKey);
  return true;
}

function nextMentionThreshold() {
  return 10 + Math.floor(Math.random() * 6);
}

function buildPayload(chatJid, targetJid, lines, state) {
  const rawLine = doubleLaughs(lines[Math.floor(Math.random() * lines.length)]);
  const cleanLine = rawLine.replace(/@user/g, "").trim() || rawLine;
  const isGroup = String(chatJid || "").endsWith("@g.us");
  if (!isGroup || !targetJid) {
    return { text: cleanLine };
  }
  state.sinceMention = (state.sinceMention || 0) + 1;
  if (!state.nextMentionAt) state.nextMentionAt = nextMentionThreshold();
  if (state.sinceMention >= state.nextMentionAt) {
    state.sinceMention = 0;
    state.nextMentionAt = nextMentionThreshold();
    const tag = "@" + String(targetJid).split("@")[0];
    return { text: `${tag} ${cleanLine}`, mentions: [targetJid] };
  }
  return { text: cleanLine };
}

export default {
  name: ["كاتش", "خلاص"],
  command: ["كاتش", "خلاص"],
  description: "إرسال سريع متواصل مع رد (reply) مباشر، مضاعفة الضحك، ومنشن في الجروبات كل 10-15 رسالة حتى .خلاص",
  async run({ sock, from, msg, args, text, cmdName, reply }) {
    const cmd = String(cmdName || "").trim();
    const chatKey = from;
    if (cmd === "خلاص") {
      stopLoop(chatKey);
      return;
    }
    const { targetJid, quotedMsg } = resolveQuotedTarget(msg, from, args, text);
    if (!quotedMsg && !targetJid) {
      return await reply("⚠️ اعمل ريبلاي (رد) على رسالة الشخص اللي عايز ترد عليه وتبدأ عليه.");
    }
    const lines = loadRoasts();
    if (lines.length === 0) {
      return await reply("⚠️ ملف الشتايم (ta7fel.txt) فاضي، أضف سطور بداخله أولاً.");
    }
    stopLoop(chatKey);
    const state = { stopped: false, timer: null, targetJid, quotedMsg, sinceMention: 0, nextMentionAt: nextMentionThreshold() };
    activeLoops.set(chatKey, state);
    const runBatch = () => {
      if (state.stopped || activeLoops.get(chatKey) !== state) return;
      const currentLines = cachedLines && cachedLines.length ? cachedLines : loadRoasts();
      if (!currentLines.length) {
        stopLoop(chatKey);
        return;
      }
      if (typeof sock?.sendMessage === "function") {
        const tasks = [];
        const sendOpts = quotedMsg ? { quoted: quotedMsg } : {};
        for (let i = 0; i < BATCH_SIZE; i++) {
          tasks.push(sock.sendMessage(from, buildPayload(from, targetJid, currentLines, state), sendOpts).catch(() => {}));
        }
        void Promise.allSettled(tasks);
      }
      if (!state.stopped && activeLoops.get(chatKey) === state) {
        state.timer = setTimeout(runBatch, BATCH_DELAY_MS);
      }
    };
    state.timer = setTimeout(runBatch, 0);
  },
};
