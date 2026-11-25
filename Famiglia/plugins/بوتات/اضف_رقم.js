import path from "path";
import { createConnection, getLiveSocketFor } from "../../Corleone/connection.js";

export default {
  name: ["اضف_رقم", "ربط_رقم", "sub"],
  description: "ربط رقم جديد بالبوت (جلسة فرعية)",
  category: "المالك",
  ownerOnly: false,
  groupOnly: false,

  async run({ sock, from, msg, args, reply }) {
    const phone = args[0];

    if (!phone) {
      return await reply({
        text: "❌ اكتب رقم الهاتف بعد الأمر.\nمثال: `.اضف_رقم 201012345678`",
      });
    }

    const cleanPhone = phone.replace(/\D/g, "");
    if (cleanPhone.length < 10) {
      return await reply({ text: "❌ رقم الهاتف غير صحيح." });
    }

    if (getLiveSocketFor(cleanPhone)) {
      return await reply({ text: "❌ هذا الرقم متصل بالبوت بالفعل." });
    }

    await reply({
      text: `⏳ جاري تجهيز جلسة للرقم: *${cleanPhone}*...\n\n⚠️ **مهم:** اذهب إلى صفحة الـ Logs في Railway الآن، هتلاقي كود الاقتران ظهر هناك.`,
    });

    const sessionDir = path.join(process.cwd(), "sessions", `sub_${cleanPhone}`);

    createConnection({
      sessionDir,
      botLabel: `SUB_${cleanPhone}`,
      isSubbot: true,
      phoneNumber: cleanPhone,
    }).catch((err) => {
      console.error(`[SUB_${cleanPhone}] خطأ في الاتصال:`, err);
    });
  },
};