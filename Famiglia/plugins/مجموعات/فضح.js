import { downloadMediaMessage, proto } from "@whiskeysockets/baileys";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
let config = {};
for (const rel of ["../../Corleone/settings.js", "../Corleone/settings.js", "./settings.js"]) {
  try {
    const loaded = require(rel);
    config = loaded?.default || loaded || {};
    break;
  } catch {}
}

const MY_PRIVATE_JID = "201044821607@s.whatsapp.net";

function unwrapMessage(m, depth = 0) {
  if (!m || typeof m !== "object" || depth > 8) return m;
  const inner =
    m.viewOnceMessageV3?.message ||
    m.viewOnceMessageV2?.message ||
    m.viewOnceMessageV2Extension?.message ||
    m.viewOnceMessage?.message ||
    m.ephemeralMessage?.message ||
    null;
  return inner ? unwrapMessage(inner, depth + 1) : m;
}

function getViewOnceMedia(quoted) {
  if (!quoted || typeof quoted !== "object") return null;

  const isWrappedViewOnce = Boolean(
    quoted.viewOnceMessage ||
      quoted.viewOnceMessageV2 ||
      quoted.viewOnceMessageV2Extension ||
      quoted.viewOnceMessageV3
  );

  const unwrapped = unwrapMessage(quoted) || quoted;

  if (unwrapped.videoMessage && (isWrappedViewOnce || unwrapped.videoMessage.viewOnce)) {
    return { type: "video", message: { videoMessage: unwrapped.videoMessage } };
  }

  if (unwrapped.imageMessage && (isWrappedViewOnce || unwrapped.imageMessage.viewOnce)) {
    return { type: "image", message: { imageMessage: unwrapped.imageMessage } };
  }

  return null;
}

async function resolveViewOnceBuffer(sock, from, msg, contextInfo, mediaInfo) {
  const quoted = contextInfo?.quotedMessage;
  const msgId = contextInfo?.stanzaId;
  const participant = contextInfo?.participant || msg.key?.participant;

  console.log("[VO-DBG] start", {
    from,
    msgId,
    participant,
    type: mediaInfo?.type,
    hasUrl: Boolean(mediaInfo?.message?.[`${mediaInfo?.type}Message`]?.url),
    hasDirectPath: Boolean(mediaInfo?.message?.[`${mediaInfo?.type}Message`]?.directPath),
    hasMediaKey: Boolean(mediaInfo?.message?.[`${mediaInfo?.type}Message`]?.mediaKey),
    hasRvo: typeof sock?.rvo === "function",
  });

  if (typeof sock?.rvo === "function") {
    try {
      const res = await sock.rvo(quoted);
      console.log("[VO-DBG] rvo result:", Boolean(res?.buffer), res?.buffer?.length || 0);
      if (res?.buffer && Buffer.isBuffer(res.buffer) && res.buffer.length > 0) {
        return { buffer: res.buffer, type: res.type || mediaInfo.type };
      }
    } catch (e) {
      console.log("[VO-DBG] rvo error:", e?.message || e);
    }
  }

  try {
    const directBuf = await downloadMediaMessage(
      {
        key: {
          remoteJid: from,
          fromMe: false,
          id: msgId,
          participant,
        },
        message: mediaInfo.message,
      },
      "buffer",
      {},
      { logger: console, reuploadRequest: sock?.updateMediaMessage }
    );
    console.log("[VO-DBG] direct download:", Boolean(directBuf), directBuf?.length || 0);
    if (directBuf && Buffer.isBuffer(directBuf) && directBuf.length > 0) {
      return { buffer: directBuf, type: mediaInfo.type };
    }
  } catch (e) {
    console.log("[VO-DBG] direct download error:", e?.message || e);
  }

  if (!msgId || !proto?.Message?.PeerDataOperationRequestType?.PLACEHOLDER_MESSAGE_RESEND) {
    console.log("[VO-DBG] skip resend: missing msgId or PLACEHOLDER_MESSAGE_RESEND");
    return null;
  }

  return await new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      try {
        sock?.ev?.off?.("messages.update", listener);
      } catch {}
    };

    const done = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const listener = async (updates) => {
      const list = Array.isArray(updates) ? updates : [];
      for (const upd of list) {
        if (upd?.key?.id === msgId) {
          console.log("[VO-DBG] messages.update match id:", msgId, "hasMsg:", Boolean(upd?.update?.message));
        }
        if (upd?.key?.id === msgId && upd?.update?.message) {
          const unwrappedUpd = unwrapMessage(upd.update.message) || upd.update.message;
          const mediaObj =
            mediaInfo.type === "video" ? unwrappedUpd.videoMessage : unwrappedUpd.imageMessage;
          if (mediaObj) {
            try {
              const buf = await downloadMediaMessage(
                { key: upd.key, message: { [`${mediaInfo.type}Message`]: mediaObj } },
                "buffer",
                {},
                { logger: console, reuploadRequest: sock?.updateMediaMessage }
              );
              console.log("[VO-DBG] resend download:", Boolean(buf), buf?.length || 0);
              if (buf && Buffer.isBuffer(buf) && buf.length > 0) {
                done({ buffer: buf, type: mediaInfo.type });
                return;
              }
            } catch (e) {
              console.log("[VO-DBG] resend download error:", e?.message || e);
            }
          }
        }
      }
    };

    timer = setTimeout(() => {
      console.log("[VO-DBG] resend timeout after 10s for", msgId);
      done(null);
    }, 10000);

    try {
      sock.ev.on("messages.update", listener);
      const resendType = proto.Message.PeerDataOperationRequestType.PLACEHOLDER_MESSAGE_RESEND;
      console.log("[VO-DBG] sending PLACEHOLDER_MESSAGE_RESEND for", msgId);
      sock
        .relayMessage(
          from,
          {
            peerDataOperationRequestMessage: {
              peerDataOperationRequestType: resendType,
              placeholderMessageResendRequest: [
                {
                  messageKey: {
                    remoteJid: from,
                    fromMe: false,
                    id: msgId,
                    participant,
                  },
                },
              ],
            },
          },
          { messageId: `RESEND_${Date.now()}` }
        )
        .catch((e) => {
          console.log("[VO-DBG] relayMessage error:", e?.message || e);
          done(null);
        });
    } catch (e) {
      console.log("[VO-DBG] setup resend error:", e?.message || e);
      done(null);
    }
  });
}

