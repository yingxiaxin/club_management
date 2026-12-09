/**
 * 按活动标题清空 activity_attendance（仅匹配场次，不清其它）。
 * 用法：cd cloud/dev-server && node scripts/clear-attendance-by-title.mjs "12.12四方"
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import tcb from '@cloudbase/node-sdk'
import * as cloudActivities from '../src/cloudActivities.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const needle = String(process.argv[2] || '').trim()
if (!needle) {
  console.error('用法: node scripts/clear-attendance-by-title.mjs "<活动标题关键字>"')
  process.exit(1)
}

function loadDotEnv() {
  const envFile = path.resolve(root, '.env')
  if (!fs.existsSync(envFile)) return
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const i = t.indexOf('=')
    if (i <= 0) continue
    const k = t.slice(0, i).trim()
    const v = t.slice(i + 1).trim().replace(/^['"]|['"]$/g, '')
    if (process.env[k] === undefined) process.env[k] = v
  }
}

async function fetchAllAttendance(db) {
  const pageSize = 100
  let offset = 0
  const all = []
  for (;;) {
    const res = await db.collection('activity_attendance').skip(offset).limit(pageSize).get()
    const rows = res.data || []
    all.push(...rows)
    if (rows.length < pageSize) break
    offset += pageSize
  }
  return all
}

loadDotEnv()

const list = await cloudActivities.listActivities({ q: needle })
const hits = (list || []).filter((a) => String(a.title || '').includes(needle))
console.log(
  '[match activities]',
  hits.map((a) => ({ id: a.id, title: a.title, status: a.status })),
)
if (!hits.length) {
  console.error(`未找到标题含「${needle}」的活动`)
  process.exit(1)
}

const app = tcb.init({
  env: process.env.CLOUDBASE_ENV,
  secretId: process.env.CLOUDBASE_SECRET_ID,
  secretKey: process.env.CLOUDBASE_SECRET_KEY,
})
const db = app.database()
const allAtt = await fetchAllAttendance(db)
const ids = new Set(hits.map((a) => String(a.id)))
const targets = allAtt.filter(
  (d) => ids.has(String(d.activityId || '')) || ids.has(String(d._id || '').split('__')[0]),
)
console.log(
  '[targets]',
  targets.map((d) => ({
    _id: d._id,
    activityId: d.activityId,
    marks: (d.marks || []).length,
    schemaVersion: d.schemaVersion,
  })),
)

let removed = 0
for (const d of targets) {
  const id = d._id
  await db.collection('activity_attendance').doc(id).remove()
  removed += 1
  console.log('[removed]', id)
}
console.log(`[done] removed ${removed} / scanned ${allAtt.length}`)
