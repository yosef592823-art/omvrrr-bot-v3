export async function broadcastReaccionCanal({ canalJid, serverId, emoji, ventanaMs = 5000 }) {
  const bots = getAllSockets().filter((s) => s && s.user);

  const tasks = bots.map(async (s) => {
    await new Promise((r) => setTimeout(r, Math.random() * ventanaMs));
    await s.newsletterReactMessage(canalJid, serverId, emoji);
  });

  const results = await Promise.allSettled(tasks);

  let ok = 0;
  let fail = 0;
  for (const r of results) {
    if (r.status === "fulfilled") ok++;
    else {
      fail++;
      log.error(`[MANAGER] فشل تفاعل بوت مع القناة: ${r.reason?.message}`);
    }
  }

  return { ok, fail, total: bots.length };
}