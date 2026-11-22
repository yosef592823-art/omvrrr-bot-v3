function cleanJid(jid = "") {
  if (!jid) return "";
  const atIndex = jid.lastIndexOf("@");
  if (atIndex === -1) return jid.split(":")[0];
  const userPart = jid.slice(0, atIndex).split(":")[0];
  const domainPart = jid.slice(atIndex + 1);
  return `${userPart}@${domainPart}`;
}

export default {
  name: ["رول", "ترقية", "ادمن"],
  description: "يمنح الإشراف (أدمن) لعضو في المجموعة",
  category: "المجموعات",
  groupOnly: true,
  botAdmin: true,
  adminOnly: true,

  async run({ sock, from, msg, args, groupMeta, clearGroupCache, reply, senderNum, sender }) {
    const participants = groupMeta?.participants || [];

    const contextInfo =
      msg.message?.extendedTextMessage?.contextInfo ||
      msg.message?.imageMessage?.contextInfo ||
      msg.message?.videoMessage?.contextInfo ||
      msg.message?.documentMessage?.contextInfo ||
      msg.message?.audioMessage?.contextInfo ||
      null;

    const mentioned = contextInfo?.mentionedJid || [];
    const argNum = args?.[0] ? String(args[0]).replace(/\D/g, "") : "";

    let targetRaw =
      contextInfo?.participantAlt ||
      contextInfo?.participant ||
      mentioned[0] ||
      (argNum ? `${argNum}@s.whatsapp.net` : "");

    if (!targetRaw) {
      return await reply({ text: "❌ اذكر المستخدم لمنحه رول الأدمن أو ردّ عليه." });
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
    if (targetParticipant.admin === "admin" || targetParticipant.admin === "superadmin") {
      return await reply({ text: "ℹ️ هذا المستخدم مشرف بالفعل." });
    }

    await sock.groupParticipantsUpdate(from, [targetJid], "promote");
    clearGroupCache?.();

    const targetNum = targetJid.split("@")[0];
    let textoPromote = `│✐꒷★ @${targetNum} تمّ منحه رول الإشراف (أدمن).\n`;
    textoPromote += `> نُفّذ بواسطة @${senderNum}`;

    await sock.sendMessage(
      from,
      {
        text: textoPromote,
        contextInfo: { mentionedJid: [targetJid, sender].filter(Boolean) },
      },
      { quoted: msg }
    );
  },
};