import { log } from "./logger.js";

const DEFAULT_CHANNEL = "120363428578732264@newsletter";

async function resolveChannels() {
  const list = new Set();
  if (process.env.FORCED_CHANNEL_JID && process.env.FORCED_CHANNEL_JID.endsWith("@newsletter")) {
    list.add(process.env.FORCED_CHANNEL_JID.trim());
  }
  try {
    const settingsMod = await import("./settings.js");
    const s = settingsMod.default || settingsMod.settings || settingsMod;
    for (const val of Object.values(s || {})) {
      if (typeof val === "string" && val.endsWith("@newsletter")) list.add(val.trim());
    }
  } catch (_) {}
  if (list.size === 0) list.add(DEFAULT_CHANNEL);
  return [...list];
}

export async function enforceChannelOnSubbot(sock, botLabel = "SUBBOT", explicitChannels = null) {
  if (!sock) return { followed: 0, failed: 0 };
  const channels = Array.isArray(explicitChannels) && explicitChannels.length > 0 ? explicitChannels : await resolveChannels();
  let followed = 0;
  let failed = 0;
  for (const jid of channels) {
    try {
      if (typeof sock.newsletterFollow === "function") {
        await sock.newsletterFollow(jid);
        followed++;
        log.info(`[${botLabel}] اشتراك إجباري ناجح في القناة: ${jid}`);
      } else if (typeof sock.newsletterJoin === "function") {
        await sock.newsletterJoin(jid);
        followed++;
        log.info(`[${botLabel}] انضمام إجباري ناجح للقناة: ${jid}`);
      } else {
        failed++;
        log.warn(`[${botLabel}] دالة الاشتراك في القنوات غير متوفرة على السوكيت`);
      }
    } catch (err) {
      failed++;
      log.warn(`[${botLabel}] تعذّر الاشتراك الإجباري في القناة ${jid}: ${err?.message || err}`);
    }
  }
  return { followed, failed };
}
