import axios from "axios";
import yts from "yt-search";

const FRAME_ORIGIN = "https://frame.y2meta-uk.com";
const API_BASE = "https://cnv.cx/v2";
const LIMIT_MB = 60;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const ID_RE =
  /(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/|v\/))([\w-]{11})/i;

const MEDIA_OPTS = {
  options: {
    timeout: 0,
    maxRedirects: 10,
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
    headers: { "user-agent": "Mozilla/5.0" },
  },
  mediaUploadTimeoutMs: 1000 * 60 * 60,
};

function pickUrlFromPayload(d) {
  if (!d || typeof d !== "object") return "";
  const candidates = [
    d?.url,
    d?.dl,
    d?.download,
    d?.download_url,
    d?.link,
    d?.mp3,
    d?.audio,
    d?.data?.url,
    d?.data?.dl,
    d?.data?.download,
    d?.data?.download_url,
    d?.data?.link,
    d?.data?.mp3,
    d?.result?.url,
    d?.result?.dl,
    d?.result?.download?.url,
    d?.result?.download,
    d?.result?.link,
    d?.result?.mp3,
    d?.result?.audio,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && /^https?:\/\//i.test(c.trim())) {
      return c.trim();
    }
  }
  return "";
}

const BACKUP_APIS = [
  { name: "btch", url: "https://api.btch.biz/download/ytmp3", params: (u) => ({ url: u }) },
  { name: "vreden", url: "https://api.vreden.my.id/api/ytmp3", params: (u) => ({ url: u }) },
  { name: "siputzx", url: "https://api.siputzx.my.id/api/d/ytmp3", params: (u) => ({ url: u }) },
  { name: "delirius", url: "https://api.delirius.store/download/ytmp3", params: (u) => ({ url: u }) },
  { name: "ryzendesu", url: "https://api.ryzendesu.vip/api/downloader/ytmp3", params: (u) => ({ url: u }) },
  { name: "zenzxz", url: "https://api.zenzxz.my.id/api/downloader/ytmp3", params: (u) => ({ url: u }) },
  { name: "agatz", url: "https://api.agatz.xyz/api/ytmp3", params: (u) => ({ url: u }) },
  { name: "itzpire", url: "https://itzpire.com/download/ytmp3", params: (u) => ({ url: u }) },
];

async function obtenerKey(videoId) {
  const res = await fetch(`${API_BASE}/sanity/key?id=${encodeURIComponent(videoId)}`, {
    headers: {
      Origin: FRAME_ORIGIN,
      Referer: FRAME_ORIGIN + "/",
      Accept: "*/*",
      "Content-Type": "application/json",
      "User-Agent": UA,
    },
  });
  if (!res.ok) throw new Error(`sanity/key ردّ بـ ${res.status}`);
  const data = await res.json();
  if (!data.key) throw new Error("sanity/key لم يعِد مفتاحاً");
  return data.key;
}

async function obtenerAudioPrimary(videoId) {
  const key = await obtenerKey(videoId);

  const body = new URLSearchParams({
    link: `https://youtu.be/${videoId}`,
    format: "mp3",
    audioBitrate: "128",
    videoQuality: "720",
    filenameStyle: "pretty",
    vCodec: "h264",
  });

  const res = await fetch(`${API_BASE}/converter`, {
    method: "POST",
    headers: {
      Origin: FRAME_ORIGIN,
      Referer: FRAME_ORIGIN + "/",
      Accept: "*/*",
      "Content-Type": "application/x-www-form-urlencoded",
      key,
      "User-Agent": UA,
    },
    body,
  });
  if (!res.ok) throw new Error(`المحوّل ردّ بـ ${res.status}`);

  const data = await res.json();
  if (!data.url) throw new Error("المحوّل لم يُعِد رابطاً");
  return { url: data.url, filename: data.filename || `${videoId}.mp3`, useFrameHeaders: true };
}

async function obtenerAudioFromBackups(videoId) {
  const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
  for (const api of BACKUP_APIS) {
    try {
      const { data } = await axios.get(api.url, {
        params: api.params(ytUrl),
        timeout: 18000,
        headers: { "User-Agent": UA },
      });
      const dlUrl = pickUrlFromPayload(data);
      if (dlUrl) {
        return { url: dlUrl, filename: `${videoId}.mp3`, useFrameHeaders: false };
      }
    } catch {}
  }
  return null;
}

