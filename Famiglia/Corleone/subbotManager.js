



const _claimedCmds = new Set();

export function getLiveSock(sockOrLabel) {
  if (!sockOrLabel) return null;
  if (typeof sockOrLabel === "object") {
    if (sockOrLabel.isOpen) return sockOrLabel;
    const num = String(sockOrLabel.user?.id || "").split(":")[0].split("@")[0];
    return num ? (getLiveSocketFor(num) || sockOrLabel) : sockOrLabel;
  }
  const target = String(sockOrLabel).trim().toLowerCase();
  if (target === "main" && mainSock?.isOpen) return mainSock;
  for (const [, entry] of sockets.entries()) {
    if (entry?.sock?.isOpen) return entry.sock;
  }
  return mainSock || null;
}
export function claimOnce(msgId) {
  if (!msgId) return true;
  if (_claimedCmds.has(msgId)) return false;
  _claimedCmds.add(msgId);
  setTimeout(function () { _claimedCmds.delete(msgId); }, 30000);
  return true;
}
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