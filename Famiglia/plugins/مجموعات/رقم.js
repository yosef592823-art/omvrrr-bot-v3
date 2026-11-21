function resolveTarget(from, msg, args = []) {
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

async function extractPhoneNumber(sock, from, jid) {
  if (!jid) return null;
  let candidate = jid;

  if (candidate.endsWith("@lid") && from?.endsWith("@g.us")) {
    try {
      const meta = await sock.groupMetadata(from);
      const found = meta?.participants?.find(
        (p) => p?.id === candidate || p?.lid === candidate || p?.jid === candidate
      );
      if (found?.phoneNumber) candidate = found.phoneNumber;
      else if (found?.jid?.endsWith("@s.whatsapp.net")) candidate = found.jid;
    } catch (_) {}
  }

  if (candidate.endsWith("@lid") && typeof sock.signalRepository?.lidMapping?.getPNForLID === "function") {
    try {
      const pn = await sock.signalRepository.lidMapping.getPNForLID(candidate);
      if (pn) candidate = String(pn);
    } catch (_) {}
  }

  const digits = String(candidate).split("@")[0].replace(/[^0-9]/g, "");
  return digits.length >= 7 ? digits : null;
}

export default {
  name: ["رقم", "رقمه", "الرقم"],
  description: "استخراج رقم العضو المردود عليه أو المذكور",
  category: "المجموعات",
  ownerOnly: false,

  async run({ sock, from, msg, args, reply, react }) {
    try {
      const jid = resolveTarget(from, msg, args);
      if (!jid) {
        return await reply({ text: "❌ اعمل رد على رسالة، أو منشن عضو، أو اكتب رقم (.رقم @عضو)" });
      }

      await react("📞");

      const num = await extractPhoneNumber(sock, from, jid);
      if (!num) {
        await react("❌");
        return await reply({ text: "❌ تعذر استخراج الرقم" });
      }

      await sock.sendMessage(
        from,
        {
          text: `📞 الرقم: +${num}`,
        },
        { quoted: msg }
      );
      await react("✅");
    } catch (err) {
      await react("❌");
      await reply({ text: `❌ فشل استخراج الرقم: ${err.message}` });
    }
  },
};
