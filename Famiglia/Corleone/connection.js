import makeWASocket, {
  DisconnectReason,
  makeCacheableSignalKeyStore,
  fetchLatestBaileysVersion,
  initAuthCreds,
  BufferJSON,
  proto,
  Browsers,
} from "@whiskeysockets/baileys";
import pino from "pino";
import { mkdir } from "fs/promises";
import path from "path";
import fs from "fs";
import qrcode from "qrcode-terminal";
import { randomBytes } from "crypto";
import { log } from "./logger.js";
import { openDatabase } from "./sqlite.js";
import { askPairingDetails } from "./prompt.js";
import config from "./settings.js";
import { handleMessage, registerGroupCacheEvents } from "./messageHandler.js";
import { registerAntifeatures } from "./مضاد/index.js";
import { initButtons } from "./buttons.js";
import { attachViewOnceSocket } from "./viewonce_cache.js";

const PAIRING_DELAY_MS = 2500;
const CONNECTION_TIMEOUT_MS = 35_000;
const MIN_RECONNECT_DELAY_MS = 4000;
const MAX_RECONNECT_DELAY_MS = 25000;
const RESTART_DELAY_MS = Math.max(Number(config.reconnectDelay) || 4000, MIN_RECONNECT_DELAY_MS);
const ZOMBIE_CHECK_DELAY_MS = 25000;
const ZOMBIE_PROBE_MS = 12000;
const MAX_STORE_SIZE = 150;
const MAX_PENDING_MESSAGES = 50;
const WA_BROWSER = Browsers.macOS("Desktop");
const FALLBACK_WA_VERSION = [2, 3000, 1015901307];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const reconnectLocks = new Set();

function getBackoffDelay(attempt) {
  const base = Math.max(Number(config.reconnectDelay) || MIN_RECONNECT_DELAY_MS, MIN_RECONNECT_DELAY_MS);
  const exp = base * Math.pow(1.5, Math.max(attempt - 1, 0));
  return Math.min(Math.round(exp), MAX_RECONNECT_DELAY_MS);
}

export function isConnClosed(err) {
  const statusCode = err?.output?.statusCode ?? err?.data?.statusCode;
  if (statusCode === 428) return true;
  return /connection closed/i.test(String(err?.message || err?.output?.payload?.message || ""));
}

const numOf = (sock) => String(sock?.user?.id || "").split(":")[0].split("@")[0];

const liveRegistry = new Map();

export function getLiveSocketFor(number) {
  return liveRegistry.get(String(number || "")) || null;
}

function trackLive(sock) {
  const num = numOf(sock);
  if (!num) return;
  sock.__num = num;
  liveRegistry.set(num, sock);
}

export function attachSocketState(sock) {
  sock.isOpen = false;
  sock.__num = numOf(sock);
  let waiters = [];

  sock.waitForOpen = (timeoutMs = 25000) =>
    new Promise((resolve) => {
      if (sock.isOpen) return resolve(true);
      const onOpen = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        waiters = waiters.filter((w) => w !== onOpen);
        resolve(false);
      }, timeoutMs);
      timer.unref?.();
      waiters.push(onOpen);
    });

  sock.markOpen = () => {
    sock.isOpen = true;
    trackLive(sock);
    const pending = waiters;
    waiters = [];
    for (const fn of pending) fn();
  };

  sock.markClosed = () => {
    sock.isOpen = false;
  };

  return sock;
}

