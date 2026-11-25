import axios from "axios";
import yts from "yt-search";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
let ytdl = null;
try {
  const m = require("@distube/ytdl-core");
  ytdl =
    typeof m === "function"
      ? m
      : typeof m?.default === "function"
      ? m.default
      : typeof m?.ytdl === "function"
      ? m.ytdl
      : null;
} catch {}

const ID_RE = /(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/|v\/))([\w-]{11})/i;
const LIMIT_MB = 60;
const FAST_API_TIMEOUT_MS = 15000;
const FAST_DL_TIMEOUT_MS = 35000;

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
    d?.response?.url,
    d?.response?.dl,
    d?.response?.link,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && /^https?:\/\//i.test(c.trim())) {
      return c.trim();
    }
  }
  return "";
}

function pickTitleFromPayload(d) {
  if (!d || typeof d !== "object") return "";
  return String(
    d?.title ||
      d?.data?.title ||
      d?.result?.title ||
      d?.result?.download?.title ||
      d?.response?.title ||
      ""
  ).trim();
}

function makeStandardExtractor(extraFn) {
  return (d) => {
    if (typeof extraFn === "function") {
      const custom = extraFn(d);
      if (custom?.url) return custom;
    }
    const url = pickUrlFromPayload(d);
    if (!url) return null;
    return { url, title: pickTitleFromPayload(d) };
  };
}

const AUDIO_APIS = [
  {
    name: "btch",
    url: "https://api.btch.biz/download/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: makeStandardExtractor((d) => {
      const link = d?.data?.url || d?.data?.dl || d?.url;
      return link ? { url: link, title: d?.data?.title || d?.title } : null;
    }),
  },
  {
    name: "vreden",
    url: "https://api.vreden.my.id/api/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: makeStandardExtractor((d) => {
      const link = d?.result?.download?.url || d?.result?.url || d?.url;
      return link ? { url: link, title: d?.result?.title || d?.title } : null;
    }),
  },
  {
    name: "alyacore",
    url: "https://api.alyacore.xyz/dl/fastytmp3",
    params: (ytUrl) => ({ url: ytUrl, key: "Duarte-zz12" }),
    extract: makeStandardExtractor((d) => {
      const link = d?.data?.dl || d?.data?.url || d?.url;
      return link ? { url: link, title: d?.data?.title || d?.title } : null;
    }),
  },
  {
    name: "siputzx",
    url: "https://api.siputzx.my.id/api/d/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: makeStandardExtractor((d) => {
      const link = d?.data?.dl || d?.data?.url || d?.url;
      return link ? { url: link, title: d?.data?.title || d?.title } : null;
    }),
  },
  {
    name: "vreden_v2",
    url: "https://api.vreden.my.id/api/v1/download/youtube/audio",
    params: (ytUrl) => ({ url: ytUrl, quality: "128" }),
    extract: makeStandardExtractor(),
  },
  {
    name: "siputzx_yta",
    url: "https://api.siputzx.my.id/api/d/yta",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: makeStandardExtractor(),
  },
  {
    name: "btch_yta",
    url: "https://api.btch.biz/download/yta",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: makeStandardExtractor(),
  },
  {
    name: "delirius_ytmp3",
    url: "https://api.delirius.store/download/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: makeStandardExtractor(),
  },
  {
    name: "ryzendesu_ytmp3",
    url: "https://api.ryzendesu.vip/api/downloader/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: makeStandardExtractor(),
  },
  {
    name: "lolhuman_ytmp3",
    url: "https://api.lolhuman.xyz/api/ytaudio",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: makeStandardExtractor(),
  },
  {
    name: "zenzxz_ytmp3",
    url: "https://api.zenzxz.my.id/api/downloader/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: makeStandardExtractor(),
  },
  {
    name: "neoxr_ytmp3",
    url: "https://api.neoxr.eu/api/youtube",
    params: (ytUrl) => ({ url: ytUrl, type: "mp3", quality: "128kbps" }),
    extract: makeStandardExtractor(),
  },
  {
    name: "dikaardnt_ytmp3",
    url: "https://api.dikaardnt.com/api/download/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: makeStandardExtractor(),
  },
  {
    name: "agatz_ytmp3",
    url: "https://api.agatz.xyz/api/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: makeStandardExtractor(),
  },
  {
    name: "itzpire_ytmp3",
    url: "https://itzpire.com/download/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: makeStandardExtractor(),
  },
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
          thumbnail: info.thumbnail || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
        };
      }
    } catch {}
  }

  const searchRes = await yts(cleanQuery);
  const firstVideo =
    Array.isArray(searchRes?.videos) && searchRes.videos.length ? searchRes.videos[0] : null;
  if (!firstVideo) return null;

  return {
    videoId: firstVideo.videoId || extractVideoId(firstVideo.url) || "",
    title: firstVideo.title || cleanQuery,
    url:
      firstVideo.url ||
      (firstVideo.videoId ? `https://www.youtube.com/watch?v=${firstVideo.videoId}` : ""),
    duration: firstVideo.timestamp || "غير معروف",
    seconds: Number(firstVideo.seconds || 0),
    author: firstVideo.author?.name || "غير معروف",
    thumbnail:
      firstVideo.thumbnail ||
      (firstVideo.videoId ? `https://i.ytimg.com/vi/${firstVideo.videoId}/hqdefault.jpg` : null),
  };
}

async function downloadAudioBuffer(dlUrl) {
  const res = await axios.get(dlUrl, {
    responseType: "arraybuffer",
    timeout: FAST_DL_TIMEOUT_MS,
    maxRedirects: 6,
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  const buf = Buffer.from(res.data);
  if (!buf || buf.length < 1024) throw new Error("الملف الصوتي فارغ");

  const sizeMb = buf.length / (1024 * 1024);
  if (sizeMb > LIMIT_MB) throw new Error(`حجم المقطع كبير جداً (${sizeMb.toFixed(1)} MB)`);
  return buf;
}

async function fetchFastAudio(ytUrl) {
  for (const api of AUDIO_APIS) {
    try {
      const { data } = await axios.get(api.url, {
        params: api.params(ytUrl),
        timeout: FAST_API_TIMEOUT_MS,
        headers: { "User-Agent": "Mozilla/5.0" },
      });
      const parsed = api.extract(data);
      if (parsed?.url) {
        try {
          const buf = await downloadAudioBuffer(parsed.url);
          return { buffer: buf, title: parsed.title || "" };
        } catch {}
      }
    } catch {}
  }
  return null;
}

async function downloadViaYtdlFallback(ytUrl) {
  if (typeof ytdl !== "function") throw new Error("مكتبة ytdl غير متاحة كدالة في هذه البيئة");
  const stream = ytdl(ytUrl, {
    filter: "audioonly",
    quality: "highestaudio",
    highWaterMark: 1 << 25,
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
  description: "يبحث عن أغنية من يوتيوب ويرسل الملف الصوتي بسرعة",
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

      const fastRes = await fetchFastAudio(meta.url);
      if (fastRes?.buffer) {
        finalTitle = fastRes.title || finalTitle;
        audioBuf = fastRes.buffer;
      } else {
        audioBuf = await downloadViaYtdlFallback(meta.url);
      }

      const safeTitle = finalTitle.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 50);

      await sock.sendMessage(
        from,
        {
          audio: audioBuf,
          mimetype: "audio/mpeg",
          ptt: false,
          fileName: `${safeTitle}.mp3`,
        },
        { quoted: msg }
      );
    } catch (err) {
      console.error("[اغنيه] خطأ:", err);
      return await reply({ text: `❌ فشل التحميل: ${err?.message || err}` });
    }
  },
};