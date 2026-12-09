/**
 * 试验：组队面板截图 → RapidOCR → 模糊匹配在职成员
 * 用法：cd cloud/dev-server && node scripts/test-party-ocr.mjs [图片路径]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listMembers, loadEnvDefaultsFromRepo } from '../src/cloudMembers.js'
import { isRapidOcrAvailable, recognizeRapidItems } from '../src/ocr/rapidOcr.js'
import { parsePartyPanelItems } from '../src/ocr/parsePartyPanel.js'
import { matchPartyHitsToMembers } from '../src/ocr/matchPartyNames.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(root, '../..')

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
loadEnvDefaultsFromRepo()

const imgPath = path.resolve(
  process.argv[2] || path.join(repoRoot, '游戏截图', '职业色彩1.png'),
)

if (!fs.existsSync(imgPath)) {
  console.error('图片不存在:', imgPath)
  process.exit(1)
}

console.log('image', imgPath)
console.log('rapid available', await isRapidOcrAvailable())

const buf = fs.readFileSync(imgPath)
const { items, provider } = await recognizeRapidItems(buf)
const partyHits = parsePartyPanelItems(items)
console.log('provider', provider)
console.log('ocr names', partyHits.length)
for (const h of partyHits) {
  console.log(
    `  - ${h.rawText} → [${h.name}] trunc=${h.truncated} score=${h.score.toFixed(2)}`,
  )
}

const members = await listMembers({ sort: 'characterName', order: 'asc' })
console.log('active members', members.length)

const matched = matchPartyHitsToMembers(partyHits, members)
let ok = 0
let amb = 0
let miss = 0
for (const row of matched) {
  const flag =
    row.status === 'matched' ? 'OK' : row.status === 'ambiguous' ? 'AMB' : 'MISS'
  if (row.status === 'matched') ok += 1
  else if (row.status === 'ambiguous') amb += 1
  else miss += 1
  console.log(
    [
      flag,
      row.rawText,
      '→',
      row.characterName || '(无)',
      row.method || '-',
      `conf=${row.confidence}`,
      row.candidates?.length ? `cand=${row.candidates.join('|')}` : '',
    ]
      .filter(Boolean)
      .join(' '),
  )
}
console.log(`summary matched=${ok} ambiguous=${amb} unmatched=${miss} / ${matched.length}`)

// 未命中时：在「含已移出」全量里再扫一眼，便于判断是否只是不在职
const { default: tcb } = await import('@cloudbase/node-sdk').catch(() => ({ default: null }))
let leftHints = []
if (tcb && process.env.CLOUDBASE_ENV) {
  try {
    const app = tcb.init({
      env: process.env.CLOUDBASE_ENV,
      secretId: process.env.CLOUDBASE_SECRET_ID,
      secretKey: process.env.CLOUDBASE_SECRET_KEY,
    })
    const db = app.database()
    const all = []
    let offset = 0
    for (;;) {
      const res = await db.collection('members').skip(offset).limit(100).get()
      const rows = res.data || []
      all.push(...rows)
      if (rows.length < 100) break
      offset += 100
    }
    const brief = all.map((d) => ({
      id: d._id,
      characterName: d.characterName || '',
      pathway: d.pathway || '',
      status: d.status || '',
    }))
    for (const row of matched.filter((r) => r.status !== 'matched')) {
      const again = matchPartyHitsToMembers(
        [{ name: row.ocrName, truncated: row.truncated, rawText: row.rawText }],
        brief,
      )[0]
      if (again?.status === 'matched') {
        leftHints.push({
          ocr: row.rawText,
          hit: again.characterName,
          status: brief.find((b) => b.id === again.memberId)?.status || '',
          method: again.method,
        })
      }
    }
    if (leftHints.length) {
      console.log('hint (matched in full members incl. left):')
      for (const h of leftHints) {
        console.log(`  ${h.ocr} → ${h.hit} (${h.status}) via ${h.method}`)
      }
    }
  } catch (e) {
    console.warn('left-hint skipped', e?.message || e)
  }
}

const reportPath = path.join(path.dirname(imgPath), '_party_ocr_match.json')
fs.writeFileSync(
  reportPath,
  JSON.stringify(
    {
      image: imgPath,
      provider,
      hits: partyHits,
      matches: matched,
      leftHints,
      summary: { matched: ok, ambiguous: amb, unmatched: miss },
    },
    null,
    2,
  ),
  'utf8',
)
console.log('report', reportPath)