async function waitForLive(sock, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const live = liveRegistry.get(sock.__num);
    if (live?.isOpen) return live;
    if (live) {
      if (await live.waitForOpen?.(Math.min(1000, Math.max(0, deadline - Date.now())))) return live;
    } else {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  return null;
}

export function makeSendResilient(sock) {
  if (sock.__resilient) return sock;
  sock.__resilient = true;
  sock.__orig = {};

  const methods = [
    "sendMessage", "sendButtonMessage", "relayMessage", "groupMetadata",
    "groupParticipantsUpdate", "updateMediaMessage", "profilePictureUrl",
    "newsletterMetadata", "groupSettingUpdate", "groupToggleEphemeral",
    "groupRevokeInvite", "groupInviteCode", "groupGetInviteInfo",
    "groupAcceptInvite", "waUploadToServer",
  ];

  for (const name of methods) {
    const original = sock[name];
    if (typeof original !== "function") continue;
    sock.__orig[name] = original;

    sock[name] = async (...args) => {
      const invoke = (t) => (t.__orig?.[name] || t[name]).apply(t, args);
      try {
        return await invoke(sock);
      } catch (err) {
        if (!isConnClosed(err)) throw err;
        const live = await waitForLive(sock, 25000);
        if (!live) throw err;
        return await invoke(live);
      }
    };
  }

  return sock;
}

export async function probeAlive(sock, timeoutMs = ZOMBIE_PROBE_MS) {
  if (typeof sock?.onWhatsApp !== "function") return true;
  const num = String(sock.user?.id || "").split(":")[0].split("@")[0];
  if (!num) return true;
  return Promise.race([
    sock
      .onWhatsApp(num)
      .then(() => true)
      .catch(() => true),
    new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), timeoutMs);
      t.unref?.();
    }),
  ]);
}

const PAIRING_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTVWXYZ";

function generatePairingCode() {
  const bytes = randomBytes(8);
  let code = "";
  for (const byte of bytes) code += PAIRING_ALPHABET[byte % PAIRING_ALPHABET.length];
  return code;
}

function importFileAuthIntoDb(sessionDir, writeData, readData) {
  try {
    const credsJsonPath = path.join(sessionDir, "creds.json");
    if (!fs.existsSync(credsJsonPath)) return;

    const existingCreds = readData("creds");
    const fileCreds = JSON.parse(fs.readFileSync(credsJsonPath, "utf8"), BufferJSON.reviver);
    if (!fileCreds || typeof fileCreds !== "object") return;

    if (!existingCreds?.registered && (fileCreds.registered || fileCreds.me)) {
      writeData(fileCreds, "creds");
    }

    const entries = fs.readdirSync(sessionDir);
    for (const file of entries) {
      if (!file.endsWith(".json") || file === "creds.json") continue;
      const keyId = file.slice(0, -5);
      if (!keyId || readData(keyId)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(sessionDir, file), "utf8"), BufferJSON.reviver);
        if (parsed != null) writeData(parsed, keyId);
      } catch {}
    }
  } catch (e) {
    log.warn(`تعذر استيراد ملفات الجلسة إلى auth.db: ${e.message}`);
  }
}

export async function useSQLiteAuthState(sessionDir) {
  if (!fs.existsSync(sessionDir)) fs.mkdirSync(sessionDir, { recursive: true });

  const authDb = openDatabase(path.join(sessionDir, "auth.db"));
  try {
    authDb.pragma("journal_mode = WAL");
    authDb.pragma("busy_timeout = 8000");
  } catch {}
  authDb.exec(`CREATE TABLE IF NOT EXISTS auth (id TEXT PRIMARY KEY, data TEXT)`);

  let closed = false;

  const readData = (id) => {
    if (closed) return null;
    try {
      const row = authDb.prepare("SELECT data FROM auth WHERE id = ?").get(id);
      return row ? JSON.parse(row.data, BufferJSON.reviver) : null;
    } catch {
      return null;
    }
  };

  const writeData = (data, id) => {
    if (closed) return;
    try {
      authDb
        .prepare("INSERT OR REPLACE INTO auth (id, data) VALUES (?, ?)")
        .run(id, JSON.stringify(data, BufferJSON.replacer));
    } catch {}
  };

  const removeData = (id) => {
    if (closed) return;
    try {
      authDb.prepare("DELETE FROM auth WHERE id = ?").run(id);
    } catch {}
  };

  importFileAuthIntoDb(sessionDir, writeData, readData);

  const creds = readData("creds") || initAuthCreds();
  writeData(creds, "creds");

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          ids.forEach((id) => {
            let value = readData(`${type}-${id}`);
            if (type === "app-state-sync-key" && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            data[id] = value;
          });
          return data;
        },
        set: async (data) => {
          for (const cat in data) {
            for (const id in data[cat]) {
              const val = data[cat][id];
              if (val) writeData(val, `${cat}-${id}`);
              else removeData(`${cat}-${id}`);
            }
          }
        },
      },
    },
    saveCreds: () => writeData(creds, "creds"),
    closeDb: () => {
      if (closed) return;
      closed = true;
      try {
        authDb.close();
      } catch {}
    },
  };
}

