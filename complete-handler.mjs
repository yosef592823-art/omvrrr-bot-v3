import fs from 'fs';
const p='Famiglia/Corleone/messageHandler.js';
let c=fs.readFileSync(p,'utf8');
c=c.replace(/const rawCmdName = isCmd \? afterPrefix\.split\([^)]+\)\[0\]\.toLowerCase\(\) : "";/, 'const rawCmdName = isCmd ? afterPrefix.split(/[ \t]+/)[0].toLowerCase() : "";\n    if (isCmd && !rawCmdName) return;');
const idx=c.indexOf('    if (!isCmd) {');
if(idx!==-1) c=c.slice(0,idx);
const tail=`    if (!isCmd) {
      log.message(boxInfo);
      return;
    }

    if (!plugin) {
      log.message({ ...boxInfo, isCmd: true });
      return;
    }

    const ctx = {
      sock, msg, from, sender, senderNum, botJid, botLabel, mainBotNum, activeBotsLive,
      isGroup, groupName, groupMeta, body, isCmd, cmdName, args, text, usedPrefix,
      isOwner, isCoOwner, isMod, isPremium, isAdmin, isBotAdmin, fromMe, botMentioned,
      resolveLid: (lidJid) => resolveLid(lidJid, groupMeta, sock),
      clearGroupCache: () => groupCache.delete(from),
      reply: async (content) => {
        if (typeof content === "string") content = { text: content };
        if (content.text !== undefined) {
          const extra = content.mentions || [];
          content.mentions = [...new Set([sender, ...extra])];
        }
        try {
          return await sock.sendMessage(from, content, { quoted: msg });
        } catch (e1) {
          log.warn(\`[${botLabel}] فشل الرد مع الاقتباس (${e1.message})، إعادة بدون اقتباس...\`);
          try {
            return await sock.sendMessage(from, content);
          } catch (e2) {
            log.error(\`[${botLabel}] فشل الرد بدون اقتباس: ${e2.message} | from: ${from}\`);
          }
        }
      },
      react: async (emoji) => {
        try {
          return await sock.sendMessage(from, { react: { text: emoji, key: msg.key } });
        } catch (e) {
          log.warn(\`[${botLabel}] فشل التفاعل: ${e.message} | from: ${from}\`);
        }
      },
    };

    const denyOnce = (text) => {
      if (!claimOnce(\`deny:${msg.key.id}\`)) return;
      log.message({ ...boxInfo, isCmd: true });
      return ctx.reply({ text });
    };

    if (plugin.ownerOnly && !isOwner) return denyOnce("❌ هذا العمل للدون وحده.");
    if (plugin.modOnly && !isMod) return denyOnce("❌ هذا العمل لعائلة الإشراف فقط.");
    if (plugin.botAdmin && isGroup && !isBotAdmin) return denyOnce("❌ لا أستطيع؛ يجب أن أكون مشرفاً هنا أولاً.");
    if (plugin.adminOnly && isGroup && !isAdmin && !isMod) return denyOnce("❌ هذا العمل لمشرفي المجموعة فقط.");
    if (plugin.premiumOnly && !isPremium) return denyOnce("⭐ هذا العمل لأصحابنا المميزين فقط.");
    if (plugin.groupOnly && !isGroup) return denyOnce("👥 هذا العمل داخل المجموعات فقط.");
    if (plugin.privateOnly && isGroup) return denyOnce("📩 هذا العمل في الخاص فقط.");

    try {
      await plugin.run(ctx);
      log.message({ ...boxInfo, isCmd: true });
      if (isGroup && db.getGroup(from)?.levelup !== false) {
        const level = handleCommandXp(sender);
        if (level) await announceLevelUp({ sock, from, jid: sender, level });
      }
    } catch (e) {
      log.error(\`الأمر ${cmdName}: ${e.message}\`);
      log.message({ ...boxInfo, isCmd: true });
      await ctx.react("❌");

      if (e.message?.toLowerCase().includes("forbidden")) {
        await ctx.reply({ text: "❌ تعذّر تنفيذ العملية؛ يجب أن أكون مشرفاً في المجموعة." });
      } else {
        await ctx.reply({ text: \`❌ تعثّر تنفيذ \`${cmdName}\`:\\n${e.message}\` });
      }
    }
  } catch (e) {
    log.error(\`handleMessage: ${e.message}\`);
  }
}
`;
fs.writeFileSync(p, c + tail, 'utf8');
