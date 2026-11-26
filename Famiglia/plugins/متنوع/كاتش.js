import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MALE_FILE = path.resolve(__dirname, "../../Corleone/data/ta7fel.txt");
const GIRL_FILE = path.resolve(__dirname, "../../Corleone/data/ta7fel_girl.txt");

const BATCH_SIZE = 1;
const BATCH_DELAY_MS = 520;
const LONG_LAUGH = "ه".repeat(74);
const LAUGH_EMOJIS = ["😂😂😂", "😅😅😅"];
const activeLoops = new Map();
const cache = new Map();

function isPureLaughLine(str) {
  return /^ه{3,}[ةه]?$/.test(String(str || "").trim());
}

function getContextInfo(msg) {
  return msg?.message?.extendedTextMessage?.contextInfo || msg?.message?.imageMessage?.contextInfo || msg?.message?.videoMessage?.contextInfo || msg?.message?.audioMessage?.contextInfo || msg?.message?.documentMessage?.contextInfo || msg?.message?.stickerMessage?.contextInfo || {};
}

function extractNumber(v) {
  const d = String(v || "").split("@")[0].replace(/[^0-9]/g, "");
  return d.length >= 6 ? d : null;
}

function resolveTriggerActor(msg, sender) {
  const j = msg?.key?.participant || (msg?.key?.fromMe ? null : msg?.key?.remoteJid) || sender || null;
  const n = String(msg?.pushName || "").trim();
  const num = extractNumber(j);
  return n || (num ? "+" + num : "مستخدم");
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

function isGirlCmd(cmdName, text) {
  const c = String(cmdName || "").trim().replace(/^[.!/#]+/, "");
  const t = String(text || "").trim().replace(/^[.!/#]+/, "");
  return c.startsWith("ككسمك") || c.startsWith("هنيكك") || t.startsWith("ككسمك") || t.startsWith("هنيكك");
}

function loadLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const st = fs.statSync(filePath);
  const hit = cache.get(filePath);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.lines;
  const parsed = fs.readFileSync(filePath, "utf8").split(/\r?\n/).map(l => l.trim()).filter(l => l && !isPureLaughLine(l));
  cache.set(filePath, { mtimeMs: st.mtimeMs, lines: parsed });
  return parsed;
}

function purgeSessions(chatKey) {
  let cleared = 0;
  for (const [k, ex] of activeLoops.entries()) {
    if (!chatKey || k === chatKey || ex.chatJid === chatKey || ex.sessionId) {
      ex.stopped = true;
      if (ex.timer) {
        clearTimeout(ex.timer);
        ex.timer = null;
      }
      ex.sinceMention = 0;
      ex.sinceLongLaugh = 0;
      activeLoops.delete(k);
      cleared++;
    }
  }
  return cleared;
}

function createFreshSession(chatKey, targetJid, actorLabel, filePath, totalLines) {
  const startIndex = totalLines > 0 ? Math.floor(Math.random() * totalLines) : 0;
  return {
    sessionId: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    stopped: false,
    timer: null,
    chatJid: chatKey,
    targetJid,
    actorLabel,
    filePath,
    lineIndex: startIndex,
    sinceMention: 0,
    nextMentionAt: nextMentionThreshold(),
    sinceLongLaugh: 0,
    nextLongLaughAt: nextLongLaughThreshold()
  };
}

function nextMentionThreshold() {
  return 5 + Math.floor(Math.random() * 4);
}

function nextLongLaughThreshold() {
  return 10 + Math.floor(Math.random() * 6);
}

function buildPayload(chatJid, targetJid, actorLabel, roasts, state) {
  if (String(chatJid || "").endsWith("@g.us") && targetJid) {
    state.sinceMention = (state.sinceMention || 0) + 1;
    if (!state.nextMentionAt) state.nextMentionAt = nextMentionThreshold();
    if (state.sinceMention >= state.nextMentionAt) {
      state.sinceMention = 0;
      state.nextMentionAt = nextMentionThreshold();
      return { text: "@" + String(targetJid).split("@")[0], mentions: [targetJid] };
    }
  }
  state.sinceLongLaugh = (state.sinceLongLaugh || 0) + 1;
  if (!state.nextLongLaughAt) state.nextLongLaughAt = nextLongLaughThreshold();
  if (state.sinceLongLaugh >= state.nextLongLaughAt) {
    state.sinceLongLaugh = 0;
    state.nextLongLaughAt = nextLongLaughThreshold();
    return { text: LONG_LAUGH };
  }
  if (Math.random() < 0.16) {
    const emoji = LAUGH_EMOJIS[Math.floor(Math.random() * LAUGH_EMOJIS.length)];
    return { text: emoji };
  }
  const idx = ((state.lineIndex || 0) % roasts.length + roasts.length) % roasts.length;
  state.lineIndex = idx + 1;
  const line = roasts[idx];
  return { text: line.replace(/@user/g, actorLabel).trim() || line };
}

export default {
  name: ["كاتش", "نيكو", "ككسمك", "هنيكك", "خلاص"],
  command: ["كاتش", "نيكو", "ككسمك", "هنيكك", "خلاص"],
  description: "يبدأ من مكان عشوائي في ملف الشتايم ويكمل بالترتيب مع ضحك 74 هـ كل 10-15 ومنشن 5-8 في الجروبات حتى .خلاص",
  async run({ sock, from, sender, msg, args, text, cmdName, reply }) {
    const rawCmd = String(cmdName || text || "").trim();
    const rawChatKey = from || msg?.key?.remoteJid;
    const sockTag = String(sock?.user?.id || sock?.__num || "sock").split(":")[0].split("@")[0];
    const chatKey = `${sockTag}:${rawChatKey}`;
    if (rawCmd === "خلاص" || rawCmd.endsWith("خلاص")) {
      purgeSessions(chatKey);
      return;
    }
    const targetJid = resolveTargetJid(msg, chatKey, args, text);
    if (!targetJid) return await reply("*اعمل/ي ريب علي اللبوة/المتناكه الي هتتهزق 😜*");
    const girl = isGirlCmd(cmdName, text);
    const filePath = girl && fs.existsSync(GIRL_FILE) ? GIRL_FILE : MALE_FILE;
    const roasts = loadLines(filePath);
    if (!roasts.length) return await reply("⚠️ ملف الشتايم فارغ، أضف سطور بداخله أولاً.");
    const actorLabel = resolveTriggerActor(msg, sender);
    purgeSessions(chatKey);
    const state = createFreshSession(chatKey, targetJid, actorLabel, filePath, roasts.length);
    activeLoops.set(chatKey, state);
    const runBatch = () => {
      if (state.stopped || activeLoops.get(chatKey)?.sessionId !== state.sessionId) return;
      const cur = loadLines(filePath);
      if (!cur.length) { purgeSessions(chatKey); return; }
      if (typeof sock?.sendMessage === "function") {
        const tasks = [];
        for (let i = 0; i < BATCH_SIZE; i++) tasks.push(sock.sendMessage(rawChatKey, buildPayload(rawChatKey, targetJid, actorLabel, cur, state)).catch(() => {}));
        void Promise.allSettled(tasks);
      }
      if (!state.stopped && activeLoops.get(chatKey)?.sessionId === state.sessionId) state.timer = setTimeout(runBatch, BATCH_DELAY_MS);
    }
    state.timer = setTimeout(runBatch, 0);
  },
};