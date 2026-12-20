import path from "path";
import { loadPlugins, watchPlugins } from "./Famiglia/Corleone/pluginLoader.js";
import { createConnection } from "./Famiglia/Corleone/connection.js";

console.log("[BOOT] Starting index.js...");

process.on("unhandledRejection", (err) => {
  console.error("[UNHANDLED REJECTION]", err);
});

process.on("uncaughtException", (err) => {
  console.error("[UNCAUGHT EXCEPTION]", err);
});

const sessionId = process.env.SESSION_ID || "main";
const sessionDir = process.env.SESSION_DIR
  ? path.resolve(process.env.SESSION_DIR)
  : path.resolve("sessions", sessionId);
const isSpawnedChild = Boolean(process.env.SESSION_DIR || process.env.SESSION_ID);

console.log("[BOOT] Session:", { sessionId, sessionDir, isSpawnedChild });

if (!isSpawnedChild) {
  await import("./pair-web.js");
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Timeout after ${ms}ms in ${label}`)), ms)
    ),
  ]);
}

async function main() {
  console.log("[STEP 1] Loading plugins...");
  try {
    await withTimeout(loadPlugins(), 15000, "loadPlugins");
    console.log("[STEP 1 DONE] Plugins loaded.");
  } catch (e) {
    console.error("[LOAD PLUGINS ERROR]", e);
  }

  if ((!isSpawnedChild || sessionId === "main") && process.env.DISABLE_WATCH !== "1") {
    console.log("[STEP 2] Starting watchPlugins...");
    try {
      watchPlugins();
      console.log("[STEP 2 DONE] watchPlugins started.");
    } catch (e) {
      console.error("[WATCH PLUGINS ERROR]", e);
    }
  } else {
    console.log("[STEP 2 SKIPPED] watchPlugins skipped.");
  }

  console.log("[STEP 3] Creating WhatsApp connection...");
  await createConnection({
    botLabel: sessionId === "main" ? "MAIN" : `+${sessionId}`,
    sessionId,
    sessionDir,
  });
}

main().catch((err) => {
  console.error("[MAIN STARTUP ERROR]", err);
  process.exit(1);
});