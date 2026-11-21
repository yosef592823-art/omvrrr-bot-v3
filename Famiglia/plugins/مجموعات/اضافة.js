function cleanJid(jid = "") {
  if (!jid) return "";
  const str = String(jid).trim();
  const atIndex = str.lastIndexOf("@");
  if (atIndex === -1) return str.split(":")[0];
  const userPart = str.slice(0, atIndex).split(":")[0];
  const domainPart = str.slice(atIndex + 1);
  return `${userPart}@${domainPart}`;
}

function getContextInfo(msg = {}) {
  return (
    msg?.message?.extendedTextMessage?.contextInfo ||
    msg?.message?.imageMessage?.contextInfo ||
    msg?.message?.videoMessage?.contextInfo ||
    msg?.message?.audioMessage?.contextInfo ||
    msg?.message?.documentMessage?.contextInfo ||
    msg?.message?.stickerMessage?.contextInfo ||
    msg?.message?.buttonsResponseMessage?.contextInfo ||
    msg?.message?.listResponseMessage?.contextInfo ||
    {}
  );
}

function extractPhoneDigits(input = "") {
  const cleaned = String(input || "")
    .replace(/@[\w.-]+/g, " ")
    .replace(/^[.!/#]?(?:اضافة|إضافة|add)\b/i, " ")
    .replace(/\D/g, "");

  if (!cleaned) return null;

  if (cleaned.startsWith("00")) {
    return cleaned.slice(2);
  }
  if (cleaned.startsWith("01") && (cleaned.length === 11 || cleaned.length === 10)) {
    return "20" + cleaned.slice(1);
  }
  if (cleaned.startsWith("1") && cleaned.length === 10) {
    return "20" + cleaned;
  }
  return cleaned;
}

async function resolveTargetJid({ sock, args, text, groupMeta, contextInfo }) {
  const fromArgs = extractPhoneDigits(Array.isArray(args) ? args.join(" ") : args);
  if (fromArgs && fromArgs.length >= 7 && fromArgs.length <= 15) {
    return `${fromArgs}@s.whatsapp.net`;
  }

  const fromText = extractPhoneDigits(text);
  if (fromText && fromText.length >= 7 && fromText.length <= 15) {
    return `${fromText}@s.whatsapp.net`;
  }

  const mentioned = Array.isArray(contextInfo.mentionedJid) ? contextInfo.mentionedJid : [];
  const rawCandidate =
    contextInfo.participantAlt ||
    contextInfo.participant ||
    mentioned[0] ||
    "";

  const cleaned = cleanJid(rawCandidate);
  if (!cleaned) return null;

  if (cleaned.endsWith("@s.whatsapp.net")) {
    return cleaned;
  }

  if (cleaned.endsWith("@lid")) {
    const participants = Array.isArray(groupMeta?.participants) ? groupMeta.participants : [];
    const found = participants.find(
      (p) => cleanJid(p?.lid) === cleaned || cleanJid(p?.id) === cleaned
    );
    if (found?.id && cleanJid(found.id).endsWith("@s.whatsapp.net")) {
      return cleanJid(found.id);
    }

    try {
      if (sock?.signalRepository?.lidMapping?.getPNForLID) {
        const pn = await sock.signalRepository.lidMapping.getPNForLID(cleaned);
        if (pn) {
          const pnDigits = String(pn).replace(/\D/g, "");
          if (pnDigits) return `${pnDigits}@s.whatsapp.net`;
        }
      }
    } catch {}

    return cleaned;
  }

  const digits = cleaned.replace(/\D/g, "");
  if (digits.length >= 7 && digits.length <= 15) {
    return `${digits}@s.whatsapp.net`;
  }

  return null;
}

export default {
  name: ["اضافة", "إضافة", "add"],
  description: "يضيف عضواً إلى المجموعة بالرد على رسالته أو بالمنشن أو بالرقم",
  category: "المجموعات",
  groupOnly: true,
  botAdmin: true,
  adminOnly: true,

  async run({ sock, from, msg, args, text, groupMeta, clearGroupCache, reply }) {
    const contextInfo = getContextInfo(msg);
    let targetJid = await resolveTargetJid({ sock, args, text, groupMeta, contextInfo });

    console.log("[ADD_TARGET]", {
      args,
      text,
      participant: contextInfo?.participant,
      participantAlt: contextInfo?.participantAlt,
      targetJid
    });

    if (!targetJid) {
      return await reply({
        text: "❌ اعمل ريبلاي على رسالة الشخص أو اكتب رقمه بعد الأمر، مثال:\n.اضافة 010xxxxxxxx أو .اضافة 2010xxxxxxxx"
      });
    }

    const botJid = cleanJid(sock?.user?.id || "");
    const botLid = cleanJid(sock?.user?.lid || "");
    if (targetJid === botJid || (botLid && targetJid === botLid)) {
      return await reply({
        text: "❌ لا يمكن إضافة حساب البوت نفسه."
      });
    }

    if (targetJid.endsWith("@s.whatsapp.net") && typeof sock?.onWhatsApp === "function") {
      try {
        const phoneOnly = targetJid.split("@")[0];
        const check = await sock.onWhatsApp(phoneOnly);
        const entry = Array.isArray(check) ? check[0] : null;
        if (entry && entry.exists === false) {
          return await reply({
            text: `❌ الرقم ${phoneOnly} غير مسجل على واتساب أو لا يقبل الإضافة المباشرة.`
          });
        }
        if (entry?.jid) {
          targetJid = cleanJid(entry.jid);
        }
      } catch {}
    }

    try {
      const res = await sock.groupParticipantsUpdate(from, [targetJid], "add");
      if (typeof clearGroupCache === "function") {
        await clearGroupCache(from);
      }

      const item = Array.isArray(res) ? res[0] : res;
      const status = String(item?.status || item?.attrs?.error || "");
      const targetId = cleanJid(item?.jid || targetJid);
      const num = targetId.split("@")[0];

      if (!status || status === "200") {
        return await reply({
          text: `✅ تمت إضافة @${num} إلى المجموعة بنجاح.`,
          mentions: [targetId]
        });
      }

      if (status === "403") {
        return await reply({
          text: `⚠️ تعذّر إضافة @${num} مباشرة بسبب إعدادات الخصوصية لديه.`,
          mentions: [targetId]
        });
      }

      if (status === "404") {
        return await reply({
          text: `⚠️ لم يقبل واتساب الإضافة لـ @${num} (الحالة: 404). تأكد من صحة الرقم أو جرّب إضافته بصيغة 010xxxxxxxx أو 2010xxxxxxxx.`,
          mentions: [targetId]
        });
      }

      if (status === "409") {
        return await reply({
          text: `ℹ️ @${num} موجود بالفعل داخل المجموعة.`,
          mentions: [targetId]
        });
      }

      return await reply({
        text: `⚠️ لم تكتمل إضافة @${num} (الحالة: ${status}).`,
        mentions: [targetId]
      });
    } catch (err) {
      return await reply({
        text: `❌ حدث خطأ أثناء محاولة الإضافة: ${err?.message || err}`
      });
    }
  }
};