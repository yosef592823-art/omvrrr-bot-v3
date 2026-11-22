function toWhatsAppJid(jid = "") {
  const clean = String(jid || "").trim();
  if (!clean) return null;
  if (clean.endsWith("@s.whatsapp.net") || clean.endsWith("@lid")) {
    return clean.replace(/:\d+(?=@)/, "");
  }
  const digits = clean.replace(/[^0-9]/g, "");
  return digits.length >= 7 ? `${digits}@s.whatsapp.net` : null;
}

function resolveTargetJid(from, msg, sender, args = []) {
  const ctx =
    msg.message?.extendedTextMessage?.contextInfo ||
    msg.message?.imageMessage?.contextInfo ||
    msg.message?.videoMessage?.contextInfo ||
    msg.message?.audioMessage?.contextInfo ||
    msg.message?.documentMessage?.contextInfo ||
    null;

  const mentioned = ctx?.mentionedJid?.[0];
  if (mentioned) return toWhatsAppJid(mentioned);

  if (ctx?.participant) return toWhatsAppJid(ctx.participant);

  const rawArg = args.join(" ").replace(/[^0-9]/g, "");
  if (rawArg.length >= 7) return `${rawArg}@s.whatsapp.net`;

  if (!from?.endsWith("@g.us")) return toWhatsAppJid(from) || toWhatsAppJid(sender);
  return toWhatsAppJid(msg.key?.participant || sender);
}

export default {
  name: ["بروف", "صورة", "بروفايل"],
  description: "استخراج صورة البروفايل للمستخدم أو المردود عليه أو المذكور",
  category: "عام",
  ownerOnly: false,
  groupOnly: false,

  async run({ sock, from, msg, sender, args, reply, react }) {
    try {
      const targetJid = resolveTargetJid(from, msg, sender, args);
      if (!targetJid) {
        return await reply({ text: "❌ اعمل رد على رسالة، أو منشن عضو، أو اكتب رقم (.بروف @عضو)" });
      }

      await react("🖼️");

      let ppUrl = null;
      const candidates = [targetJid];
      const num = targetJid.split("@")[0].replace(/[^0-9]/g, "");
      if (num.length >= 7 && `${num}@s.whatsapp.net` !== targetJid) {
        candidates.push(`${num}@s.whatsapp.net`);
      }

      for (const jid of candidates) {
        try {
          ppUrl = await sock.profilePictureUrl(jid, "image");
          if (ppUrl) break;
        } catch (_) {}
        try {
          ppUrl = await sock.profilePictureUrl(jid, "preview");
          if (ppUrl) break;
        } catch (_) {}
      }

      if (!ppUrl) {
        await react("❌");
        return await reply({ text: "❌ تعذر جلب صورة البروفايل (قد تكون مخفية بالخصوصية أو غير موجودة)" });
      }

      const res = await fetch(ppUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buffer = Buffer.from(await res.arrayBuffer());

      const number = targetJid.split("@")[0];
      await sock.sendMessage(
        from,
        {
          image: buffer,
          caption: `🖼️ صورة بروفايل @${number}`,
          mentions: [targetJid],
        },
        { quoted: msg }
      );
      await react("✅");
    } catch (err) {
      await react("❌");
      await reply({ text: `❌ فشل استخراج صورة البروفايل: ${err.message}` });
    }
  },
};