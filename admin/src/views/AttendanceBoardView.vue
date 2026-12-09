<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { UploadFile, UploadFiles, UploadRawFile, UploadUserFile } from 'element-plus'
import {
  fetchAttendance,
  fetchMemberStats,
  fetchTodayBoard,
  fetchWeekBoard,
  saveAttendance,
  type AttendanceMark,
  type AttendancePayload,
  type AttendancePerson,
  type BoardActivity,
  type BoardMeta,
  type MemberStatRecent,
  type MemberStatRow,
  type RsvpCounts,
} from '@/api/board'
import { parsePartyOcrImages, type PartyOcrMatch } from '@/api/ocr'
import { pathwayRowClassName, pathwayTagClass, resolvePathwayKey } from '@/utils/pathway'

const MARK_OPTIONS_FULL: { value: AttendanceMark; label: string }[] = [
  { value: 'present', label: '出勤' },
  { value: 'leave', label: '请假' },
  { value: 'absent', label: '缺勤' },
  { value: 'pending', label: '待定' },
]
const MARK_OPTIONS_SAVED = MARK_OPTIONS_FULL.filter((o) => o.value !== 'pending')

const tab = ref<'today' | 'week' | 'members'>('today')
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

const drawerOpen = ref(false)
const detailLoading = ref(false)
const saving = ref(false)
const attendance = ref<AttendancePayload | null>(null)
/** 抽屉内可编辑名单（含当前 mark / fromAuto） */
const roster = ref<AttendancePerson[]>([])
const baselineMarks = ref<Record<string, AttendanceMark>>({})
const markFilter = ref<'all' | AttendanceMark>('all')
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

const markOptions = computed(() =>
  attendance.value?.saved ? MARK_OPTIONS_SAVED : MARK_OPTIONS_FULL,
)

const liveMarkCounts = computed(() => {
  const c = { present: 0, leave: 0, absent: 0, pending: 0 }
  for (const p of roster.value) {
    if (p.mark in c) c[p.mark as keyof typeof c] += 1
  }
  return c
})

/** 与成员列表途径筛选项顺序一致：观众→战士→歌颂→学徒→占卜→窥秘→未填 */
const PATHWAY_SORT_ORDER = ['audience', 'warrior', 'bard', 'apprentice', 'diviner', 'pryer'] as const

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

const marksDirty = computed(() => {
  if (!attendance.value?.canEdit) return false
  for (const p of roster.value) {
    const mid = String(p.memberId || '')
    if (!mid) continue
    if ((baselineMarks.value[mid] || '') !== p.mark) return true
  }
  return Object.keys(baselineMarks.value).length !== roster.value.length
})

const pendingPeople = computed(() => roster.value.filter((p) => p.mark === 'pending'))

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
  if (attendance.value.saved && mark === 'pending') return
  person.mark = mark
  person.markLabel = markLabelOf(mark)
  person.fromAuto = false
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

async function refresh() {
  if (tab.value === 'members') await loadMembers()
  else await load()
}

const refreshLoading = computed(() =>
  tab.value === 'members' ? memberLoading.value : loading.value,
)

const drawerTitle = computed(() => {
  const name = detailTitle.value || attendance.value?.title || '本场点名'
  const dk = detailDateKey.value || attendance.value?.occurrenceDateKey || ''
  if (!dk) return name
  const saved = attendance.value?.saved ? ' · 已保存' : ''
  return `${name} · 场次 ${dk}${saved}`
})

const rsvpMaybeCount = computed(
  () => attendance.value?.people.filter((p) => p.status === 'maybe').length || 0,
)
const rsvpDeclineCount = computed(
  () => attendance.value?.people.filter((p) => p.status === 'decline').length || 0,
)

