import { loadPlugins, watchPlugins } from "./Famiglia/Corleone/pluginLoader.js";
import { createConnection } from "./Famiglia/Corleone/connection.js";

process.on("unhandledRejection", (err) => {
  console.error("[UNHANDLED REJECTION]", err);
});

process.on("uncaughtException", (err) => {
  console.error("[UNCAUGHT EXCEPTION]", err);
});

async function main() {
  await loadPlugins();
  watchPlugins();
  await createConnection({ botLabel: "MAIN" });
}

main().catch((err) => {
  console.error("[MAIN STARTUP ERROR]", err);
  process.exit(1);
});
