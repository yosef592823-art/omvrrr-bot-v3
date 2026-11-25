import fs from "fs";
import axios from "axios";
import { getPlugins } from "../../Corleone/pluginLoader.js";
import { db } from "../../database/db.js";
import { getMainSock } from "../../Corleone/subbotManager.js";
import config from "../../Corleone/settings.js";


let bannerCache = null;
let bannerCacheTime = 0;
let lastUsedUrl = null;


async function getBuffer(url) {
  const res = await axios({ method: "get", url, responseType: "arraybuffer" });
  return Buffer.from(res.data);
}


async function getBannerBuffer(url) {
  if (bannerCache && lastUsedUrl === url && Date.now() - bannerCacheTime < 3600000)
    return bannerCache;
  bannerCache = await getBuffer(url);
  bannerCacheTime = Date.now();
  lastUsedUrl = url;
  return bannerCache;
}


function img(conn) {
  try {
    if (typeof global.getBotImage === "function") return global.getBotImage();
    if (Array.isArray(global.botImages) && global.botImages.length)
      return safeImgs[Math.floor(Math.random() * safeImgs.length)];
    const botId = conn?.user?.id?.split(":")[0] + "@s.whatsapp.net";
    const botData = db.getBot?.(botId) || db.getBot?.("main");
    if (botData?.banner) return botData.banner;
    return "";
  } catch (e) {
    return "";
  }
}


function name(conn) {
  try {
    if (typeof global.getBotName === "function") return global.getBotName();
    if (Array.isArray(global.botNames) && global.botNames.length)
      return safeNames[Math.floor(Math.random() * safeNames.length)];
    const botId = conn?.user?.id?.split(":")[0] + "@s.whatsapp.net";
    const botData = db.getBot?.(botId) || db.getBot?.("main");
    if (botData?.label && !botData.label.startsWith("SUB_")) return botData.label;
    return config.botName || "Bot";
  } catch (e) {
    return config.botName || "Bot";
  }
}


function getRmr() {
  if (typeof global.rmr === "string") return global.rmr;
  if (typeof global.my?.rmr === "string") return global.my.rmr;
  return "";
}


function isArabic(text) {
  return /[\u0600-\u06FF]/.test(text);
}


// ═══════════════════════════════════════
// ── دالة وقت التشغيل ──
// ═══════════════════════════════════════
function getUptime() {
  const uptime = process.uptime();
  const days = Math.floor(uptime / 86400);
  const hours = Math.floor((uptime % 86400) / 3600);
  const minutes = Math.floor((uptime % 3600) / 60);
  const seconds = Math.floor(uptime % 60);


  const parts = [];
  if (days > 0) parts.push(`${days}ي`);
  if (hours > 0) parts.push(`${hours}س`);
  if (minutes > 0) parts.push(`${minutes}د`);
  parts.push(`${seconds}ث`);


  return parts.join(" ");
}


