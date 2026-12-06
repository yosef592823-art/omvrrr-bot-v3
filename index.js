import express from "express";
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

const app = express();
const PORT = Number(process.env.PORT || 8080);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get("/", (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>صفحة ربط البوت</title>
      <style>
        body { font-family: Arial, sans-serif; background: #111318; color: #fff; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; }
        .card { background: #1b1f27; padding: 24px; border-radius: 12px; width: 100%; max-width: 380px; box-shadow: 0 10px 30px rgba(0,0,0,.4); }
        h2 { margin-top: 0; font-size: 20px; }
        input { width: 100%; padding: 10px; margin: 12px 0; border-radius: 8px; border: 1px solid #333; background: #0f1116; color: #fff; box-sizing: border-box; }
        button { width: 100%; padding: 10px; border: none; border-radius: 8px; background: #22c55e; color: #0b110d; font-weight: bold; cursor: pointer; }
        #msg { margin-top: 12px; font-size: 14px; color: #93c5fd; white-space: pre-wrap; }
      </style>
    </head>
    <body>
      <div class="card">
        <h2>ربط حساب واتساب</h2>
        <form id="pairForm">
          <input type="text" id="phone" name="phone" placeholder="مثال: 201012345678" required />
          <button type="submit">إرسال طلب الربط</button>
        </form>
        <div id="msg"></div>
      </div>
      <script>
        document.getElementById("pairForm").addEventListener("submit", async (e) => {
          e.preventDefault();
          const phone = document.getElementById("phone").value.trim();
          const msg = document.getElementById("msg");
          msg.textContent = "جاري إرسال الطلب...";
          const res = await fetch("/pair", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phone })
          });
          const data = await res.json();
          msg.textContent = data.message || "تم الإرسال";
        });
      </script>
    </body>
    </html>
  `);
});

app.post("/pair", (req, res) => {
  const phone = String(req.body.phone || "").replace(/\D/g, "");
  if (!phone) {
    return res.status(400).json({ message: "أدخل رقم هاتف صحيح" });
  }
  console.log("[WEB PAIR REQUEST] Phone:", phone);
  res.json({ message: "تم استلام الرقم: " + phone + " — راجع Deploy Logs في Railway" });
});

if (!isSpawnedChild) {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[WEB] Server running on port ${PORT}`);
  });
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