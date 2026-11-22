import { proto, downloadMediaMessage } from "redxbailays-v1";
import config from "../../Corleone/settings.js";

const MY_PRIVATE_JID = "201044821607@s.whatsapp.net";

export async function autoForwardViewOnce(sock, msg, from, sender) {
  try {
    if (!msg?.message || msg.key?.fromMe) return false;
    const contextInfo = msg.message?.extendedTextMessage?.contextInfo || msg.message?.imageMessage?.contextInfo || msg.message?.videoMessage?.contextInfo;
    if (!contextInfo) return false;
    
    const quoted = contextInfo.quotedMessage;
    if (!quoted) return false;
    
    const isViewOnce = quoted.imageMessage?.viewOnce || quoted.videoMessage?.viewOnce || quoted.viewOnceMessage || quoted.viewOnceMessageV2 || quoted.viewOnceMessageV3;
    if (!isViewOnce) return false;

    const msgId = contextInfo.stanzaId;
    const fromConfig = Array.isArray(config?.ownerNumber) ? config.ownerNumber[0] : config?.ownerNumber;
    const ownerJid = String(fromConfig || "").replace(/\D/g, "") ? `${String(fromConfig).replace(/\D/g, "")}@s.whatsapp.net` : MY_PRIVATE_JID;

    let buffer = null;
    let type = null;

    // 1. المحاولة عبر دالة rvo إذا كانت موجودة في المكتبة
    if (typeof sock.rvo === "function") {
      try {
        const result = await sock.rvo(quoted);
        if (result?.buffer) {
          buffer = result.buffer;
          type = result.type || (quoted.videoMessage?.viewOnce ? "video" : "image");
        }
      } catch (_) {}
    }

    // 2. المحاولة عبر طلب إعادة الإرسال (Placeholder Resend)
    if (!buffer) {
      buffer = await new Promise(async (resolve) => {
        let resolved = false;
        const listener = async (updates) => {
          const list = Array.isArray(updates) ? updates : [];
          for (const upd of list) {
            if (upd.key?.id === msgId && upd.update?.message) {
              const media = upd.update.message.imageMessage || upd.update.message.videoMessage;
              if (media) {
                if (resolved) return;
                resolved = true;
                sock.ev.off("messages.update", listener);
                try {
                  const buf = await downloadMediaMessage({ key: upd.key, message: upd.update.message }, "buffer", {}, { logger: console });
                  resolve(buf);
                } catch (_) { resolve(null); }
              }
            }
          }
        };
        sock.ev.on("messages.update", listener);
        
        try {
          const resendType = proto.Message.PeerDataOperationRequestType.PLACEHOLDER_MESSAGE_RESEND;
          await sock.relayMessage(from, {
            peerDataOperationRequestMessage: {
              peerDataOperationRequestType: resendType,
              placeholderMessageResendRequest: [{
                messageKey: { remoteJid: from, fromMe: false, id: msgId, participant: msg.key.participant }
              }]
            }
          }, { messageId: `RESEND_${Date.now()}` });
        } catch (_) { resolve(null); }
        
        setTimeout(() => { if (!resolved) { sock.ev.off("messages.update", listener); resolve(null); } }, 10000);
      });
    }

    if (!buffer) return false;

    const mediaType = quoted.videoMessage?.viewOnce ? "video" : "image";
    await sock.sendMessage(ownerJid, { [mediaType]: buffer, caption: "👁️ تم فضح الرسالة تلقائياً" });
    return true;
  } catch (err) {
    return false;
  }
}

export default {
  name: ["فضح"],
  description: "كشف الوسائط ذات المشاهدة مرة واحدة",
  category: "عام",
  ownerOnly: false,
  groupOnly: false,
  async run({ sock, from, msg, reply, react }) {
    try {
      const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
      const quoted = contextInfo?.quotedMessage;
      
      if (!quoted) return await reply({ text: "❌ ردّ على رسالة لمشاهدة مرة واحدة." });
      
      const isViewOnce = quoted.imageMessage?.viewOnce || quoted.videoMessage?.viewOnce || quoted.viewOnceMessage || quoted.viewOnceMessageV2 || quoted.viewOnceMessageV3;
      if (!isViewOnce) return await reply({ text: "❌ هذه ليست رسالة مشاهدة مرة واحدة." });

      await react("⏳");

      const msgId = contextInfo.stanzaId;
      let buffer = null;

      // محاولة 1: عبر دالة rvo
      if (typeof sock.rvo === "function") {
        try {
          const result = await sock.rvo(quoted);
          if (result?.buffer) buffer = result.buffer;
        } catch (_) {}
      }

      // محاولة 2: طلب إعادة الإرسال
      if (!buffer) {
        buffer = await new Promise(async (resolve) => {
          let resolved = false;
          const listener = async (updates) => {
            const list = Array.isArray(updates) ? updates : [];
            for (const upd of list) {
              if (upd.key?.id === msgId && upd.update?.message) {
                const media = upd.update.message.imageMessage || upd.update.message.videoMessage;
                if (media) {
                  if (resolved) return;
                  resolved = true;
                  sock.ev.off("messages.update", listener);
                  try {
                    const buf = await downloadMediaMessage({ key: upd.key, message: upd.update.message }, "buffer", {}, { logger: console });
                    resolve(buf);
                  } catch (_) { resolve(null); }
                }
              }
            }
          };
          sock.ev.on("messages.update", listener);
          
          try {
            const resendType = proto.Message.PeerDataOperationRequestType.PLACEHOLDER_MESSAGE_RESEND;
            await sock.relayMessage(from, {
              peerDataOperationRequestMessage: {
                peerDataOperationRequestType: resendType,
                placeholderMessageResendRequest: [{
                  messageKey: { remoteJid: from, fromMe: false, id: msgId, participant: msg.key.participant }
                }]
              }
            }, { messageId: `RESEND_${Date.now()}` });
          } catch (_) { resolve(null); }
          
          setTimeout(() => { if (!resolved) { sock.ev.off("messages.update", listener); resolve(null); } }, 10000);
        });
      }

      if (!buffer) {
        await react("❌");
        return await reply({ text: "❌ الهاتف الأساسي رفض إرسال الميديا (تأكد أن الهاتف متصل بالإنترنت ومفتوح)." });
      }

      const mediaType = quoted.videoMessage?.viewOnce ? "video" : "image";
      await sock.sendMessage(from, { [mediaType]: buffer, caption: "👁️ مكشوفة" }, { quoted: msg });
      await react("✅");

    } catch (error) {
      await react("❌");
      await reply({ text: `❌ خطأ: ${error.message}` });
    }
  },
};