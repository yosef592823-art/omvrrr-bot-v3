export default {
  name: ["ساكتين ليه", "ساكتين", "منشن"],
  description: "منشن لكل أعضاء المجموعة",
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
        if (typeof rawId === "string" && rawId.endsWith("@lid") && typeof sock.signalRepository?.lidMapping?.getPNForLID === "function") {
          try {
            const pn = await sock.signalRepository.lidMapping.getPNForLID(rawId);
            if (pn) {
              const digits = String(pn).split("@")[0].replace(/[^0-9]/g, "");
              if (digits.length >= 7) jidSet.add(`${digits}@s.whatsapp.net`);
            }
          } catch (_) {}
        }
      }

      const uniqueJids = [...jidSet];
      if (!uniqueJids.length) {
        await react("❌");
        return await reply({ text: "❌ لا يوجد أعضاء للمنشن" });
      }

      const quotedText =
        msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.conversation ||
        msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.extendedTextMessage?.text ||
        "";

      const effectiveArgs = normalized.startsWith("ساكتين ليه") ? args.slice(1) : args;
      const textToSend = effectiveArgs.join(" ").trim() || quotedText.trim() || "\u2800";

      await sock.sendMessage(from, {
        text: textToSend,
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
