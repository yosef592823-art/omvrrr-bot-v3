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
const MAX_RESULTS = 10;
const SESSION_TTL_MS = 5 * 60 * 1000;

const searchSessions = new Map();

const AUDIO_APIS = [
  {
    name: "btch",
    url: "https://api.btch.biz/download/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: (d) => {
      const link = d?.data?.url || d?.data?.dl || d?.url;
      return link ? { url: link, title: d?.data?.title || d?.title } : null;
    },
  },
  {
    name: "vreden",
    url: "https://api.vreden.my.id/api/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: (d) => {
      const link = d?.result?.download?.url || d?.result?.url || d?.url;
      return link ? { url: link, title: d?.result?.title || d?.title } : null;
    },
  },
  {
    name: "alyacore",
    url: "https://api.alyacore.xyz/dl/fastytmp3",
    params: (ytUrl) => ({ url: ytUrl, key: "Duarte-zz12" }),
    extract: (d) => {
      const link = d?.data?.dl || d?.data?.url || d?.url;
      return link ? { url: link, title: d?.data?.title || d?.title } : null;
    },
  },
  {
    name: "siputzx",
    url: "https://api.siputzx.my.id/api/d/ytmp3",
    params: (ytUrl) => ({ url: ytUrl }),
    extract: (d) => {
      const link = d?.data?.dl || d?.data?.url || d?.url;
      return link ? { url: link, title: d?.data?.title || d?.title } : null;
    },
  },
];

function extractVideoId(input = "") {
  const m = String(input).match(ID_RE);
  return m ? m[1] : null;
}

function formatViews(views) {
  if (typeof views === "number" && Number.isFinite(views)) {
    return String(views);
  }
  const raw = String(views || "").trim();
  if (!raw) return "";
  const digits = raw.replace(/[^\d]/g, "");
  return digits || raw;
}

function normalizeVideoItem(v) {
  const videoId = v?.videoId || extractVideoId(v?.url || "") || "";
  const url = v?.url || (videoId ? `https://www.youtube.com/watch?v=${videoId}` : "");
  if (!videoId || !url) return null;

  return {
    videoId,
    title: String(v?.title || "مقطع صوتي").trim(),
    url,
    duration: v?.timestamp || "--:--",
    seconds: Number(v?.seconds || 0),
    author: String(v?.author?.name || v?.author || "غير معروف").trim(),
    views: formatViews(v?.views),
    thumbnail: v?.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
  };
}

async function resolveVideoById(vid) {
  try {
    const info = await yts({ videoId: vid });
    if (info) {
      return normalizeVideoItem({
        videoId: info.videoId || vid,
        title: info.title || "مقطع صوتي",
        url: info.url || `https://www.youtube.com/watch?v=${vid}`,
        timestamp: info.timestamp || "--:--",
        seconds: Number(info.seconds || 0),
        author: info.author?.name || "غير معروف",
        views: info.views,
        thumbnail: info.thumbnail || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
      });
    }
  } catch {}
  return null;
}

async function searchSongsCatalog(queryText = "", limit = MAX_RESULTS) {
  const cleanQuery = String(queryText || "").trim();
  if (!cleanQuery) return [];

  const queries = [cleanQuery, `${cleanQuery} اغنية`, `${cleanQuery} مهرجان`];
  const seenIds = new Set();
  const collected = [];

  for (const q of queries) {
    if (collected.length >= limit) break;
    try {
      const res = await yts(q);
      const rawVideos = Array.isArray(res?.videos) ? res.videos : [];
      for (const raw of rawVideos) {
        const item = normalizeVideoItem(raw);
        if (!item || seenIds.has(item.videoId)) continue;
        seenIds.add(item.videoId);
        collected.push(item);
        if (collected.length >= limit) break;
      }
    } catch {}
  }

  return collected;
}

function getSession(sessionKey) {
  const entry = searchSessions.get(sessionKey);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > SESSION_TTL_MS) {
    searchSessions.delete(sessionKey);
    return null;
  }
  return entry;
}

function saveSession(sessionKey, query, items) {
  searchSessions.set(sessionKey, {
    query,
    items,
    createdAt: Date.now(),
  });
}

function buildResultsListText(query, items) {
  const lines = [`*${query}*\n`];
  items.forEach((item, idx) => {
    const metaParts = [item.author];
    if (item.duration && item.duration !== "--:--") metaParts.push(item.duration);
    if (item.views) metaParts.push(item.views);
    lines.push(`${idx + 1}. ${item.title}`);
    lines.push(`${metaParts.join(" • ")}`);
  });
  lines.push("");
  lines.push("اختار الأغنية من الازرار أو اكتب رقمها");
  return lines.join("\n").trim();
}

async function fetchAudioLink(ytUrl) {
  for (const api of AUDIO_APIS) {
    try {
      const { data } = await axios.get(api.url, {
        params: api.params(ytUrl),
        timeout: 18000,
        headers: { "User-Agent": "Mozilla/5.0" },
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
    headers: { "User-Agent": "Mozilla/5.0" },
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

async function sendTrackAudio(sock, from, msg, meta, reply) {
  await reply({ text: `🎶 جاري تحميل: *${meta.title}*...` });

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
}

export default {
  name: ["اغنيه", "أغنية", "اغنية-صوت", "song"],
  description: "يبحث عن الأغاني ويعرض قائمة لاختيار رقمها ويرسل الملف الصوتي",
  category: "التحميل",

  async run({ sock, from, msg, args, text, sender, reply }) {
    const query = (Array.isArray(args) && args.length ? args.join(" ") : String(text || "")).trim();
    if (!query) {
      return await reply({ text: "❌ اكتب اسم الأغنية أو رابط يوتيوب، أو رقم الأغنية من القائمة." });
    }

    const sessionKey = `${from}:${sender || msg?.key?.participant || msg?.key?.remoteJid || "default"}`;

    try {
      const vid = extractVideoId(query);
      if (vid) {
        const directMeta = await resolveVideoById(vid);
        if (!directMeta?.url) return await reply({ text: "❌ لم يتم العثور على الأغنية." });
        await sendTrackAudio(sock, from, msg, directMeta, reply);
        return;
      }

      if (/^\d{1,2}$/.test(query)) {
        const idx = Number(query) - 1;
        const session = getSession(sessionKey);
        if (!session || !Array.isArray(session.items) || !session.items.length) {
          return await reply({ text: "❌ لا توجد قائمة بحث حالية. ابحث عن الأغنية أولاً." });
        }
        if (idx < 0 || idx >= session.items.length) {
          return await reply({ text: `❌ اختر رقماً صحيحاً من 1 إلى ${session.items.length}.` });
        }
        await sendTrackAudio(sock, from, msg, session.items[idx], reply);
        return;
      }

      const items = await searchSongsCatalog(query, MAX_RESULTS);
      if (!items.length) {
        return await reply({ text: "❌ لم يتم العثور على نتائج مطابقة." });
      }

      saveSession(sessionKey, query, items);
      const listText = buildResultsListText(query, items);
      await reply({ text: listText });
    } catch (err) {
      console.error("[اغنيه] خطأ:", err);
      return await reply({ text: `❌ فشل العملية: ${err?.message || err}` });
    }
  },
};