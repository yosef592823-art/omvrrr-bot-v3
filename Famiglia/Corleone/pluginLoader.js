import { readdirSync, watch, existsSync, statSync } from "fs";
import path from "path";
import { pathToFileURL } from "url";
import { log } from "./logger.js";

const plugins = new Map();
const PLUGINS_DIR = path.resolve("./Famiglia/plugins");
const watchTimers = new Map();
const sections = new Map();
const MAX_CONCURRENCY = 6;
const PER_PLUGIN_TIMEOUT_MS = 5000;

function importWithTimeout(url, ms, label) {
  return Promise.race([
    import(url),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Timeout after ${ms}ms importing ${label}`)), ms)
    ),
  ]);
}

async function runPool(items, worker, limit = MAX_CONCURRENCY) {
  const queue = [...items];
  const runners = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      if (item !== undefined) await worker(item);
    }
  });
  await Promise.all(runners);
}

export async function loadPlugins() {
  plugins.clear();
  sections.clear();
  console.log("[PLUGINS] Scanning directory:", PLUGINS_DIR);
  await loadDir(PLUGINS_DIR);
  const unique = new Set(plugins.values());
  log.ok(`تم تحميل الإضافات: ${unique.size} أمر (${plugins.size} اسم)`);
}

async function loadDir(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    console.warn("[PLUGINS] Cannot read dir:", dir, e.message);
    return;
  }

  const dirs = [];
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) dirs.push(full);
    else if (entry.name.endsWith(".js")) files.push(full);
  }

  await runPool(dirs, loadDir);
  await runPool(files, loadPlugin);
}

async function loadPlugin(filePath) {
  const relName = path.relative(PLUGINS_DIR, filePath);
  try {
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) return;
    console.log("[PLUGINS] Loading:", relName);
    const url = pathToFileURL(filePath).href + `?t=${Date.now()}`;
    const mod = await importWithTimeout(url, PER_PLUGIN_TIMEOUT_MS, relName);
    if (!mod.default?.name || !mod.default?.run) {
      log.warn(`إضافة بلا بنية صحيحة: ${filePath}`);
      return;
    }
    for (const [key, val] of plugins.entries()) {
      if (val === mod.default) plugins.delete(key);
    }
    sections.set(mod.default, sectionOf(filePath));
    const names = Array.isArray(mod.default.name) ? mod.default.name : [mod.default.name];
    for (const n of names) plugins.set(String(n).toLowerCase(), mod.default);
  } catch (e) {
    log.error(`خطأ في تحميل ${filePath}: ${e.message}`);
  }
}

export function watchPlugins() {
  if (process.platform === "linux" && process.env.RAILWAY_ENVIRONMENT) {
    log.info("تعطيل المراقبة التكرارية على Railway لتقليل ضغط الملفات");
    return;
  }
  try {
    watch(PLUGINS_DIR, { recursive: true }, (event, filename) => {
      if (!filename || !filename.endsWith(".js")) return;
      const fullPath = path.resolve(PLUGINS_DIR, filename);
      if (watchTimers.has(fullPath)) clearTimeout(watchTimers.get(fullPath));
      const timer = setTimeout(async () => {
        watchTimers.delete(fullPath);
        if (!existsSync(fullPath)) {
          log.info(`حُذفت إضافة: ${filename}`);
          await loadPlugins();
          return;
        }
        log.info(`تحديث إضافة: ${filename}`);
        await loadPlugin(fullPath);
      }, 300);
      watchTimers.set(fullPath, timer);
    });
    log.info("التحديث المباشر للإضافات مُفعّل");
  } catch (e) {
    log.warn(`تعذّر تفعيل التحديث المباشر: ${e.message}`);
  }
}

export function getPlugins() {
  return plugins;
}

export function getPluginSection(plugin) {
  return sections.get(plugin) || null;
}

function sectionOf(filePath) {
  const rel = path.relative(PLUGINS_DIR, filePath);
  const parts = rel.split(path.sep);
  return parts.length > 1 ? parts.slice(0, -1).join("/") : null;
}