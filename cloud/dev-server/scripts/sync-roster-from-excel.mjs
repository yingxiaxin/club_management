/**
 * 【运营可复用】全量名册对账云库（见 docs/进度与交接.md「运营脚本：全量名册对账云库」）。
 *
 * 场景：用户已截全游戏成员列表并核对名册，要云库在职 = 名册、保留仍在册者微信绑定。
 * 行为：按角色名 upsert → 软移出不在名册的在职（会解绑）→ 写同步报告。
 *
 * 用法：cd cloud/dev-server && node scripts/sync-roster-from-excel.mjs
 * 数据源：../../成员列表截图/_ocr_roster.json（与 Excel 同源）
 * 前置：.env 配齐 CLOUDBASE_*；执行前须用户确认名册已人工核对。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  deleteMember,
  listMembers,
  loadEnvDefaultsFromRepo,
  upsertMembersByName,
} from '../src/cloudMembers.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const shotDir = path.resolve(root, '../../成员列表截图')
const rosterPath = path.join(shotDir, '_ocr_roster.json')
const reportPath = path.join(shotDir, `云库同步报告-${stampLocal()}.json`)

function loadDotEnv() {
  try {
    const envFile = path.resolve(root, '.env')
    if (!fs.existsSync(envFile)) return
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const t = line.trim()
      if (!t || t.startsWith('#')) continue
      const i = t.indexOf('=')
      if (i <= 0) continue
      const k = t.slice(0, i).trim()
      let v = t.slice(i + 1).trim().replace(/^['"]|['"]$/g, '')
      if (process.env[k] === undefined) process.env[k] = v
    }
  } catch {
    /* ignore */
  }
}

function stampLocal() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

/** Asia/Shanghai 日历日 YYYY-MM-DD */
function shanghaiDay(iso) {
  if (!iso) return ''
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(iso))
  } catch {
    return String(iso).slice(0, 10)
  }
}

loadDotEnv()
loadEnvDefaultsFromRepo()

if (!process.env.CLOUDBASE_ENV || !process.env.CLOUDBASE_SECRET_ID || !process.env.CLOUDBASE_SECRET_KEY) {
  console.error('缺少 CLOUDBASE_ENV / SECRET_ID / SECRET_KEY')
  process.exit(1)
}
if (!fs.existsSync(rosterPath)) {
  console.error('缺少名册 JSON:', rosterPath)
  process.exit(1)
}

const roster = JSON.parse(fs.readFileSync(rosterPath, 'utf8'))
const rows = (roster.rows || [])
  .map((r) => ({
    characterName: String(r.characterName || '').trim(),
    title: String(r.title || '').trim() || '成员',
    pathway: String(r.pathway || '').trim() || '未填写',
    level: Number(r.level) || 0,
    powerScore: Number(r.powerScore) || 0,
    fashionScore: Number(r.fashionScore) || 0,
    selected: true,
  }))
  .filter((r) => r.characterName)

const nameSet = new Set(rows.map((r) => r.characterName))
const today = shanghaiDay(new Date().toISOString())
const jobId = `roster-sync-${today}`

console.log(`[sync] 今日(上海)=${today} 名册=${rows.length} 人`)
console.log('[sync] 1/2 upsert…')
const upserted = await upsertMembersByName(rows, { ocrJobId: jobId })
console.log(
  `[sync] upsert 完成：新增 ${upserted.created.length}，更新 ${upserted.updated.length}，跳过 ${upserted.skipped.length}`,
)

const active = await listMembers({ sort: 'powerScore', order: 'desc' })
// 名册为权威：upsert 后「今天未更新」≈ 角色名不在本次名册（避免仅按日期误伤）
const toLeave = active.filter((m) => !nameSet.has(String(m.characterName || '').trim()))
const staleToday = active.filter((m) => {
  const inRoster = nameSet.has(String(m.characterName || '').trim())
  return inRoster && shanghaiDay(m.updatedAt) !== today
})
if (staleToday.length) {
  console.warn(
    `[sync] 警告：名册内仍有 ${staleToday.length} 人 updatedAt 不是今天（upsert 可能未写上）:`,
    staleToday.map((m) => m.characterName).join(', '),
  )
}

console.log(`[sync] 在职 ${active.length}；将移出 ${toLeave.length}：`)
for (const m of toLeave) {
  console.log(
    `  - ${m.characterName}\t更新日=${shanghaiDay(m.updatedAt) || '?'}\t绑定=${m.boundOpenid ? '是' : '否'}`,
  )
}

console.log('[sync] 2/2 软移出…')
const left = []
for (const m of toLeave) {
  const after = await deleteMember(m.id)
  left.push({
    id: m.id,
    characterName: m.characterName,
    hadBind: Boolean(m.boundOpenid),
    updatedAtBefore: m.updatedAt || null,
  })
  console.log(`  已移出 ${after.characterName}`)
}

const activeAfter = await listMembers({ sort: 'powerScore', order: 'desc' })
const report = {
  at: new Date().toISOString(),
  todayShanghai: today,
  rosterCount: rows.length,
  upsert: {
    created: upserted.created.map((m) => m.characterName),
    updated: upserted.updated.map((m) => m.characterName),
    skipped: upserted.skipped,
  },
  removed: left,
  activeAfterCount: activeAfter.length,
  activeAfterNames: activeAfter.map((m) => m.characterName),
}

fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
console.log('[sync] 完成后在职', activeAfter.length)
console.log('[sync] 报告', reportPath)

if (activeAfter.length !== rows.length) {
  console.warn(
    `[sync] 警告：完成后在职 ${activeAfter.length} ≠ 名册 ${rows.length}，请核对报告`,
  )
}
