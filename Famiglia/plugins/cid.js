export default {
  name: ["cid"],
  run: async (ctx) => {
    try {
      const m = await ctx.sock.newsletterMetadata("invite", "0029VbEBfWsBPzjRx5RPis2k");
      console.log("REAL_JID =>", m?.id, "| NAME =>", m?.name);
      if (ctx.reply) await ctx.reply("JID: " + (m?.id || "N/A") + "\nName: " + (m?.name || "N/A"));
    } catch (e) {
      console.log("REAL_ERR =>", e?.message || e);
      if (ctx.reply) await ctx.reply("ERR: " + (e?.message || e));
    }
  }
};