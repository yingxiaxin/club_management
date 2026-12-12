import http from './http'

export type RsvpCounts = {
  going: number
  maybe: number
  decline: number
  total: number
}

export type TeamSummary = {
  recruitingCount: number
  seatsShort: number
  todayTeamCount: number
}

export type AttendanceBrief = {
  saved: boolean
  /** 无待定则已完成；有待定为部分点名 */
  complete?: boolean
  pendingCount?: number
  statusLabel?: string
  presentCount: number
  goingCountAtSave: number | null
  rateLabel: string
}

export type BoardActivity = {
  id: string
  title: string
  type?: string
  typeLabel?: string
  status: string
  statusLabel?: string
  enableTeam: boolean
  startText: string
  endText: string
  occurrenceDateKey: string | null
  occurrencePhase: string | null
  occurrencePhaseLabel: string
  occurrenceEnded: boolean
  occurrenceStarted: boolean
  isPeriodic: boolean
  rsvpCounts: RsvpCounts
  teamSummary: TeamSummary | null
  attendance?: AttendanceBrief | null
}

export type BoardMeta = {
  timezone: string
  today: {
    year: number
    month: number
    day: number
    weekday: number
    weekdayLabel: string
  }
  weekStart: { year: number; month: number; day: number }
  weekEnd: { year: number; month: number; day: number }
}

export type BoardPayload = {
  meta: BoardMeta
  activities: BoardActivity[]
}

export type RsvpPerson = {
  memberId?: string
  characterName: string
  pathway: string
  status: string
  statusLabel: string
}

export type ActivityRsvpSummary = {
  activityId: string
  title: string
  counts: RsvpCounts
  groups: {
    going: RsvpPerson[]
    maybe: RsvpPerson[]
    decline: RsvpPerson[]
  }
}

/** 点名状态：均可入库；pending=待定；成员摘要只计 present/leave/absent */
export type AttendanceMark = 'present' | 'leave' | 'absent' | 'pending'

export type AttendancePerson = RsvpPerson & {
  mark: AttendanceMark
  markLabel: string
  suggestedMark: AttendanceMark
  fromAuto: boolean
}

export type MarkCounts = {
  present: number
  leave: number
  absent: number
  pending: number
}

export type AttendancePayload = {
  activityId: string
  title: string
  occurrenceDateKey: string
  occurrenceEnded: boolean
  occurrenceStarted: boolean
  canEdit: boolean
  saved: boolean
  schemaVersion?: number
  markCounts: MarkCounts
  presentCount: number
  goingCount: number
  goingCountAtSave: number | null
  updatedAt: string | null
  people: AttendancePerson[]
  marks?: { memberId: string; status: AttendanceMark }[]
}

export type MemberStatRecent = {
  activityId: string
  title: string
  dateKey: string
  status: string
  statusLabel: string
}

export type MemberStatRow = {
  memberId: string
  characterName: string
  pathway: string
  present: number
  leave: number
  absent: number
  recent: MemberStatRecent[]
}

export type MemberStatsPayload = {
  weeks: number
  cutoffDateKey: string
  todayDateKey: string
  totalCount?: number
  members: MemberStatRow[]
}

async function unwrap<T>(p: Promise<{ data: { ok: boolean; data?: T; message?: string } }>) {
  const { data } = await p
  if (!data.ok) throw new Error(data.message || '请求失败')
  return data.data as T
}

export function fetchTodayBoard() {
  return unwrap<BoardPayload>(http.get('/api/ops/board/today'))
}

export function fetchWeekBoard() {
  return unwrap<BoardPayload>(http.get('/api/ops/board/week'))
}

export function fetchActivityRsvps(id: string) {
  return unwrap<ActivityRsvpSummary>(http.get(`/api/activities/${id}/rsvps`))
}

export function fetchAttendance(id: string, dateKey?: string | null) {
  return unwrap<AttendancePayload>(
    http.get(`/api/activities/${id}/attendance`, {
      params: dateKey ? { dateKey } : undefined,
    }),
  )
}

export function saveAttendance(
  id: string,
  body: {
    marks: { memberId: string; status: AttendanceMark; characterName?: string }[]
    dateKey?: string | null
  },
) {
  return unwrap<AttendancePayload>(http.put(`/api/activities/${id}/attendance`, body))
}

export function fetchMemberStats(weeks = 4) {
  return unwrap<MemberStatsPayload>(http.get('/api/ops/board/member-stats', { params: { weeks } }))
}

export type MailRecipient = {
  email: string
  remark?: string
}

export type AttendanceMailSettings = {
  recipients: MailRecipient[]
  /** 邮件标题方括号内前缀，默认「点名」 */
  subjectPrefix: string
  smtp: {
    configured: boolean
    host: string
    port: number | null
    from: string
    userMasked: string
  }
  maxRecipients: number
}

export function fetchAttendanceMailSettings() {
  return unwrap<AttendanceMailSettings>(http.get('/api/ops/attendance-mail'))
}

export function saveAttendanceMailRecipients(
  recipients: MailRecipient[],
  subjectPrefix?: string,
) {
  return unwrap<AttendanceMailSettings>(
    http.put('/api/ops/attendance-mail/recipients', {
      recipients,
      ...(subjectPrefix !== undefined ? { subjectPrefix } : {}),
    }),
  )
}

export function sendAttendanceMail(body: {
  activityTitle: string
  dateKey: string
  rows: {
    characterName?: string
    pathway?: string
    rsvpLabel?: string
    markLabel?: string
    mark?: string
  }[]
  note?: string
}) {
  return unwrap<{
    sentTo: string[]
    recipientCount: number
    filename: string
    messageId: string
  }>(http.post('/api/ops/attendance-mail/send', body))
}
