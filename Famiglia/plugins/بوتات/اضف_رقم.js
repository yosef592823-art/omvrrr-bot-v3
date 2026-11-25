import path from "path";
import { createConnection, getLiveSocketFor } from "../../Corleone/connection.js";

function formatCode(raw) {
  const cleaned = String(raw || "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase();
  if (!cleaned) return "";
  return cleaned.match(/.{1,4}/g)?.join("-") || cleaned;
}

async function waitAndRequestCode(phone, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const subSock = getLiveSocketFor(phone);
    if (subSock && typeof subSock.requestPairingCode === "function") {
      try {
        const raw = await subSock.requestPairingCode(phone);
        const code = formatCode(raw);
        if (code) return code;
      } catch (_) {}
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return "";
}

export default {
  name: ["اضف_رقم", "ربط_رقم", "sub"],
  description: "ربط رقم جديد بالبوت (جلسة فرعية)",
  category: "البوتات الفرعية",
  ownerOnly: false,
  groupOnly: false,

  async run({ sock, from, args, reply }) {
    const phone = args?.[0];

    if (!phone) {
      return await reply({
        text: "❌ اكتب رقم الهاتف بعد الأمر.\nمثال: `.اضف_رقم 201012345678`",
      });
    }

    const cleanPhone = String(phone).replace(/\D/g, "");
    if (cleanPhone.length < 8) {
      return await reply({ text: "❌ رقم الهاتف غير صحيح." });
    }

    if (getLiveSocketFor(cleanPhone)) {
      return await reply({ text: "❌ هذا الرقم متصل بالبوت بالفعل." });
    }

    await reply({
      text: `⏳ جاري تجهيز جلسة للرقم: *${cleanPhone}*...`,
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

    const code = await waitAndRequestCode(cleanPhone, 15000);

    if (code) {
      await sock.sendMessage(from, { text: `${code}` });
    } else {
      await reply({
        text: "⚠️ لم يظهر الكود في الوقت المحدد، جرّب الأمر مرة ثانية.",
      });
    }
  },
};