export async function clearSocketFiles(sessionDir) {
  try {
    const dbPath = path.join(sessionDir, "auth.db");
    if (fs.existsSync(dbPath)) {
      const db = openDatabase(dbPath);
      try {
        db.pragma("busy_timeout = 8000");
        const result = db.prepare("DELETE FROM auth WHERE id != 'creds'").run();
        if (result.changes > 0) {
          log.warn(`🗑️ نُظّفت ${result.changes} مفاتيح قديمة من [${path.basename(sessionDir)}]`);
        }
      } finally {
        try {
          db.close();
        } catch {}
      }
    }
  } catch (e) {
    log.error(`تعذّر تنظيف مفاتيح الجلسة: ${e.message}`);
  }
}

function removeSessionDirSafely(sessionDir, botLabel) {
  try {
    if (fs.existsSync(sessionDir)) {
      fs.rmSync(sessionDir, { recursive: true, force: true });
      log.warn(`🗑️ [${botLabel}] تم حذف مجلد الجلسة [${path.basename(sessionDir)}] تلقائياً.`);
    }
  } catch (err) {
    log.error(`[${botLabel}] تعذّر حذف مجلد الجلسة تلقائياً: ${err.message}`);
  }
}

async function resolveWaVersion() {
  try {
    const fetched = await fetchLatestBaileysVersion();
    if (Array.isArray(fetched?.version) && fetched.version.length === 3) {
      return fetched.version;
    }
  } catch {}
  return FALLBACK_WA_VERSION;
}

