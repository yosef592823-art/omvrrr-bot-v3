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
  description: "منشن لكل أعضاء المجموعة بترتيب عشوائي",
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
      const jidSet = new Set();

      for (const p of participants) {
        const rawId = p?.id || p?.jid;
        if (typeof rawId === "string" && (rawId.endsWith("@s.whatsapp.net") || rawId.endsWith("@lid"))) {
          jidSet.add(rawId);
        }
        if (typeof p?.jid === "string" && p.jid.endsWith("@s.whatsapp.net")) {
          jidSet.add(p.jid);
        }
        if (typeof p?.phoneNumber === "string" && p.phoneNumber.trim()) {
          const digits = p.phoneNumber.replace(/[^0-9]/g, "");
          if (digits.length >= 7) jidSet.add(`${digits}@s.whatsapp.net`);
        }
        if (
          typeof rawId === "string" &&
          rawId.endsWith("@lid") &&
          typeof sock.signalRepository?.lidMapping?.getPNForLID === "function"
        ) {
          try {
            const pn = await sock.signalRepository.lidMapping.getPNForLID(rawId);
            if (pn) {
              const digits = String(pn).split("@")[0].replace(/[^0-9]/g, "");
              if (digits.length >= 7) jidSet.add(`${digits}@s.whatsapp.net`);
            }
          } catch (_) {}
        }
      }

      const uniqueJids = shuffleArray([...jidSet]);
      if (!uniqueJids.length) {
        await react("❌");
        return await reply({ text: "❌ لا يوجد أعضاء للمنشن" });
      }

      const quotedText =
        msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.conversation ||
        msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.extendedTextMessage?.text ||
        "";

      const effectiveArgs = normalized.startsWith("ساكتين ليه") ? args.slice(1) : args;
      const customNote = effectiveArgs.join(" ").trim() || quotedText.trim();

      const hearts = ["❤️", "🤍", "🩷", "🩵", "💜", "✨"];
      const listLines = uniqueJids.map((jid, idx) => {
        const tag = toMentionTag(jid);
        const heart = hearts[idx % hearts.length];
        return `${idx + 1} • @${tag} ${heart}`;
      });

      const header = customNote
        ? `📢 *منشن المجموعة* 💖\n💌 *الرسالة:* ${customNote}\n\n`
        : `📢 *منشن المجموعة* 💖\n\n`;

      const finalText = `${header}${listLines.join("\n")}\n\n🤍 *عدد الأعضاء:* ${uniqueJids.length}`;

      await sock.sendMessage(from, {
        text: finalText,
        mentions: uniqueJids,
        contextInfo: { mentionedJid: uniqueJids },
      });

      await react("✅");
    } catch (err) {
      await react("❌");
      await reply({ text: `❌ فشل تنفيذ المنشن: ${err.message}` });
    }
  },
};