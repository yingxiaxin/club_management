/**
 * 出勤点名邮件：收件人列表存 club_profile.attendanceMailRecipients；发信走 SMTP。
 */
import * as cloudClub from './cloudClub.js'
import { isSmtpConfigured, sendMail, smtpStatusPublic } from './mail/smtpMail.js'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i
const MAX_RECIPIENTS = 20

function err(message, status = 400) {
  return Object.assign(new Error(message), { status })
}

export function normalizeRecipients(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const row of raw) {
    const email = String(row?.email || row || '')
      .trim()
      .toLowerCase()
    if (!email || !EMAIL_RE.test(email)) continue
    if (seen.has(email)) continue
    seen.add(email)
    out.push({
      email,
      remark: String(row?.remark || '').trim().slice(0, 40),
    })
    if (out.length >= MAX_RECIPIENTS) break
  }
  return out
}

function normalizeSubjectPrefix(raw) {
  const s = String(raw ?? '')
    .trim()
    .replace(/^\[|\]$/g, '')
    .slice(0, 40)
  return s || '点名'
}

export async function getAttendanceMailSettings() {
  const profile = await cloudClub.getClubProfile()
  return {
    recipients: normalizeRecipients(profile.attendanceMailRecipients),
    subjectPrefix: normalizeSubjectPrefix(profile.attendanceMailSubjectPrefix),
    smtp: smtpStatusPublic(),
    maxRecipients: MAX_RECIPIENTS,
  }
}

export async function putAttendanceMailSettings(body = {}, updatedBy = 'admin') {
  const list = Array.isArray(body.recipients) ? body.recipients : []
  const recipients = normalizeRecipients(list)
  const invalid = list
    .map((r) => String(r?.email || '').trim())
    .filter((e) => e && !EMAIL_RE.test(e))
  if (invalid.length) {
    throw err(`邮箱格式无效：${invalid.slice(0, 3).join('、')}`, 400)
  }
  if (list.length > MAX_RECIPIENTS) {
    throw err(`收件人最多 ${MAX_RECIPIENTS} 个`, 400)
  }
  const current = await cloudClub.getClubProfile()
  const prefixRaw =
    body.subjectPrefix !== undefined || body.attendanceMailSubjectPrefix !== undefined
      ? (body.subjectPrefix ?? body.attendanceMailSubjectPrefix)
      : current.attendanceMailSubjectPrefix
  // 每次保存都写回前缀，避免旧文档缺字段时只更新收件人、前缀丢回默认
  const patch = {
    attendanceMailRecipients: recipients,
    attendanceMailSubjectPrefix: normalizeSubjectPrefix(prefixRaw),
  }
  await cloudClub.updateClubProfile(patch, updatedBy)
  return getAttendanceMailSettings()
}

/** @deprecated 兼容旧调用名 */
export async function putAttendanceMailRecipients(list, updatedBy = 'admin') {
  return putAttendanceMailSettings({ recipients: list }, updatedBy)
}

function csvEscape(v) {
  return `"${String(v ?? '').replace(/"/g, '""')}"`
}

function buildAttendanceCsv(rows) {
  const header = ['活动名称', '角色名', '途径', 'RSVP意向', '点名状态', '场次日']
  const lines = [header.map(csvEscape).join(',')]
  for (const r of rows || []) {
    lines.push(
      [
        r.activityTitle,
        r.characterName,
        r.pathway,
        r.rsvpLabel,
        r.markLabel,
        r.dateKey,
      ]
        .map(csvEscape)
        .join(','),
    )
  }
  return `\uFEFF${lines.join('\n')}`
}

/**
 * @param {{ activityTitle: string, dateKey: string, rows: object[], note?: string }} payload
 */
export async function sendAttendanceRosterMail(payload = {}) {
  if (!isSmtpConfigured()) {
    throw err('服务器未配置 SMTP。请在 cloud/dev-server/.env 填写 SMTP_HOST/USER/PASS/FROM（QQ 邮可用 smtp.qq.com:465 + 授权码）', 503)
  }
  const settings = await getAttendanceMailSettings()
  const recipients = settings.recipients
  if (!recipients.length) {
    throw err('尚未配置收件邮箱，请先在「考勤结果收件配置」中添加', 400)
  }

  const activityTitle = String(payload.activityTitle || '活动').trim() || '活动'
  const dateKey = String(payload.dateKey || '').trim() || '本场'
  const rows = Array.isArray(payload.rows) ? payload.rows : []
  if (!rows.length) throw err('点名表为空，无法发送', 400)

  const csv = buildAttendanceCsv(
    rows.map((r) => ({
      activityTitle,
      characterName: r.characterName,
      pathway: r.pathway,
      rsvpLabel: r.rsvpLabel,
      markLabel: r.markLabel,
      dateKey,
    })),
  )

  const safeName = activityTitle.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40)
  const filename = `点名-${safeName}-${dateKey}.csv`
  const present = rows.filter((r) => r.mark === 'present' || r.markLabel === '出勤').length
  const leave = rows.filter((r) => r.mark === 'leave' || r.markLabel === '请假').length
  const absent = rows.filter((r) => r.mark === 'absent' || r.markLabel === '缺勤').length
  const pending = rows.filter((r) => r.mark === 'pending' || r.markLabel === '待定').length

  const text = [
    `活动：${activityTitle}`,
    `场次：${dateKey}`,
    `名单：${rows.length} 人（出勤 ${present} · 请假 ${leave} · 缺勤 ${absent}${pending ? ` · 待定 ${pending}` : ''}）`,
    '',
    '附件为点名 CSV（UTF-8）。',
    payload.note ? `备注：${String(payload.note).trim()}` : '',
    '',
    '— 俱乐部管理 · 出勤看板',
  ]
    .filter(Boolean)
    .join('\n')

  const prefix = normalizeSubjectPrefix(settings.subjectPrefix)
  const result = await sendMail({
    to: recipients.map((r) => r.email),
    subject: `[${prefix}] ${activityTitle} · ${dateKey}`,
    text,
    attachments: [
      {
        filename,
        content: Buffer.from(csv, 'utf8'),
        contentType: 'text/csv; charset=utf-8',
      },
    ],
  })

  return {
    sentTo: recipients.map((r) => r.email),
    recipientCount: recipients.length,
    filename,
    messageId: result.messageId,
  }
}
