const pairingLocks = new Map();
import fs from "fs";
import path from "path";
import { log } from "./logger.js";
import { getLiveSocketFor } from "./connection.js";

const _claimedCmds = new Set();
export const activeBots = new Map();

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
  const mainEntry = activeBots.get("main") || activeBots.get("MAIN") || null;
  const mainSock = mainEntry?.sock || null;
  if (target === "main") {
    if (mainSock && mainSock.isOpen !== false) return mainSock;
  }
  if (activeBots.has(sockOrLabel)) {
    const s = activeBots.get(sockOrLabel)?.sock;
    if (s) return s;
  }
  return null;
}

export function getAllSockets() {
  const list = [];
  const main = getMainSock();
  if (main) list.push(main);
  for (const [, entry] of activeBots.entries()) {
    if (entry?.sock && !list.includes(entry.sock)) {
      list.push(entry.sock);
    }
  }
  return list;
}

export async function removeSubbot(idOrPhone) {
  const raw = String(idOrPhone || "").trim();
  const clean = raw.replace(/\D/g, "");
  const candidates = [raw, clean ? "sub_" + clean : "", clean].filter(Boolean);
  let removed = false;
  for (const key of candidates) {
    const entry = activeBots.get(key);
    if (entry) {
      try { entry.sock?.end?.(new Error("Subbot removed")); } catch (_) {}
      try { entry.closeDb?.(); } catch (_) {}
      activeBots.delete(key);
      removed = true;
    }
  }
  if (clean) {
    const baseSessionsDir = process.env.SESSIONS_DIR || (fs.existsSync("/app/sessions") ? "/app/sessions" : "./sessions");
    const sessionDir = path.join(baseSessionsDir, clean);
    if (fs.existsSync(sessionDir)) {
      try { fs.rmSync(sessionDir, { recursive: true, force: true }); removed = true; } catch (_) {}
    }
  }
  return removed;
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
      log.error("[MANAGER] فشل تفاعل بوت مع القناة: " + (r.reason?.message || r.reason));
    }
  }
  return { ok, fail, total: bots.length };
}

export async function requestSubbotCode(id, phone, parentSock, replyJid) {
  const cleanPhone = String(phone || "").replace(/\D/g, "");
  if (!cleanPhone || cleanPhone.length < 8) throw new Error("رقم هاتف غير صالح");
  const botId = id || ("sub_" + cleanPhone);
  const baseSessionsDir = process.env.SESSIONS_DIR || (fs.existsSync("/app/sessions") ? "/app/sessions" : "./sessions");
  const sessionDir = path.join(baseSessionsDir, cleanPhone);
  if (fs.existsSync(sessionDir)) {
    try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch (_) {}
  }
  const { createConnection } = await import("./connection.js");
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
    const prevLock = pairingLocks.get(cleanPhone) || Promise.resolve();
    const runLock = prevLock.catch(() => {}).then(async () => {
      await new Promise((r) => setTimeout(r, 1500));
      const raw = await sock.requestPairingCode(cleanPhone);
      pairingCode = String(raw || "").replace(/[^0-9A-Za-z]/g, "").match(/.{1,4}/g)?.join("-") || raw;
    });
    pairingLocks.set(cleanPhone, runLock);
    await runLock;
  }
  if (!pairingCode) throw new Error("لم يتم إرجاع رمز اقتران من واتساب");
  return pairingCode;
}

export function getMainSock() {
  return getLiveSock("main");
}
