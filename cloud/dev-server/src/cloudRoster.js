/**
 * 云库 roster_schemes（管理端团队编组）
 * 产品：docs/团队编组.md
 */
import tcb from '@cloudbase/node-sdk'
import * as cloudMembers from './cloudMembers.js'

const COLLECTION = 'roster_schemes'
const MAX_SCHEMES = 10
const MAX_WARBANDS = 6
const SQUAD_COUNT = 5
const SLOTS_PER_SQUAD = 6
const DEFAULT_WARBAND_COUNT = 3
const WARBAND_LABELS = ['一团', '二团', '三团', '四团', '五团', '六团']

let app = null
let collectionsReady = false

function getDb() {
  if (!cloudMembers.isCloudMembersConfigured()) {
    throw Object.assign(new Error('未配置云开发密钥'), { status: 500 })
  }
  if (!app) {
    app = tcb.init({
      env: process.env.CLOUDBASE_ENV,
      secretId: process.env.CLOUDBASE_SECRET_ID,
      secretKey: process.env.CLOUDBASE_SECRET_KEY,
    })
  }
  return app.database()
}

async function ensureCollection() {
  if (collectionsReady) return
  try {
    await getDb().createCollection(COLLECTION)
  } catch (e) {
    const msg = String(e?.message || e || '')
    if (!/exist|已存在|RESOURCE_EXIST|DATABASE_COLLECTION_EXIST/i.test(msg)) {
      console.warn('[cloudRoster] createCollection', msg)
    }
  }
  collectionsReady = true
}

function err(message, status = 400) {
  return Object.assign(new Error(message), { status })
}

