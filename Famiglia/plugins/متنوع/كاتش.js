import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MALE_CANDIDATES = [
  path.resolve(__dirname, "../../Corleone/data/ta7fel.txt"),
  path.join(process.cwd(), "Famiglia", "Corleone", "data", "ta7fel.txt"),
  path.join(process.cwd(), "Corleone", "data", "ta7fel.txt"),
];
const GIRL_CANDIDATES = [
  path.resolve(__dirname, "../../Corleone/data/ta7fel_girl.txt"),
  path.join(process.cwd(), "Famiglia", "Corleone", "data", "ta7fel_girl.txt"),
  path.join(process.cwd(), "Corleone", "data", "ta7fel_girl.txt"),
];

const BATCH_SIZE = 1;
const BATCH_DELAY_MS = 150;
const MAX_PENDING_QUEUE = 2;
const cache = new Map();

const STORE_KEY = "__OMVRRR_ROAST_LOOPS_STORE__";
if (!globalThis[STORE_KEY]) {
  globalThis[STORE_KEY] = {
    activeLoops: new Map(),
    globalEpoch: 0,
  };
}
const sharedStore = globalThis[STORE_KEY];

function isPureLaughLine(str) {
  return /^ه{3,}[ةه]?$/.test(String(str || "").trim());
}

function normalizeArabicCmd(str) {
  return String(str || "")
    .trim()
    .replace(/^[.!/#]+/, "")
    .replace(/[إأآا]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[\u064B-\u065F]/g, "");
}

function isStopCommand(cmdName, text, msg) {
  const bodyText =
    msg?.message?.conversation ||
    msg?.message?.extendedTextMessage?.text ||
    msg?.message?.imageMessage?.caption ||
    msg?.message?.videoMessage?.caption ||
    "";
  const candidates = [cmdName, text, bodyText];
  return candidates.some((val) => {
    const n = normalizeArabicCmd(val);
    return (
      n === "خلاص" ||
      n.endsWith("خلاص") ||
      /(?:^|\s)خلاص(?:\s|$)/.test(n) ||
      n.includes("خلاص")
    );
  });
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

function isGroupJid(jid) {
  return String(jid || "").endsWith("@g.us");
}

function resolveTargetJid(msg, from, args, text) {
  const ctx = getContextInfo(msg);
  if (ctx.participant) return ctx.participant;
  if (Array.isArray(ctx.mentionedJid) && ctx.mentionedJid.length > 0) return ctx.mentionedJid[0];
  const raw = (args?.[0] || text || "").replace(/[^0-9]/g, "");
  if (raw.length >= 8) return raw + "@s.whatsapp.net";
  if (from && !isGroupJid(from)) return from;
  return null;
}

function isGirlCmd(cmdName, text) {
  const c = normalizeArabicCmd(cmdName);
  const t = normalizeArabicCmd(text);
  return c.startsWith("ككسمك") || c.startsWith("هنيكك") || t.startsWith("ككسمك") || t.startsWith("هنيكك");
}

function resolveDataFile(candidates) {
  for (const f of candidates) {
    if (fs.existsSync(f)) return f;
  }
  return candidates[0];
}

function loadLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const st = fs.statSync(filePath);
  const hit = cache.get(filePath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.lines;
  const parsed = fs
    .readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !isPureLaughLine(l));
  cache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, lines: parsed });
  return parsed;
}

function purgeAllSessions() {
  sharedStore.globalEpoch++;
  let cleared = 0;
  for (const [, ex] of sharedStore.activeLoops.entries()) {
    ex.stopped = true;
    if (Array.isArray(ex.pendingQueue)) {
      ex.pendingQueue.length = 0;
    }
    if (ex.timer) {
      clearTimeout(ex.timer);
      ex.timer = null;
    }
    ex.sinceMention = 0;
    cleared++;
  }
  sharedStore.activeLoops.clear();
  return cleared;
}

function nextMentionThreshold() {
  return 5 + Math.floor(Math.random() * 4);
}

function createFreshSession(chatKey, rawChatKey, targetJid, actorLabel, roasts, epoch) {
  const startIndex = roasts.length > 0 ? Math.floor(Math.random() * roasts.length) : 0;
  return {
    sessionId: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    epoch,
    stopped: false,
    pendingQueue: [],
    timer: null,
    chatKey,
    chatJid: rawChatKey,
    targetJid,
    actorLabel,
    roasts,
    lineIndex: startIndex,
    sinceMention: 0,
    nextMentionAt: nextMentionThreshold(),
  };
}

