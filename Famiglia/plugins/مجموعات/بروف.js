function resolveTargetJid(from, msg, args = []) {
  const ctx =
    msg.message?.extendedTextMessage?.contextInfo ||
    msg.message?.imageMessage?.contextInfo ||
    msg.message?.videoMessage?.contextInfo ||
    null;

  const mentioned = ctx?.mentionedJid?.[0];
  if (mentioned) return mentioned;

  if (ctx?.participant) return ctx.participant;

  const rawArg = args.join(" ").replace(/[^0-9]/g, "");
  if (rawArg.length >= 7) return `${rawArg}@s.whatsapp.net`;

  if (!from?.endsWith("@g.us")) return from;
  return msg.key?.participant || null;
}

export default {
  name: ["بروف", "صورة", "بروفايل"],
  description: "استخراج صورة البروفايل للمستخدم أو المردود عليه أو المذكور",
  category: "المجموعات",
  ownerOnly: false,

  async run({ sock, from, msg, args, reply, react }) {
    try {
      const targetJid = resolveTargetJid(from, msg, args);
      if (!targetJid) {
        return await reply({ text: "❌ اعمل رد على رسالة، أو منشن عضو، أو اكتب رقم (.بروف @عضو)" });
      }

      await react("🖼️");

      let ppUrl = null;
      try {
        ppUrl = await sock.profilePictureUrl(targetJid, "image");
      } catch (_) {
        try {
          ppUrl = await sock.profilePictureUrl(targetJid, "preview");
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
