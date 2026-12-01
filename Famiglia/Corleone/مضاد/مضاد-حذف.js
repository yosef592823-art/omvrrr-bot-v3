import { downloadMediaMessage } from "@whiskeysockets/baileys";
import pino from "pino";
import { log } from "../logger.js";

const MEDIA = {
  imageMessage: { field: "image", mime: "image/jpeg", label: "🖼️ صورة" },
  videoMessage: { field: "video", mime: "video/mp4", label: "🎥 فيديو" },
  audioMessage: { field: "audio", mime: "audio/mp4", label: "🎵 تسجيل صوتي" },
  stickerMessage: { field: "sticker", mime: "image/webp", label: "🎴 ملصق" },
  documentMessage: { field: "document", mime: "application/octet-stream", label: "📄 ملف" },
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

function unwrapMessage(msg = {}) {
  let curr = msg;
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

function formatCard(senderJid, deletedByJid, bodyContent = "") {
  const senderTag = `@${numOf(senderJid)}`;
  const deleterTag = `@${numOf(deletedByJid || senderJid)}`;
  const lines = [
    `🤦🏻‍♂️ *Sender : ${senderTag}*`,
    `💨 *Delete By : ${deleterTag}*`,
    `──────────`,
  ];
  if (bodyContent) {
    lines.push(bodyContent);
    lines.push(`──────────`);
  }
  lines.push(`*Powered by omvrrr*`);
  return lines.join("\n");
}

export default {
  name: "مضاد-حذف",
  flag: "antidelete",

  async onDelete({ sock, deleted, botLabel }) {
    const key = deleted?.key || {};
    const from = key.remoteJid || "";
    if (!from.endsWith("@g.us")) return false;

    const sender = key.participant || deleted.participant || from;
    const deletedBy = deleted?.deletedBy || deleted?.participantAlt || sender;

    const mentionSet = new Set();
    if (sender && !sender.endsWith("@g.us")) mentionSet.add(sender);
    if (deletedBy && !deletedBy.endsWith("@g.us")) mentionSet.add(deletedBy);
    const mentions = [...mentionSet];

    const content = unwrapMessage(deleted?.message || {});
    if (!content || typeof content !== "object" || Object.keys(content).length === 0) {
      try {
        await sock.sendMessage(from, {
          text: formatCard(sender, deletedBy, "_تعذّر استرجاع محتوى الرسالة المحذوفة_"),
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
      const mediaType = Object.keys(MEDIA).find((t) => content[t]);

      if (mediaType) {
        const meta = MEDIA[mediaType];
        let buffer = null;

        try {
          const mediaObj = { ...deleted, message: content };
          buffer = await downloadMediaMessage(
            mediaObj,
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

        const extraNote = [meta.label, text].filter(Boolean).join("\n");

        if (buffer?.length && mediaType !== "stickerMessage") {
          const payload = {
            [meta.field]: buffer,
            mimetype: content[mediaType]?.mimetype || meta.mime,
            caption: formatCard(sender, deletedBy, extraNote),
            mentions,
          };
          if (mediaType === "documentMessage") {
            payload.fileName = content[mediaType]?.fileName || "file";
          }
          await sock.sendMessage(from, payload);
        } else {
          await sock.sendMessage(from, {
            text: formatCard(sender, deletedBy, extraNote || "_وسائط محذوفة_"),
            mentions,
          });
          if (buffer?.length && mediaType === "stickerMessage") {
            await sock.sendMessage(from, {
              sticker: buffer,
              mimetype: content[mediaType]?.mimetype || meta.mime,
            });
          }
        }

        log.info(`[${botLabel}] مضاد الحذف: أعاد ${meta.label} في ${from}`);
        return true;
      }

      if (text) {
        await sock.sendMessage(from, {
          text: formatCard(sender, deletedBy, text),
          mentions,
        });
        log.info(`[${botLabel}] مضاد الحذف: أعاد نصاً لـ${numOf(sender)} في ${from}`);
        return true;
      }

      await sock.sendMessage(from, {
        text: formatCard(sender, deletedBy, "_رسالة محذوفة_"),
        mentions,
      });
      return true;
    } catch (e) {
      log.error(`مضاد الحذف: ${e.message}`);
      return false;
    }
  },
};
