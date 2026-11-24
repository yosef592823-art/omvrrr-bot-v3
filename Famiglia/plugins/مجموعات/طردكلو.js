import config from '../../Corleone/settings.js'

// أضف الأرقام الموثوقة المستثناة من الطرد هنا (بصيغة دولية بدون +)
const TRUSTED_NUMBERS = [
  // "201000000000",
];

function cleanJid(jid = "") {
  if (!jid) return "";
  const atIndex = jid.lastIndexOf("@");
  if (atIndex === -1) return jid.split(":")[0];
  const userPart = jid.slice(0, atIndex).split(":")[0];
  const domainPart = jid.slice(atIndex + 1);
  return `${userPart}@${domainPart}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default {
  name: ["طردكلو", "طرد-الكل", "طرد_كلو"],
  description: 'يحاول طرد جميع أعضاء المجموعة بما فيهم المشرفين دفعة واحدة (باستثناء البوت)',
  category: "المجموعات",
  groupOnly: true,
  botAdmin: true,
  adminOnly: true,

  async run({ sock, from, groupMeta, clearGroupCache, reply }) {
    let freshMeta = groupMeta;
    if (typeof sock.groupMetadata === "function") {
      try {
        const latest = await sock.groupMetadata(from);
        if (latest?.participants?.length) freshMeta = latest;
      } catch {}
    }

    const participants = freshMeta?.participants || [];
    const botJid = cleanJid(sock.user?.id || "");
    const botLid = cleanJid(sock.user?.lid || "");
    const protectedNums = new Set([...(config.ownerNumber || []), ...(config.coOwners || []), ...TRUSTED_NUMBERS].map((n) => String(n).replace(/\D/g, "")).filter(Boolean));

    const targets = [];
    const seen = new Set();
    let skippedProtected = 0;

    for (const p of participants) {
      if (!p) continue;

      const rawId = cleanJid(p.id || p.jid || p.lid || "");
      const rawLid = cleanJid(p.lid || "");
      if (!rawId || seen.has(rawId)) continue;
      if (rawId === botJid || (botLid && (rawId === botLid || rawLid === botLid))) {
        skippedProtected += 1;
        continue;
      }

      const num = rawId.split("@")[0].replace(/\D/g, "");
      const lidNum = rawLid.split("@")[0].replace(/\D/g, "");
      if (protectedNums.has(num) || (lidNum && protectedNums.has(lidNum))) {
        skippedProtected += 1;
        continue;
      }

      seen.add(rawId);
      targets.push(p.id || p.jid || rawId);
    }

    if (!targets.length) {
      return await reply({
        text: `⚠️ لا يوجد أعضاء مؤهلون للطرد في المجموعة.\n• الإجمالي: ${participants.length}\n• مستثنون (بوت/مالك/موثوق): ${skippedProtected}`,
      });
    }

    await reply({ text: `⚡ جارٍ طرد ${targets.length} عضو دفعة واحدة...` });

    let kicked = 0;
    try {
      await sock.groupParticipantsUpdate(from, targets, "remove");
      kicked = targets.length;
    } catch {
      for (const jid of targets) {
        try {
          await sock.groupParticipantsUpdate(from, [jid], "remove");
          kicked += 1;
        } catch {}
        await sleep(250);
      }
    }

    if (typeof clearGroupCache === "function") clearGroupCache();
    await reply({ text: `✅ تم تنفيذ الطرد (${kicked}/${targets.length}).` });
  },
};
