// ═══════════════════════════════════════════════
// ✅ أسماء البوت (تُستخدم عشوائياً في الرسائل)
// ═══════════════════════════════════════════════
global.botNames = [
  'omvrrr',
  '3UMVRR BOT',
  'omvrrr v3',
  '3UMVRR BOT v3',
];

// ═══════════════════════════════════════════════
// ✅ صور البوت (ترويسة الرسائل التفاعلية)
// ═══════════════════════════════════════════════
global.botImages = [
  'Famiglia/assets/vito-1.png',
];

// ═══════════════════════════════════════════════
// ✅ القنوات والمجموعات
// ═══════════════════════════════════════════════
global.my = {
  // معرف القناة (للـ newsletter)
  canal1: '120363428578732264@newsletter',
  canal2: '120363428578732264@newsletter',

  // ✅ رابط القناة
  canalUrl: 'https://whatsapp.com/channel/0029VbEBfWsBPzjRx5RPis2k',

  // ✅ اسم القناة الظاهر في الترويسة
  canalName: '⚔️ omvrrr 𝚅𝟹 │ 𝐂𝐇𝐀𝐍𝐍𝐄𝐋',

  // ✅ رابط جروب الدعم
  groupUrl: 'https://chat.whatsapp.com/BH127rkzuvH6BdwFOa00pi',
};

const config = {
  botName: "omvrrr",
  prefix: ".",

  botname: "⚔️ omvrrr 𝚅𝟹",
  wm: "⚔️ omvrrr 𝚅𝟹",
  author: "© omvrrr",
  dev: "© 𝙿𝚘𝚠𝚎𝚛𝚎𝚍 𝚋𝚢 𝚃𝚊𝚒𝚋",
  packname: "⚔️ omvrrr 𝚅𝟹 ⚔️",
  etiqueta: "⚔️ omvrrr ⚔️",
  textbot: "⚔️ omvrrr 𝚅𝟹 — بوت واتساب عربي متكامل. ⚔️",

  // أرقام المالك (بدون + وبدون مسافات)
  ownerNumber: [
    "201044821607",
  ],
  coOwners: [],

  sessionDir: process.env.SESSION_DIR || "./sessions/main",

  // البوت يعمل داخل المجموعات فقط: رسائل الخاص تُتجاهل تماماً
  // (لا تُقرأ، لا تُعالَج، لا تُخزَّن، ولا يأتي عليها أي رد).
  groupsOnly: false,

  readMessages: false,
  autoReconnect: true,
  maxReconnectAttempts: 10,
  reconnectDelay: 5000,

  logLevel: "info",
};

// حقوق موحّدة يقرأها البوت كقيمة احتياطية.
global.botname = config.botname;
global.packname = config.packname;
global.wm = config.wm;
global.author = config.author;
global.etiqueta = config.etiqueta;

export default config;