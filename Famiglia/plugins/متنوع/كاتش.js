import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROASTS_FILE = path.resolve(__dirname, "../../Corleone/data/ta7fel.txt");

const BATCH_SIZE = 1;
const BATCH_DELAY_MS = 650;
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

function extractNumber(jidOrPhone) {
  const digits = String(jidOrPhone || "").split("@")[0].replace(/[^0-9]/g, "");
  return digits.length >= 6 ? digits : null;
}

function resolveTriggerActor(msg, sender) {
  const actorJid = msg?.key?.participant || (msg?.key?.fromMe ? null : msg?.key?.remoteJid) || sender || null;
  const pushName = String(msg?.pushName || "").trim();
  const num = extractNumber(actorJid);
  return pushName || (num ? `+${num}` : "مستخدم");
}

function resolveTargetJid(msg, from, args, text) {
  const ctx = getContextInfo(msg);
  if (ctx.participant) return ctx.participant;
  if (Array.isArray(ctx.mentionedJid) && ctx.mentionedJid.length > 0) return ctx.mentionedJid[0];
  const raw = (args?.[0] || text || "").replace(/[^0-9]/g, "");
  if (raw.length >= 8) return raw + "@s.whatsapp.net";
  if (from && !String(from).endsWith("@g.us")) return from;
  return null;
}

function loadRoasts() {
  if (!fs.existsSync(ROASTS_FILE)) return [];
  const stat = fs.statSync(ROASTS_FILE);
  if (cachedLines && stat.mtimeMs === lastMtimeMs) return cachedLines;
  lastMtimeMs = stat.mtimeMs;
  cachedLines = fs.readFileSync(ROASTS_FILE, "utf8")
    .split(/\r?\n/)
    .map((line) => doubleLaughs(line.trim()))
    .filter((line) => line && !/بودي\s*شيط[اآ]ن/i.test(line));
  return cachedLines;
}

function stopAllLoops(chatKey) {
  let stoppedCount = 0;
  for (const [key, existing] of activeLoops.entries()) {
    if (!chatKey || key === chatKey || existing.chatJid === chatKey) {
      existing.stopped = true;
      if (existing.timer) clearTimeout(existing.timer);
      activeLoops.delete(key);
      stoppedCount++;
    }
  }
  return stoppedCount > 0;
}

function nextMentionThreshold() {
  return 5 + Math.floor(Math.random() * 5);
}

function buildPayload(chatJid, targetJid, actorLabel, lines, state) {
  const isGroup = String(chatJid || "").endsWith("@g.us");
  if (isGroup && targetJid) {
    state.sinceMention = (state.sinceMention || 0) + 1;
    if (!state.nextMentionAt) state.nextMentionAt = nextMentionThreshold();
    if (state.sinceMention >= state.nextMentionAt) {
      state.sinceMention = 0;
      state.nextMentionAt = nextMentionThreshold();
      const tag = "@" + String(targetJid).split("@")[0];
      return { text: tag, mentions: [targetJid] };
    }
  }
  const idx = (state.lineIndex || 0) % lines.length;
  state.lineIndex = idx + 1;
  const rawLine = doubleLaughs(lines[idx]);
  const cleanLine = rawLine
    .replace(/بودي\s*شيط[اآ]ن/gi, actorLabel)
    .replace(/@user/g, actorLabel)
    .trim() || rawLine;
  return { text: cleanLine };
}

export default {
  name: ["كاتش", "خلاص"],
  command: ["كاتش", "خلاص"],
  description: "إرسال متواصل بالترتيب من أحدث 123txt.txt مع منشن مستقل في الجروبات واسم/رقم المشغل حتى .خلاص",
  async run({ sock, from, sender, msg, args, text, cmdName, reply }) {
    const rawCmd = String(cmdName || text || "").trim();
    const isStop = rawCmd === "خلاص" || rawCmd.endsWith("خلاص");
    const chatKey = from || msg?.key?.remoteJid;
    if (isStop) {
      console.error("[DBG-STOP]", "chatKey="+chatKey, "rawCmd="+rawCmd, "activeSize="+activeLoops.size);
      stopAllLoops(chatKey);
      return;
    }
    const targetJid = resolveTargetJid(msg, chatKey, args, text);
    if (!targetJid) {
      return await reply("*اعمل/ي ريب علي اللبوة/المتناكه الي هتتهزق 😜*");
    }
    const lines = loadRoasts();
    if (lines.length === 0) {
      return await reply("⚠️ ملف الشتايم (ta7fel.txt) فاضي، أضف سطور بداخله أولاً.");
    }
    const actorLabel = resolveTriggerActor(msg, sender);
    stopAllLoops(chatKey);
    const state = { stopped: false, timer: null, chatJid: chatKey, targetJid, actorLabel, lineIndex: 0, sinceMention: 0, nextMentionAt: nextMentionThreshold() };
    activeLoops.set(chatKey, state);
    const runBatch = () => {
      if (state.stopped || activeLoops.get(chatKey) !== state) return;
      const currentLines = cachedLines && cachedLines.length ? cachedLines : loadRoasts();
      if (!currentLines.length) {
        stopAllLoops(chatKey);
        return;
      }
      if (typeof sock?.sendMessage === "function") {
        const tasks = [];
        for (let i = 0; i < BATCH_SIZE; i++) {
          tasks.push(sock.sendMessage(chatKey, buildPayload(chatKey, targetJid, actorLabel, currentLines, state)).catch(() => {}));
        }
        void Promise.allSettled(tasks);
      }
      if (!state.stopped && activeLoops.get(chatKey) === state) {
        state.timer = setTimeout(runBatch, BATCH_DELAY_MS);
      }
    }
    state.timer = setTimeout(runBatch, 0);
  },
};
