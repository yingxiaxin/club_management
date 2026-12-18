<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { UploadFile, UploadFiles, UploadRawFile, UploadUserFile } from 'element-plus'
import { Download, Message, Picture, Search } from '@element-plus/icons-vue'
import {
  fetchAttendance,
  fetchAttendanceMailSettings,
  fetchMemberStats,
  fetchTodayBoard,
  fetchWeekBoard,
  saveAttendance,
  saveAttendanceMailRecipients,
  sendAttendanceMail,
  type AttendanceMark,
  type AttendancePayload,
  type AttendancePerson,
  type AttendanceMailSettings,
  type BoardActivity,
  type BoardMeta,
  type MailRecipient,
  type MemberStatRecent,
  type MemberStatRow,
  type RsvpCounts,
} from '@/api/board'
import { parsePartyOcrImages, type PartyOcrMatch } from '@/api/ocr'
import { nameFuzzyMatch } from '@/utils/nameSearch'
import { pathwayRowClassName, pathwayTagClass, resolvePathwayKey } from '@/utils/pathway'

const MARK_OPTIONS_FULL: { value: AttendanceMark; label: string }[] = [
  { value: 'present', label: '出勤' },
  { value: 'leave', label: '请假' },
  { value: 'absent', label: '缺勤' },
  { value: 'pending', label: '待定' },
]

const tab = ref<'today' | 'week' | 'members' | 'mail'>('today')
const loading = ref(false)
const meta = ref<BoardMeta | null>(null)
const today = ref<BoardActivity[]>([])
const week = ref<BoardActivity[]>([])

const memberLoading = ref(false)
const memberWeeks = ref(4)
const memberRows = ref<MemberStatRow[]>([])
const memberCutoff = ref('')
const detailMember = ref<MemberStatRow | null>(null)
const memberDrawerOpen = ref(false)

const mailLoading = ref(false)
const mailSaving = ref(false)
const mailSending = ref(false)
const mailSettings = ref<AttendanceMailSettings | null>(null)
const mailDraft = ref<MailRecipient[]>([])
const mailSubjectPrefix = ref('点名')
const mailNewEmail = ref('')
const mailNewRemark = ref('')

const mailListDirty = computed(() => {
  const savedPrefix = String(mailSettings.value?.subjectPrefix || '点名').trim()
  if (mailSubjectPrefix.value.trim() !== savedPrefix) return true
  const saved = mailSettings.value?.recipients || []
  if (saved.length !== mailDraft.value.length) return true
  const key = (r: MailRecipient) => `${r.email}\0${r.remark || ''}`
  const a = saved.map(key).sort().join('|')
  const b = mailDraft.value.map(key).sort().join('|')
  return a !== b
})

const mailSubjectPreview = computed(() => {
  const prefix = mailSubjectPrefix.value.trim() || '点名'
  return `[${prefix}] 活动名称 · 场次日`
})

const drawerOpen = ref(false)
const detailLoading = ref(false)
const saving = ref(false)
const attendance = ref<AttendancePayload | null>(null)
/** 抽屉内可编辑名单（含当前 mark / fromAuto） */
const roster = ref<AttendancePerson[]>([])
const baselineMarks = ref<Record<string, AttendanceMark>>({})
const markFilter = ref<'all' | AttendanceMark>('all')
/** 点名抽屉：按角色名模糊搜索 */
const nameQuery = ref('')
/** 当前滚动定位到的命中成员 */
const highlightedMemberId = ref('')
const detailTitle = ref('')
const detailDateKey = ref<string | null>(null)
const detailActivityId = ref('')
const exporting = ref(false)

const PARTY_OCR_MAX = 6
/** 结果表可视高度：只滚表格，说明/上传区不跟着整窗滚 */
const partyTableMaxHeight = Math.round(Math.min(window.innerHeight * 0.42, 400))
const partyOcrOpen = ref(false)
const partyOcrParsing = ref(false)
const partyOcrFiles = ref<File[]>([])
const partyOcrUploadList = ref<UploadUserFile[]>([])
const partyOcrMatches = ref<PartyOcrMatch[]>([])
const partyOcrSummary = ref('')
const partyOcrHasResults = computed(() => partyOcrMatches.value.length > 0)

const partyOcrSelectedCount = computed(
  () => partyOcrMatches.value.filter((r) => r.selected && r.memberId).length,
)

function matchMethodLabel(method?: string) {
  const m = String(method || '')
  if (m === 'exact') return '全名一致'
  if (m === 'prefix' || m === 'prefix_truncated') return '按可见前缀匹配（截图名被截断）'
  if (m === 'prefix_truncated_short') return '按前缀匹配（末字可能识别不准）'
  if (m === 'suffix') return '缺字补全（如「禾」→「一禾」）'
  if (m.startsWith('edit_')) return '近似匹配（个别字不同）'
  if (m.includes('ambiguous')) return '多条候选，需人工看'
  return ''
}

const dateLine = computed(() => {
  const m = meta.value
  if (!m?.today) return ''
  const t = m.today
  return `${t.year}年${t.month}月${t.day}日 ${t.weekdayLabel}`
})

const weekRange = computed(() => {
  const m = meta.value
  if (!m?.weekStart || !m?.weekEnd) return ''
  const a = m.weekStart
  const b = m.weekEnd
  return `${a.month}/${a.day} – ${b.month}/${b.day}`
})

const markOptions = computed(() => MARK_OPTIONS_FULL)

const liveMarkCounts = computed(() => {
  const c = { present: 0, leave: 0, absent: 0, pending: 0 }
  for (const p of roster.value) {
    if (p.mark in c) c[p.mark as keyof typeof c] += 1
  }
  return c
})

/** 与成员列表途径筛选项顺序一致：观众→战士→歌颂→学徒→刺客→占卜→窥秘→未填 */
const PATHWAY_SORT_ORDER = [
  'audience',
  'warrior',
  'bard',
  'apprentice',
  'assassin',
  'diviner',
  'pryer',
] as const

function pathwaySortRank(pathway?: string) {
  const key = resolvePathwayKey(pathway)
  if (!key) return PATHWAY_SORT_ORDER.length
  const i = PATHWAY_SORT_ORDER.indexOf(key)
  return i >= 0 ? i : PATHWAY_SORT_ORDER.length
}

function sortRosterByPathway(people: AttendancePerson[]) {
  return [...people].sort((a, b) => {
    const d = pathwaySortRank(a.pathway) - pathwaySortRank(b.pathway)
    if (d !== 0) return d
    return String(a.characterName || '').localeCompare(String(b.characterName || ''), 'zh-CN')
  })
}

const filteredRoster = computed(() => {
  const list =
    markFilter.value === 'all'
      ? roster.value
      : roster.value.filter((p) => p.mark === markFilter.value)
  return sortRosterByPathway(list)
})

const bulkTargets = computed(() =>
  filteredRoster.value.filter((p) => Boolean(p.memberId)),
)

const bulkScopeLabel = computed(() => {
  if (markFilter.value === 'all') return '全员'
  const opt = MARK_OPTIONS_FULL.find((o) => o.value === markFilter.value)
  return `当前筛选「${opt?.label || markFilter.value}」`
})

const nameHitIds = computed(() => {
  const q = nameQuery.value.trim()
  const set = new Set<string>()
  if (!q) return set
  for (const p of roster.value) {
    if (nameFuzzyMatch(p.characterName || '', q)) set.add(String(p.memberId))
  }
  return set
})

const nameHitCount = computed(() => nameHitIds.value.size)

/** 当前筛选下的命中顺序（途径排序）；用于回车轮换 */
const nameHitOrder = computed(() => {
  if (!nameHitCount.value) return [] as string[]
  const ordered: string[] = []
  const seen = new Set<string>()
  for (const p of filteredRoster.value) {
    const id = String(p.memberId || '')
    if (!id || seen.has(id) || !nameHitIds.value.has(id)) continue
    seen.add(id)
    ordered.push(id)
  }
  if (ordered.length < nameHitCount.value) {
    for (const p of sortRosterByPathway(roster.value)) {
      const id = String(p.memberId || '')
      if (!id || seen.has(id) || !nameHitIds.value.has(id)) continue
      seen.add(id)
      ordered.push(id)
    }
  }
  return ordered
})

const marksDirty = computed(() => {
  if (!attendance.value?.canEdit) return false
  for (const p of roster.value) {
    const mid = String(p.memberId || '')
    if (!mid) continue
    if ((baselineMarks.value[mid] || '') !== p.mark) return true
  }
  return Object.keys(baselineMarks.value).length !== roster.value.length
})

function isNameHit(memberId?: string) {
  const id = String(memberId || '')
  return Boolean(id && nameHitIds.value.has(id))
}

function rosterCardClass(p: AttendancePerson) {
  const q = nameQuery.value.trim()
  const id = String(p.memberId || '')
  const pathway = rosterPathwayClass(p.pathway)
  return [
    pathway,
    {
      'roster-hit': Boolean(q && isNameHit(id)),
      'roster-hit-primary': Boolean(q && highlightedMemberId.value === id),
      'roster-dim': Boolean(q && !isNameHit(id)),
    },
  ]
}

