import { requestSubbotCode, activeBots } from "../../Corleone/subbotManager.js";
import { jidNormalizedUser } from "@whiskeysockets/baileys";

const cooldowns = new Map();

function normalizePhone(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (/^01[0125]\d{8}$/.test(d)) d = "20" + d;
  return d.length >= 8 ? d : "";
}

function extractPhoneFromJid(jid) {
  if (!jid) return "";
  const str = String(jid);
  if (str.endsWith("@lid")) return "";
  const norm = jidNormalizedUser(str);
  if (norm.endsWith("@lid")) return "";
  const num = norm.split("@")[0].split(":")[0].replace(/\D/g, "");
  return num.length >= 8 ? num : "";
}

async function resolveSenderPhone({ sock, from, sender, senderNum, msg, resolveLid }) {
  const directNum = normalizePhone(senderNum);
  if (directNum) return directNum;

  const candidates = [
    sender,
    msg?.key?.participant,
    msg?.key?.participantAlt,
    msg?.participant,
    !String(from || "").endsWith("@g.us") ? from : "",
    msg?.key?.remoteJid,
    msg?.key?.remoteJidAlt,
  ].filter(Boolean);

  for (const cand of candidates) {
    const direct = extractPhoneFromJid(cand);
    if (direct) return normalizePhone(direct);
  }

  for (const cand of candidates) {
    const norm = jidNormalizedUser(String(cand));
    if (!norm.endsWith("@lid")) continue;

    if (typeof resolveLid === "function") {
      try {
        const resolved = await Promise.race([
          resolveLid(norm),
          new Promise((r) => setTimeout(() => r(norm), 3000)),
        ]);
        const fromResolved = extractPhoneFromJid(resolved);
        if (fromResolved) return normalizePhone(fromResolved);
      } catch (_) {}
    }

    const lidMapping = sock?.signalRepository?.lidMapping;
    if (lidMapping && typeof lidMapping.getPNForLID === "function") {
      try {
        const pn = await Promise.race([
          lidMapping.getPNForLID(norm),
          new Promise((r) => setTimeout(() => r(null), 2500)),
        ]);
        const fromPn = extractPhoneFromJid(pn);
        if (fromPn) return normalizePhone(fromPn);
      } catch (_) {}
    }
  }

  return "";
}

export default {
  name: ["كود", "بوت"],
  description: "يربط رقمك كبوت فرعي",
  category: "البوتات الفرعية",
  ownerOnly: false,

  async run({ sock, from, sender, senderNum, react, reply, msg, resolveLid, args }) {
    try {
      await react("\uD83D\uDD11");
    } catch (_) {}

    let phone = await resolveSenderPhone({ sock, from, sender, senderNum, msg, resolveLid });

    if (args?.[0]) {
      const manual = normalizePhone(args[0]);
      if (manual) phone = manual;
    }

    if (!phone || phone.length < 8) {
      return await reply({
        text:
          "⚠️ لم أستطع اكتشاف رقمك تلقائياً.\n\n" +
          "اكتب رقمك مع رمز الدولة هكذا: *.كود 201279140557*",
      });
    }

    const id = `sub_${phone}`;

    if (activeBots.has(id) && activeBots.get(id)?.status === "online") {
      return await reply({
        text: `⚠️ هذا الرقم (${phone}) مرتبط بالفعل كبوت فرعي.\nاستخدم *.حذف-بوت* لفصله.`,
      });
    }

    if (cooldowns.has(phone)) {
      const diff = Date.now() - cooldowns.get(phone);
      const restante = Math.ceil((60000 - diff) / 1000);
      if (diff < 60000) {
        return await reply({
          text: `\uD83C\uDF3E طلبت كوداً مؤخراً لهذا الرقم.\nانتظر *${restante} ثانية* قبل طلب آخر.`,
        });
      }
    }

    cooldowns.set(phone, Date.now());

    await reply({
      text:
        "⚔️ *ربط البوت الفرعي*\n\n" +
        "\uD83D\uDCCB *التعليمات:*\n" +
        " ✦ افتح واتساب على هاتفك\n" +
        " ✦ اذهب إلى *الأجهزة المرتبطة*\n" +
        " ✦ اضغط *ربط جهاز*\n" +
        " ✦ اضغط *الربط برقم الهاتف*\n" +
        " ✦ أدخل الكود الذي سيصلك الآن\n" +
        " ✦ لديك *60 ثانية* قبل انتهاء صلاحيته\n\n" +
        "⏳ _جاري توليد الكود..._",
    });

    try {
      const code = await requestSubbotCode(id, phone, sock, from);
      await sock.sendMessage(from, { text: `${code}` });
      try {
        await react("✅");
      } catch (_) {}
    } catch (e) {
      cooldowns.delete(phone);
      try {
        await react("❌");
      } catch (_) {}
      await reply({ text: `❌ خطأ في توليد الكود:\n${e?.message || "تعذر توليد الكود"}` });
    }
  },
};
