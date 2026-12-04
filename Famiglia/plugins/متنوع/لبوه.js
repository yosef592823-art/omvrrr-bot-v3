import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE_CANDIDATES = [
  path.resolve(__dirname, "../../Corleone/data/كيب بنات.txt"),
  path.join(process.cwd(), "Famiglia", "Corleone", "data", "كيب بنات.txt"),
  path.join(process.cwd(), "Corleone", "data", "كيب بنات.txt"),
];

const BATCH_SIZE = 1;
const BATCH_DELAY_MS = 200;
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

function resolveTargetJid(msg, rawChatKey, args, text) {
  if (!isGroupJid(rawChatKey)) return rawChatKey || null;
  const ctx = getContextInfo(msg);
  if (ctx.participant) return ctx.participant;
  if (Array.isArray(ctx.mentionedJid) && ctx.mentionedJid.length > 0) return ctx.mentionedJid[0];
  const raw = (args?.[0] || text || "").replace(/[^0-9]/g, "");
  if (raw.length >= 8) return raw + "@s.whatsapp.net";
  return null;
}

function resolveDataFile() {
  for (const f of FILE_CANDIDATES) {
    if (fs.existsSync(f)) return f;
  }
  return FILE_CANDIDATES[0];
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

function createFreshSession(chatKey, rawChatKey, targetJid, actorLabel, lines, epoch) {
  const startIndex = lines.length > 0 ? Math.floor(Math.random() * lines.length) : 0;
  return {
    sessionId: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    epoch,
    stopped: false,
    pendingQueue: [],
    timer: null,
    chatKey,
    rawChatKey,
    targetJid,
    actorLabel,
    lines,
    lineIndex: startIndex,
    sinceMention: 0,
    nextMentionAt: nextMentionThreshold(),
  };
}

function buildPayload(rawChatKey, targetJid, actorLabel, lines, state) {
  if (isGroupJid(rawChatKey) && targetJid) {
    state.sinceMention = (state.sinceMention || 0) + 1;
    if (!state.nextMentionAt) state.nextMentionAt = nextMentionThreshold();
    if (state.sinceMention >= state.nextMentionAt) {
      state.sinceMention = 0;
      state.nextMentionAt = nextMentionThreshold();
      return { text: "@" + String(targetJid).split("@")[0], mentions: [targetJid] };
    }
  }
  const idx = (((state.lineIndex || 0) % lines.length) + lines.length) % lines.length;
  state.lineIndex = idx + 1;
  const line = lines[idx];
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
  name: ["لبوه", "خلاص"],
  command: ["لبوه", "خلاص"],
  description: "تشغيل تلقائي لأسطر كيب بنات.txt في الخاص والجروب حتى أمر خلاص",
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
    if (isGroupJid(rawChatKey) && !targetJid) {
      return await reply("*اعمل/ي ريب علي اللبوة/المتناكه الي هتتهزق 😜*");
    }

    const filePath = resolveDataFile();
    const lines = loadLines(filePath);
    if (!lines.length) {
      return await reply("ملف كيب بنات.txt فارغ أو غير موجود.");
    }

    const actorLabel = resolveTriggerActor(msg, sender);
    purgeAllSessions();

    const currentEpoch = sharedStore.globalEpoch;
    const state = createFreshSession(chatKey, rawChatKey, targetJid, actorLabel, lines, currentEpoch);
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
      if (!state.lines?.length) {
        purgeAllSessions();
        return;
      }
      if (state.pendingQueue.length < MAX_PENDING_QUEUE) {
        for (let i = 0; i < BATCH_SIZE; i++) {
          state.pendingQueue.push(buildPayload(rawChatKey, targetJid, actorLabel, state.lines, state));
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