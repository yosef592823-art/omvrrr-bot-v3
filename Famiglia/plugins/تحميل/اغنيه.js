import axios from "axios";
import yts from "yt-search";

const ID_RE = /(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/|v\/))([\w-]{11})/i;
const LIMIT_MB = 80;
const LONG_AUDIO_SECONDS = 1800;

const AUDIO_APIS = [
  {
    name: "fastytmp3",
    url: "https://api.alyacore.xyz/dl/fastytmp3",
    params: (ytUrl) => ({ url: ytUrl, key: "Duarte-zz12" }),
    extract: (d) =>
      d?.status && (d?.data?.dl || d?.data?.url || d?.url || d?.result?.dl || d?.result?.url)
        ? {
            url: d.data?.dl || d.data?.url || d.url || d.result?.dl || d.result?.url,
            title: d.data?.title || d.result?.title || d.title || null
          }
        : null
  },
  {
    name: "ytmp4v2",
    url: "https://api.alyacore.xyz/dl/ytmp4v2",
    params: (ytUrl) => ({ url: ytUrl, apikey: "Duarte-zz12" }),
    extract: (d) =>
      d?.status && d?.data?.dl
        ? { url: d.data.dl, title: d.data.title || null }
        : null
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
    return {
      videoId: vid,
      title: "مقطع صوتي من يوتيوب",
      url: `https://www.youtube.com/watch?v=${vid}`,
      duration: "غير معروف",
      seconds: 0,
      author: "YouTube",
      thumbnail: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`
    };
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
    thumbnail:
      firstVideo.thumbnail ||
      (firstVideo.videoId ? `https://i.ytimg.com/vi/${firstVideo.videoId}/hqdefault.jpg` : null)
  };
}

async function fetchAudioLink(ytUrl) {
  for (const api of AUDIO_APIS) {
    try {
      const { data } = await axios.get(api.url, {
        params: api.params(ytUrl),
        timeout: 60000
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
    timeout: 120000,
    maxRedirects: 8,
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    }
  });
  const buf = Buffer.from(res.data);
  if (!buf || buf.length < 1024) {
    throw new Error("الملف الصوتي فارغ أو غير مكتمل");
  }
  const sizeMb = buf.length / (1024 * 1024);
  if (sizeMb > LIMIT_MB) {
    throw new Error(`حجم المقطع (${sizeMb.toFixed(1)} MB) أكبر من الحد المسموح (${LIMIT_MB} MB)`);
  }
  return buf;
}

export default {
  name: ["اغنيه", "أغنية", "اغنية-صوت", "song"],
  description: "يبحث عن أغنية من يوتيوب ويرسل معلوماتها والملف الصوتي",
  category: "التحميل",

  async run({ sock, from, msg, args, text, reply }) {
    const query = (Array.isArray(args) && args.length ? args.join(" ") : String(text || "")).trim();
    if (!query) {
      return await reply({
        text: "❌ اكتب اسم الأغنية أو رابط يوتيوب بعد الأمر، مثال:\n.اغنيه عمرو دياب تملي معاك"
      });
    }

    await reply({ text: `🔎 جاري البحث والتحميل: *${query}*...` });

    try {
      const meta = await resolveVideoMeta(query);
      if (!meta || !meta.url) {
        return await reply({ text: "❌ لم يتم العثور على نتيجة مطابقة للأغنية." });
      }

      const caption =
        `🎵 *العنوان:* ${meta.title}\n` +
        `👤 *القناة:* ${meta.author}\n` +
        `⏱️ *المدة:* ${meta.duration}\n` +
        `🔗 *الرابط:* ${meta.url}`;

      let thumbBuf = null;
      if (meta.thumbnail) {
        try {
          const imgRes = await axios.get(meta.thumbnail, {
            responseType: "arraybuffer",
            timeout: 15000
          });
          thumbBuf = Buffer.from(imgRes.data);
        } catch {}
      }

      if (thumbBuf && thumbBuf.length > 0) {
        await sock.sendMessage(
          from,
          { image: thumbBuf, caption },
          { quoted: msg }
        );
      } else {
        await reply({ text: caption });
      }

      const audioInfo = await fetchAudioLink(meta.url);
      if (!audioInfo?.url) {
        return await reply({
          text: "⚠️ تم العثور على الأغنية، لكن تعذّر استخراج رابط التحميل الصوتي حالياً. جرّب مرة أخرى بعد قليل."
        });
      }

      const audioBuf = await downloadAudioBuffer(audioInfo.url);
      const safeTitle = (audioInfo.title || meta.title || "song")
        .replace(/[\\/:*?"<>|]+/g, "_")
        .slice(0, 70);

      if (meta.seconds > LONG_AUDIO_SECONDS) {
        await sock.sendMessage(
          from,
          {
            document: audioBuf,
            mimetype: "audio/mpeg",
            fileName: `${safeTitle}.mp3`
          },
          { quoted: msg }
        );
      } else {
        await sock.sendMessage(
          from,
          {
            audio: audioBuf,
            mimetype: "audio/mpeg",
            ptt: false,
            fileName: `${safeTitle}.mp3`
          },
          { quoted: msg }
        );
      }
    } catch (err) {
      console.error("[اغنيه] خطأ:", err);
      return await reply({
        text: `❌ حدث خطأ أثناء تحميل الأغنية: ${err?.message || err}`
      });
    }
  }
};