function buildPayload(chatJid, targetJid, actorLabel, roasts, state) {
  if (isGroupJid(chatJid) && targetJid) {
    state.sinceMention = (state.sinceMention || 0) + 1;
    if (!state.nextMentionAt) state.nextMentionAt = nextMentionThreshold();
    if (state.sinceMention >= state.nextMentionAt) {
      state.sinceMention = 0;
      state.nextMentionAt = nextMentionThreshold();
      return { text: "@" + String(targetJid).split("@")[0], mentions: [targetJid] };
    }
  }
  const idx = (((state.lineIndex || 0) % roasts.length) + roasts.length) % roasts.length;
  state.lineIndex = idx + 1;
  const line = roasts[idx];
  return { text: line.replace(/@user/g, actorLabel).trim() || line };
}

function flushSessionQueue(sock, rawChatKey, state) {
  if (!state || state.stopped || state.epoch !== sharedStore.globalEpoch) {
    if (state?.pendingQueue) state.pendingQueue.length = 0;
    return;
  }
  while (state.pendingQueue.length > 0 && !state.stopped && state.epoch === sharedStore.globalEpoch) {
    const payload = state.pendingQueue.shift();
    if (!payload || typeof sock?.sendMessage !== "function") continue;
    if (state.stopped || state.epoch !== sharedStore.globalEpoch) {
      state.pendingQueue.length = 0;
      return;
    }
    void sock.sendMessage(rawChatKey, payload).catch(() => {});
  }
}

export default {
  name: ["كاتش", "نيكو", "ككسمك", "هنيكك", "خلاص"],
  command: ["كاتش", "نيكو", "ككسمك", "هنيكك", "خلاص"],
  description: "يبدأ من مكان عشوائي في ملف الشتايم ويكمل بالترتيب مع منشن 5-8 في الجروبات حتى .خلاص",
  async run({ sock, from, sender, msg, args, text, cmdName, reply }) {
    if (isStopCommand(cmdName, text, msg)) {
      const stoppedCount = purgeAllSessions();
      await reply(stoppedCount > 0 ? "🛑 تم الإيقاف." : "🛑 مفيش تشغيل شغال.");
      return;
    }

    const rawChatKey = from || msg?.key?.remoteJid;
    if (!rawChatKey) return;
    const sockTag = String(sock?.user?.id || sock?.__num || "sock").split(":")[0].split("@")[0];
    const chatKey = `${sockTag}:${rawChatKey}`;

    const targetJid = resolveTargetJid(msg, rawChatKey, args, text);
    if (!targetJid) return await reply("*اعمل/ي ريب علي اللبوة/المتناكه الي هتتهزق 😜*");

    const girl = isGirlCmd(cmdName, text);
    const girlFile = resolveDataFile(GIRL_CANDIDATES);
    const maleFile = resolveDataFile(MALE_CANDIDATES);
    const filePath = girl && fs.existsSync(girlFile) ? girlFile : maleFile;
    const roasts = loadLines(filePath);
    if (!roasts.length) return await reply("⚠️ ملف الشتايم فارغ، أضف سطور بداخله أولاً.");

    const actorLabel = resolveTriggerActor(msg, sender);
    purgeAllSessions();

    const currentEpoch = sharedStore.globalEpoch;
    const state = createFreshSession(chatKey, rawChatKey, targetJid, actorLabel, roasts, currentEpoch);
    sharedStore.activeLoops.set(chatKey, state);

    const runBatch = () => {
      if (
        state.stopped ||
        state.epoch !== sharedStore.globalEpoch ||
        sharedStore.activeLoops.get(chatKey)?.sessionId !== state.sessionId
      ) {
        state.pendingQueue.length = 0;
        return;
      }
      if (!state.roasts?.length) {
        purgeAllSessions();
        return;
      }
      if (state.pendingQueue.length < MAX_PENDING_QUEUE) {
        for (let i = 0; i < BATCH_SIZE; i++) {
          state.pendingQueue.push(buildPayload(rawChatKey, targetJid, actorLabel, state.roasts, state));
        }
      }
      flushSessionQueue(sock, rawChatKey, state);

      if (
        !state.stopped &&
        state.epoch === sharedStore.globalEpoch &&
        sharedStore.activeLoops.get(chatKey)?.sessionId === state.sessionId
      ) {
        state.timer = setTimeout(runBatch, BATCH_DELAY_MS);
      }
    };

    state.timer = setTimeout(runBatch, 0);
  },
};