export default {
  name: ["اوامر"],
  description: "Muestra el menú del sistema.",
  category: "المعلومات",
  ownerOnly: false,


  async run({ sock, from, sender, senderNum, isGroup, groupName, usedPrefix, msg }) {
      console.error("[RUN-HIT]", from, sender, isGroup);
    try {
      // ✅ اكتشف اللغة من الرسالة الأصلية
      let rawText = "";
      try {
        const m = msg?.message || {};
        rawText =
          m.conversation ||
          m.extendedTextMessage?.text ||
          m.imageMessage?.caption ||
          m.videoMessage?.caption ||
          "";
      } catch (e) { rawText = ""; }


      const afterPrefix = rawText.startsWith(usedPrefix)
        ? rawText.slice(usedPrefix.length).trim()
        : rawText.trim();
      const invokedCommand = afterPrefix.split(/\s+/)[0] || "";


      const lang = isArabic(invokedCommand) ? "ar" : "es";


      const currentBotNum = sock.user?.id
        ? sock.user.id.split("@")[0].split(":")[0].replace(/\D/g, "")
        : "";
      const currentBotJid = currentBotNum ? `${currentBotNum}@s.whatsapp.net` : "";


      let botData = db.getBot(currentBotJid) || db.getBot("main");


      const nombreBot = name(sock);
      const urlFoto = img(sock) || botData?.banner;


      // المقبس نفسه هو المرجع: جدول البوتات قد يحمل صفاً قديماً بـisMain:false،
      // والمقترن حديثاً قد لا يملك صفاً بعد — فيُعرَض الرئيسي كـ"بوت فرعي".
      // الوسم sock.isMainBot يُضبط عند إنشاء الاتصال، فهو الفصل القاطع.
      const esVerdaderoMain =
        sock.isMainBot === true
          ? true
          : sock.isMainBot === false
            ? false
            : sock === getMainSock() ||
              botData?.isMain === true ||
              botData?.isMain === 1 ||
              (global.mainBotNum && currentBotNum === String(global.mainBotNum));


      const esOwnerOCoOwner =
        config.ownerNumber?.includes(senderNum) ||
        config.coOwners?.includes(senderNum);


      const plugins = getPlugins();
      const seen = new Set();


      // ✅ سنبني الأقسام ديناميكيًا بناءً على category في الملفات
      const categories = {}; // { categoryName: Set(commands) }


      for (const [, plugin] of plugins) {
        if (seen.has(plugin)) continue;
        seen.add(plugin);


        // استخرج الـ category كاملًا (قد يحتوي على "owner, المطور")
        const catRaw = plugin.category || "misc";


        // ✅ اقسم على الفاصلة واختر الجزء المطابق للغة
        const catParts = String(catRaw).split(",").map(s => s.trim()).filter(Boolean);


        let catDisplay;
        if (lang === "ar") {
          // ابحث عن الجزء العربي من category
          const arabicPart = catParts.find(p => isArabic(p));
          catDisplay = arabicPart || catParts[0] || "misc";
        } else {
          // ابحث عن الجزء غير العربي
          const nonArabicPart = catParts.find(p => !isArabic(p));
          catDisplay = nonArabicPart || catParts[0] || "misc";
        }


        // أقسام المالك/المطور مخفية عن غير المصرّح لهم.
        if ((catDisplay === "المالك" || catDisplay === "المطور") && !esOwnerOCoOwner) continue;


        const names = Array.isArray(plugin.name) ? plugin.name : [plugin.name];
        const arabicNames = names.filter(n => isArabic(n));
        const nonArabicNames = names.filter(n => !isArabic(n));


        if (!categories[catDisplay]) categories[catDisplay] = new Set();


        if (lang === "ar") {
          if (arabicNames.length === 0) continue;
          categories[catDisplay].add(arabicNames[0]);
        } else {
          if (nonArabicNames.length === 0) continue;
          categories[catDisplay].add(nonArabicNames[0]);
        }
      }


      if (Object.keys(categories).length === 0) {
        return await sock.sendMessage(from, {
          text: lang === "ar"
            ? "❌ لا توجد أوامر عربية حاليًا."
            : "❌ No hay comandos disponibles."
        }, { quoted: msg });
      }


      // ✅ نصوص الواجهة حسب اللغة
      const ui = {
        ar: {
          greeting: `*أهلاً!* *@${senderNum}* أنا "${nombreBot}"`,
          type: "النوع",
          system: "النظام/المشغل",
          user: "المستخدم",
          uptime: "وقت تشغيل",
          botMain: "بوت رئيسي",
          subbot: "بوت فرعي",
          android: "أندرويد",
          sector: "القسم",
        },
        es: {
          greeting: `*𝐇𝐨𝐥𝐚!* *@${senderNum}* soy "${nombreBot}"`,
          type: "ᴛɪᴘᴏ",
          system: "sɪsᴛᴇᴍᴀ/ᴏᴘʀ",
          user: "ᴜsᴇʀ",
          uptime: "ᴜᴘᴛɪᴍᴇ",
          botMain: "Bot Principal",
          subbot: "Subbot",
          android: "Android",
          sector: "SECTOR",
        },
      }[lang];


      const tipoBot = esVerdaderoMain ? ui.botMain : ui.subbot;


      let textoMenu = `${ui.greeting}\n`;
      textoMenu += `╭━━━━━━━━━━━━━━━━━━\n`;
      textoMenu += `│ - \`${ui.type}::\` ${tipoBot}\n`;
      textoMenu += `│ - \`${ui.system}::\` ${ui.android}\n`;
      textoMenu += `│ - \`${ui.user}::\` @${senderNum}\n`;
      textoMenu += `│ - \`${ui.uptime}::\` ${getUptime()}\n`;
      textoMenu += `╰━━━━━━━━━━━━━━━━━━\n\n`;


      // ✅ اعرض الأقسام كما استخرجناها من الملفات
      for (const [cat, cmds] of Object.entries(categories)) {
        textoMenu += `* ⸙ ${ui.sector}│ *${cat.toUpperCase()}* ·°ᰍ•\n`;


        for (const cmd of cmds) {
          textoMenu += `> - *${usedPrefix}${cmd}*\n`;
        }
        textoMenu += `\n`;
      }


      textoMenu += `╭━─━─━─━─━─━─━─━╮\n`;
      textoMenu += `🕴🏻 _تم تطوير من قبل عُـــــــــمَـــــرْ_ │\n`;
      textoMenu += `╰━─━─━─━─━─━─━─━╯\n\n`;
      textoMenu += getRmr();


      const nl = String.fromCharCode(10);
const safeNames = Array.isArray(global.botNames) && global.botNames.length ? global.botNames : [nombreBot, "omvrrr", "3UMVRR BOT"];
const safeImgs = Array.isArray(global.botImages) && global.botImages.length ? global.botImages : (urlFoto ? [urlFoto] : ["Famiglia/assets/vito-1.png"]);
const nombreRandom = safeNames[Math.floor(Math.random() * safeNames.length)];
const nombreRandom2 = safeNames[Math.floor(Math.random() * safeNames.length)];
const imagenRandom = safeImgs[Math.floor(Math.random() * safeImgs.length)];
const linkCanal = "https://whatsapp.com/channel/0029VbEBfWsBPzjRx5RPis2k";
const canalJid = "120363428578732264@newsletter";
const buttons = lang === "ar" ? [{ text: "Canal", url: linkCanal }, { text: "Copy", copy: linkCanal }] : [{ text: "Canal", url: linkCanal }, { text: "Copiar enlace", copy: linkCanal }];
const targetJid = (typeof from === "string" && from.endsWith("@lid") && typeof sender === "string" && sender.endsWith("@s.whatsapp.net")) ? sender : from;
const ctxInfo = { mentionedJid: [sender], isForwarded: true, forwardingScore: 999, forwardedNewsletterMessageInfo: { newsletterJid: canalJid, newsletterName: nombreRandom2, serverMessageId: -1 } };
const withTimeout = (pr, ms) => Promise.race([pr, new Promise((_, rj) => setTimeout(() => rj(new Error("TIMEOUT")), ms))]);
function buildImagePayload(src) {
  if (!src) return null;
  if (/^https?:\/\//i.test(src)) return { url: src };
  if (fs.existsSync(src)) return fs.readFileSync(src);
  return null;
}
if (isGroup && typeof sock.sendButtonMessage === "function") {
  try {
    await withTimeout(sock.sendButtonMessage(targetJid, textoMenu, buttons, { title: nombreBot, footer: nombreRandom, quoted: msg, image: imagenRandom, mentions: [sender], contextInfo: ctxInfo }), 7000);
    return;
  } catch (eBtn) { console.error("[MENU-BTN-ERR]", eBtn?.message || eBtn); }
}
const captionText = textoMenu + nl + (lang === "ar" ? "القناة: " : "Canal: ") + linkCanal;
const imgPayload = buildImagePayload(imagenRandom);
if (imgPayload) {
  try {
    await withTimeout(sock.sendMessage(targetJid, { image: imgPayload, caption: captionText, mentions: [sender], contextInfo: ctxInfo }, { quoted: msg }), 8000);
    return;
  } catch (eImg) { console.error("[MENU-IMG-ERR]", eImg?.message || eImg); }
}
await sock.sendMessage(targetJid, { text: captionText, mentions: [sender], contextInfo: ctxInfo }, { quoted: msg });
} catch (error) {
  console.error("Error crítico en el comando menu:", error?.message || error);
}
},
};