async function scrollToNameHit(memberId: string) {
  highlightedMemberId.value = memberId
  await nextTick()
  const el = document.getElementById(`roster-${memberId}`)
  el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

async function locateNameHits(opts: { cycle?: boolean } = {}) {
  const q = nameQuery.value.trim()
  if (!q) {
    highlightedMemberId.value = ''
    return
  }
  if (!nameHitCount.value) {
    highlightedMemberId.value = ''
    return
  }
  const inFilter = filteredRoster.value.some((p) => isNameHit(p.memberId))
  if (!inFilter && markFilter.value !== 'all') {
    markFilter.value = 'all'
    await nextTick()
  }
  const hits = nameHitOrder.value
  if (!hits.length) {
    highlightedMemberId.value = ''
    return
  }
  let target = hits[0]
  if (opts.cycle && highlightedMemberId.value) {
    const idx = hits.indexOf(highlightedMemberId.value)
    target = idx >= 0 ? hits[(idx + 1) % hits.length] : hits[0]
  }
  await scrollToNameHit(target)
}

watch(nameQuery, () => {
  void locateNameHits({ cycle: false })
})

function rsvpLine(c: RsvpCounts) {
  return `参加 ${c.going} · 待定 ${c.maybe} · 请假 ${c.decline}`
}

function phaseTagType(row: BoardActivity) {
  if (row.occurrenceEnded) return 'info'
  if (row.occurrenceStarted || row.occurrencePhase === 'ongoing') return 'warning'
  return 'success'
}

function attendanceLine(row: BoardActivity) {
  if (!row.attendance?.saved) return ''
  const a = row.attendance
  return `出勤 ${a.presentCount}${a.goingCountAtSave != null ? ` / 报名参加 ${a.goingCountAtSave}` : ''}（${a.rateLabel}）`
}

function markLabelOf(mark: AttendanceMark) {
  return MARK_OPTIONS_FULL.find((o) => o.value === mark)?.label || mark
}

function rosterPathwayClass(pathway?: string) {
  const key = resolvePathwayKey(pathway)
  return key ? `pathway-row-${key}` : ''
}

function snapshotBaseline(people: AttendancePerson[]) {
  const map: Record<string, AttendanceMark> = {}
  for (const p of people) {
    if (p.memberId) map[String(p.memberId)] = p.mark
  }
  baselineMarks.value = map
}

function setMark(person: AttendancePerson, mark: AttendanceMark) {
  if (!attendance.value?.canEdit || !person.memberId) return
  person.mark = mark
  person.markLabel = markLabelOf(mark)
  person.fromAuto = false
}

async function applyBulkMark(mark: AttendanceMark) {
  if (!attendance.value?.canEdit) return
  const targets = bulkTargets.value
  if (!targets.length) {
    ElMessage.warning('当前筛选下无人可操作')
    return
  }
  const label = markLabelOf(mark)
  const scope = bulkScopeLabel.value
  try {
    await ElMessageBox.confirm(
      `将${scope}的 ${targets.length} 人标为「${label}」？可再逐人微调后保存。`,
      '批量点名',
      {
        type: 'warning',
        confirmButtonText: `标为${label}`,
        cancelButtonText: '取消',
      },
    )
  } catch {
    return
  }
  for (const p of targets) setMark(p, mark)
  ElMessage.success(`已将${scope} ${targets.length} 人标为${label}`)
}

async function resetMarksByIntent() {
  if (!attendance.value?.canEdit) return
  const targets = bulkTargets.value
  if (!targets.length) {
    ElMessage.warning('当前筛选下无人可操作')
    return
  }
  const scope = bulkScopeLabel.value
  try {
    await ElMessageBox.confirm(
      `按${scope}每人 RSVP 意向重置点名（参加→出勤、请假→请假、待定→待定、未填→缺勤）？共 ${targets.length} 人，当前勾选会被覆盖。`,
      '按意向重置',
      {
        type: 'warning',
        confirmButtonText: '重置',
        cancelButtonText: '取消',
      },
    )
  } catch {
    return
  }
  for (const p of targets) {
    if (!p.memberId) continue
    const next = p.suggestedMark || 'absent'
    p.mark = next
    p.markLabel = markLabelOf(next)
    p.fromAuto = true
  }
  ElMessage.success(`已按 RSVP 意向重置（${scope} ${targets.length} 人）`)
}

function onBulkCommand(cmd: string | number) {
  if (cmd === 'present') void applyBulkMark('present')
  else if (cmd === 'absent') void applyBulkMark('absent')
  else if (cmd === 'reset') void resetMarksByIntent()
}

function openPartyOcr() {
  if (!attendance.value?.canEdit) {
    ElMessage.warning('本场暂不可点名，无法应用识别结果')
    return
  }
  partyOcrOpen.value = true
  partyOcrFiles.value = []
  partyOcrUploadList.value = []
  partyOcrMatches.value = []
  partyOcrSummary.value = ''
}

function syncPartyOcrFilesFromUpload(files: UploadUserFile[]) {
  partyOcrUploadList.value = files.slice(0, PARTY_OCR_MAX)
  partyOcrFiles.value = partyOcrUploadList.value
    .map((f) => f.raw)
    .filter((f): f is UploadRawFile => Boolean(f))
}

function onPartyOcrUploadChange(_file: UploadFile, files: UploadFiles) {
  syncPartyOcrFilesFromUpload(files)
}

function onPartyOcrUploadRemove(_file: UploadFile, files: UploadFiles) {
  syncPartyOcrFilesFromUpload(files)
}

function removePartyOcrFile(file: UploadUserFile) {
  const next = partyOcrUploadList.value.filter((f) => f.uid !== file.uid)
  syncPartyOcrFilesFromUpload(next)
}

function appendPartyOcrFiles(files: File[]) {
  const room = PARTY_OCR_MAX - partyOcrUploadList.value.length
  if (room <= 0) {
    ElMessage.warning(`最多 ${PARTY_OCR_MAX} 张`)
    return 0
  }
  const take = files.filter((f) => f.type.startsWith('image/')).slice(0, room)
  if (!take.length) {
    ElMessage.warning('请选择图片文件')
    return 0
  }
  const base = Date.now()
  for (let i = 0; i < take.length; i++) {
    const file = take[i]
    const raw = file as UploadRawFile
    raw.uid = base + i
    partyOcrUploadList.value.push({
      name: file.name || `paste-${base + i}.png`,
      uid: raw.uid,
      status: 'ready',
      raw,
    })
  }
  syncPartyOcrFilesFromUpload(partyOcrUploadList.value)
  return take.length
}

async function runPartyOcr() {
  if (!partyOcrFiles.value.length) {
    ElMessage.warning('请先选择或粘贴组队面板截图')
    return
  }
  partyOcrParsing.value = true
  partyOcrMatches.value = []
  try {
    const data = await parsePartyOcrImages(partyOcrFiles.value)
    partyOcrMatches.value = (data.matches || []).map((m) => ({ ...m }))
    const s = data.summary
    partyOcrSummary.value = s
      ? `识别 ${s.ocrNames} 名 · 命中在职 ${s.matched} · 歧义 ${s.ambiguous} · 未匹配 ${s.unmatched}`
      : ''
    if (!partyOcrMatches.value.length) ElMessage.warning('未解析出角色名')
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '识别失败')
  } finally {
    partyOcrParsing.value = false
  }
}

function applyPartyOcrPresent() {
  if (!attendance.value?.canEdit) return
  const selected = partyOcrMatches.value.filter((r) => r.selected && r.memberId)
  if (!selected.length) {
    ElMessage.warning('请先勾选要标为出勤的匹配行')
    return
  }
  let applied = 0
  let missing = 0
  for (const row of selected) {
    const person = roster.value.find((p) => String(p.memberId) === String(row.memberId))
    if (!person) {
      missing += 1
      continue
    }
    setMark(person, 'present')
    applied += 1
  }
  partyOcrOpen.value = false
  markFilter.value = 'present'
  ElMessage.success(
    missing
      ? `已将 ${applied} 人标为出勤（${missing} 人不在本场名单）`
      : `已将 ${applied} 人标为出勤，请核对后「保存点名」`,
  )
}

function onPartyOcrPaste(ev: ClipboardEvent) {
  if (!partyOcrOpen.value || partyOcrParsing.value) return
  const items = ev.clipboardData?.items
  if (!items?.length) return
  const files: File[] = []
  for (const it of items) {
    if (it.type.startsWith('image/')) {
      const f = it.getAsFile()
      if (f) files.push(f)
    }
  }
  if (!files.length) return
  ev.preventDefault()
  appendPartyOcrFiles(files)
  void runPartyOcr()
}

watch(partyOcrOpen, (open) => {
  if (open) window.addEventListener('paste', onPartyOcrPaste)
  else window.removeEventListener('paste', onPartyOcrPaste)
})

onUnmounted(() => window.removeEventListener('paste', onPartyOcrPaste))

async function load() {
  loading.value = true
  try {
    const [t, w] = await Promise.all([fetchTodayBoard(), fetchWeekBoard()])
    today.value = t.activities || []
    week.value = w.activities || []
    meta.value = t.meta || w.meta || null
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '加载看板失败')
  } finally {
    loading.value = false
  }
}

async function loadMembers() {
  memberLoading.value = true
  try {
    const data = await fetchMemberStats(memberWeeks.value)
    memberRows.value = data.members || []
    memberCutoff.value = data.cutoffDateKey || ''
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '加载成员摘要失败')
  } finally {
    memberLoading.value = false
  }
}

