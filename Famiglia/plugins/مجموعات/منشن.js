function shuffleArray(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function toMentionTag(jid = "") {
  return String(jid).split("@")[0].split(":")[0];
}

export default {
  name: ["ساكتين ليه", "ساكتين", "منشن"],
  description: "منشن لكل أعضاء المجموعة بترتيب عشوائي بدون تكرار",
  category: "المجموعات",
  ownerOnly: false,

  async run({ sock, from, msg, args, body = "", reply, react }) {
    const rawText = (body || msg.message?.conversation || msg.message?.extendedTextMessage?.text || "").trim();
    const normalized = rawText.replace(/^[.!/#]+/, "").trim();
    if (normalized.startsWith("ساكتين") && !normalized.startsWith("ساكتين ليه")) {
      return;
    }

    if (!from?.endsWith("@g.us")) {
      return await reply({ text: "❌ هذا الأمر مخصص للمجموعات فقط" });
    }

    try {
      await react("📢");

      const meta = await sock.groupMetadata(from);
      const participants = meta?.participants || [];
      const seenKeys = new Set();
      const uniqueJids = [];

      for (const p of participants) {
        let chosenJid = null;
        let dedupKey = null;

        if (typeof p?.phoneNumber === "string" && p.phoneNumber.trim()) {
          const digits = p.phoneNumber.replace(/[^0-9]/g, "");
          if (digits.length >= 7) {
            chosenJid = `${digits}@s.whatsapp.net`;
            dedupKey = digits;
          }
        }

        if (!chosenJid && typeof p?.jid === "string" && p.jid.endsWith("@s.whatsapp.net")) {
          const digits = toMentionTag(p.jid).replace(/[^0-9]/g, "");
          chosenJid = p.jid;
          dedupKey = digits || p.jid;
        }

        const rawId = p?.id || p?.jid;
        if (!chosenJid && typeof rawId === "string" && rawId.endsWith("@s.whatsapp.net")) {
          const digits = toMentionTag(rawId).replace(/[^0-9]/g, "");
          chosenJid = rawId;
          dedupKey = digits || rawId;
        }

        if (!chosenJid && typeof rawId === "string" && rawId.endsWith("@lid")) {
          if (typeof sock.signalRepository?.lidMapping?.getPNForLID === "function") {
            try {
              const pn = await sock.signalRepository.lidMapping.getPNForLID(rawId);
              if (pn) {
                const digits = String(pn).split("@")[0].replace(/[^0-9]/g, "");
                if (digits.length >= 7) {
                  chosenJid = `${digits}@s.whatsapp.net`;
                  dedupKey = digits;
                }
              }
            } catch (_) {}
          }
          if (!chosenJid) {
            chosenJid = rawId;
            dedupKey = toMentionTag(rawId) || rawId;
          }
        }

        if (chosenJid && dedupKey && !seenKeys.has(dedupKey)) {
          seenKeys.add(dedupKey);
          uniqueJids.push(chosenJid);
        }
      }

      const shuffledJids = shuffleArray(uniqueJids);
      if (!shuffledJids.length) {
        await react("❌");
        return await reply({ text: "❌ لا يوجد أعضاء للمنشن" });
      }

      const quotedText =
        msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.conversation ||
        msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.extendedTextMessage?.text ||
        "";

      const effectiveArgs = normalized.startsWith("ساكتين ليه") ? args.slice(1) : args;
      const customNote = effectiveArgs.join(" ").trim() || quotedText.trim();

      const listLines = shuffledJids.map((jid, idx) => {
        const tag = toMentionTag(jid);
        return `${idx + 1} • @${tag}`;
      });

      const header = customNote
        ? `📢 *منشن المجموعة*\n💌 *الرسالة:* ${customNote}\n\n`
        : `📢 *منشن المجموعة*\n\n`;

      const finalText = `${header}${listLines.join("\n")}\n\nعدد الأعضاء: ${shuffledJids.length}`;

      await sock.sendMessage(from, {
        text: finalText,
        mentions: shuffledJids,
        contextInfo: { mentionedJid: shuffledJids },
      });

      await react("✅");
    } catch (err) {
      await react("❌");
      await reply({ text: `❌ فشل تنفيذ المنشن: ${err.message}` });
    }
  },
};