import axios from "axios";
import yts from "yt-search";

const ID_RE = /(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/|v\/))([\w-]{11})/i;
const LIMIT_MB = 60; // قللناها لـ 60 عشان ميعملش كراش للسيرفر
const LONG_AUDIO_SECONDS = 1800;

// APIs بديلة ومحدثة
const AUDIO_APIS = [
  {
    name: "btch",
    url: "https://api.btch.biz/download/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: (d) => d?.status && d?.data?.url ? { url: d.data.url, title: d.data.title } : null
  },
  {
    name: "vreden",
    url: "https://api.vreden.my.id/api/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: (d) => d?.status && d?.result?.download?.url ? { url: d.result.download.url, title: d.result.title } : null
  },
  {
    name: "alyacore",
    url: "https://api.alyacore.xyz/dl/fastytmp3",
    params: (ytUrl) => ({ url: ytUrl, key: "Duarte-zz12" }),
    extract: (d) => d?.status && (d?.data?.dl || d?.data?.url) ? { url: d.data?.dl || d.data?.url, title: d.data?.title } : null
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
        timeout: 20000 // قللنا الوقت عشان لو API وقع ميعطلش البوت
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

      const audioInfo = await fetchAudioLink(meta.url);
      if (!audioInfo?.url) return await reply({ text: "⚠️ السيرفرات مشغولة حالياً، جرب تاني بعد شوية." });

      const audioBuf = await downloadAudioBuffer(audioInfo.url);
      const safeTitle = (audioInfo.title || meta.title || "song").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 50);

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