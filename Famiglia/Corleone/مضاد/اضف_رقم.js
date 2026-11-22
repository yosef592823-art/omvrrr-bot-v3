import path from "path";
import { createConnection, getLiveSocketFor } from "../../Corleone/connection.js";

export default {
  name: ["اضف_رقم", "ربط_رقم", "sub"],
  description: "ربط رقم جديد بالبوت (جلسة فرعية)",
  category: "المالك",
  ownerOnly: true, // المالك بس اللي يقدر يستخدمه
  groupOnly: false,

  async run({ sock, from, msg, args, reply }) {
    const phone = args[0];
    
    if (!phone) {
      return await reply({ text: "❌ اكتب رقم الهاتف بعد الأمر.\nمثال: `.اضف_رقم 201012345678`" });
    }

    const cleanPhone = phone.replace(/\D/g, "");
    if (cleanPhone.length < 10) {
      return await reply({ text: "❌ رقم الهاتف غير صحيح. اكتبه بالصيغة الدولية (بدون +)." });
    }

    // نتأكد إن الرقم مش متصل بالفعل
    if (getLiveSocketFor(cleanPhone)) {
      return await reply({ text: "❌ هذا الرقم متصل بالبوت بالفعل." });
    }

    await reply({ text: `⏳ جاري تجهيز جلسة للرقم: *${cleanPhone}*...\n\n⚠️ **مهم:** اذهب إلى صفحة الـ Logs في Railway الآن، هتلاقي كود الاقتران (Pairing Code) ظهر هناك.` });

    // تحديد مسار الجلسة الجديدة (هيتحفظ في فولدر sessions/sub_الرقم)
    const sessionDir = path.join(process.cwd(), "sessions", `sub_${cleanPhone}`);

    // استدعاء دالة الاتصال للجلسة الفرعية
    createConnection({
      sessionDir,
      botLabel: `SUB_${cleanPhone}`,
      isSubbot: true, // ده اللي بيخليه ميسألش في التيرمنال ويطلب كود دايركت
      phoneNumber: cleanPhone,
    }).catch((err) => {
      console.error(`[SUB_${cleanPhone}] خطأ في الاتصال:`, err);
    });
  },
};