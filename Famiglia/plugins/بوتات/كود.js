import { requestSubbotCode, activeBots } from "../../Corleone/subbotManager.js";
import { jidNormalizedUser } from "@whiskeysockets/baileys";

const cooldowns = new Map();

export default {
  name: ["كود"],
  description: "يربط رقمك كبوت فرعي",
  category: "البوتات الفرعية",
  ownerOnly: false,

  async run({ sock, from, sender, react, reply, msg, resolveLid, args }) {

    await react("🔑");

    let resolved = jidNormalizedUser(sender);

    if (resolved.endsWith("@lid")) {
      resolved = await resolveLid(resolved);
    }

    let phone = resolved.endsWith("@lid") ? "" : resolved.split("@")[0].replace(/\D/g, "");

    // ✅ التعديل هنا: إذا كتبت رقمك مع الأمر، البوت هياخد الرقم ده بدل رقمك الأساسي
    if (args?.[0]) {
      const manual = args[0].replace(/\D/g, "");
      if (manual.length >= 8) phone = manual;
    }

    if (!phone || phone.length < 8) {
      return await reply({
        text:
          ( `⚠️ لم أستطع اكتشاف رقمك تلقائياً.\n\n`) +
          ( `اكتب رقمك مع رمز الدولة هكذا: *.كود 201279043894*`)
      });
    }

    const id = `sub_${phone}`;

    if (activeBots.has(id) && activeBots.get(id).status === "online") {
      return await reply({
        text: ( `⚠️ هذا الرقم (${phone}) مرتبط بالفعل كبوت فرعي.\nاستخدم *.حذف-بوت* لفصله.`)
      });
    }

    if (cooldowns.has(phone)) {
      const diff = Date.now() - cooldowns.get(phone);
      const restante = Math.ceil((60000 - diff) / 1000);
      if (diff < 60000) {
        return await reply({
          text: ( `🌾 طلبت كوداً مؤخراً لهذا الرقم.\nانتظر *${restante} ثانية* قبل طلب آخر.`)
        });
      }
    }

    cooldowns.set(phone, Date.now());

    await reply({
      text:
        ( `⚔️ *ربط البوت الفرعي*\n\n`) +
        `📋 *التعليمات:*\n` +
        ( ` ✦ افتح واتساب على هاتفك\n`) +
        ` ✦ اذهب إلى *الأجهزة المرتبطة*\n` +
        ` ✦ اضغط *ربط جهاز*\n` +
        ( ` ✦ اضغط *الربط برقم الهاتف*\n`) +
        ( ` ✦ أدخل الكود الذي سيصلك الآن\n`) +
        ( ` ✦ لديك *60 ثانية* قبل انتهاء صلاحيته\n\n`) +
        `⏳ _جاري توليد الكود..._`
    });

    try {
      const code = await requestSubbotCode(id, phone, sock, from);
      await sock.sendMessage(from, { text: `🔑 كود الاقتران للرقم ${phone}:\n\n*${code}*` }, { quoted: msg });
      await react("✅");
    } catch (e) {
      cooldowns.delete(phone);
      await react("❌");
      await reply({ text: ( `❌ خطأ في توليد الكود:\n${e.message}`) });
    }
  }
};