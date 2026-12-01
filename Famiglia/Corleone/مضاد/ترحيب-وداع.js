export async function renderGodfatherCard() {
  return null;
}

export function resolveDisplayName({ pushName, number } = {}) {
  return pushName || number || "Guest";
}

export default {
  name: "ترحيب-وداع",
  flag: "welcome",

  async onJoin() {
    // تم تعطيل الترحيب
  },

  async onLeave() {
    // تم تعطيل الوداع
  },
};
