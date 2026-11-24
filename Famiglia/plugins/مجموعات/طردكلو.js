import config from '../../Corleone/settings.js'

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
  description: 'يطرد جميع أعضاء المجموعة غير المشرفين والمالكين دفعة واحدة',
  category: "المجموعات",
  groupOnly: true,
  botAdmin: true,
  adminOnly: true,

  async run({ sock, from, groupMeta, clearGroupCache, reply }) {
    const participants = groupMeta?.participants || [];
    const botJid = cleanJid(sock.user?.id || "");
    const botLid = cleanJid(sock.user?.lid || "");
    const owners = new Set([...(config.ownerNumber || []), ...(config.coOwners || [])].map((n) => String(n).replace(/\D/g, "")));

    const targets = [];
    const seen = new Set();

    for (const p of participants) {
      if (!p) continue;
      if (p.admin === "admin" || p.admin === "superadmin") continue;

      const rawId = cleanJid(p.id || p.jid || "");
      const rawLid = cleanJid(p.lid || "");
      if (!rawId || seen.has(rawId)) continue;
      if (rawId === botJid || (botLid && rawLid === botLid)) continue;

      const num = rawId.split("@")[0].replace(/\D/g, "");
      const lidNum = rawLid.split("@")[0].replace(/\D/g, "");
      if (owners.has(num) || (lidNum && owners.has(lidNum))) continue;

      seen.add(rawId);
      targets.push(p.id || rawId);
    }

    if (!targets.length) {
      return await reply({ text: "⚠️ لا يوجد أعضاء مؤهلون للطرد في المجموعة." });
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