async function loadMailSettings() {
  mailLoading.value = true
  try {
    const data = await fetchAttendanceMailSettings()
    mailSettings.value = data
    mailSubjectPrefix.value = data.subjectPrefix || '点名'
    mailDraft.value = (data.recipients || []).map((r) => ({
      email: r.email,
      remark: r.remark || '',
    }))
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '加载邮箱配置失败')
  } finally {
    mailLoading.value = false
  }
}

function addMailRecipient() {
  const email = mailNewEmail.value.trim().toLowerCase()
  if (!email) {
    ElMessage.warning('请填写邮箱')
    return
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(email)) {
    ElMessage.warning('邮箱格式不正确')
    return
  }
  if (mailDraft.value.some((r) => r.email === email)) {
    ElMessage.warning('该邮箱已在列表中')
    return
  }
  const max = mailSettings.value?.maxRecipients || 20
  if (mailDraft.value.length >= max) {
    ElMessage.warning(`最多 ${max} 个收件人`)
    return
  }
  mailDraft.value.push({
    email,
    remark: mailNewRemark.value.trim().slice(0, 40),
  })
  mailNewEmail.value = ''
  mailNewRemark.value = ''
}

function removeMailRecipient(email: string) {
  mailDraft.value = mailDraft.value.filter((r) => r.email !== email)
}

async function saveMailRecipients() {
  mailSaving.value = true
  try {
    const data = await saveAttendanceMailRecipients(
      mailDraft.value,
      mailSubjectPrefix.value,
    )
    mailSettings.value = data
    mailSubjectPrefix.value = data.subjectPrefix || '点名'
    mailDraft.value = (data.recipients || []).map((r) => ({
      email: r.email,
      remark: r.remark || '',
    }))
    ElMessage.success('配置已保存（含标题前缀）')
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '保存失败')
  } finally {
    mailSaving.value = false
  }
}

async function refresh() {
  if (tab.value === 'members') await loadMembers()
  else if (tab.value === 'mail') await loadMailSettings()
  else await load()
}

const refreshLoading = computed(() => {
  if (tab.value === 'members') return memberLoading.value
  if (tab.value === 'mail') return mailLoading.value
  return loading.value
})

function attendanceStatusOf(brief?: { saved?: boolean; complete?: boolean; pendingCount?: number; statusLabel?: string } | null) {
  if (!brief?.saved) {
    return { label: '未点名', tagType: 'danger' as const }
  }
  const complete =
    typeof brief.complete === 'boolean'
      ? brief.complete
      : !(Number(brief.pendingCount) > 0)
  if (complete) return { label: brief.statusLabel || '已完成', tagType: 'success' as const }
  return { label: brief.statusLabel || '部分点名', tagType: 'warning' as const }
}

const drawerTitle = computed(() => {
  const name = detailTitle.value || attendance.value?.title || '本场点名'
  const dk = detailDateKey.value || attendance.value?.occurrenceDateKey || ''
  let rollLabel = '未点名'
  if (attendance.value?.saved) {
    rollLabel = liveMarkCounts.value.pending > 0 ? '部分点名' : '已完成'
  }
  const statusParts = [rollLabel]
  if (marksDirty.value) statusParts.push('未保存')
  const status = statusParts.join(' · ')
  if (!dk) return `${name} / ${status}`
  return `${name} · 场次 ${dk} / ${status}`
})

const rsvpMaybeCount = computed(
  () => attendance.value?.people.filter((p) => p.status === 'maybe').length || 0,
)
const rsvpDeclineCount = computed(
  () => attendance.value?.people.filter((p) => p.status === 'decline').length || 0,
)

function resetDrawerEditorState() {
  attendance.value = null
  roster.value = []
  baselineMarks.value = {}
  markFilter.value = 'all'
  nameQuery.value = ''
  highlightedMemberId.value = ''
}

async function confirmDiscardIfDirty(message: string) {
  if (!marksDirty.value) return true
  try {
    await ElMessageBox.confirm(message, '未保存的点名', {
      type: 'warning',
      confirmButtonText: '放弃修改并关闭',
      cancelButtonText: '继续点名',
      distinguishCancelAndClose: true,
    })
    return true
  } catch {
    return false
  }
}

function onDrawerBeforeClose(done: (cancel?: boolean) => void) {
  void (async () => {
    const ok = await confirmDiscardIfDirty(
      '有未保存的点名改动，关闭抽屉将丢失本次勾选。确定关闭吗？',
    )
    if (!ok) {
      done(true)
      return
    }
    resetDrawerEditorState()
    done()
  })()
}

async function openDetail(row: BoardActivity) {
  if (drawerOpen.value) {
    const same =
      detailActivityId.value === row.id &&
      detailDateKey.value === (row.occurrenceDateKey || null)
    if (same) return
    const ok = await confirmDiscardIfDirty(
      '当前场次有未保存的点名改动，切换场次将丢失。确定切换吗？',
    )
    if (!ok) return
  }

  detailTitle.value = row.title
  detailDateKey.value = row.occurrenceDateKey
  detailActivityId.value = row.id
  resetDrawerEditorState()
  drawerOpen.value = true
  detailLoading.value = true
  try {
    const data = await fetchAttendance(row.id, row.occurrenceDateKey)
    attendance.value = data
    roster.value = sortRosterByPathway((data.people || []).map((p) => ({ ...p })))
    snapshotBaseline(roster.value)
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '加载名单失败')
  } finally {
    detailLoading.value = false
  }
}

function csvCell(v: unknown) {
  return `"${String(v ?? '').replace(/"/g, '""')}"`
}

