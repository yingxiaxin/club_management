/**
 * 按角色名关键字查成员（含已移出）。
 * 用法：cd cloud/dev-server && node scripts/find-member-by-name.mjs 沁
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import tcb from '@cloudbase/node-sdk'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const needle = String(process.argv[2] || '').trim()
if (!needle) {
  console.error('用法: node scripts/find-member-by-name.mjs "<关键字>"')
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

loadDotEnv()
const app = tcb.init({
  env: process.env.CLOUDBASE_ENV,
  secretId: process.env.CLOUDBASE_SECRET_ID,
  secretKey: process.env.CLOUDBASE_SECRET_KEY,
})
const db = app.database()

const pageSize = 100
let offset = 0
const all = []
for (;;) {
  const res = await db.collection('members').skip(offset).limit(pageSize).get()
  const rows = res.data || []
  all.push(...rows)
  if (rows.length < pageSize) break
  offset += pageSize
}

const hits = all.filter((m) => String(m.characterName || '').includes(needle))
console.log(
  JSON.stringify(
    hits.map((m) => ({
      _id: m._id,
      characterName: m.characterName,
      status: m.status,
      pathway: m.pathway,
      boundOpenid: m.boundOpenid ? '(bound)' : '',
      updatedAt: m.updatedAt,
    })),
    null,
    2,
  ),
)
console.log(`[scanned] ${all.length} members, hits ${hits.length}`)
