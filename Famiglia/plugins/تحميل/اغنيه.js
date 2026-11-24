import axios from "axios";
import yts from "yt-search";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
let ytdl = null;
try {
  const m = require("@distube/ytdl-core");
  ytdl = typeof m === "function" ? m : (typeof m?.default === "function" ? m.default : (typeof m?.ytdl === "function" ? m.ytdl : null));
} catch {}

const ID_RE = /(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/|v\/))([\w-]{11})/i;
const LIMIT_MB = 60;

// APIs بديلة ومحدثة مع دعم صيغ استجابة متعددة
const AUDIO_APIS = [
  {
    name: "btch",
    url: "https://api.btch.biz/download/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: (d) => {
      const link = d?.data?.url || d?.data?.dl || d?.url;
      return link ? { url: link, title: d?.data?.title || d?.title } : null;
    }
  },
  {
    name: "vreden",
    url: "https://api.vreden.my.id/api/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: (d) => {
      const link = d?.result?.download?.url || d?.result?.url || d?.url;
      return link ? { url: link, title: d?.result?.title || d?.title } : null;
    }
  },
  {
    name: "alyacore",
    url: "https://api.alyacore.xyz/dl/fastytmp3",
    params: (ytUrl) => ({ url: ytUrl, key: "Duarte-zz12" }),
    extract: (d) => {
      const link = d?.data?.dl || d?.data?.url || d?.url;
      return link ? { url: link, title: d?.data?.title || d?.title } : null;
    }
  },
  {
    name: "siputzx",
    url: "https://api.siputzx.my.id/api/d/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: (d) => {
      const link = d?.data?.dl || d?.data?.url || d?.url;
      return link ? { url: link, title: d?.data?.title || d?.title } : null;
    }
  }
];

function extractVideoId(input = "") {
  const m = String(input).match(ID_RE);
  return m ? m[1] : null;
}

async function resolveVideoMeta(queryText = "") {
  const cleanQuery = String(queryText || "").trim();
  if (!cleanQuery) return null;

  const vid = extractVideoId(cleanQuery);
  if (vid) {
    try {
      const info = await yts({ videoId: vid });
      if (info) {
        return {
          videoId: info.videoId || vid,
          title: info.title || "مقطع صوتي",
          url: info.url || `https://www.youtube.com/watch?v=${vid}`,
          duration: info.timestamp || "غير معروف",
          seconds: Number(info.seconds || 0),
          author: info.author?.name || "غير معروف",
          thumbnail: info.thumbnail || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`
        };
      }
    } catch {}
  }

  const searchRes = await yts(cleanQuery);
  const firstVideo = Array.isArray(searchRes?.videos) && searchRes.videos.length ? searchRes.videos[0] : null;
  if (!firstVideo) return null;

  return {
    videoId: firstVideo.videoId || extractVideoId(firstVideo.url) || "",
    title: firstVideo.title || cleanQuery,
    url: firstVideo.url || (firstVideo.videoId ? `https://www.youtube.com/watch?v=${firstVideo.videoId}` : ""),
    duration: firstVideo.timestamp || "غير معروف",
    seconds: Number(firstVideo.seconds || 0),
    author: firstVideo.author?.name || "غير معروف",
    thumbnail: firstVideo.thumbnail || (firstVideo.videoId ? `https://i.ytimg.com/vi/${firstVideo.videoId}/hqdefault.jpg` : null)
  };
}

async function fetchAudioLink(ytUrl) {
  for (const api of AUDIO_APIS) {
    try {
      const { data } = await axios.get(api.url, {
        params: api.params(ytUrl),
        timeout: 18000,
        headers: { "User-Agent": "Mozilla/5.0" }
      });
      const parsed = api.extract(data);
      if (parsed?.url) return parsed;
    } catch (err) {
      console.error(`[اغنيه:${api.name}] فشل:`, err?.message || err);
    }
  }
  return null;
}

async function downloadAudioBuffer(dlUrl) {
  const res = await axios.get(dlUrl, {
    responseType: "arraybuffer",
    timeout: 60000,
    maxRedirects: 8,
    headers: { "User-Agent": "Mozilla/5.0" }
  });
  const buf = Buffer.from(res.data);
  if (!buf || buf.length < 1024) throw new Error("الملف الصوتي فارغ");

  const sizeMb = buf.length / (1024 * 1024);
  if (sizeMb > LIMIT_MB) throw new Error(`حجم المقطع كبير جداً (${sizeMb.toFixed(1)} MB)`);
  return buf;
}

async function downloadViaYtdlFallback(ytUrl) {
  if (typeof ytdl !== "function") throw new Error("مكتبة ytdl غير متاحة كدالة في هذه البيئة");
  const stream = ytdl(ytUrl, {
    filter: "audioonly",
    quality: "highestaudio",
    highWaterMark: 1 << 25
  });

  const chunks = [];
  let totalBytes = 0;
  const maxBytes = LIMIT_MB * 1024 * 1024;

  return await new Promise((resolve, reject) => {
    stream.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        stream.destroy();
        reject(new Error(`حجم المقطع كبير جداً (${(totalBytes / (1024 * 1024)).toFixed(1)} MB)`));
        return;
      }
      chunks.push(chunk);
    });
    stream.on("end", () => {
      const buf = Buffer.concat(chunks);
      if (!buf || buf.length < 1024) reject(new Error("الملف الصوتي فارغ"));
      else resolve(buf);
    });
    stream.on("error", (err) => reject(err));
  });
}

export default {
  name: ["اغنيه", "أغنية", "اغنية-صوت", "song"],
  description: "يبحث عن أغنية من يوتيوب ويرسل الملف الصوتي",
  category: "التحميل",

  async run({ sock, from, msg, args, text, reply }) {
    const query = (Array.isArray(args) && args.length ? args.join(" ") : String(text || "")).trim();
    if (!query) return await reply({ text: "❌ اكتب اسم الأغنية أو رابط يوتيوب." });

    await reply({ text: `🔎 جاري البحث والتحميل: *${query}*...` });

    try {
      const meta = await resolveVideoMeta(query);
      if (!meta || !meta.url) return await reply({ text: "❌ لم يتم العثور على الأغنية." });

      let audioBuf = null;
      let finalTitle = meta.title || "song";

      const audioInfo = await fetchAudioLink(meta.url);
      if (audioInfo?.url) {
        finalTitle = audioInfo.title || finalTitle;
        audioBuf = await downloadAudioBuffer(audioInfo.url);
      } else {
        audioBuf = await downloadViaYtdlFallback(meta.url);
      }

      const safeTitle = finalTitle.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 50);

      await sock.sendMessage(from, {
        audio: audioBuf,
        mimetype: "audio/mpeg",
        ptt: false,
        fileName: `${safeTitle}.mp3`
      }, { quoted: msg });

    } catch (err) {
      console.error("[اغنيه] خطأ:", err);
      return await reply({ text: `❌ فشل التحميل: ${err?.message || err}` });
    }
  }
};