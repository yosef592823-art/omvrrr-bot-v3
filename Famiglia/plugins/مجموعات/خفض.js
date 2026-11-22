import config from "../Famiglia/Corleone/settings.js";

function cleanJid(jid = "") {
  if (!jid) return "";
  const atIndex = jid.lastIndexOf("@");
  if (atIndex === -1) return jid.split(":")[0];
  const userPart = jid.slice(0, atIndex).split(":")[0];
  const domainPart = jid.slice(atIndex + 1);
  return `${userPart}@${domainPart}`;
}

export default {
  name: ["خفض", "نزل"],
  description: "ينزع الإشراف عن عضو في المجموعة مع زر خد رول لرفعه",
  category: "المجموعات",
  groupOnly: true,
  botAdmin: true,
  adminOnly: true,

  async run({ sock, from, msg, groupMeta, clearGroupCache, reply, senderNum, sender }) {
    const prefix = config.prefix || ".";
    const participants = groupMeta?.participants || [];

    const contextInfo =
      msg.message?.extendedTextMessage?.contextInfo ||
      msg.message?.imageMessage?.contextInfo ||
      msg.message?.videoMessage?.contextInfo ||
      msg.message?.documentMessage?.contextInfo ||
      msg.message?.audioMessage?.contextInfo ||
      null;

    const mentioned = contextInfo?.mentionedJid || [];

    let targetRaw = contextInfo?.participantAlt || contextInfo?.participant || mentioned[0];
    if (!targetRaw) {
      return await reply({ text: "❌ اذكر المستخدم لإزالة إشرافه أو ردّ عليه." });
    }

    const cleanTarget = targetRaw.split(":")[0];
    let targetJid = cleanJid(cleanTarget);
    if (cleanTarget.endsWith("@lid")) {
      const match = participants.find((p) => p.lid === cleanTarget || cleanJid(p.lid) === cleanTarget);
      if (match) targetJid = cleanJid(match.id);
    }

    const targetParticipant = participants.find((p) => cleanJid(p.id) === targetJid);

    if (!targetParticipant) {
      return await reply({ text: "❌ لم يتم العثور على هذا العضو في المجموعة." });
    }
    if (targetParticipant.admin === "superadmin") {
      return await reply({ text: "❌ لا يمكنك إزالة إشراف منشئ المجموعة." });
    }
    if (targetParticipant.admin !== "admin") {
      return await reply({ text: "❌ هذا المستخدم ليس مشرفاً." });
    }

    await sock.groupParticipantsUpdate(from, [targetJid], "demote");
    clearGroupCache?.();

    const targetNum = targetJid.split("@")[0];
    let textoDemote = `│✐꒷★ @${targetNum} تمّت إزالة إشرافه.\n`;
    textoDemote += `> نُفّذ بواسطة @${senderNum}`;

    if (typeof sock.sendButtonMessage === "function") {
      await sock.sendButtonMessage(
        from,
        textoDemote,
        [
          {
            text: "خد رول",
            id: `${prefix}رول ${targetNum}`,
          },
        ],
        {
          footer: config.wm || "omvrrr",
          mentions: [targetJid, sender].filter(Boolean),
          quoted: msg,
        }
      );
    } else {
      await sock.sendMessage(
        from,
        {
          text: `${textoDemote}\n> لرفعه أدمن: *${prefix}رول ${targetNum}*`,
          contextInfo: { mentionedJid: [targetJid, sender].filter(Boolean) },
        },
        { quoted: msg }
      );
    }
  },
};