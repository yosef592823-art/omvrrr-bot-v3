import { jidNormalizedUser } from '@whiskeysockets/baileys'
import { db } from '../../database/db.js'
import config from '../../Corleone/settings.js'

const norm = (j) => (j ? jidNormalizedUser(String(j)) : '')

function extractDigits(jid) {
  return String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '')
}

function botMatchesJid(b, targetJid) {
  const targetNum = extractDigits(targetJid)
  if (b.jid && norm(b.jid) === targetJid) return true
  if (b.id?.startsWith('sub_') && b.id.slice(4) === targetNum) return true
  return false
}

async function resolveActualJid(jid, { sock, resolveLid }) {
  const normalized = norm(jid)
  if (!normalized) return ''
  if (!normalized.endsWith('@lid')) return normalized

  if (typeof resolveLid === 'function') {
    try {
      const resolved = await Promise.race([
        resolveLid(normalized),
        new Promise((r) => setTimeout(() => r(normalized), 2500)),
      ])
      const resNorm = norm(resolved)
      if (resNorm && !resNorm.endsWith('@lid')) return resNorm
    } catch (_) {}
  }

  const lidMapping = sock?.signalRepository?.lidMapping
  if (lidMapping && typeof lidMapping.getPNForLID === 'function') {
    try {
      const pn = await Promise.race([
        lidMapping.getPNForLID(normalized),
        new Promise((r) => setTimeout(() => r(null), 2500)),
      ])
      const pnNorm = norm(pn)
      if (pnNorm) return pnNorm
    } catch (_) {}
  }

  return normalized
}

function isConfigOwner(jidList) {
  const ownerNums = new Set()

  const addVal = (val) => {
    if (!val) return
    const d = extractDigits(val)
    if (d.length >= 7) ownerNums.add(d)
  }

  addVal(config?.owner)
  addVal(config?.ownerNumber)
  if (Array.isArray(config?.owners)) {
    for (const item of config.owners) addVal(item)
  }

  for (const j of jidList) {
    const d = extractDigits(j)
    if (d && ownerNums.has(d)) return true
  }
  return false
}

export default {
  name: ["اسم-البوت"],
  description: 'يغيّر اسم/تسمية بوت (رئيسي أو فرعي)',
  category: "البوتات الفرعية",
  ownerOnly: false,

  async run({ sock, from, msg, args, reply, sender, resolveLid }) {
    try {
      const rawSenderJid = norm(sender || msg?.key?.participant || '')
      const resolvedSenderJid = await resolveActualJid(rawSenderJid, { sock, resolveLid })
      const currentBotJid = norm(sock?.user?.id)
      const resolvedBotJid = await resolveActualJid(currentBotJid, { sock, resolveLid })

      const candidateJids = [rawSenderJid, resolvedSenderJid].filter(Boolean)

      const esOwnerGlobal =
        candidateJids.some((j) => {
          try {
            return Boolean(db?.hasRole?.(j, 'owner'))
          } catch (_) {
            return false
          }
        }) || isConfigOwner(candidateJids)

      const esMismoSubbot =
        (rawSenderJid && currentBotJid && rawSenderJid === currentBotJid) ||
        (resolvedSenderJid && resolvedBotJid && resolvedSenderJid === resolvedBotJid) ||
        (extractDigits(resolvedSenderJid) &&
          extractDigits(resolvedSenderJid) === extractDigits(resolvedBotJid))

      if (!esOwnerGlobal && !esMismoSubbot) {
        return await reply({ text: '❌ ليس لديك صلاحية لاستخدام هذا الأمر.' })
      }

      let rawMessage = msg.message
      if (rawMessage?.ephemeralMessage) rawMessage = rawMessage.ephemeralMessage.message

      const quotedContext = rawMessage?.extendedTextMessage?.contextInfo

      let targetBotJid = null
      const textoBruto = args.join(" ")

      if (esOwnerGlobal) {
        const mentioned = quotedContext?.mentionedJid || []
        const targetRaw = quotedContext?.participant || mentioned[0]

        if (targetRaw) {
          const resolvedTarget = await resolveActualJid(targetRaw, { sock, resolveLid })
          targetBotJid = resolvedTarget || norm(targetRaw)
        } else {
          targetBotJid = resolvedBotJid || currentBotJid
        }
      } else {
        targetBotJid = resolvedBotJid || currentBotJid
      }

      const nuevoNombre = textoBruto.replace(/@\d+/g, '').trim()

      if (!nuevoNombre) {
        return await reply({ text: '⚠️ حدّد الاسم الجديد للبوت (نص فقط).' })
      }

      const allBots = (() => {
        try {
          return db?.getAllBots?.() || []
        } catch (_) {
          return []
        }
      })()

      const esBotRegistrado = allBots.some((b) => botMatchesJid(b, targetBotJid))

      if (esOwnerGlobal && !esBotRegistrado && targetBotJid !== (resolvedBotJid || currentBotJid)) {
        return await reply({ text: '❌ المستخدم المحدّد غير مسجّل كبوت (رئيسي أو فرعي) في قاعدة البيانات.' })
      }

      db.setBot(targetBotJid, { label: nuevoNombre })

      const targetNum = extractDigits(targetBotJid)
      const textoConfirmacion = `✅ *تم تحديث الاسم بنجاح*\n\n🤖 *البوت:* @${targetNum}\n📝 *الاسم الجديد:* ${nuevoNombre}`

      await sock.sendMessage(
        from,
        {
          text: textoConfirmacion,
          mentions: targetBotJid ? [targetBotJid] : [],
        },
        { quoted: msg }
      )
    } catch (err) {
      console.error(err)
      await reply({ text: `❌ *خطأ:* ${err.message}` })
    }
  },
}