function nowIso() {
  return new Date().toISOString()
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function emptySquad() {
  return { slots: Array.from({ length: SLOTS_PER_SQUAD }, () => null) }
}

function emptyWarband(index) {
  return {
    id: newId('wb'),
    name: WARBAND_LABELS[index] || `团${index + 1}`,
    squads: Array.from({ length: SQUAD_COUNT }, () => emptySquad()),
  }
}

function defaultWarbands(count = DEFAULT_WARBAND_COUNT) {
  const n = Math.min(MAX_WARBANDS, Math.max(1, Number(count) || DEFAULT_WARBAND_COUNT))
  return Array.from({ length: n }, (_, i) => emptyWarband(i))
}

function cloneWarbands(warbands) {
  return (warbands || []).map((wb) => ({
    id: String(wb.id || newId('wb')),
    name: String(wb.name || ''),
    squads: Array.from({ length: SQUAD_COUNT }, (_, si) => {
      const src = wb.squads?.[si]
      const slots = Array.from({ length: SLOTS_PER_SQUAD }, (_, slot) => {
        const v = src?.slots?.[slot]
        return v == null || v === '' ? null : String(v)
      })
      return { slots }
    }),
  }))
}

function countAssigned(warbands) {
  let n = 0
  for (const wb of warbands || []) {
    for (const sq of wb.squads || []) {
      for (const id of sq.slots || []) {
        if (id) n += 1
      }
    }
  }
  return n
}

function collectMemberIds(warbands) {
  const ids = []
  for (const wb of warbands || []) {
    for (const sq of wb.squads || []) {
      for (const id of sq.slots || []) {
        if (id) ids.push(String(id))
      }
    }
  }
  return ids
}

function normalizeWarbands(raw) {
  if (!Array.isArray(raw) || raw.length < 1) throw err('至少保留 1 个团', 400)
  if (raw.length > MAX_WARBANDS) throw err(`最多 ${MAX_WARBANDS} 个团`, 400)
  const warbands = cloneWarbands(raw)
  for (const wb of warbands) {
    if (!wb.name.trim()) throw err('团名称不能为空', 400)
    if (!Array.isArray(wb.squads) || wb.squads.length !== SQUAD_COUNT) {
      throw err(`每个团须有 ${SQUAD_COUNT} 个小队`, 400)
    }
    for (const sq of wb.squads) {
      if (!Array.isArray(sq.slots) || sq.slots.length !== SLOTS_PER_SQUAD) {
        throw err(`每个小队须有 ${SLOTS_PER_SQUAD} 个号位`, 400)
      }
    }
  }
  const ids = collectMemberIds(warbands)
  const seen = new Set()
  for (const id of ids) {
    if (seen.has(id)) throw err('同一方案内成员不能重复入编', 400)
    seen.add(id)
  }
  return warbands
}

async function fetchAllSchemes() {
  await ensureCollection()
  const pageSize = 100
  let offset = 0
  const all = []
  for (;;) {
    const res = await getDb().collection(COLLECTION).skip(offset).limit(pageSize).get()
    const rows = res.data || []
    all.push(...rows)
    if (rows.length < pageSize) break
    offset += pageSize
  }
  return all
}

function toSummary(doc) {
  const warbands = cloneWarbands(doc.warbands)
  return {
    id: doc._id,
    name: String(doc.name || ''),
    isActive: Boolean(doc.isActive),
    warbandCount: warbands.length,
    assignedCount: countAssigned(warbands),
    capacity: warbands.length * SQUAD_COUNT * SLOTS_PER_SQUAD,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  }
}

async function loadActiveMembersMap() {
  const list = await cloudMembers.listMembers({ sort: 'powerScore', order: 'desc' })
  const map = new Map()
  for (const m of list) {
    // listMembers 已排除 left；编组只用在职
    if (m.status && m.status !== 'active') continue
    map.set(String(m.id), {
      id: String(m.id),
      characterName: String(m.characterName || ''),
      powerScore: Number(m.powerScore) || 0,
      pathway: String(m.pathway || ''),
      status: 'active',
    })
  }
  return map
}

function scrubWarbands(warbands, activeMap) {
  let changed = false
  const next = cloneWarbands(warbands)
  for (const wb of next) {
    for (const sq of wb.squads) {
      for (let i = 0; i < sq.slots.length; i++) {
        const id = sq.slots[i]
        if (id && !activeMap.has(id)) {
          sq.slots[i] = null
          changed = true
        }
      }
    }
  }
  return { warbands: next, changed }
}

function memberBrief(m) {
  return {
    id: m.id,
    characterName: m.characterName,
    powerScore: m.powerScore,
    pathway: m.pathway,
  }
}

function enrichScheme(doc, activeMap) {
  const { warbands } = scrubWarbands(doc.warbands, activeMap)
  const assigned = new Set(collectMemberIds(warbands))
  const unassigned = [...activeMap.values()]
    .filter((m) => !assigned.has(m.id))
    .sort((a, b) => b.powerScore - a.powerScore)
    .map(memberBrief)

  const members = {}
  for (const id of assigned) {
    const m = activeMap.get(id)
    if (m) members[id] = memberBrief(m)
  }

  return {
    id: doc._id,
    name: String(doc.name || ''),
    isActive: Boolean(doc.isActive),
    warbands,
    unassigned,
    members,
    assignedCount: assigned.size,
    capacity: warbands.length * SQUAD_COUNT * SLOTS_PER_SQUAD,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  }
}

export async function listSchemes() {
  const rows = await fetchAllSchemes()
  rows.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
  return rows.map(toSummary)
}

export async function getScheme(id) {
  await ensureCollection()
  const docId = String(id || '').trim()
  if (!docId) throw err('缺少方案 id', 400)
  let doc
  try {
    const res = await getDb().collection(COLLECTION).doc(docId).get()
    doc = Array.isArray(res.data) ? res.data[0] : res.data
    if (doc) doc = { _id: docId, ...doc }
  } catch {
    doc = null
  }
  if (!doc) throw err('方案不存在', 404)
  const activeMap = await loadActiveMembersMap()
  return enrichScheme(doc, activeMap)
}

export async function createScheme(payload = {}) {
  await ensureCollection()
  const existing = await fetchAllSchemes()
  if (existing.length >= MAX_SCHEMES) throw err(`最多 ${MAX_SCHEMES} 套方案`, 400)

  const copyFrom = payload.copyFrom ? String(payload.copyFrom).trim() : ''
  let warbands
  let name = String(payload.name || '').trim()

  if (copyFrom) {
    const src = existing.find((r) => r._id === copyFrom)
    if (!src) throw err('要复制的方案不存在', 404)
    warbands = cloneWarbands(src.warbands)
    if (!name) name = `${String(src.name || '方案')}（副本）`
  } else {
    warbands = defaultWarbands(DEFAULT_WARBAND_COUNT)
    if (!name) name = `方案 ${existing.length + 1}`
  }
  name = name.slice(0, 40)

  const now = nowIso()
  const id = newId('rs')
  const isFirst = existing.length === 0
  const row = {
    name,
    isActive: isFirst,
    warbands,
    createdAt: now,
    updatedAt: now,
  }
  await getDb().collection(COLLECTION).doc(id).set(row)
  const activeMap = await loadActiveMembersMap()
  return enrichScheme({ _id: id, ...row }, activeMap)
}

export async function updateScheme(id, payload = {}) {
  await ensureCollection()
  const docId = String(id || '').trim()
  if (!docId) throw err('缺少方案 id', 400)

  let prev
  try {
    const res = await getDb().collection(COLLECTION).doc(docId).get()
    const data = Array.isArray(res.data) ? res.data[0] : res.data
    if (!data) throw err('方案不存在', 404)
    prev = { _id: docId, ...data }
  } catch (e) {
    if (e.status) throw e
    throw err('方案不存在', 404)
  }

  const patch = { updatedAt: nowIso() }
  if (payload.name !== undefined) {
    const name = String(payload.name || '').trim()
    if (!name) throw err('方案名不能为空', 400)
    patch.name = name.slice(0, 40)
  }
  if (payload.warbands !== undefined) {
    const warbands = normalizeWarbands(payload.warbands)
    const activeMap = await loadActiveMembersMap()
    for (const mid of collectMemberIds(warbands)) {
      if (!activeMap.has(mid)) throw err(`成员不存在或已移出：${mid}`, 400)
    }
    patch.warbands = warbands
  }

  await getDb().collection(COLLECTION).doc(docId).update(patch)
  return getScheme(docId)
}

export async function activateScheme(id) {
  await ensureCollection()
  const docId = String(id || '').trim()
  if (!docId) throw err('缺少方案 id', 400)
  const rows = await fetchAllSchemes()
  const target = rows.find((r) => r._id === docId)
  if (!target) throw err('方案不存在', 404)

  const now = nowIso()
  for (const row of rows) {
    const want = row._id === docId
    if (Boolean(row.isActive) === want) continue
    await getDb().collection(COLLECTION).doc(row._id).update({
      isActive: want,
      updatedAt: now,
    })
  }
  return getScheme(docId)
}

export async function deleteScheme(id) {
  await ensureCollection()
  const docId = String(id || '').trim()
  if (!docId) throw err('缺少方案 id', 400)
  const rows = await fetchAllSchemes()
  const target = rows.find((r) => r._id === docId)
  if (!target) throw err('方案不存在', 404)

  await getDb().collection(COLLECTION).doc(docId).remove()

  const rest = rows.filter((r) => r._id !== docId)
  if (target.isActive && rest.length) {
    rest.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    const next = rest[0]
    await getDb().collection(COLLECTION).doc(next._id).update({
      isActive: true,
      updatedAt: nowIso(),
    })
  }
  return { id: docId, deleted: true }
}
