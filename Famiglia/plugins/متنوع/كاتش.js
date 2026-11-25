import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROASTS_FILE = path.resolve(__dirname, "../../Corleone/data/ta7fel.txt");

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
  return fs.readFileSync(ROASTS_FILE, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export default {
  name: ["كاتش"],
  command: ["كاتش"],
  description: "إرسال رد عشوائي من ملف txt مع منشن للشخص المردود عليه",
  async run({ msg, args, text, reply }) {
    const targetJid = resolveTarget(msg, args, text);
    if (!targetJid) {
      return await reply("⚠️ اعمل ريبلاي (رد) على رسالة الشخص اللي عايز تمنشنه وتبعتله.");
    }
    const lines = loadRoasts();
    if (lines.length === 0) {
      return await reply("⚠️ ملف الشتايم (ta7fel.txt) فاضي، أضف سطور بداخله أولاً.");
    }
    const chosen = lines[Math.floor(Math.random() * lines.length)];
    const tag = "@" + String(targetJid).split("@")[0];
    const finalText = chosen.includes("@user") ? chosen.replace(/@user/g, tag) : `${tag} ${chosen}`;
    return await reply({ text: finalText, mentions: [targetJid] });
  },
};