function downloadRosterCsv() {
  const att = attendance.value
  if (!att) return
  const dateKey = detailDateKey.value || att.occurrenceDateKey || ''
  const activityTitle = detailTitle.value || att.title || ''
  const header = ['活动名称', '角色名', '途径', 'RSVP意向', '点名状态', '场次日']
  const lines = [header.map(csvCell).join(',')]
  for (const p of roster.value) {
    lines.push(
      [
        activityTitle,
        p.characterName || '',
        p.pathway || '',
        p.statusLabel || '未报名',
        markLabelOf(p.mark),
        dateKey,
      ]
        .map(csvCell)
        .join(','),
    )
  }
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv; charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  const safe = String(detailTitle.value || att.title || 'activity')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .slice(0, 40)
  a.download = `点名-${safe}-${dateKey || '本场'}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

async function onExportRoster() {
  if (!attendance.value) return
  exporting.value = true
  try {
    if (marksDirty.value) {
      try {
        await ElMessageBox.confirm(
          '有未保存的点名改动，导出将按当前勾选（尚未入库）。建议先「保存点名」再导出。',
          '导出点名表',
          {
            type: 'warning',
            confirmButtonText: '仍按当前导出',
            cancelButtonText: '取消',
          },
        )
      } catch {
        return
      }
    } else if (attendance.value.canEdit && !attendance.value.saved) {
      try {
        await ElMessageBox.confirm(
          '本场点名尚未保存入库；导出按当前状态（可含待定）。需要计入统计请先保存。',
          '导出点名表',
          {
            type: 'info',
            confirmButtonText: '继续导出',
            cancelButtonText: '取消',
          },
        )
      } catch {
        return
      }
    }
    downloadRosterCsv()
    ElMessage.success('已下载点名表')
  } finally {
    exporting.value = false
  }
}

const canSendRosterMail = computed(() => {
  if (!attendance.value) return false
  if (!roster.value.length) return false
  if (!attendance.value.saved) return false
  if (marksDirty.value) return false
  return true
})

const sendRosterMailDisabledReason = computed(() => {
  if (!attendance.value) return '暂无点名数据'
  if (!roster.value.length) return '名单为空，无法发送'
  if (!attendance.value.saved) return '未点名（未入库），请先保存后再发送'
  if (marksDirty.value) return '有未保存改动，请先保存后再发送'
  return '发送邮件'
})

async function onSendRosterMail() {
  if (!attendance.value) return
  if (!canSendRosterMail.value) {
    ElMessage.warning(sendRosterMailDisabledReason.value)
    return
  }
  try {
    await ElMessageBox.confirm(
      '将把已保存的点名表 CSV 发送到「考勤结果收件配置」中的全部收件人。确认发送？',
      '发送邮件',
      {
        type: 'info',
        confirmButtonText: '发送',
        cancelButtonText: '取消',
      },
    )
  } catch {
    return
  }

  mailSending.value = true
  try {
    const dateKey = detailDateKey.value || attendance.value.occurrenceDateKey || ''
    const activityTitle = detailTitle.value || attendance.value.title || ''
    const data = await sendAttendanceMail({
      activityTitle,
      dateKey,
      rows: roster.value.map((p) => ({
        characterName: p.characterName || '',
        pathway: p.pathway || '',
        rsvpLabel: p.statusLabel || '未报名',
        markLabel: markLabelOf(p.mark),
        mark: p.mark,
      })),
    })
    ElMessage.success(`已发送至 ${data.recipientCount} 个邮箱`)
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '发送失败')
  } finally {
    mailSending.value = false
  }
}

async function onSaveAttendance() {
  if (!detailActivityId.value || !attendance.value?.canEdit) return

  saving.value = true
  try {
    const pendingCount = roster.value.filter((p) => p.mark === 'pending').length
    await saveAttendance(detailActivityId.value, {
      marks: roster.value.map((p) => ({
        memberId: String(p.memberId),
        status: p.mark,
        characterName: p.characterName,
      })),
      dateKey: detailDateKey.value || attendance.value.occurrenceDateKey,
    })
    ElMessage.success(
      pendingCount > 0
        ? `点名已保存（仍有 ${pendingCount} 人待定，卡片为「部分点名」）`
        : '点名已保存',
    )
    await load()
    resetDrawerEditorState()
    drawerOpen.value = false
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '保存失败')
  } finally {
    saving.value = false
  }
}

function openMemberDetail(row: MemberStatRow) {
  detailMember.value = row
  memberDrawerOpen.value = true
}

function statusTone(status: string) {
  if (status === 'present') return 'success'
  if (status === 'leave') return 'warning'
  if (status === 'absent') return 'danger'
  if (status === 'pending' || status === 'maybe') return 'info'
  return 'info'
}

watch(tab, (name) => {
  if (name === 'members' && !memberRows.value.length && !memberLoading.value) {
    loadMembers()
  }
  if (name === 'mail' && !mailSettings.value && !mailLoading.value) {
    loadMailSettings()
  }
})

onMounted(load)
</script>

<template>
  <div class="page" v-loading="loading">
    <header class="head">
      <div>
        <h1>出勤看板</h1>
        <p class="sub">
          今日 / 本周 RSVP 与点名；点卡片确认考勤。成员摘要看已确认出勤。
          <span v-if="dateLine" class="meta">今日 {{ dateLine }}</span>
          <span v-if="weekRange" class="meta">本周 {{ weekRange }}</span>
        </p>
      </div>
      <el-button type="primary" :loading="refreshLoading" @click="refresh">刷新</el-button>
    </header>

    <el-tabs v-model="tab" class="tabs">
      <el-tab-pane label="今日一屏" name="today">
        <div class="pane-scroll">
          <div v-if="!today.length" class="empty">今日暂无活动</div>
          <div v-else class="cards">
            <button
              v-for="row in today"
              :key="row.id"
              type="button"
              class="card"
              @click="openDetail(row)"
            >
              <div class="card-top">
                <span class="card-title">{{ row.title }}</span>
                <div class="card-tags">
                  <el-tag size="small" :type="phaseTagType(row)" effect="plain">
                    {{ row.occurrencePhaseLabel || row.statusLabel || '—' }}
                  </el-tag>
                  <el-tag
                    size="small"
                    :type="attendanceStatusOf(row.attendance).tagType"
                    effect="plain"
                  >{{ attendanceStatusOf(row.attendance).label }}</el-tag>
                </div>
              </div>
              <div class="card-time">{{ row.startText || '时间待定' }}</div>
              <div class="card-rsvp">{{ rsvpLine(row.rsvpCounts) }}</div>
              <div v-if="attendanceLine(row)" class="card-att">{{ attendanceLine(row) }}</div>
              <div v-if="row.enableTeam && row.teamSummary" class="card-team">
                招募中 {{ row.teamSummary.recruitingCount }} 队
                <template v-if="row.teamSummary.seatsShort > 0">
                  · 差 {{ row.teamSummary.seatsShort }} 人
                </template>
                <template v-else-if="row.teamSummary.recruitingCount === 0"> · 无招募中</template>
              </div>
              <div v-else-if="row.enableTeam" class="card-team muted">已开启组队</div>
            </button>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="本周概览" name="week">
        <div class="table-wrap">
          <el-table
            :data="week"
            stripe
            table-layout="fixed"
            height="100%"
            style="width: 100%"
            empty-text="本周暂无活动"
            @row-click="openDetail"
          >
            <el-table-column label="日期" min-width="1" show-overflow-tooltip>
              <template #default="{ row }">
                {{ row.occurrenceDateKey || '—' }}
              </template>
            </el-table-column>
            <el-table-column prop="title" label="活动" min-width="1" show-overflow-tooltip />
            <el-table-column label="本场时间" min-width="1" show-overflow-tooltip>
              <template #default="{ row }">{{ row.startText || '—' }}</template>
            </el-table-column>
            <el-table-column label="阶段" min-width="1" align="center">
              <template #default="{ row }">
                <el-tag size="small" :type="phaseTagType(row)" effect="plain">
                  {{ row.occurrencePhaseLabel || row.statusLabel || '—' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="点名" min-width="1" align="center">
              <template #default="{ row }">
                <el-tag
                  size="small"
                  :type="attendanceStatusOf(row.attendance).tagType"
                  effect="plain"
                >{{ attendanceStatusOf(row.attendance).label }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="参加" min-width="1" align="center">
              <template #default="{ row }">{{ row.rsvpCounts.going }}</template>
            </el-table-column>
            <el-table-column label="待定" min-width="1" align="center">
              <template #default="{ row }">{{ row.rsvpCounts.maybe }}</template>
            </el-table-column>
            <el-table-column label="请假" min-width="1" align="center">
              <template #default="{ row }">{{ row.rsvpCounts.decline }}</template>
            </el-table-column>
            <el-table-column label="出勤" min-width="1" align="center">
              <template #default="{ row }">
                <template v-if="row.attendance?.saved">{{ row.attendance.presentCount }}</template>
                <span v-else class="muted">—</span>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="成员摘要" name="members">
        <div class="members-pane">
          <div class="members-toolbar">
            <span class="count-badge" title="在职成员总数（与成员列表同口径）">共 {{ memberRows.length }} 人</span>
            <span class="muted">近</span>
            <el-select v-model="memberWeeks" style="width: 88px" @change="loadMembers">
              <el-option :value="2" label="2 周" />
              <el-option :value="4" label="4 周" />
              <el-option :value="8" label="8 周" />
            </el-select>
            <span v-if="memberCutoff" class="muted">统计自 {{ memberCutoff }} 起的已确认点名</span>
          </div>
          <div class="table-wrap">
            <el-table
              v-loading="memberLoading"
              class="members-table"
              :data="memberRows"
              stripe
              table-layout="fixed"
              height="100%"
              style="width: 100%"
              empty-text="暂无在职成员"
              :row-class-name="pathwayRowClassName"
              @row-click="openMemberDetail"
            >
              <el-table-column label="角色名" min-width="1" show-overflow-tooltip>
                <template #default="{ row }">{{ row.characterName || '—' }}</template>
              </el-table-column>
              <el-table-column label="途径" min-width="1" prop="pathway" sortable show-overflow-tooltip>
                <template #default="{ row }">
                  <span
                    class="pathway-tag"
                    :class="pathwayTagClass(row.pathway)"
                    :title="row.pathway || ''"
                  >{{ row.pathway || '—' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="出勤" min-width="1" align="center" prop="present" sortable />
              <el-table-column label="请假" min-width="1" align="center" prop="leave" sortable />
              <el-table-column label="缺勤" min-width="1" align="center" prop="absent" sortable />
            </el-table>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="考勤结果收件配置" name="mail">
        <div v-loading="mailLoading" class="mail-pane">
          <div class="mail-smtp">
            <div class="mail-smtp-status">
              <template v-if="mailSettings?.smtp?.configured">
                <el-tag type="success" effect="plain" size="small">SMTP 已配置</el-tag>
                <span class="muted">
                  发件 {{ mailSettings.smtp.from || mailSettings.smtp.userMasked }}
                  / {{ mailSettings.smtp.host }}:{{ mailSettings.smtp.port }}
                </span>
              </template>
              <template v-else>
                <el-tag type="danger" effect="plain" size="small">SMTP 未配置</el-tag>
                <span class="muted">
                  请在云主机 / 本机
                  <code>cloud/dev-server/.env</code>
                  填写 SMTP_HOST、SMTP_USER、SMTP_PASS、SMTP_FROM 后重启 Node（QQ 邮：smtp.qq.com:465 + 授权码）
                </span>
              </template>
            </div>
            <p class="mail-smtp-extra muted">
              收件人与标题前缀保存在云库；点名抽屉「发送邮件」会把已保存点名 CSV 发给下列全部地址。最多
              {{ mailSettings?.maxRecipients || 20 }} 个。修改前缀或添加收件人后都可点击「保存配置」写入云库，刷新后仍保留。
            </p>
          </div>

          <div class="mail-prefix">
            <label class="mail-prefix-label">邮件标题前缀</label>
            <div class="mail-prefix-row">
              <el-input
                v-model="mailSubjectPrefix"
                maxlength="40"
                clearable
                placeholder="如：云雾俱乐部考勤点名"
                class="mail-prefix-input"
              />
              <span class="mail-prefix-preview-wrap">
                <span class="mail-prefix-preview-label">预览</span>
                <span class="mail-prefix-preview-arrow" aria-hidden="true">→</span>
                <span class="mail-prefix-preview">{{ mailSubjectPreview }}</span>
              </span>
            </div>
          </div>

          <div class="mail-add-block">
            <label class="mail-prefix-label">增加收件人</label>
            <div class="mail-add">
              <div class="mail-add-left">
                <el-input
                  v-model="mailNewEmail"
                  placeholder="邮箱地址"
                  clearable
                  class="mail-add-email"
                  @keyup.enter="addMailRecipient"
                />
                <el-input
                  v-model="mailNewRemark"
                  placeholder="备注（可选）"
                  clearable
                  class="mail-add-remark"
                  @keyup.enter="addMailRecipient"
                />
                <el-button @click="addMailRecipient">添加</el-button>
              </div>
              <div class="mail-add-right">
                <span class="muted mail-status">
                  <template v-if="mailListDirty">未保存更改 · 前缀与收件人 {{ mailDraft.length }} 人</template>
                  <template v-else>已保存 · {{ mailDraft.length }} 人</template>
                </span>
                <el-button type="primary" :loading="mailSaving" @click="saveMailRecipients">
                  保存配置
                </el-button>
              </div>
            </div>
          </div>

          <div class="table-wrap mail-table-wrap">
            <el-table
              :data="mailDraft"
              stripe
              empty-text="暂无收件人"
              class="mail-table"
              height="100%"
              style="width: 100%"
            >
              <el-table-column label="邮箱" min-width="220" prop="email" show-overflow-tooltip />
              <el-table-column label="备注" min-width="140" prop="remark" show-overflow-tooltip>
                <template #default="{ row }">{{ row.remark || '—' }}</template>
              </el-table-column>
              <el-table-column label="操作" width="100" align="center">
                <template #default="{ row }">
                  <el-button link type="danger" @click="removeMailRecipient(row.email)">移除</el-button>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-drawer
      v-model="drawerOpen"
      :title="drawerTitle"
      size="920px"
      :before-close="onDrawerBeforeClose"
    >
      <div v-loading="detailLoading" class="drawer-body">
        <template v-if="attendance">
          <div class="drawer-sum">
            <p class="sum-line">
              RSVP 意向：参加 {{ attendance.goingCount }} · 待定 {{ rsvpMaybeCount }} · 请假
              {{ rsvpDeclineCount }}
            </p>
            <p
              class="sum-line"
              :class="attendance.saved ? 'sum-att-saved' : 'sum-att-unsaved'"
            >
              点名状态：名单 {{ roster.length }} 人 · 出勤 {{ liveMarkCounts.present }} · 请假
              {{ liveMarkCounts.leave }} · 缺勤 {{ liveMarkCounts.absent }}
              · 待定 {{ liveMarkCounts.pending }}
            </p>
          </div>
          <p v-if="!attendance.canEdit" class="hint">
            本场尚未开始，暂不能改点名，仅可查看名单与成员小程序里填的 RSVP 意向。
          </p>
          <p v-else class="hint">
            打开抽屉时会按每人的 RSVP 意向自动预填点名（参加→出勤、请假→请假、待定→待定、未填意向→缺勤）。
            带「依意向」表示还没被你改过；点勾选切换后标记会消失。
            勾选颜色：出勤绿 / 请假黄 / 缺勤红 / 待定蓝。
            允许带「待定」保存：无人待定为「已完成」，仍有待定为「部分点名」。
            批量操作只作用于当前筛选结果（筛「全部」则动全体）。
            左侧色条与行背景表示途径（与成员列表一致）。
            有未保存改动时，点遮罩或关闭会二次确认，避免白点。
            <template v-if="!attendance.occurrenceEnded">
              活动进行中可先预点并保存；统计以场次结束后已保存的结果为准。
            </template>
            <template v-else>场次已结束，保存后计入出勤看板与成员摘要。</template>
          </p>

          <div class="drawer-sticky">
            <div class="drawer-actions">
              <div class="drawer-actions-left">
                <el-button
                  v-if="attendance.canEdit"
                  type="primary"
                  :loading="saving"
                  @click="onSaveAttendance"
                >
                  保存
                  <span v-if="marksDirty" class="dirty-dot" title="有未保存改动">未保存</span>
                </el-button>
                <el-dropdown
                  v-if="attendance.canEdit"
                  trigger="click"
                  @command="onBulkCommand"
                >
                  <el-button>
                    批量操作
                    <span class="bulk-caret">▾</span>
                  </el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item command="present" :disabled="!bulkTargets.length">
                        标为出勤（{{ bulkTargets.length }}）
                      </el-dropdown-item>
                      <el-dropdown-item command="absent" :disabled="!bulkTargets.length">
                        标为缺勤（{{ bulkTargets.length }}）
                      </el-dropdown-item>
                      <el-dropdown-item
                        divided
                        command="reset"
                        :disabled="!bulkTargets.length"
                      >
                        按意向重置（{{ bulkTargets.length }}）
                      </el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
                <el-button
                  v-if="attendance.canEdit"
                  :icon="Picture"
                  :disabled="partyOcrParsing"
                  title="组队截图识别出勤"
                  @click="openPartyOcr"
                >
                  OCR识图
                </el-button>
                <el-button
                  :icon="Download"
                  :loading="exporting"
                  title="导出点名表"
                  @click="onExportRoster"
                >
                  导出
                </el-button>
                <el-button
                  :icon="Message"
                  :loading="mailSending"
                  :disabled="!canSendRosterMail"
                  :title="sendRosterMailDisabledReason"
                  @click="onSendRosterMail"
                >
                  发送邮件
                </el-button>
              </div>
              <div class="name-search">
                <el-input
                  v-model="nameQuery"
                  clearable
                  placeholder="角色名 / 拼音首字母"
                  class="name-search-input"
                  @keyup.enter="locateNameHits({ cycle: true })"
                >
                  <template #append>
                    <el-button
                      :icon="Search"
                      title="搜索并定位（多命中时切换下一个）"
                      aria-label="搜索并定位"
                      @click="locateNameHits({ cycle: true })"
                    />
                  </template>
                </el-input>
                <span v-if="nameQuery.trim()" class="name-search-meta muted">
                  <template v-if="nameHitCount > 1">
                    命中 {{ nameHitCount }} 人 · 按回车滚动到下一个
                  </template>
                  <template v-else-if="nameHitCount === 1">命中 1 人</template>
                  <template v-else>无匹配</template>
                </span>
              </div>
            </div>
            <div class="mark-chips">
              <button
                type="button"
                class="chip"
                :class="{ on: markFilter === 'all' }"
                @click="markFilter = 'all'"
              >
                全部 {{ roster.length }}
              </button>
              <button
                type="button"
                class="chip"
                :class="{ on: markFilter === 'present' }"
                @click="markFilter = 'present'"
              >
                出勤 {{ liveMarkCounts.present }}
              </button>
              <button
                type="button"
                class="chip"
                :class="{ on: markFilter === 'leave' }"
                @click="markFilter = 'leave'"
              >
                请假 {{ liveMarkCounts.leave }}
              </button>
              <button
                type="button"
                class="chip"
                :class="{ on: markFilter === 'absent' }"
                @click="markFilter = 'absent'"
              >
                缺勤 {{ liveMarkCounts.absent }}
              </button>
              <button
                type="button"
                class="chip"
                :class="{ on: markFilter === 'pending' }"
                @click="markFilter = 'pending'"
              >
                待定 {{ liveMarkCounts.pending }}
              </button>
            </div>
          </div>

          <ul v-if="filteredRoster.length" class="roster-grid">
            <li
              v-for="p in filteredRoster"
              :id="`roster-${p.memberId}`"
              :key="p.memberId"
              class="roster-card"
              :class="rosterCardClass(p)"
            >
              <div class="card-top-line">
                <span class="name" :title="p.characterName || ''">{{ p.characterName || '—' }}</span>
                <span
                  v-if="isNameHit(p.memberId) && nameQuery.trim()"
                  class="search-hit-badge"
                  title="角色名搜索命中"
                >定位</span>
                <span
                  v-if="!attendance.saved"
                  class="auto-hint auto-hint--dim"
                  :class="{ ghost: !p.fromAuto }"
                  :title="p.fromAuto ? '尚未手工改过，仍按 RSVP 意向预填' : undefined"
                  :aria-hidden="p.fromAuto ? undefined : 'true'"
                >依意向</span>
                <span class="rsvp-pill muted">RSVP {{ p.statusLabel || '未报名' }}</span>
              </div>
              <div class="col-marks">
                <button
                  v-for="opt in markOptions"
                  :key="opt.value"
                  type="button"
                  class="sq-opt"
                  :class="[
                    `mark-${opt.value}`,
                    {
                      checked: p.mark === opt.value,
                      disabled: !attendance.canEdit,
                    },
                  ]"
                  :disabled="!attendance.canEdit"
                  :aria-pressed="p.mark === opt.value"
                  @click="setMark(p, opt.value)"
                >
                  <span class="sq-box" aria-hidden="true">
                    <span v-if="p.mark === opt.value" class="sq-check">✓</span>
                  </span>
                  <span class="sq-label">{{ opt.label }}</span>
                </button>
              </div>
            </li>
          </ul>
          <p v-else class="muted empty-filter">当前筛选下无人</p>
        </template>
      </div>
    </el-drawer>

    <el-dialog
      v-model="partyOcrOpen"
      title="组队截图识别出勤"
      width="720px"
      destroy-on-close
      append-to-body
      class="party-ocr-dialog"
    >
      <div class="party-ocr-body">
        <div class="party-ocr-fixed">
          <p v-if="!partyOcrHasResults" class="party-ocr-hint">
            把游戏组队面板截图拖进来或点击选择；也可用
            <kbd>Ctrl</kbd>+<kbd>V</kbd> 粘贴（粘贴后自动识别）。
            核对匹配后勾选，再预填出勤，最后在抽屉里「保存点名」。
          </p>
          <p v-else class="party-ocr-hint compact">
            核对下表后勾选命中行 →「将勾选标为出勤」→ 回抽屉「保存点名」。
            可继续 <kbd>Ctrl</kbd>+<kbd>V</kbd> 加图后点「开始识别」。
          </p>
          <div v-if="!partyOcrHasResults" class="party-ocr-upload">
            <el-upload
              v-model:file-list="partyOcrUploadList"
              drag
              multiple
              accept="image/png,image/jpeg,image/webp,image/bmp"
              :auto-upload="false"
              :limit="PARTY_OCR_MAX"
              :on-change="onPartyOcrUploadChange"
              :on-remove="onPartyOcrUploadRemove"
              :disabled="partyOcrParsing"
            >
              <div class="party-ocr-upload-text">拖拽到此处，或点击选择截图</div>
              <div class="party-ocr-upload-sub">
                PNG / JPG · 最多 {{ PARTY_OCR_MAX }} 张 · Ctrl+V 粘贴后自动识别
              </div>
            </el-upload>
            <el-button
              type="primary"
              :loading="partyOcrParsing"
              :disabled="!partyOcrFiles.length"
              @click="runPartyOcr"
            >
              开始识别
            </el-button>
          </div>
          <div v-else class="party-ocr-bar">
            <div class="party-ocr-files">
              <span
                v-for="f in partyOcrUploadList"
                :key="f.uid"
                class="party-file-chip"
                :title="f.name"
              >
                <span class="party-file-name">{{ f.name }}</span>
                <button
                  type="button"
                  class="party-file-remove"
                  :disabled="partyOcrParsing"
                  aria-label="移除"
                  @click="removePartyOcrFile(f)"
                >
                  ×
                </button>
              </span>
              <span v-if="!partyOcrUploadList.length" class="muted">尚未选择截图</span>
            </div>
            <div class="party-ocr-bar-actions">
              <el-upload
                v-model:file-list="partyOcrUploadList"
                multiple
                accept="image/png,image/jpeg,image/webp,image/bmp"
                :auto-upload="false"
                :limit="PARTY_OCR_MAX"
                :show-file-list="false"
                :on-change="onPartyOcrUploadChange"
                :disabled="partyOcrParsing"
              >
                <el-button size="small">添加截图</el-button>
              </el-upload>
              <el-button
                type="primary"
                size="small"
                :loading="partyOcrParsing"
                :disabled="!partyOcrFiles.length"
                @click="runPartyOcr"
              >
                重新识别
              </el-button>
            </div>
          </div>
          <p v-if="partyOcrSummary" class="party-ocr-sum">{{ partyOcrSummary }}</p>
        </div>
        <div v-if="partyOcrHasResults" class="party-ocr-results">
          <el-table
            :data="partyOcrMatches"
            size="small"
            :max-height="partyTableMaxHeight"
            stripe
          >
            <el-table-column width="48" align="center">
              <template #default="{ row }">
                <el-checkbox
                  v-model="row.selected"
                  :disabled="!row.memberId || row.status !== 'matched'"
                />
              </template>
            </el-table-column>
            <el-table-column label="截图识别" min-width="140" show-overflow-tooltip>
              <template #default="{ row }">
                {{ row.rawText }}
                <span v-if="row.truncated" class="muted">（截断）</span>
              </template>
            </el-table-column>
            <el-table-column label="匹配成员" min-width="160" show-overflow-tooltip>
              <template #default="{ row }">
                <template v-if="row.characterName">
                  <span>{{ row.characterName }}</span>
                  <span
                    v-if="matchMethodLabel(row.method)"
                    class="match-note muted"
                    :title="matchMethodLabel(row.method)"
                  >{{ matchMethodLabel(row.method) }}</span>
                </template>
                <span v-else class="muted">未在在职名单中</span>
              </template>
            </el-table-column>
            <el-table-column label="状态" width="88" align="center">
              <template #default="{ row }">
                <el-tag
                  size="small"
                  :type="
                    row.status === 'matched'
                      ? 'success'
                      : row.status === 'ambiguous'
                        ? 'warning'
                        : 'info'
                  "
                  effect="plain"
                >
                  {{
                    row.status === 'matched'
                      ? '命中'
                      : row.status === 'ambiguous'
                        ? '歧义'
                        : '未匹配'
                  }}
                </el-tag>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </div>
      <template #footer>
        <el-button @click="partyOcrOpen = false">取消</el-button>
        <el-button
          type="primary"
          :disabled="!partyOcrSelectedCount || partyOcrParsing"
          @click="applyPartyOcrPresent"
        >
          将勾选标为出勤（{{ partyOcrSelectedCount }}）
        </el-button>
      </template>
    </el-dialog>

    <el-drawer
      v-model="memberDrawerOpen"
      :title="detailMember ? `${detailMember.characterName} · 近场明细` : '明细'"
      size="420px"
    >
      <template v-if="detailMember">
        <p class="drawer-sum">
          出勤 {{ detailMember.present }} · 请假 {{ detailMember.leave }} · 缺勤 {{ detailMember.absent }}
        </p>
        <ul class="recent-list">
          <li
            v-for="(r, i) in detailMember.recent as MemberStatRecent[]"
            :key="`${r.activityId}-${r.dateKey}-${i}`"
          >
            <span class="recent-date">{{ r.dateKey }}</span>
            <span class="recent-title">{{ r.title }}</span>
            <el-tag size="small" :type="statusTone(r.status)" effect="plain">{{ r.statusLabel }}</el-tag>
          </li>
        </ul>
        <p v-if="!detailMember.recent?.length" class="muted">暂无已确认点名</p>
      </template>
    </el-drawer>
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  height: calc(100vh - var(--header-height) - 2 * var(--space-5));
  min-height: 360px;
  overflow: hidden;
}

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  flex-shrink: 0;
}

.head h1 {
  margin: 0 0 var(--space-2);
  font-size: var(--font-size-xl);
  color: var(--color-text);
}

.sub {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  line-height: 1.5;
}

.meta {
  display: inline-block;
  margin-left: var(--space-3);
  color: var(--color-text-muted);
}

.tabs {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.tabs :deep(.el-tabs__header) {
  flex-shrink: 0;
}

.tabs :deep(.el-tabs__content) {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.tabs :deep(.el-tab-pane) {
  height: 100%;
}

.pane-scroll {
  height: 100%;
  overflow: auto;
  padding-right: 2px;
}

.table-wrap {
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.members-pane {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  gap: var(--space-3);
}

.mail-pane {
  height: 100%;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-right: 2px;
}

.mail-pane > .mail-smtp,
.mail-pane > .mail-prefix,
.mail-pane > .mail-add-block {
  flex-shrink: 0;
}

.mail-smtp {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-elevated);
  font-size: var(--font-size-sm);
}

.mail-smtp-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.mail-smtp code {
  padding: 0 4px;
  border-radius: 3px;
  background: var(--color-surface);
  color: var(--color-brand-hover);
  font-size: 12px;
}

.mail-smtp-extra {
  margin: 0;
  font-size: var(--font-size-sm);
  line-height: 1.5;
}

.mail-prefix {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mail-prefix-label {
  font-size: var(--font-size-sm);
  color: var(--color-text);
  font-weight: 600;
}

.mail-prefix-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.mail-prefix-input {
  width: 260px;
  max-width: 36vw;
  flex: 0 1 auto;
}

.mail-prefix-preview-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: var(--el-component-size, 32px);
  font-size: var(--font-size-sm);
  line-height: 1;
}

.mail-prefix-preview-label,
.mail-prefix-preview-arrow,
.mail-prefix-preview {
  display: inline-flex;
  align-items: center;
  line-height: 1;
}

.mail-prefix-preview-label {
  color: var(--color-text-muted);
  flex-shrink: 0;
}

.mail-prefix-preview-arrow {
  color: var(--color-text-muted);
  flex-shrink: 0;
}

.mail-prefix-preview {
  color: var(--color-warning-hover);
  font-weight: 600;
}

.mail-add-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mail-add {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-3);
}

.mail-add-left {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  flex: 1 1 auto;
}

.mail-add-right {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--space-2);
  margin-left: auto;
  flex-shrink: 0;
}

.mail-add-email,
.mail-add-remark {
  width: 260px;
  max-width: 36vw;
  flex: 0 1 auto;
}

.mail-add-left :deep(.el-button) {
  flex-shrink: 0;
}

.mail-status {
  font-size: 12px;
  white-space: nowrap;
}

.mail-table {
  width: 100%;
}

.mail-table-wrap,
.members-pane .table-wrap {
  flex: 1;
  min-height: 0;
}

.empty {
  padding: var(--space-8) var(--space-4);
  text-align: center;
  color: var(--color-text-muted);
}

.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: var(--space-4);
}

.card {
  text-align: left;
  cursor: pointer;
  padding: var(--space-4);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-text);
  box-shadow: inset 0 1px 0 var(--color-inset-highlight);
  transition: border-color 0.15s ease, background 0.15s ease;
}

.card:hover {
  border-color: var(--color-brand);
  background: var(--color-brand-muted);
}

.card-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.card-tags {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}

.card-title {
  font-weight: 600;
  font-size: var(--font-size-md);
  line-height: 1.35;
}

.card-time {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  margin-bottom: var(--space-2);
}

.card-rsvp {
  font-size: var(--font-size-sm);
  color: var(--color-text);
}

.card-att {
  margin-top: var(--space-1);
  font-size: var(--font-size-sm);
  color: var(--color-success);
}

.card-team {
  margin-top: var(--space-2);
  font-size: var(--font-size-sm);
  color: var(--color-brand-hover);
}

.card-team.muted,
.muted {
  color: var(--color-text-muted);
}

.members-toolbar {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-wrap: wrap;
  flex-shrink: 0;
}

.count-badge {
  font-size: var(--font-size-sm);
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--color-brand);
  background: var(--color-brand-muted);
  border: 1px solid var(--color-brand);
  border-radius: var(--radius-sm);
  padding: 0.15em 0.55em;
}

.members-table {
  width: 100%;
}

.drawer-body {
  min-height: 200px;
}

.drawer-sum {
  margin: 0 0 var(--space-3);
  color: var(--color-text);
  font-size: var(--font-size-md);
  line-height: 1.55;
}

.sum-line {
  margin: 0;
}

.sum-line + .sum-line {
  margin-top: 0.35em;
}

/* 与本周概览「点名」列标签语义一致：已保存绿 / 未点名鲜亮警示红 */
.sum-att-saved {
  color: var(--color-success-hover);
  font-weight: 600;
}

.sum-att-unsaved {
  color: var(--color-danger-bright);
  font-weight: 600;
}

.hint {
  margin: 0 0 var(--space-4);
  font-size: 11px;
  color: var(--color-text-muted);
  line-height: 1.55;
}

.drawer-sticky {
  position: sticky;
  top: 0;
  z-index: 2;
  margin: 0 0 var(--space-3);
  padding: var(--space-2) 0 var(--space-3);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}

.drawer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-3);
  margin: 0 0 var(--space-3);
}

.drawer-actions-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

/* 取消 Element Plus 相邻按钮默认 margin，间距只走 gap，保证均匀 */
.drawer-actions-left :deep(.el-button + .el-button),
.drawer-actions-left :deep(.el-dropdown + .el-button),
.drawer-actions-left :deep(.el-button + .el-dropdown) {
  margin-left: 0;
}

.drawer-actions-left :deep(.el-dropdown) {
  display: inline-flex;
  vertical-align: middle;
}

.dirty-dot {
  display: inline-block;
  margin-left: 6px;
  padding: 0 6px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-danger-bright);
  font-size: 11px;
  font-weight: 700;
  line-height: 1.4;
  letter-spacing: 0.02em;
  color: var(--color-danger-bright);
  background: color-mix(in srgb, var(--color-danger-bright) 14%, transparent);
  vertical-align: middle;
}

.bulk-caret {
  margin-left: 4px;
  opacity: 0.75;
  font-size: 11px;
}

.name-search {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  margin-left: auto;
}

.name-search-input {
  width: min(280px, 100%);
}

/* 输入区 + 放大镜合成一条描边（取消组内分割线 / 按钮边框） */
.name-search-input :deep(.el-input__wrapper) {
  box-shadow: none !important;
  border: 1px solid var(--color-border);
  border-right: none;
  border-radius: var(--radius-sm) 0 0 var(--radius-sm);
  background: var(--color-surface-elevated);
  transition: border-color 0.15s ease;
}

.name-search-input :deep(.el-input-group__append) {
  padding: 0;
  background: var(--color-surface-elevated);
  border: 1px solid var(--color-border);
  border-left: none;
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  box-shadow: none !important;
  color: var(--color-text-secondary);
  transition: border-color 0.15s ease, background 0.15s ease;
}

.name-search-input:hover :deep(.el-input__wrapper),
.name-search-input:hover :deep(.el-input-group__append),
.name-search-input.is-focus :deep(.el-input__wrapper),
.name-search-input.is-focus :deep(.el-input-group__append) {
  border-color: var(--color-brand);
}

.name-search-input :deep(.el-input-group__append .el-button) {
  margin: 0;
  height: 100%;
  padding: 0 12px;
  border: none !important;
  border-radius: 0;
  background: transparent !important;
  box-shadow: none !important;
  color: var(--color-brand-hover);
}

.name-search-input :deep(.el-input-group__append .el-button:hover),
.name-search-input :deep(.el-input-group__append .el-button:focus) {
  border: none !important;
  box-shadow: none !important;
  color: var(--color-brand);
  background: var(--color-brand-muted) !important;
}

.name-search-meta {
  font-size: 12px;
  line-height: 1.3;
  white-space: nowrap;
}

.party-ocr-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  max-height: calc(92vh - 148px);
  overflow: hidden;
}

.party-ocr-fixed {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.party-ocr-results {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.party-ocr-hint {
  margin: 0;
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-elevated);
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
  line-height: 1.55;
}

.party-ocr-hint.compact {
  padding: var(--space-2) var(--space-3);
  font-size: 12px;
  line-height: 1.45;
}

.party-ocr-hint kbd {
  display: inline-block;
  padding: 0 5px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-brand-hover);
  font-size: 11px;
  line-height: 1.4;
}

.party-ocr-upload {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.party-ocr-upload :deep(.el-upload) {
  width: 100%;
}

.party-ocr-upload :deep(.el-upload-dragger) {
  width: 100%;
  padding: var(--space-5) var(--space-4);
  background: var(--color-surface-elevated);
  border: 1px dashed var(--color-border-strong);
  border-radius: var(--radius-md);
}

.party-ocr-upload :deep(.el-upload-dragger:hover) {
  border-color: var(--color-brand);
}

.party-ocr-upload-text {
  color: var(--color-text);
  font-size: var(--font-size-sm);
  font-weight: 600;
}

.party-ocr-upload-sub {
  margin-top: var(--space-2);
  color: var(--color-text-muted);
  font-size: 11px;
}

.party-ocr-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-elevated);
}

.party-ocr-files {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.party-file-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 220px;
  padding: 2px 6px 2px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  font-size: 12px;
  color: var(--color-text-secondary);
}

.party-file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.party-file-remove {
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.party-file-remove:hover:not(:disabled) {
  color: var(--color-danger-bright-hover);
  background: color-mix(in srgb, var(--color-danger-bright) 16%, transparent);
}

.party-file-remove:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.party-ocr-bar-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: var(--space-2);
}

.party-ocr-bar-actions :deep(.el-upload) {
  width: auto;
  display: inline-flex;
}

.party-ocr-sum {
  margin: 0;
  font-size: var(--font-size-sm);
  color: var(--color-text);
  font-weight: 600;
}

.match-note {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  font-weight: 400;
  line-height: 1.3;
}

.mark-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.chip {
  cursor: pointer;
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-text-secondary);
  border-radius: var(--radius-sm);
  padding: 0.25em 0.65em;
  font-size: var(--font-size-sm);
}

.chip:hover {
  border-color: var(--color-brand);
  color: var(--color-brand-hover);
}

.chip.on {
  border-color: var(--color-brand);
  background: var(--color-brand-muted);
  color: var(--color-brand-hover);
  font-weight: 600;
}

.roster-grid {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-2);
}

.roster-card {
  position: relative;
  padding: var(--space-3) var(--space-3) var(--space-3) calc(var(--space-3) + 2px);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  font-size: var(--font-size-sm);
  background: var(--color-surface-elevated);
  box-sizing: border-box;
  min-width: 0;
  transition:
    opacity 0.18s ease,
    border-color 0.18s ease,
    box-shadow 0.18s ease;
}

.roster-card.roster-dim {
  opacity: 0.38;
}

.roster-card.roster-hit {
  border-color: var(--color-brand);
  box-shadow:
    0 0 0 1px var(--color-brand),
    0 0 10px var(--color-brand-glow);
  z-index: 1;
}

.roster-card.roster-hit-primary {
  /* 总时长约 6s，单次脉冲更快 */
  animation: roster-hit-pulse 0.7s ease-in-out 8;
}

@keyframes roster-hit-pulse {
  0%,
  100% {
    box-shadow:
      0 0 0 1px var(--color-brand),
      0 0 8px var(--color-brand-glow);
  }
  50% {
    box-shadow:
      0 0 0 2px var(--color-brand-hover),
      0 0 18px var(--color-brand-glow);
  }
}

.search-hit-badge {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-brand);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  line-height: 1;
  white-space: nowrap;
  color: var(--color-brand-hover);
  background: var(--color-brand-muted);
}


.roster-card.pathway-row-audience {
  background: linear-gradient(
    90deg,
    var(--color-pathway-audience) 0,
    var(--color-pathway-audience) 3px,
    var(--color-pathway-audience-muted) 3px,
    transparent 100%
  );
}
.roster-card.pathway-row-warrior {
  background: linear-gradient(
    90deg,
    var(--color-pathway-warrior) 0,
    var(--color-pathway-warrior) 3px,
    var(--color-pathway-warrior-muted) 3px,
    transparent 100%
  );
}
.roster-card.pathway-row-bard {
  background: linear-gradient(
    90deg,
    var(--color-pathway-bard) 0,
    var(--color-pathway-bard) 3px,
    var(--color-pathway-bard-muted) 3px,
    transparent 100%
  );
}
.roster-card.pathway-row-apprentice {
  background: linear-gradient(
    90deg,
    var(--color-pathway-apprentice) 0,
    var(--color-pathway-apprentice) 3px,
    var(--color-pathway-apprentice-muted) 3px,
    transparent 100%
  );
}
.roster-card.pathway-row-assassin {
  background: linear-gradient(
    90deg,
    var(--color-pathway-assassin) 0,
    var(--color-pathway-assassin) 3px,
    var(--color-pathway-assassin-muted) 3px,
    transparent 100%
  );
}
.roster-card.pathway-row-diviner {
  background: linear-gradient(
    90deg,
    var(--color-pathway-diviner) 0,
    var(--color-pathway-diviner) 3px,
    var(--color-pathway-diviner-muted) 3px,
    transparent 100%
  );
}
.roster-card.pathway-row-pryer {
  background: linear-gradient(
    90deg,
    var(--color-pathway-pryer) 0,
    var(--color-pathway-pryer) 3px,
    var(--color-pathway-pryer-muted) 3px,
    transparent 100%
  );
}

.card-top-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  margin-bottom: var(--space-2);
}

.name {
  color: var(--color-text);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.rsvp-pill {
  margin-left: auto;
  font-size: 11px;
  white-space: nowrap;
}

.auto-hint {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-text-dim);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  line-height: 1;
  white-space: nowrap;
  color: var(--color-text-dim);
  background: transparent;
}

.auto-hint--dim {
  color: var(--color-text-dim);
  border-color: var(--color-text-dim);
}

/** 勾选后隐藏文案但占位，避免顶栏 flex 重排跳动 */
.auto-hint.ghost {
  visibility: hidden;
  pointer-events: none;
  border-color: transparent;
}

.col-marks {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-2);
}

.sq-opt {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  user-select: none;
  padding: 2px 4px;
  border-radius: var(--radius-sm);
  border: none;
  background: transparent;
  font: inherit;
  color: inherit;
}

.sq-opt.disabled,
.sq-opt:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.sq-box {
  width: 15px;
  height: 15px;
  box-sizing: border-box;
  border: 1.5px solid var(--color-border-strong, var(--color-border));
  border-radius: 2px;
  background: transparent;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}

.sq-check {
  font-size: 12px;
  font-weight: 800;
  line-height: 1;
  transform: translateY(-0.5px);
}

.sq-opt:hover:not(.disabled):not(.checked).mark-present .sq-box {
  border-color: var(--color-success);
}
.sq-opt:hover:not(.disabled):not(.checked).mark-leave .sq-box {
  border-color: var(--color-warning);
}
.sq-opt:hover:not(.disabled):not(.checked).mark-absent .sq-box {
  border-color: var(--color-danger);
}
.sq-opt:hover:not(.disabled):not(.checked).mark-pending .sq-box {
  border-color: var(--color-info);
}

.sq-opt.checked.mark-present .sq-box {
  border-color: var(--color-success);
}
.sq-opt.checked.mark-present .sq-check {
  color: var(--color-success-hover);
}
.sq-opt.checked.mark-present .sq-label {
  color: var(--color-success-hover);
}

.sq-opt.checked.mark-leave .sq-box {
  border-color: var(--color-warning);
}
.sq-opt.checked.mark-leave .sq-check {
  color: var(--color-warning-hover);
}
.sq-opt.checked.mark-leave .sq-label {
  color: var(--color-warning-hover);
}

.sq-opt.checked.mark-absent .sq-box {
  border-color: var(--color-danger);
}
.sq-opt.checked.mark-absent .sq-check {
  color: var(--color-danger-hover);
}
.sq-opt.checked.mark-absent .sq-label {
  color: var(--color-danger-hover);
}

.sq-opt.checked.mark-pending .sq-box {
  border-color: var(--color-info);
}
.sq-opt.checked.mark-pending .sq-check {
  color: var(--color-info-hover);
}
.sq-opt.checked.mark-pending .sq-label {
  color: var(--color-info-hover);
}

.sq-label {
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}

.sq-opt.checked .sq-label {
  font-weight: 600;
}

.empty-filter {
  padding: var(--space-4) 0;
}

.pathway-tag {
  display: inline-block;
  max-width: 100%;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: middle;
  box-sizing: border-box;
}

.pathway-tag.pathway-tag-audience {
  color: var(--color-pathway-audience);
  border-color: var(--color-pathway-audience);
  background: var(--color-pathway-audience-muted);
}
.pathway-tag.pathway-tag-warrior {
  color: var(--color-pathway-warrior);
  border-color: var(--color-pathway-warrior);
  background: var(--color-pathway-warrior-muted);
}
.pathway-tag.pathway-tag-bard {
  color: var(--color-pathway-bard);
  border-color: var(--color-pathway-bard);
  background: var(--color-pathway-bard-muted);
}
.pathway-tag.pathway-tag-apprentice {
  color: var(--color-pathway-apprentice);
  border-color: var(--color-pathway-apprentice);
  background: var(--color-pathway-apprentice-muted);
}
.pathway-tag.pathway-tag-assassin {
  color: var(--color-pathway-assassin);
  border-color: var(--color-pathway-assassin);
  background: var(--color-pathway-assassin-muted);
}
.pathway-tag.pathway-tag-diviner {
  color: var(--color-pathway-diviner);
  border-color: var(--color-pathway-diviner);
  background: var(--color-pathway-diviner-muted);
}
.pathway-tag.pathway-tag-pryer {
  color: var(--color-pathway-pryer);
  border-color: var(--color-pathway-pryer);
  background: var(--color-pathway-pryer-muted);
}

.table-wrap :deep(.el-table .pathway-row-audience > td.el-table__cell),
.table-wrap :deep(.el-table .pathway-row-warrior > td.el-table__cell),
.table-wrap :deep(.el-table .pathway-row-bard > td.el-table__cell),
.table-wrap :deep(.el-table .pathway-row-apprentice > td.el-table__cell),
.table-wrap :deep(.el-table .pathway-row-assassin > td.el-table__cell),
.table-wrap :deep(.el-table .pathway-row-diviner > td.el-table__cell),
.table-wrap :deep(.el-table .pathway-row-pryer > td.el-table__cell) {
  background-color: transparent !important;
  background-image: none !important;
}

.table-wrap :deep(.el-table tr.pathway-row-audience) {
  background: linear-gradient(
    90deg,
    var(--color-pathway-audience) 0,
    var(--color-pathway-audience) 3px,
    var(--color-pathway-audience-muted) 3px,
    transparent 100%
  );
}
.table-wrap :deep(.el-table tr.pathway-row-warrior) {
  background: linear-gradient(
    90deg,
    var(--color-pathway-warrior) 0,
    var(--color-pathway-warrior) 3px,
    var(--color-pathway-warrior-muted) 3px,
    transparent 100%
  );
}
.table-wrap :deep(.el-table tr.pathway-row-bard) {
  background: linear-gradient(
    90deg,
    var(--color-pathway-bard) 0,
    var(--color-pathway-bard) 3px,
    var(--color-pathway-bard-muted) 3px,
    transparent 100%
  );
}
.table-wrap :deep(.el-table tr.pathway-row-apprentice) {
  background: linear-gradient(
    90deg,
    var(--color-pathway-apprentice) 0,
    var(--color-pathway-apprentice) 3px,
    var(--color-pathway-apprentice-muted) 3px,
    transparent 100%
  );
}
.table-wrap :deep(.el-table tr.pathway-row-assassin) {
  background: linear-gradient(
    90deg,
    var(--color-pathway-assassin) 0,
    var(--color-pathway-assassin) 3px,
    var(--color-pathway-assassin-muted) 3px,
    transparent 100%
  );
}
.table-wrap :deep(.el-table tr.pathway-row-diviner) {
  background: linear-gradient(
    90deg,
    var(--color-pathway-diviner) 0,
    var(--color-pathway-diviner) 3px,
    var(--color-pathway-diviner-muted) 3px,
    transparent 100%
  );
}
.table-wrap :deep(.el-table tr.pathway-row-pryer) {
  background: linear-gradient(
    90deg,
    var(--color-pathway-pryer) 0,
    var(--color-pathway-pryer) 3px,
    var(--color-pathway-pryer-muted) 3px,
    transparent 100%
  );
}

.table-wrap :deep(.el-table tr.pathway-row-audience:hover > td.el-table__cell),
.table-wrap :deep(.el-table tr.pathway-row-warrior:hover > td.el-table__cell),
.table-wrap :deep(.el-table tr.pathway-row-bard:hover > td.el-table__cell),
.table-wrap :deep(.el-table tr.pathway-row-apprentice:hover > td.el-table__cell),
.table-wrap :deep(.el-table tr.pathway-row-assassin:hover > td.el-table__cell),
.table-wrap :deep(.el-table tr.pathway-row-diviner:hover > td.el-table__cell),
.table-wrap :deep(.el-table tr.pathway-row-pryer:hover > td.el-table__cell) {
  background-color: transparent !important;
}

.recent-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.recent-list li {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) 0;
  border-bottom: 1px solid var(--color-border);
  font-size: var(--font-size-sm);
}

.recent-date {
  color: var(--color-text-muted);
  width: 96px;
  flex-shrink: 0;
}

.recent-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:deep(.el-table__row) {
  cursor: pointer;
}
</style>