export async function createConnection({
  sessionDir = config.sessionDir,
  botLabel = "MAIN",
  isSubbot = false,
  phoneNumber = null,
  _attempt = 0,
  wipeKeys = false,
  delayBeforeMs = null,
  onOpen = null,
} = {}) {
  await mkdir(sessionDir, { recursive: true });

  if (_attempt > 0 || delayBeforeMs != null) {
    if (wipeKeys) {
      log.warn(`[${botLabel}] تنظيف مفاتيح الجلسة قبل إعادة الاتصال...`);
      await clearSocketFiles(sessionDir);
    }
    const delay = delayBeforeMs ?? getBackoffDelay(_attempt);
    if (delay > 0) {
      log.info(`[${botLabel}] إعادة الاتصال بعد ${Math.round(delay / 1000)} ث...`);
      await sleep(delay);
    }
  }

  const { state, saveCreds, closeDb } = await useSQLiteAuthState(sessionDir);
  const version = await resolveWaVersion();

  let useCode = false;
  let phone = phoneNumber;

  if (!isSubbot && !state.creds.registered && _attempt === 0 && !phoneNumber) {
    const { method, phone: chosenPhone } = await askPairingDetails();

    if (method === "1") {
      useCode = true;
      phone = chosenPhone;
      if (!phone) {
        log.error("رقم الهاتف مطلوب للاقتران.", "connection.js");
        closeDb();
        return;
      }
    } else if (method === null) {
      log.warn("لا إدخال متاح (stdin مغلق) — استخدم رمز QR.");
    }
  }

  let sock;
  let connectionTimeout = null;
  let zombieTimer = null;
  let connected = false;
  let closingSocket = false;
  const pendingMessages = [];

  const msgStore = new Map();

  function cacheMessage(msg) {
    if (!msg?.key?.id) return;
    msgStore.set(`${msg.key.remoteJid}:${msg.key.id}`, msg);
    if (msgStore.size > MAX_STORE_SIZE) msgStore.delete(msgStore.keys().next().value);
  }

  function clearConnTimeout() {
    if (connectionTimeout) {
      clearTimeout(connectionTimeout);
      connectionTimeout = null;
    }
    if (zombieTimer) {
      clearTimeout(zombieTimer);
      zombieTimer = null;
    }
  }

  function safeCloseSocket(err) {
    if (closingSocket) return;
    closingSocket = true;
    clearConnTimeout();
    try {
      sock?.ev?.removeAllListeners?.("connection.update");
      sock?.ev?.removeAllListeners?.("messages.upsert");
      sock?.ev?.removeAllListeners?.("creds.update");
    } catch {}
    try {
      if (typeof sock?.end === "function") {
        sock.end(err);
      }
    } catch {}
    try {
      if (sock?.ws && typeof sock.ws.close === "function") {
        sock.ws.close();
      }
    } catch {}
  }

  async function flushPending() {
    const queue = pendingMessages.splice(0);
    for (const { msg, label } of queue) {
      handleMessage(sock, msg, label).catch((e) =>
        log.error(`[${label}] خطأ في رسالة مؤجلة: ${e.message}`)
      );
    }
  }

  const reconnect = ({ wipe = false, resetAttempt = false, delayBeforeMs = null } = {}) => {
    if (reconnectLocks.has(sessionDir)) return;
    reconnectLocks.add(sessionDir);
    createConnection({
      sessionDir,
      botLabel,
      isSubbot,
      phoneNumber,
      _attempt: resetAttempt ? 0 : _attempt + 1,
      wipeKeys: wipe,
      delayBeforeMs,
      onOpen,
    })
      .catch((e) => log.error(`[${botLabel}] فشل إعادة الاتصال: ${e.message}`))
      .finally(() => reconnectLocks.delete(sessionDir));
  };

  try {
    sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "silent" })),
      },
      printQRInTerminal: !useCode,
      logger: pino({ level: "silent" }),
      browser: WA_BROWSER,
      syncFullHistory: false,
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
      connectTimeoutMs: 25000,
      keepAliveIntervalMs: 15000,
      retryRequestDelayMs: 2500,
      defaultQueryTimeoutMs: 30000,
      getMessage: async (key) => msgStore.get(`${key.remoteJid}:${key.id}`)?.message || undefined,
    });
  } catch (e) {
    closeDb();
    log.error(`[${botLabel}] فشل إنشاء الاتصال: ${e.message}`);
    return reconnect({ delayBeforeMs: getBackoffDelay(_attempt + 1) });
  }

  sock.sessionDir = sessionDir;
  sock.isMainBot = !isSubbot;
  attachSocketState(sock);

  const waitingForPairing = useCode && !state.creds.registered && !process.env.SESSION_DIR;

  if (waitingForPairing && phone) {
    await sleep(PAIRING_DELAY_MS);
    try {
      let code = await sock.requestPairingCode(phone, generatePairingCode());
      code = String(code || "").replace(/[^0-9A-Za-z]/g, "");
      code = code.match(/.{1,4}/g)?.join("-") || code;
      log.pairingCode(code);
    } catch (e) {
      log.error(`[${botLabel}] تعذّر طلب رمز الاقتران: ${e.message}`);
    }
  }

  if (!waitingForPairing) {
    connectionTimeout = setTimeout(() => {
      if (!connected) {
        log.warn(`[${botLabel}] انتهت مهلة الاتصال — إعادة المحاولة...`);
        safeCloseSocket(new Error("timeout"));
      }
    }, CONNECTION_TIMEOUT_MS);
    connectionTimeout.unref?.();
  }

  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      log.conn(`[${botLabel}] رمز QR جاهز للمسح`);
      qrcode.generate(qr, { small: true });
    }

    if (connection === "connecting") log.conn(`[${botLabel}] جارٍ الاتصال...`);

    if (connection === "open") {
      clearConnTimeout();
      connected = true;
      closingSocket = false;
      sock.markOpen?.();
      log.ok(`[${botLabel}] ✅ متصل ← ${sock.user?.id}`);
      try {
        onOpen?.(sock);
      } catch (e) {
        log.error(`[${botLabel}] خطأ في onOpen: ${e.message}`);
      }
      await flushPending();

      clearTimeout(zombieTimer);
      zombieTimer = setTimeout(() => {
        if (!connected || sock.isOpen === false) return;
        probeAlive(sock).then((alive) => {
          if (alive || !connected || sock.isOpen === false) return;
          log.warn(`[${botLabel}] لا استجابة من الخادم بعد الاتصال — إعادة الاتصال...`);
          const err = new Error("zombie socket");
          err.output = { statusCode: DisconnectReason.restartRequired };
          safeCloseSocket(err);
        });
      }, ZOMBIE_CHECK_DELAY_MS);
      zombieTimer.unref?.();
    }

    if (connection === "close") {
      clearConnTimeout();
      connected = false;
      sock.markClosed?.();
      const code = lastDisconnect?.error?.output?.statusCode;
      const reason = lastDisconnect?.error?.message || "غير معروف";
      log.warn(`[${botLabel}] ❌ انقطع الاتصال ← الرمز: ${code} | ${reason}`);

      try {
        if (code === DisconnectReason.loggedOut) {
          log.error(`[${botLabel}] تم تسجيل الخروج — جاري التنظيف التلقائي للجلسة...`);
          removeSessionDirSafely(sessionDir, botLabel);
          return;
        }

        if (code === DisconnectReason.connectionReplaced) {
          log.error(`[${botLabel}] تم استبدال الجلسة بأخرى. الإيقاف.`);
          return;
        }

        if (code === DisconnectReason.badSession) {
          log.error(`[${botLabel}] جلسة تالفة — تنظيف وإعادة الاتصال...`);
          return reconnect({ wipe: true });
        }

        if (code === DisconnectReason.restartRequired) {
          log.info(`[${botLabel}] إعادة تشغيل مطلوبة — إعادة الاتصال بالجلسة المحفوظة...`);
          return reconnect({ resetAttempt: true, delayBeforeMs: RESTART_DELAY_MS });
        }

        const nextDelay = getBackoffDelay(_attempt + 1);
        log.info(`[${botLabel}] إعادة الاتصال (المحاولة ${_attempt + 1}) بعد ${Math.round(nextDelay / 1000)} ث...`);
        reconnect({ delayBeforeMs: nextDelay });
      } finally {
        closeDb();
      }
    }
  });

  sock.ev.on("CB:stream:error", (err) => {
    log.error(`[${botLabel}] خطأ في التدفق: ${err?.message || err}`);
  });

  sock.ws?.on?.("error", (err) => {
    log.error(`[${botLabel}] خطأ في WebSocket: ${err?.message || err}`);
  });

  sock.ev.on("creds.update", saveCreds);

  registerGroupCacheEvents(sock);
  registerAntifeatures(sock, botLabel);
  initButtons(sock);
  attachViewOnceSocket(sock);
  makeSendResilient(sock);

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;

    for (const msg of messages) {
      if (!msg.message) continue;
      if (msg.key?.remoteJid === "status@broadcast") continue;
      if (config.groupsOnly && !msg.key?.remoteJid?.endsWith("@g.us")) continue;

      cacheMessage(msg);

      if (!connected || sock.isOpen === false) {
        if (pendingMessages.length < MAX_PENDING_MESSAGES) {
          pendingMessages.push({ msg, label: botLabel });
        }
        continue;
      }

      handleMessage(sock, msg, botLabel).catch((e) =>
        log.error(`[${botLabel}] خطأ في رسالة: ${e.message}`)
      );
    }
  });

  return sock;
}