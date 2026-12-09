/**
 * 场次点名 activity_attendance（P3-board-b · schemaVersion 2）
 * 约定：docs/P3出勤与个人中心.md §2.2
 */
import tcb from '@cloudbase/node-sdk'
import { createRequire } from 'module'
import * as cloudMembers from './cloudMembers.js'
import * as cloudActivities from './cloudActivities.js'
import * as cloudRsvps from './cloudRsvps.js'

const require = createRequire(import.meta.url)
const { resolveOccurrence } = require('../../functions/memberApi/scheduleMatch.js')

const ATTENDANCE = 'activity_attendance'
const SAVED_MARKS = new Set(['present', 'leave', 'absent'])
const ALL_MARKS = new Set(['present', 'leave', 'absent', 'pending'])

let app = null
let collectionReady = false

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

function err(message, status = 400) {
  return Object.assign(new Error(message), { status })
}

function toClient(doc) {
  if (!doc) return null
  const { _id, _openid, ...rest } = doc
  return { id: _id, ...rest }
}

function attendanceDocId(activityId, dateKey) {
  return `${String(activityId)}__${String(dateKey)}`
}

function shanghaiYmd(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

function addCalendarDays(ymd, delta) {
  const [y, m, d] = String(ymd).split('-').map(Number)
  const ms = Date.UTC(y, m - 1, d + delta)
  const x = new Date(ms)
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}-${String(x.getUTCDate()).padStart(2, '0')}`
}

async function ensureAttendanceCollection() {
  if (collectionReady) return
  const db = getDb()
  try {
    const res = await db.createCollection(ATTENDANCE)
    if (res && res.code && !/exist|已存在|RESOURCE_EXIST/i.test(String(res.code + res.message))) {
      console.warn('[cloudAttendance] createCollection', res.code, res.message)
    }
  } catch (e) {
    const msg = String(e?.message || e || '')
    if (!/exist|已存在|RESOURCE_EXIST|DATABASE_COLLECTION_EXIST/i.test(msg)) {
      console.warn('[cloudAttendance] createCollection', msg)
    }
  }
  collectionReady = true
}

async function fetchAll(collection, where = null) {
  const db = getDb()
  const pageSize = 100
  let offset = 0
  const all = []
  for (;;) {
    let query = db.collection(collection)
    if (where) query = query.where(where)
    const res = await query.skip(offset).limit(pageSize).get()
    const rows = (res.data || []).map(toClient)
    all.push(...rows)
    if (rows.length < pageSize) break
    offset += pageSize
  }
  return all
}

/** 仅 schemaVersion=2 的文档视为有效已保存点名；旧二态作废 */
export function isV2AttendanceDoc(doc) {
  return Boolean(doc && Number(doc.schemaVersion) === 2 && Array.isArray(doc.marks))
}

export function markLabel(status) {
  if (status === 'present') return '出勤'
  if (status === 'leave') return '请假'
  if (status === 'absent') return '缺勤'
  if (status === 'pending') return '待定'
  return String(status || '')
}

export function suggestedMarkFromRsvp(rsvpStatus) {
  if (rsvpStatus === 'going') return 'present'
  if (rsvpStatus === 'decline') return 'leave'
  if (rsvpStatus === 'maybe') return 'pending'
  return 'absent'
}

function rsvpStatusLabel(status) {
  if (status === 'going') return '参加'
  if (status === 'maybe') return '待定'
  if (status === 'decline') return '请假'
  return '未报名'
}

export async function getAttendanceDoc(activityId, dateKey) {
  await ensureAttendanceCollection()
  const id = attendanceDocId(activityId, dateKey)
  try {
    const res = await getDb().collection(ATTENDANCE).doc(id).get()
    return toClient(Array.isArray(res.data) ? res.data[0] : res.data)
  } catch {
    return null
  }
}

/** 批量：key = `${activityId}__${dateKey}` → doc */
export async function mapAttendanceByKeys(keys) {
  await ensureAttendanceCollection()
  const uniq = [...new Set((keys || []).map(String).filter(Boolean))]
  const map = new Map()
  await Promise.all(
    uniq.map(async (id) => {
      try {
        const res = await getDb().collection(ATTENDANCE).doc(id).get()
        const row = toClient(Array.isArray(res.data) ? res.data[0] : res.data)
        if (row) map.set(id, row)
      } catch {
        /* skip */
      }
    }),
  )
  return map
}

function resolveDateKey(activity, dateKeyQuery) {
  const q = String(dateKeyQuery || '').trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(q)) return q
  const occ = resolveOccurrence(activity)
  if (occ?.dateKey) return String(occ.dateKey)
  throw err('缺少场次日 dateKey', 400)
}

function occFlags(activity, now = new Date()) {
  const occ = resolveOccurrence(activity, now)
  return {
    occurrenceDateKey: occ?.dateKey || null,
    occurrenceEnded: Boolean(occ?.ended),
    occurrenceStarted: Boolean(occ?.started),
    canEdit: Boolean(occ?.started || occ?.ended),
  }
}

function countMarks(people) {
  const markCounts = { present: 0, leave: 0, absent: 0, pending: 0 }
  for (const p of people) {
    if (ALL_MARKS.has(p.mark)) markCounts[p.mark] += 1
  }
  return markCounts
}

/**
 * GET 点名：全员；未保存按意向默认；已保存 v2 回显（RSVP 不覆盖）。
 */
export async function getAttendance(activityId, dateKeyQuery) {
  const activity = await cloudActivities.getActivity(activityId)
  if (!activity) throw err('活动不存在', 404)
  const dateKey = resolveDateKey(activity, dateKeyQuery)
  const flags = occFlags(activity)

  const [members, rsvpPeople, rawSaved] = await Promise.all([
    cloudMembers.listMembers({ sort: 'characterName', order: 'asc' }),
    cloudRsvps.listLiveRsvpPeople(activityId),
    getAttendanceDoc(activityId, dateKey),
  ])

  const saved = isV2AttendanceDoc(rawSaved) ? rawSaved : null
  const savedMap = new Map()
  if (saved) {
    for (const row of saved.marks) {
      const mid = String(row.memberId || '')
      if (mid && SAVED_MARKS.has(row.status)) savedMap.set(mid, row.status)
    }
  }

  const rsvpById = new Map()
  for (const p of rsvpPeople) {
    const mid = String(p.memberId || '')
    if (mid) rsvpById.set(mid, p)
  }

  const goingCount = rsvpPeople.filter((p) => p.status === 'going').length

  const people = members.map((m) => {
    const mid = String(m.id)
    const rsvp = rsvpById.get(mid)
    const rsvpStatus = rsvp?.status || ''
    const suggestedMark = suggestedMarkFromRsvp(rsvpStatus)
    const mark = saved ? savedMap.get(mid) || 'absent' : suggestedMark
    return {
      memberId: mid,
      characterName: m.characterName || mid,
      pathway: m.pathway || '',
      status: rsvpStatus,
      statusLabel: rsvpStatusLabel(rsvpStatus),
      mark,
      markLabel: markLabel(mark),
      suggestedMark,
      fromAuto: !saved && mark === suggestedMark,
    }
  })

  people.sort((a, b) => String(a.characterName).localeCompare(String(b.characterName), 'zh-CN'))
  const markCounts = countMarks(people)

  return {
    activityId: String(activityId),
    title: activity.title || '',
    occurrenceDateKey: dateKey,
    occurrenceEnded: flags.occurrenceEnded,
    occurrenceStarted: flags.occurrenceStarted,
    canEdit: flags.canEdit,
    saved: Boolean(saved),
    schemaVersion: 2,
    markCounts,
    presentCount: markCounts.present,
    goingCount,
    goingCountAtSave: saved?.goingCountAtSave ?? null,
    updatedAt: saved?.updatedAt || null,
    people,
    marks: people.map((p) => ({ memberId: p.memberId, status: p.mark })),
  }
}

export async function putAttendance(activityId, body = {}, operator = '') {
  const activity = await cloudActivities.getActivity(activityId)
  if (!activity) throw err('活动不存在', 404)
  const dateKey = resolveDateKey(activity, body.dateKey)
  const flags = occFlags(activity)
  if (!flags.canEdit) throw err('活动未开始，暂不可点名', 409)

  const rawMarks = Array.isArray(body.marks) ? body.marks : null
  if (!rawMarks) throw err('marks 须为数组', 400)

  const pendingNames = []
  const cleaned = []
  const seen = new Set()
  for (const row of rawMarks) {
    const mid = String(row?.memberId || '').trim()
    const status = String(row?.status || '').trim()
    if (!mid) continue
    if (status === 'pending') {
      pendingNames.push(String(row.characterName || mid))
      continue
    }
    if (!SAVED_MARKS.has(status)) throw err(`非法点名状态: ${status}`, 400)
    if (seen.has(mid)) continue
    seen.add(mid)
    cleaned.push({ memberId: mid, status })
  }
  if (pendingNames.length) {
    const sample = pendingNames.slice(0, 8).join('、')
    const more = pendingNames.length > 8 ? ` 等 ${pendingNames.length} 人` : ''
    throw err(`仍有待定未确认：${sample}${more}。请改为出勤/请假/缺勤后再保存`, 400)
  }
  if (!cleaned.length) throw err('marks 不能为空', 400)

  const people = await cloudRsvps.listLiveRsvpPeople(activityId)
  const goingCount = people.filter((p) => p.status === 'going').length
  const now = new Date().toISOString()
  const id = attendanceDocId(activityId, dateKey)
  await ensureAttendanceCollection()
  await getDb()
    .collection(ATTENDANCE)
    .doc(id)
    .set({
      activityId: String(activityId),
      occurrenceDateKey: dateKey,
      schemaVersion: 2,
      marks: cleaned,
      goingCountAtSave: goingCount,
      updatedAt: now,
      updatedBy: String(operator || ''),
    })

  return getAttendance(activityId, dateKey)
}

function attendanceBrief(doc) {
  if (!isV2AttendanceDoc(doc)) return null
  const presentCount = doc.marks.filter((m) => m.status === 'present').length
  const going = doc.goingCountAtSave
  let rateLabel = '—'
  if (typeof going === 'number' && going > 0) {
    rateLabel = `${Math.round((presentCount / going) * 100)}%`
  }
  return {
    saved: true,
    presentCount,
    goingCountAtSave: typeof going === 'number' ? going : null,
    rateLabel,
  }
}

/** 挂到看板卡片上的出勤摘要 */
export async function attachAttendanceBriefs(activities) {
  const keys = (activities || [])
    .filter((a) => a.occurrenceDateKey)
    .map((a) => attendanceDocId(a.id, a.occurrenceDateKey))
  const map = await mapAttendanceByKeys(keys)
  return (activities || []).map((a) => {
    if (!a.occurrenceDateKey) return { ...a, attendance: null }
    const doc = map.get(attendanceDocId(a.id, a.occurrenceDateKey))
    return { ...a, attendance: attendanceBrief(doc) }
  })
}

function ensureMemberBucket(byMember, memberId, characterName = '', pathway = '') {
  const id = String(memberId)
  if (!byMember.has(id)) {
    byMember.set(id, {
      memberId: id,
      characterName: characterName || '',
      pathway: pathway || '',
      present: 0,
      leave: 0,
      absent: 0,
      recent: [],
    })
  }
  return byMember.get(id)
}

/**
 * 成员出勤摘要（考勤向）：仅已保存 v2 点名；名单=全部在职。
 */
export async function getMemberAttendanceStats({ weeks = 4 } = {}) {
  const w = Math.min(12, Math.max(1, Number(weeks) || 4))
  const today = shanghaiYmd(new Date())
  const cutoff = addCalendarDays(today, -(w * 7 - 1))

  await ensureAttendanceCollection()
  const [attendanceDocs, members, activities] = await Promise.all([
    fetchAll(ATTENDANCE).catch(() => []),
    cloudMembers.listMembers({ sort: 'characterName', order: 'asc' }),
    cloudActivities.listActivities(),
  ])
  const activityMap = new Map(activities.map((a) => [String(a.id), a]))
  const byMember = new Map()
  for (const m of members) {
    ensureMemberBucket(byMember, String(m.id), m.characterName || '', m.pathway || '')
  }

  for (const doc of attendanceDocs) {
    if (!isV2AttendanceDoc(doc)) continue
    const dateKey = String(doc.occurrenceDateKey || '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || dateKey < cutoff) continue
    const aid = String(doc.activityId || '')
    const title = activityMap.get(aid)?.title || aid
    for (const row of doc.marks) {
      const mid = String(row.memberId || '')
      const status = String(row.status || '')
      if (!mid || !byMember.has(mid) || !SAVED_MARKS.has(status)) continue
      const m = ensureMemberBucket(byMember, mid)
      m[status] += 1
      m.recent.push({
        activityId: aid,
        title,
        dateKey,
        status,
        statusLabel: markLabel(status),
      })
    }
  }

  const list = members.map((b) => {
    const mid = String(b.id)
    const m = ensureMemberBucket(byMember, mid, b.characterName || '', b.pathway || '')
    m.recent.sort((a, b2) => String(b2.dateKey).localeCompare(String(a.dateKey)))
    return {
      memberId: mid,
      characterName: b.characterName || m.characterName || mid,
      pathway: b.pathway || m.pathway || '',
      present: m.present,
      leave: m.leave,
      absent: m.absent,
      recent: m.recent.slice(0, 20),
    }
  })

  list.sort((a, b) => String(a.characterName).localeCompare(String(b.characterName), 'zh-CN'))

  return {
    weeks: w,
    cutoffDateKey: cutoff,
    todayDateKey: today,
    totalCount: list.length,
    members: list,
  }
}

/** 清空全部点名文档（含旧二态），按新规则重记前调用 */
export async function clearAllAttendanceDocs() {
  await ensureAttendanceCollection()
  const docs = await fetchAll(ATTENDANCE)
  let removed = 0
  for (const doc of docs) {
    const id = String(doc.id || '')
    if (!id) continue
    try {
      await getDb().collection(ATTENDANCE).doc(id).remove()
      removed += 1
    } catch (e) {
      console.warn('[cloudAttendance] remove', id, e?.message || e)
    }
  }
  return { removed, total: docs.length }
}
