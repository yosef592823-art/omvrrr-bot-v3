import { downloadMediaMessage } from "@whiskeysockets/baileys";
import pino from "pino";
import { log } from "../logger.js";

const MEDIA = {
  imageMessage: { field: "image", mime: "image/jpeg", notice: "🖼️ صورة محذوفة" },
  videoMessage: { field: "video", mime: "video/mp4", notice: "🎥 فيديو محذوف" },
  audioMessage: { field: "audio", mime: "audio/mp4", notice: "🎵 تسجيل صوتي محذوف" },
  stickerMessage: { field: "sticker", mime: "image/webp", notice: "🎴 ملصق محذوف" },
  documentMessage: { field: "document", mime: "application/octet-stream", notice: "📄 ملف محذوف" },
};

const SYSTEM_TYPES = new Set([
  "protocolMessage",
  "senderKeyDistributionMessage",
  "messageContextInfo",
  "deviceSentMessage",
  "reactionMessage",
  "pollUpdateMessage",
  "pollCreationMessage",
  "pollCreationMessageV3",
]);

function unwrapMessage(m = {}) {
  let curr = m;
  for (let i = 0; i < 4 && curr && typeof curr === "object"; i++) {
    if (curr.ephemeralMessage?.message) {
      curr = curr.ephemeralMessage.message;
    } else if (curr.viewOnceMessage?.message) {
      curr = curr.viewOnceMessage.message;
    } else if (curr.viewOnceMessageV2?.message) {
      curr = curr.viewOnceMessageV2.message;
    } else if (curr.viewOnceMessageV2Extension?.message) {
      curr = curr.viewOnceMessageV2Extension.message;
    } else {
      break;
    }
  }
  return curr;
}

function textOf(m = {}) {
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ""
  );
}

function numOf(jid = "") {
  return String(jid).split("@")[0].split(":")[0];
}

export default {
  name: "مضاد-حذف",
  flag: "antidelete",

  async onDelete({ sock, deleted, botLabel }) {
    const key = deleted?.key || {};
    const from = key.remoteJid || "";
    if (!from || !from.endsWith("@g.us")) return false;

    const rawContent = deleted?.message;
    const content = unwrapMessage(rawContent || {});
    const sender = key.participant || deleted.participant || from;
    const mentions = sender.endsWith("@g.us") ? [] : [sender];
    const header = `🗑️ *رسالة محذوفة*\n👤 من: @${numOf(sender)}`;

    if (!content || Object.keys(content).length === 0) {
      try {
        await sock.sendMessage(from, {
          text: `${header}\n> تعذّر استرجاع محتوى الرسالة المحذوفة.`,
          mentions,
        });
        return true;
      } catch (e) {
        log.error(`مضاد الحذف: ${e.message}`);
        return false;
      }
    }

    if (Object.keys(content).every((t) => SYSTEM_TYPES.has(t))) return false;

    try {
      const text = textOf(content);
      if (text) {
        await sock.sendMessage(from, { text: `${header}\n\n${text}`, mentions });
        log.info(`[${botLabel}] مضاد الحذف: أعاد نصاً لـ${numOf(sender)} في ${from}`);
        return true;
      }

      const type = Object.keys(MEDIA).find((t) => content[t]);
      if (type) {
        const meta = MEDIA[type];
        let buffer = null;

        try {
          const mediaMsg = { ...deleted, message: content };
          buffer = await downloadMediaMessage(
            mediaMsg,
            "buffer",
            {},
            {
              logger: pino({ level: "silent" }),
              reuploadRequest: sock.updateMediaMessage,
            }
          );
        } catch (e) {
          log.warn(`مضاد الحذف: تعذّر تنزيل الوسائط (${e.message})`);
        }

        await sock.sendMessage(from, { text: `${header}\n${meta.notice}`, mentions });

        if (buffer?.length) {
          const payload = {
            [meta.field]: buffer,
            mimetype: content[type]?.mimetype || meta.mime,
            mentions,
          };
          if (type === "documentMessage") {
            payload.fileName = content[type]?.fileName || "file";
          }
          await sock.sendMessage(from, payload);
        }

        log.info(`[${botLabel}] مضاد الحذف: أعاد ${meta.notice} في ${from}`);
        return true;
      }

      await sock.sendMessage(from, { text: `${header}\n> حُذفت رسالة من نوع آخر.`, mentions });
      return true;
    } catch (e) {
      log.error(`مضاد الحذف: ${e.message}`);
      return false;
    }
  },
};
