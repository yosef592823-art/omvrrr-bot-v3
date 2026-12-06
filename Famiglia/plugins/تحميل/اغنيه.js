import axios from "axios";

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

async function obtenerAudio(videoId) {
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
  return { url: data.url, filename: data.filename || `${videoId}.mp3` };
}

async function descargarBuffer(url) {
  const res = await axios.get(url, {
    responseType: "arraybuffer",
    timeout: 0,
    maxRedirects: 10,
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
    headers: {
      "User-Agent": UA,
      Origin: FRAME_ORIGIN,
      Referer: FRAME_ORIGIN + "/",
      Accept: "*/*",
    },
  });
  return Buffer.from(res.data);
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
  if (!m) throw new Error("تعذّرت قراءة صفحة يوتيوب");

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
        vistas: v.viewCountText?.simpleText || "",
        url: `https://youtu.be/${v.videoId}`,
      });
      if (resultados.length >= limite) return resultados;
    }
  }
  return resultados;
}

const cleanFileName = (name) =>
  String(name)
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "song";

export default {
  name: ["اغنيه", "أغنية", "اغنية-صوت", "song"],
  description: "يبحث عن أغنية من يوتيوب ويرسل الملف الصوتي",
  category: "التحميل",

  async run({ sock, from, msg, args, text, reply }) {
    const query = (Array.isArray(args) && args.length ? args.join(" ") : String(text || "")).trim();
    if (!query) {
      return await reply({ text: "❌ اكتب اسم الأغنية أو رابط يوتيوب." });
    }

    await reply({ text: `🔎 جاري البحث والتحميل: *${query}*...` });

    try {
      const idDirecto = query.match(ID_RE)?.[1];
      let descarga = null;
      if (idDirecto) {
        descarga = obtenerAudio(idDirecto);
        descarga.catch(() => {});
      }

      const results = await buscarYouTube(idDirecto || query, 5);
      const video = idDirecto ? results.find((r) => r.id === idDirecto) || results[0] : results[0];

      const videoId = idDirecto || video?.id;
      if (!videoId) {
        return await reply({ text: "❌ لم يتم العثور على الأغنية." });
      }

      if (!descarga) {
        descarga = obtenerAudio(videoId);
        descarga.catch(() => {});
      }

      const resDl = await descarga;
      if (!resDl?.url) {
        return await reply({ text: "❌ لم يتم الحصول على رابط التحميل الصوتي." });
      }

      const buffer = await descargarBuffer(resDl.url);
      if (!buffer || buffer.length < 1024) {
        return await reply({ text: "❌ الملف الصوتي فارغ أو غير صالح." });
      }

      const sizeMB = buffer.length / (1024 * 1024);
      const rawTitle =
        video?.titulo && video.titulo !== "بدون عنوان"
          ? video.titulo
          : resDl.filename.replace(/\.mp3$/i, "");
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