async function openDetail(row: BoardActivity) {
  detailTitle.value = row.title
  detailDateKey.value = row.occurrenceDateKey
  detailActivityId.value = row.id
  attendance.value = null
  roster.value = []
  baselineMarks.value = {}
  markFilter.value = 'all'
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

async function onSaveAttendance() {
  if (!detailActivityId.value || !attendance.value?.canEdit) return
  if (pendingPeople.value.length) {
    const names = pendingPeople.value
      .slice(0, 8)
      .map((p) => p.characterName || p.memberId)
      .join('、')
    const more =
      pendingPeople.value.length > 8 ? ` 等 ${pendingPeople.value.length} 人` : ''
    try {
      await ElMessageBox.alert(
        `仍有待定未确认：${names}${more}。请改为出勤 / 请假 / 缺勤后再保存。`,
        '无法保存',
        { type: 'warning', confirmButtonText: '知道了' },
      )
    } catch {
      /* ignore */
    }
    markFilter.value = 'pending'
    return
  }

  saving.value = true
  try {
    const data = await saveAttendance(detailActivityId.value, {
      marks: roster.value.map((p) => ({
        memberId: String(p.memberId),
        status: p.mark,
        characterName: p.characterName,
      })),
      dateKey: detailDateKey.value || attendance.value.occurrenceDateKey,
    })
    ElMessage.success('点名已保存')
    attendance.value = data
    roster.value = sortRosterByPathway((data.people || []).map((p) => ({ ...p })))
    snapshotBaseline(roster.value)
    markFilter.value = 'all'
    await load()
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
          <div v-if="!today.length" class="empty">今日暂无本场活动</div>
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
                <el-tag size="small" :type="phaseTagType(row)" effect="plain">
                  {{ row.occurrencePhaseLabel || row.statusLabel || '—' }}
                </el-tag>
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
            <el-table-column label="日期" width="120">
              <template #default="{ row }">
                {{ row.occurrenceDateKey || '—' }}
              </template>
            </el-table-column>
            <el-table-column prop="title" label="活动" min-width="160" show-overflow-tooltip />
            <el-table-column label="本场时间" min-width="140" show-overflow-tooltip>
              <template #default="{ row }">{{ row.startText || '—' }}</template>
            </el-table-column>
            <el-table-column label="阶段" width="100">
              <template #default="{ row }">
                <el-tag size="small" :type="phaseTagType(row)" effect="plain">
                  {{ row.occurrencePhaseLabel || row.statusLabel || '—' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="参加" width="64" align="center">
              <template #default="{ row }">{{ row.rsvpCounts.going }}</template>
            </el-table-column>
            <el-table-column label="待定" width="64" align="center">
              <template #default="{ row }">{{ row.rsvpCounts.maybe }}</template>
            </el-table-column>
            <el-table-column label="请假" width="64" align="center">
              <template #default="{ row }">{{ row.rsvpCounts.decline }}</template>
            </el-table-column>
            <el-table-column label="出勤" width="88" align="center">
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
    </el-tabs>

    <el-drawer v-model="drawerOpen" :title="drawerTitle" size="920px">
      <div v-loading="detailLoading" class="drawer-body">
        <template v-if="attendance">
          <div class="drawer-sum">
            <p class="sum-line">
              RSVP 意向：参加 {{ attendance.goingCount }} · 待定 {{ rsvpMaybeCount }} · 请假
              {{ rsvpDeclineCount }}
            </p>
            <p class="sum-line">
              点名状态：名单 {{ roster.length }} 人 · 出勤 {{ liveMarkCounts.present }} · 请假
              {{ liveMarkCounts.leave }} · 缺勤 {{ liveMarkCounts.absent }}
              <template v-if="!attendance.saved || liveMarkCounts.pending > 0">
                · 待定 {{ liveMarkCounts.pending }}
              </template>
            </p>
          </div>
          <p v-if="!attendance.canEdit" class="hint">
            本场尚未开始，暂不能改点名，仅可查看名单与成员小程序里填的 RSVP 意向。
          </p>
          <p v-else class="hint">
            打开抽屉时会按每人的 RSVP 意向自动预填点名（参加→出勤、请假→请假、待定→待定、未填意向→缺勤）。
            带「依意向」表示还没被你改过；点方形勾选切换后标记会消失。
            保存时每人只能是出勤 / 请假 / 缺勤，若还有「待定」会提示你先改完。
            左侧色条与行背景表示途径（与成员列表一致）。
            <template v-if="!attendance.occurrenceEnded">
              活动进行中可先预点并保存；统计以场次结束后已保存的结果为准。
            </template>
            <template v-else>场次已结束，保存后计入出勤看板与成员摘要。</template>
          </p>

          <div class="drawer-sticky">
            <div class="drawer-actions">
              <el-button
                v-if="attendance.canEdit"
                type="primary"
                :loading="saving"
                @click="onSaveAttendance"
              >
                保存点名
              </el-button>
              <el-button
                v-if="attendance.canEdit"
                :disabled="partyOcrParsing"
                @click="openPartyOcr"
              >
                组队截图识别
              </el-button>
              <el-button :loading="exporting" @click="onExportRoster">导出点名表</el-button>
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
                v-if="!attendance.saved || liveMarkCounts.pending > 0"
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
              :key="p.memberId"
              class="roster-card"
              :class="rosterPathwayClass(p.pathway)"
            >
              <div class="card-top-line">
                <span class="name" :title="p.characterName || ''">{{ p.characterName || '—' }}</span>
                <span
                  v-if="p.fromAuto && !attendance.saved"
                  class="auto-hint"
                  title="尚未手工改过，仍按 RSVP 意向预填"
                >依意向</span>
                <span class="rsvp-pill muted">RSVP {{ p.statusLabel || '未报名' }}</span>
              </div>
              <div class="col-marks">
                <button
                  v-for="opt in markOptions"
                  :key="opt.value"
                  type="button"
                  class="sq-opt"
                  :class="{
                    checked: p.mark === opt.value,
                    disabled: !attendance.canEdit,
                  }"
                  :disabled="!attendance.canEdit"
                  :aria-pressed="p.mark === opt.value"
                  @click="setMark(p, opt.value)"
                >
                  <span class="sq-box" aria-hidden="true" />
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

.members-pane .table-wrap {
  flex: 1;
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
  gap: var(--space-2);
  margin: 0 0 var(--space-3);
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
  border: 1px solid var(--color-info-hover);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  line-height: 1;
  white-space: nowrap;
  color: var(--color-info-hover);
  background: transparent;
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
  width: 14px;
  height: 14px;
  box-sizing: border-box;
  border: 1.5px solid var(--color-border-strong, var(--color-border));
  border-radius: 2px;
  background: var(--color-surface);
  flex-shrink: 0;
  cursor: pointer;
}

.sq-opt:hover:not(.disabled) .sq-box {
  border-color: var(--color-brand);
}

.sq-opt.checked .sq-box {
  border-color: var(--color-brand);
  background: var(--color-brand);
  box-shadow: inset 0 0 0 2px var(--color-surface);
}

.sq-label {
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
  cursor: pointer;
}

.sq-opt.checked .sq-label {
  color: var(--color-brand-hover);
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