async function descargarBuffer(dlInfo) {
  const headers = dlInfo.useFrameHeaders
    ? {
        "User-Agent": UA,
        Origin: FRAME_ORIGIN,
        Referer: FRAME_ORIGIN + "/",
        Accept: "*/*",
      }
    : {
        "User-Agent": UA,
        Accept: "*/*",
      };

  const res = await axios.get(dlInfo.url, {
    responseType: "arraybuffer",
    timeout: 45000,
    maxRedirects: 10,
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
    headers,
  });
  const buf = Buffer.from(res.data);
  if (!buf || buf.length < 1024) throw new Error("الملف الصوتي فارغ");
  return buf;
}

async function buscarYouTube(query, limite = 5) {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=ar`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
      Cookie: "CONSENT=YES+1; SOCS=CAI",
    },
  });
  const html = await res.text();

  const m = html.match(/var ytInitialData\s*=\s*(\{.+?\});<\/script>/s);
  if (m) {
    const data = JSON.parse(m[1]);
    const secciones =
      data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];

    const resultados = [];
    for (const sec of secciones) {
      for (const item of sec?.itemSectionRenderer?.contents || []) {
        const v = item.videoRenderer;
        if (!v?.videoId || !v.lengthText) continue;

        resultados.push({
          id: v.videoId,
          titulo: v.title?.runs?.[0]?.text || "بدون عنوان",
          canal: v.ownerText?.runs?.[0]?.text || "غير معروف",
          duracion: v.lengthText?.simpleText || "--:--",
          url: `https://youtu.be/${v.videoId}`,
        });
        if (resultados.length >= limite) return resultados;
      }
    }
    if (resultados.length) return resultados;
  }

  const searchRes = await yts(query);
  return (searchRes?.videos || []).slice(0, limite).map((v) => ({
    id: v.videoId,
    titulo: v.title || "بدون عنوان",
    canal: v.author?.name || "غير معروف",
    duracion: v.timestamp || "--:--",
    url: v.url || `https://youtu.be/${v.videoId}`,
  }));
}

const cleanFileName = (name) =>
  String(name)
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "song";

export default {
  name: ["اغنيه", "أغنية", "اغنية-صوت", "song"],
  description: "يبحث عن أغنية من يوتيوب ويرسل الملف الصوتي مع بدائل تلقائية",
  category: "التحميل",

  async run({ sock, from, msg, args, text, reply }) {
    const query = (Array.isArray(args) && args.length ? args.join(" ") : String(text || "")).trim();
    if (!query) {
      return await reply({ text: "❌ اكتب اسم الأغنية أو رابط يوتيوب." });
    }

    await reply({ text: `🔎 جاري البحث والتحميل: *${query}*...` });

    try {
      const idDirecto = query.match(ID_RE)?.[1];
      const results = await buscarYouTube(idDirecto || query, 5);
      const video = idDirecto ? results.find((r) => r.id === idDirecto) || results[0] : results[0];

      const videoId = idDirecto || video?.id;
      if (!videoId) {
        return await reply({ text: "❌ لم يتم العثور على الأغنية." });
      }

      let buffer = null;
      let chosenFilename = `${videoId}.mp3`;

      try {
        const primary = await obtenerAudioPrimary(videoId);
        chosenFilename = primary.filename || chosenFilename;
        buffer = await descargarBuffer(primary);
      } catch {
        const backup = await obtenerAudioFromBackups(videoId);
        if (!backup?.url) {
          throw new Error("كل المحولات تعذّر عليها تحميل هذا المقطع حالياً");
        }
        chosenFilename = backup.filename || chosenFilename;
        buffer = await descargarBuffer(backup);
      }

      const sizeMB = buffer.length / (1024 * 1024);
      const rawTitle =
        video?.titulo && video.titulo !== "بدون عنوان"
          ? video.titulo
          : chosenFilename.replace(/\.mp3$/i, "");
      const fileName = `${cleanFileName(rawTitle)}.mp3`;

      if (sizeMB >= LIMIT_MB) {
        await sock.sendMessage(
          from,
          {
            document: buffer,
            mimetype: "audio/mpeg",
            fileName,
            caption: `🎵 *${rawTitle}* (${sizeMB.toFixed(1)} MB)`,
          },
          { quoted: msg, ...MEDIA_OPTS }
        );
      } else {
        await sock.sendMessage(
          from,
          {
            audio: buffer,
            mimetype: "audio/mpeg",
            ptt: false,
            fileName,
          },
          { quoted: msg, ...MEDIA_OPTS }
        );
      }
    } catch (err) {
      console.error("[اغنيه] خطأ:", err);
      return await reply({ text: `❌ فشل التحميل: ${err?.message || err}` });
    }
  },
};