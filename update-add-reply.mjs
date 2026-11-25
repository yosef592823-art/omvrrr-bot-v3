import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";

const addFile = path.join("Famiglia", "plugins", "مجموعات", "اضافة.js");

const updatedAddCode = `function cleanJid(jid = "") {
  if (!jid) return "";
  const str = String(jid).trim();
  const atIndex = str.lastIndexOf("@");
  if (atIndex === -1) return str.split(":")[0];
  const userPart = str.slice(0, atIndex).split(":")[0];
  const domainPart = str.slice(atIndex + 1);
  return \`\${userPart}@\${domainPart}\`;
}

function normalizePhoneToJid(rawInput = "", textFallback = "") {
  const combined = [rawInput, textFallback].filter(Boolean).join(" ");
  const quoted = combined.match(/\\+?\\d[\\d\\s().-]{6,20}\\d/);
  let digits = (quoted ? quoted[0] : combined).replace(/\\D/g, "");
  if (!digits) return null;

  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith("01")) {
    digits = "20" + digits.slice(1);
  } else if (digits.length === 10 && digits.startsWith("1")) {
    digits = "20" + digits;
  }

  if (digits.length < 7 || digits.length > 15) return null;
  return \`\${digits}@s.whatsapp.net\`;
}

async function resolveTargetJid({ sock, msg, args, text, groupMeta }) {
  const contextInfo =
    msg?.message?.extendedTextMessage?.contextInfo ||
    msg?.message?.imageMessage?.contextInfo ||
    msg?.message?.videoMessage?.contextInfo ||
    msg?.message?.audioMessage?.contextInfo ||
    msg?.message?.documentMessage?.contextInfo ||
    msg?.message?.stickerMessage?.contextInfo ||
    msg?.message?.buttonsResponseMessage?.contextInfo ||
    msg?.message?.listResponseMessage?.contextInfo ||
    {};

  const argString = Array.isArray(args) ? args.join(" ") : String(args || "");
  const phoneFromText = normalizePhoneToJid(argString, text);
  if (phoneFromText) return phoneFromText;

  const mentioned = Array.isArray(contextInfo.mentionedJid) ? contextInfo.mentionedJid : [];
  const rawCandidate =
    contextInfo.participantAlt ||
    contextInfo.participant ||
    mentioned[0] ||
    contextInfo.remoteJid ||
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
          const pnDigits = String(pn).replace(/\\D/g, "");
          if (pnDigits) return \`\${pnDigits}@s.whatsapp.net\`;
        }
      }
    } catch {}

    return cleaned;
  }

  const digits = cleaned.replace(/\\D/g, "");
  if (digits.length >= 7 && digits.length <= 15) {
    return \`\${digits}@s.whatsapp.net\`;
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
    const targetJid = await resolveTargetJid({ sock, msg, args, text, groupMeta });

    if (!targetJid) {
      return await reply({
        text: "❌ اعمل ريبلاي على رسالة الشخص أو اكتب رقمه بعد الأمر، مثال:\\n.اضافة 2010xxxxxxxx أو .اضافة 010xxxxxxxx"
      });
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
          text: \`✅ تمت إضافة @\${num} إلى المجموعة بنجاح.\`,
          mentions: [targetId]
        });
      }

      if (status === "403") {
        return await reply({
          text: \`⚠️ تعذّر إضافة @\${num} مباشرة بسبب إعدادات الخصوصية لديه.\`,
          mentions: [targetId]
        });
      }

      if (status === "409") {
        return await reply({
          text: \`ℹ️ @\${num} موجود بالفعل داخل المجموعة.\`,
          mentions: [targetId]
        });
      }

      return await reply({
        text: \`⚠️ لم تكتمل إضافة @\${num} (الحالة: \${status}).\`,
        mentions: [targetId]
      });
    } catch (err) {
      return await reply({
        text: \`❌ حدث خطأ أثناء محاولة الإضافة: \${err?.message || err}\`
      });
    }
  }
};
`;

fs.writeFileSync(addFile, updatedAddCode, "utf8");
execFileSync(process.execPath, ["--check", addFile], { stdio: "inherit" });
console.log("ADD_REPLY_SUPPORT_READY:", addFile);
`;

fs.writeFileSync(addFile, updatedAddCode, "utf8");