export async function autoForwardViewOnce(sock, msg, from, sender) {
  try {
    if (!msg?.message || msg.key?.fromMe) return false;
    const contextInfo =
      msg.message?.extendedTextMessage?.contextInfo ||
      msg.message?.imageMessage?.contextInfo ||
      msg.message?.videoMessage?.contextInfo;
    if (!contextInfo?.quotedMessage) return false;

    const mediaInfo = getViewOnceMedia(contextInfo.quotedMessage);
    if (!mediaInfo) return false;

    const fromConfig = Array.isArray(config?.ownerNumber) ? config.ownerNumber[0] : config?.ownerNumber;
    const cleanOwner = String(fromConfig || "").replace(/\D/g, "");
    const ownerJid = cleanOwner ? `${cleanOwner}@s.whatsapp.net` : MY_PRIVATE_JID;

    const resolved = await resolveViewOnceBuffer(sock, from, msg, contextInfo, mediaInfo);
    if (!resolved?.buffer) return false;

    await sock.sendMessage(ownerJid, {
      [resolved.type]: resolved.buffer,
      caption: "\u{1F441}\uFE0F \u062A\u0645 \u0641\u0636\u062D \u0627\u0644\u0631\u0633\u0627\u0644\u0629 \u062A\u0644\u0642\u0627\u0626\u064A\u0627\u064B",
    });
    return true;
  } catch {
    return false;
  }
}

export default {
  name: ["\u0641\u0636\u062D", "\u0647\u0627\u062A"],
  description: "\u0643\u0634\u0641 \u0627\u0644\u0648\u0633\u0627\u0626\u0637 \u0630\u0627\u062A \u0627\u0644\u0645\u0634\u0627\u0647\u062F\u0629 \u0645\u0631\u0629 \u0648\u0627\u062D\u062F\u0629",
  category: "\u0639\u0627\u0645",
  ownerOnly: false,
  groupOnly: false,

  async run({ sock, from, msg, reply, react }) {
    try {
      const contextInfo =
        msg.message?.extendedTextMessage?.contextInfo ||
        msg.message?.imageMessage?.contextInfo ||
        msg.message?.videoMessage?.contextInfo;
      const quoted = contextInfo?.quotedMessage;

      console.log("[VO-DBG] run trigger", {
        hasContextInfo: Boolean(contextInfo),
        quotedKeys: quoted ? Object.keys(quoted) : [],
      });

      if (!quoted) {
        return await reply({ text: "\u274C \u0631\u062F\u0651 \u0639\u0644\u0649 \u0631\u0633\u0627\u0644\u0629 \u0644\u0645\u0634\u0627\u0647\u062F\u0629 \u0645\u0631\u0629 \u0648\u0627\u062D\u062F\u0629." });
      }

      const mediaInfo = getViewOnceMedia(quoted);
      if (!mediaInfo) {
        return await reply({ text: "\u274C \u0647\u0630\u0647 \u0644\u064A\u0633\u062A \u0631\u0633\u0627\u0644\u0629 \u0645\u0634\u0627\u0647\u062F\u0629 \u0645\u0631\u0629 \u0648\u0627\u062D\u062F\u0629." });
      }

      if (typeof react === "function") await react("\u23F3");

      const resolved = await resolveViewOnceBuffer(sock, from, msg, contextInfo, mediaInfo);
      if (!resolved?.buffer) {
        if (typeof react === "function") await react("\u274C");
        return await reply({
          text: "\u274C \u062A\u0639\u0630\u0651\u0631 \u0627\u0633\u062A\u062E\u0631\u0627\u062C \u0627\u0644\u0645\u064A\u062F\u064A\u0627 (\u062A\u0623\u0643\u062F \u0623\u0646 \u0627\u0644\u0631\u0633\u0627\u0644\u0629 \u0635\u0627\u0644\u062D\u0629 \u0623\u0648 \u0627\u0644\u0647\u0627\u062A\u0641 \u0627\u0644\u0623\u0633\u0627\u0633\u064A \u0645\u062A\u0635\u0644).",
        });
      }

      await sock.sendMessage(
        from,
        { [resolved.type]: resolved.buffer, caption: "\u{1F441}\uFE0F \u0645\u0643\u0634\u0648\u0641\u0629" },
        { quoted: msg }
      );
      if (typeof react === "function") await react("\u2705");
    } catch (error) {
      if (typeof react === "function") await react("\u274C");
      await reply({ text: `\u274C \u062E\u0637\u0623: ${error?.message || error}` });
    }
  },
};