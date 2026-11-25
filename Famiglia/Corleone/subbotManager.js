import fs from "fs";
﻿



const _claimedCmds = new Set();

export function getLiveSock(sockOrLabel) {
  if (!sockOrLabel) return null;
  if (typeof sockOrLabel === "object") {
    if (sockOrLabel.isOpen) return sockOrLabel;
    const num = String(sockOrLabel.user?.id || "").split(":")[0].split("@")[0];
    if (num && typeof getLiveSocketFor === "function") {
      const live = getLiveSocketFor(num);
      if (live) return live;
    }
    return sockOrLabel;
  }
  const target = String(sockOrLabel).trim().toLowerCase();
  const mainEntry = typeof activeBots !== "undefined" ? (activeBots.get("main") || activeBots.get("MAIN")) : null;
  const mainSock = mainEntry?.sock || null;
  if (target === "main") {
    if (mainSock && mainSock.isOpen !== false) return mainSock;
  }
  if (typeof activeBots !== "undefined") {
    for (const [, entry] of activeBots.entries()) {
      if (entry?.sock && entry.sock.isOpen !== false) return entry.sock;
    }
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
export const activeBots = new Map();

export async function requestSubbotCode(id, phone, parentSock, replyJid) {
  const cleanPhone = String(phone || "").replace(/\D/g, "");
  if (!cleanPhone || cleanPhone.length < 8) throw new Error("رقم هاتف غير صالح");
  const botId = id || ("sub_" + cleanPhone);
  const baseSessionsDir = process.env.SESSIONS_DIR || (fs.existsSync("/app/sessions") ? "/app/sessions" : "./sessions");
  const sessionDir = baseSessionsDir + "/" + cleanPhone;
  const { createConnection, clearSocketFiles } = await import("./connection.js");
  if (typeof clearSocketFiles === "function") {
    try { await clearSocketFiles(sessionDir); } catch (_) {}
  }
  const entry = { id: botId, phone: cleanPhone, status: "connecting", sessionDir };
  activeBots.set(botId, entry);
  let pairingCode = null;
  const sock = await createConnection({
    sessionDir,
    botLabel: "+" + cleanPhone,
    isSubbot: true,
    phoneNumber: cleanPhone,
    onOpen: (s) => {
      entry.status = "online";
      entry.sock = s;
    },
  });
  entry.sock = sock;
  if (sock && typeof sock.requestPairingCode === "function") {
    await new Promise((r) => setTimeout(r, 3000));
    const raw = await sock.requestPairingCode(cleanPhone);
    pairingCode = String(raw || "").replace(/[^0-9A-Za-z]/g, "").match(/.{1,4}/g)?.join("-") || raw;
  }
  if (!pairingCode) throw new Error("لم يتم إرجاع رمز اقتران من واتساب");
  return pairingCode;
}
export function getMainSock() {
  return getLiveSock("main");
}
