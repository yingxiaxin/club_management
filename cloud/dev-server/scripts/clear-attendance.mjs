/**
 * 清空 activity_attendance（含旧二态），点名按新三态规则重记前执行。
 * 用法：cd cloud/dev-server && node scripts/clear-attendance.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as cloudAttendance from '../src/cloudAttendance.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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

loadDotEnv()
const result = await cloudAttendance.clearAllAttendanceDocs()
console.log(`[clear-attendance] removed ${result.removed}/${result.total}`)
