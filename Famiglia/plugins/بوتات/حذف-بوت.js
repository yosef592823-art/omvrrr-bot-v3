import { removeSubbot, activeBots } from "../../Corleone/subbotManager.js";
import { db } from "../../database/db.js";

function findSubbotTarget(phone) {
  const clean = String(phone || "").replace(/\D/g, "");
  if (!clean) return null;

  const subId = `sub_${clean}`;
  const jidKey = `${clean}@s.whatsapp.net`;

  if (activeBots.has(subId)) return subId;
  if (activeBots.has(jidKey)) return jidKey;

  for (const [key, val] of activeBots.entries()) {
    const keyNum = String(key || "").split("@")[0].replace("sub_", "").replace(/\D/g, "");
    const jidNum = String(val?.jid || "").split("@")[0].replace(/\D/g, "");
    if (!val?.isMain && (keyNum === clean || jidNum === clean)) {
      return key;
    }
  }

  try {
    const saved = db?.getBot?.(jidKey) || db?.getBot?.(subId);
    if (saved && !saved.isMain) {
      return saved.jid || jidKey;
    }
  } catch (_) {}

  return null;
}

export default {
  name: ["حذف-بوت"],
  description: "يفصل رقمك عن البوت الفرعي",
  category: "البوتات الفرعية",
  ownerOnly: false,

  async run({ senderNum, react, reply, args }) {
    try {
      await react("🗑️");
    } catch (_) {}

    let targetPhone = String(senderNum || "").replace(/\D/g, "");
    if (args?.[0]) {
      const manual = String(args[0]).replace(/\D/g, "");
      if (manual.length >= 8) targetPhone = manual;
    }

    if (!targetPhone || targetPhone.length < 8) {
      return await reply({
        text: "❌ لم أتمكن من تحديد الرقم.\nاكتب: *.حذف-بوت 201279043894*",
      });
    }

    const targetKey = findSubbotTarget(targetPhone);

    if (!targetKey) {
      return await reply({
        text: "❌ ليس لديك أي بوت فرعي مرتبط.",
      });
    }

    removeSubbot(targetKey);

    const subId = `sub_${targetPhone}`;
    const jidKey = `${targetPhone}@s.whatsapp.net`;
    if (targetKey !== subId && activeBots.has(subId)) removeSubbot(subId);
    if (targetKey !== jidKey && activeBots.has(jidKey)) removeSubbot(jidKey);

    await reply({
      text: "✅ فُصل بوتك الفرعي وحُذفت الجلسة.",
    });
  },
};