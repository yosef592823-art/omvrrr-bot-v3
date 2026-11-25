import config from "../../Corleone/settings.js";
import { activeBots } from "../../Corleone/subbotManager.js";
import { db } from "../../database/db.js";
import { jidNormalizedUser, isLidUser } from "@whiskeysockets/baileys";

function collectOnlineSubbots() {
  const map = new Map();

  for (const bot of activeBots.values()) {
    if (!bot || bot.isMain) continue;
    const num = String(bot.jid || "").split("@")[0].split(":")[0].replace(/\D/g, "");
    if (bot.status === "online" && num) {
      map.set(num, { ...bot, jid: `${num}@s.whatsapp.net` });
    }
  }

  try {
    const allSaved = db?.getAllBots?.() || [];
    for (const bot of allSaved) {
      if (!bot || bot.isMain) continue;
      const num = String(bot.jid || "").split("@")[0].split(":")[0].replace(/\D/g, "");
      if (bot.status === "online" && num && !map.has(num)) {
        map.set(num, { ...bot, jid: `${num}@s.whatsapp.net` });
      }
    }
  } catch (_) {}

  return [...map.values()];
}

export default {
  name: ["بوتات"],
  description: "يعرض البوتات المتصلة في المجموعة الحالية",
  category: "البوتات الفرعية",
  groupOnly: true,

  async run({ sock, from, msg, react, reply, groupMeta }) {
    try {
      await react("🤖");

      const limpiarNumero = (jid = "") =>
        jid.split("@")[0].split(":")[0].replace(/\D/g, "");

      const metadata = groupMeta || (await sock.groupMetadata(from));

      const findTarget = (numero, lid) => {
        return metadata.participants.find((p) => {
          const clean = jidNormalizedUser(p.id);
          if (!isLidUser(clean)) return clean === `${numero}@s.whatsapp.net`;
          return lid && limpiarNumero(clean) === lid;
        });
      };

      const mainLive = activeBots.get("main");
      const principalLive = mainLive?.status === "online" ? mainLive : null;

      const subbotsConectados = collectOnlineSubbots();

      const subbotsEnGrupo = subbotsConectados
        .map((bot) => {
          const numero = limpiarNumero(bot.jid);
          const target = findTarget(numero, bot.lid);
          return target ? { ...bot, numero, targetJid: jidNormalizedUser(target.id) } : null;
        })
        .filter(Boolean);

      const principalTarget = principalLive
        ? findTarget(limpiarNumero(principalLive.jid), principalLive.lid)
        : null;

      const participantsMentions = [];

      let report = "•.°· ◇ `قائمة البوتات النشطة` ◇ ·°.•\n";
      report += `〔💎〕الرئيسي: ${config.botName}\n`;
      report += `〔🌀〕البوتات الفرعية المتصلة: ${subbotsConectados.length}\n`;
      report += `〔🌱〕في هذه المجموعة: ${subbotsEnGrupo.length}\n\n`;

      if (principalTarget) {
        const jidPrincipal = jidNormalizedUser(principalTarget.id);
        const digitosVisibles = jidPrincipal.split("@")[0];
        participantsMentions.push(jidPrincipal);
        report += `> *𖠌 ʙᴏᴛ::* @${digitosVisibles}\n`;
        report += "> *⚝ عُــــــــــمَــــــــرْ::* رئيسي 👑\n\n";
      }

      if (subbotsEnGrupo.length > 0) {
        for (const bot of subbotsEnGrupo) {
          const digitosVisibles = bot.targetJid.split("@")[0];
          participantsMentions.push(bot.targetJid);
          report += `> *𖠌 ʙᴏᴛ::* @${digitosVisibles}\n`;
          report += "> *⚝ عُــــــــــمَــــــــرْ::* Sub-bot 🌀\n\n";
        }
      } else if (!principalTarget) {
        report += "⚠️ لا يوجد أي بوت من هذا النظام داخل هذه المجموعة.\n\n";
      }

      report += "🪼 _Powered by omvrrr_";

      await sock.sendMessage(
        from,
        { text: report, mentions: participantsMentions.filter(Boolean) },
        { quoted: msg }
      );

      await react("✅");
    } catch (e) {
      console.error(e);
      await react("❌");
      if (reply) await reply({ text: "Failed" });
    }
  },
};