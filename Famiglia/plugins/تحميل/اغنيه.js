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
const API_TIMEOUT_MS = 35000;
const RETRIES_PER_API = 2;

const searchSessions = new Map();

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
  const lines = [
    `┏━━━━━━━━━━━━━━━━━━━━━━┓`,
    `   🎧 *${query}*`,
    `┗━━━━━━━━━━━━━━━━━━━━━━┛`,
    ``,
  ];

  items.forEach((item, idx) => {
    const metaParts = [`🎤 ${item.author}`];
    if (item.duration && item.duration !== "--:--") metaParts.push(`⏱️ ${item.duration}`);
    if (item.views) metaParts.push(`👁️ ${item.views}`);

    lines.push(`┌─〔 *${idx + 1}* 〕───────────────┐`);
    lines.push(`│ 🎵 *${item.title}*`);
    lines.push(`│ ${metaParts.join(" • ")}`);
    lines.push(`└────────────────────────┘`);
    lines.push(``);
  });

  lines.push(`┏━━━━━━━━━━━━━━━━━━━━━━┓`);
  lines.push(`   🔢 *اكتب رقم الأغنية للتحميل*`);
  lines.push(`   مثال: *.اغنيه 1*`);
  lines.push(`┗━━━━━━━━━━━━━━━━━━━━━━┛`);

  return lines.join("\n").trim();
}

async function downloadAudioBuffer(dlUrl) {
  const res = await axios.get(dlUrl, {
    responseType: "arraybuffer",
    timeout: 90000,
    maxRedirects: 10,
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
    },
  });
  const buf = Buffer.from(res.data);
  if (!buf || buf.length < 1024) throw new Error("الملف الصوتي فارغ");

  const sizeMb = buf.length / (1024 * 1024);
  if (sizeMb > LIMIT_MB) throw new Error(`حجم المقطع كبير جداً (${sizeMb.toFixed(1)} MB)`);
  return buf;
}

async function fetchFromAllApisWithRetry(ytUrl) {
  for (const api of AUDIO_APIS) {
    for (let attempt = 1; attempt <= RETRIES_PER_API; attempt++) {
      try {
        const { data } = await axios.get(api.url, {
          params: api.params(ytUrl),
          timeout: API_TIMEOUT_MS,
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
          },
        });
        const parsed = api.extract(data);
        if (parsed?.url) {
          try {
            const buf = await downloadAudioBuffer(parsed.url);
            return { buffer: buf, title: parsed.title || "", source: api.name };
          } catch (dlErr) {
            console.error(`[اغنيه:${api.name}#${attempt}] فشل تنزيل الرابط:`, dlErr?.message || dlErr);
          }
        }
      } catch (err) {
        console.error(`[اغنيه:${api.name}#${attempt}] معلق أو فشل:`, err?.message || err);
      }
      if (attempt < RETRIES_PER_API) {
        await sleep(1200 * attempt);
      }
    }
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

async function sendTrackAudio(sock, from, msg, meta, reply) {
  await reply({ text: `🎶 جاري تحميل: *${meta.title}* (قد يستغرق بعض الوقت لتجربة المصادر المتاحة)...` });

  let audioBuf = null;
  let finalTitle = meta.title || "song";

  const apiResult = await fetchFromAllApisWithRetry(meta.url);
  if (apiResult?.buffer) {
    finalTitle = apiResult.title || finalTitle;
    audioBuf = apiResult.buffer;
  } else {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        audioBuf = await downloadViaYtdlFallback(meta.url);
        if (audioBuf) break;
      } catch (ytErr) {
        console.error(`[اغنيه:ytdl#${attempt}] فشل:`, ytErr?.message || ytErr);
        await sleep(1500);
      }
    }
  }

  if (!audioBuf) {
    await reply({
      text: `⏳ المصادر الصوتية حالياً بطيئة أو معلقة، جاري المحاولة مرة أخرى تلقائياً...`,
    });
    const secondPass = await fetchFromAllApisWithRetry(meta.url);
    if (secondPass?.buffer) {
      finalTitle = secondPass.title || finalTitle;
      audioBuf = secondPass.buffer;
    } else if (typeof ytdl === "function") {
      try {
        audioBuf = await downloadViaYtdlFallback(meta.url);
      } catch {}
    }
  }

  if (!audioBuf) {
    return await reply({
      text: `⚠️ جميع المصادر كانت بطيئة أو مشغولة حالياً ولم تكتمل، جرّب إرسال الأمر مرة أخرى بعد قليل.`,
    });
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
  description: "يبحث عن الأغاني ويعرض قائمة منظمة لاختيار رقمها ويرسل الملف الصوتي",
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
      return await reply({
        text: `⚠️ حدث تأخير مؤقت أثناء معالجة الطلب، أعد المحاولة بعد قليل.`,
      });
    }
  },
};