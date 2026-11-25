import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROASTS_FILE = path.resolve(__dirname, "../../Corleone/data/ta7fel.txt");

const INTERVAL_MS = 350;
const activeLoops = new Map();
let cachedLines = null;
let lastMtimeMs = 0;

function resolveTarget(msg, args, text) {
  const ctx = msg?.message?.extendedTextMessage?.contextInfo || msg?.message?.imageMessage?.contextInfo || msg?.message?.videoMessage?.contextInfo || {};
  if (ctx.participant) return ctx.participant;
  if (Array.isArray(ctx.mentionedJid) && ctx.mentionedJid.length > 0) return ctx.mentionedJid[0];
  const raw = (args?.[0] || text || "").replace(/[^0-9]/g, "");
  if (raw.length >= 8) return raw + "@s.whatsapp.net";
  return null;
}

function loadRoasts() {
  if (!fs.existsSync(ROASTS_FILE)) return [];
  const stat = fs.statSync(ROASTS_FILE);
  if (cachedLines && stat.mtimeMs === lastMtimeMs) return cachedLines;
  lastMtimeMs = stat.mtimeMs;
  cachedLines = fs.readFileSync(ROASTS_FILE, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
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

function buildMessage(targetJid, lines) {
  const chosen = lines[Math.floor(Math.random() * lines.length)];
  const tag = "@" + String(targetJid).split("@")[0];
  const finalText = chosen.includes("@user") ? chosen.replace(/@user/g, tag) : `${tag} ${chosen}`;
  return { text: finalText, mentions: [targetJid] };
}

export default {
  name: ["كاتش", "خلاص"],
  command: ["كاتش", "خلاص"],
  description: "إرسال سريع متواصل من ملف txt مع منشن للشخص المردود عليه حتى إيقافه بالأمر .خلاص",
  async run({ sock, from, msg, args, text, cmdName, reply }) {
    const cmd = String(cmdName || "").trim();
    const chatKey = from;
    if (cmd === "خلاص") {
      stopLoop(chatKey);
      return;
    }
    const targetJid = resolveTarget(msg, args, text);
    if (!targetJid) {
      return await reply("⚠️ اعمل ريبلاي (رد) على رسالة الشخص اللي عايز تمنشنه وتبدأ عليه.");
    }
    const lines = loadRoasts();
    if (lines.length === 0) {
      return await reply("⚠️ ملف الشتايم (ta7fel.txt) فاضي، أضف سطور بداخله أولاً.");
    }
    stopLoop(chatKey);
    const state = { stopped: false, timer: null, targetJid };
    activeLoops.set(chatKey, state);
    const tick = async () => {
      if (state.stopped || activeLoops.get(chatKey) !== state) return;
      const currentLines = cachedLines && cachedLines.length ? cachedLines : loadRoasts();
      if (!currentLines.length) {
        stopLoop(chatKey);
        return;
      }
      try {
        if (typeof sock?.sendMessage === "function") {
          await sock.sendMessage(from, buildMessage(targetJid, currentLines));
        }
      } catch (_) {}
      if (!state.stopped && activeLoops.get(chatKey) === state) {
        state.timer = setTimeout(tick, INTERVAL_MS);
      }
    };
    state.timer = setTimeout(tick, 0);
  },
};
