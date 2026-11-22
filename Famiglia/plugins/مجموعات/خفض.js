function cleanJid(jid = "") {
  if (!jid) return "";
  const atIndex = jid.lastIndexOf("@");
  if (atIndex === -1) return jid.split(":")[0];
  const userPart = jid.slice(0, atIndex).split(":")[0];
  const domainPart = jid.slice(atIndex + 1);
  return `${userPart}@${domainPart}`;
}

function resolveParticipantJid(rawJid, participants = []) {
  if (!rawJid) return "";
  const cleaned = cleanJid(String(rawJid).trim());
  const digits = cleaned.split("@")[0].replace(/\D/g, "");

  if (cleaned.endsWith("@lid")) {
    const match = participants.find(
      (p) =>
        cleanJid(p.lid) === cleaned ||
        cleanJid(p.id) === cleaned ||
        String(p.lid || "").split(":")[0].replace(/\D/g, "") === digits ||
        String(p.id || "").split(":")[0].replace(/\D/g, "") === digits
    );
    if (match?.id && !cleanJid(match.id).endsWith("@lid")) {
      return cleanJid(match.id);
    }
    return cleaned;
  }

  if (digits) {
    const match = participants.find(
      (p) =>
        String(p.id || "").split(":")[0].replace(/\D/g, "") === digits ||
        String(p.lid || "").split(":")[0].replace(/\D/g, "") === digits
    );
    if (match?.id && !cleanJid(match.id).endsWith("@lid")) {
      return cleanJid(match.id);
    }
    return `${digits}@s.whatsapp.net`;
  }

  return cleaned;
}

export default {
  name: ["خفض", "نزل"],
  description: "ينزع الإشراف عن عضو في المجموعة مع زر خد رول لرفعه",
  category: "المجموعات",
  groupOnly: true,
  botAdmin: true,
  adminOnly: true,

  async run({ sock, from, msg, groupMeta, clearGroupCache, reply, senderNum, sender }) {
    try {
      const prefix = global.prefix || ".";
      let participants = groupMeta?.participants || [];

      if (!participants.length && typeof sock.groupMetadata === "function") {
        const meta = await sock.groupMetadata(from);
        participants = meta?.participants || [];
      }

      const contextInfo =
        msg.message?.extendedTextMessage?.contextInfo ||
        msg.message?.imageMessage?.contextInfo ||
        msg.message?.videoMessage?.contextInfo ||
        msg.message?.documentMessage?.contextInfo ||
        msg.message?.audioMessage?.contextInfo ||
        null;

      const mentioned = contextInfo?.mentionedJid || [];
      const targetRaw = mentioned[0] || contextInfo?.participantAlt || contextInfo?.participant;

      if (!targetRaw) {
        return await reply({ text: "❌ اذكر المستخدم لإزالة إشرافه أو ردّ عليه." });
      }

      const targetJid = resolveParticipantJid(targetRaw, participants);
      if (!targetJid) {
        return await reply({ text: "❌ تعذّر تحديد هوية المستخدم." });
      }

      const targetDigits = targetJid.split("@")[0].replace(/\D/g, "");
      const targetParticipant = participants.find((p) => {
        const pId = cleanJid(p.id);
        const pLid = cleanJid(p.lid);
        return (
          pId === targetJid ||
          pLid === targetJid ||
          (targetDigits &&
            (pId.split("@")[0].replace(/\D/g, "") === targetDigits ||
              pLid.split("@")[0].replace(/\D/g, "") === targetDigits))
        );
      });

      if (targetParticipant?.admin === "superadmin") {
        return await reply({ text: "❌ لا يمكنك إزالة إشراف منشئ المجموعة." });
      }

      if (targetParticipant && targetParticipant.admin !== "admin") {
        return await reply({ text: "❌ هذا المستخدم ليس مشرفاً." });
      }

      await sock.groupParticipantsUpdate(from, [targetJid], "demote");
      clearGroupCache?.();

      const displayNum = targetDigits || targetJid.split("@")[0];
      let textoDemote = `│✐꒷★ @${displayNum} تمّت إزالة إشرافه.\n`;
      textoDemote += `> نُفّذ بواسطة @${senderNum || ""}`;

      if (typeof sock.sendButtonMessage === "function") {
        await sock.sendButtonMessage(
          from,
          textoDemote,
          [
            {
              text: "خد رول",
              id: `${prefix}رول ${displayNum}`,
            },
          ],
          {
            footer: global.wm || "omvrrr",
            mentions: [targetJid, sender].filter(Boolean),
            quoted: msg,
          }
        );
      } else {
        await sock.sendMessage(
          from,
          {
            text: `${textoDemote}\n> لرفعه أدمن: *${prefix}رول ${displayNum}*`,
            contextInfo: { mentionedJid: [targetJid, sender].filter(Boolean) },
          },
          { quoted: msg }
        );
      }
    } catch (err) {
      await reply({ text: `❌ خطأ أثناء التنفيذ: ${err?.message || err}` });
    }
  },
};