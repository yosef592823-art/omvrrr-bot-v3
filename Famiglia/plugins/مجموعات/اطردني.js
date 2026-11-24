function cleanJid(jid = "") {
  if (!jid) return "";
  const atIndex = jid.lastIndexOf("@");
  if (atIndex === -1) return jid.split(":")[0];
  const userPart = jid.slice(0, atIndex).split(":")[0];
  const domainPart = jid.slice(atIndex + 1);
  return `${userPart}@${domainPart}`;
}

export default {
  name: ["اطردني", "خرجني", "طلعني"],
  description: 'يطرد العضو الذي أرسل الأمر من المجموعة',
  category: "المجموعات",
  groupOnly: true,
  botAdmin: true,

  async run({ sock, from, msg, sender, groupMeta, clearGroupCache, reply }) {
    const rawSender = sender || msg.key?.participantAlt || msg.key?.participant || "";
    const cleanSender = cleanJid(rawSender);
    if (!cleanSender) {
      return await reply({ text: "❌ تعذّر تحديد حسابك." });
    }

    const participants = groupMeta?.participants || [];
    const match = participants.find((p) => cleanJid(p.id || "") === cleanSender || cleanJid(p.lid || "") === cleanSender);
    const targetJid = match?.id ? cleanJid(match.id) : cleanSender;

    const botJid = cleanJid(sock.user?.id || "");
    const botLid = cleanJid(sock.user?.lid || "");
    if (targetJid === botJid || (botLid && targetJid === botLid)) {
      return await reply({ text: "❌ لا يمكنني طرد نفسي بهذا الأمر." });
    }

    const kickTarget = match?.id || targetJid;

    try {
      await sock.groupParticipantsUpdate(from, [kickTarget], "remove");
      if (typeof clearGroupCache === "function") clearGroupCache();
    } catch {
      await reply({ text: "❌ تعذّر طردك (قد تكون منشئ المجموعة أو مشرفاً يرفض واتساب إزالته)." });
    }
  },
};
