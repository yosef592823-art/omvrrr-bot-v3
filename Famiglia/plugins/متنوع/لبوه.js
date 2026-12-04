import fs from "fs";
import path from "path";

const FILE_CANDIDATES = [
  path.join(process.cwd(), "Famiglia", "Corleone", "data", "كيب بنات.txt"),
  path.join(process.cwd(), "Corleone", "data", "كيب بنات.txt"),
];

function loadLines() {
  for (const f of FILE_CANDIDATES) {
    if (fs.existsSync(f)) {
      return fs
        .readFileSync(f, "utf8")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    }
  }
  return [];
}

export default {
  name: ["لبوه"],
  description: "إرسال سطر عشوائي من ملف كيب بنات.txt",
  category: "تحفيل",
  ownerOnly: false,
  groupOnly: false,
  async run({ reply }) {
    const lines = loadLines();
    if (!lines.length) {
      return await reply({ text: "لم يتم العثور على أسطر داخل ملف كيب بنات.txt" });
    }
    const pick = lines[Math.floor(Math.random() * lines.length)];
    await reply({ text: pick });
  },
};