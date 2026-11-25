function cleanJid(jid = "") {
  if (!jid) return "";
  const atIndex = jid.lastIndexOf("@");
  if (atIndex === -1) return jid.split(":")[0];
  const userPart = jid.slice(0, atIndex).split(":")[0];
  const domainPart = jid.slice(atIndex + 1);
  return `${userPart}@${domainPart}`;
}

async function getSessionOwnerJid(sock) {
  const rawId = String(sock?.user?.id || "").trim();
  if (!rawId) return "";

  const cleaned = cleanJid(rawId);
  const [userPart, domainPart] = cleaned.split("@");
  const digits = String(userPart || "").replace(/\D/g, "");

  if (domainPart === "lid") {
    if (typeof sock?.signalRepository?.lidMapping?.getPNForLID === "function") {
      try {
        const pn = await sock.signalRepository.lidMapping.getPNForLID(`${userPart}@lid`);
        const pnDigits = String(pn || "").split("@")[0].split(":")[0].replace(/\D/g, "");
        if (pnDigits.length >= 7) return `${pnDigits}@s.whatsapp.net`;
      } catch {}
    }
    return userPart ? `${userPart}@lid` : "";
  }

  if (digits.length >= 7) {
    return `${digits}@s.whatsapp.net`;
  }

  return cleaned;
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
  name: ["رول", "ترقية", "ادمن"],
  description: "يمنح الإشراف (أدمن) لعضو في المجموعة ويرسل إشعاراً في الخاص",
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

    const targetRaw =
      mentioned[0] ||
      contextInfo?.participantAlt ||
      contextInfo?.participant ||
      (argNum ? `${argNum}@s.whatsapp.net` : "");

    if (!targetRaw) {
      return await reply({ text: "❌ اذكر المستخدم لمنحه رول الأدمن أو ردّ عليه." });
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

    if (targetParticipant?.admin === "admin" || targetParticipant?.admin === "superadmin") {
      return await reply({ text: "ℹ️ هذا المستخدم مشرف بالفعل." });
    }

    await sock.groupParticipantsUpdate(from, [targetJid], "promote");
    clearGroupCache?.();

    const displayNum = targetDigits || targetJid.split("@")[0];
    const execNum = senderNum || cleanJid(sender || "").split("@")[0] || "";
    const groupTitle = groupMeta?.subject || from;

    const dmText =
      `🛡️ *ترقية إشراف (رول)*\n` +
      `👤 *العضو:* @${displayNum}\n` +
      `📌 *المجموعة:* ${groupTitle} (${from})\n` +
      (execNum ? `⚡ *بواسطة:* @${execNum}` : "");

    const mentions = [
      targetDigits ? `${targetDigits}@s.whatsapp.net` : null,
      execNum ? `${execNum}@s.whatsapp.net` : null,
    ].filter(Boolean);

    const destJid = await getSessionOwnerJid(sock);
    if (destJid) {
      try {
        await sock.sendMessage(destJid, {
          text: dmText,
          mentions,
        });
      } catch (_) {}
    }
  },
};
```[cite: 5]

---

### أوامر الفحص والرفع من الـ CMD:

```cmd
node --check "Famiglia/plugins/مجموعات/رول.js"
git add "Famiglia/plugins/مجموعات/رول.js"
git commit -m "Use dynamic session owner JID in role promotion notification"
git push origin main