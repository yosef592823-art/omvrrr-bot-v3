import config from "./settings.js";
import { log } from "./logger.js";
import { getPlugins } from "./pluginLoader.js";
import { db } from "../database/db.js";
import { runAntifeatures, runAllUsersAntifeatures } from "./مضاد/index.js";
import { handleCommandXp } from "./xp.js";
import { announceLevelUp } from "./levelCard.js";
import { claimOnce, getLiveSock } from "./subbotManager.js";
import { extractButtonId } from "./buttons.js";

const GROUP_TTL = 10 * 60 * 1000;
const groupCache = new Map();
export async function handleMessage() {}
export function registerGroupCacheEvents() {}