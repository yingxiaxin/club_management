<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowRight, Delete, Grid, Monitor, Plus } from '@element-plus/icons-vue'
import {
  activateRosterScheme,
  createRosterScheme,
  deleteRosterScheme,
  fetchRosterScheme,
  fetchRosterSchemes,
  updateRosterScheme,
  type RosterMember,
  type RosterSchemeDetail,
  type RosterSchemeSummary,
  type RosterWarband,
} from '@/api/roster'
import { nameFuzzyMatch } from '@/utils/nameSearch'
import {
  PATHWAY_FILTER_OPTIONS,
  normalizePathwayFormValue,
  resolvePathwayKey,
  type PathwayKey,
} from '@/utils/pathway'

const MAX_WARBANDS = 6
const SQUAD_COUNT = 5
const SLOTS = 6
const WARBAND_LABELS = ['一团', '二团', '三团', '四团', '五团', '六团']
/** 自动编组：1～6 号优先途径（T=战士） */
const AUTO_SLOT_PATHWAYS: PathwayKey[] = [
  'warrior',
  'bard',
  'apprentice',
  'assassin',
  'diviner',
  'pryer',
  'audience',
]

const loading = ref(false)
const saving = ref(false)
const schemes = ref<RosterSchemeSummary[]>([])
const schemeId = ref<string | null>(null)
const schemeName = ref('')
const isActive = ref(false)
const warbands = ref<RosterWarband[]>([])
const memberById = reactive<Record<string, RosterMember>>({})
const dirty = ref(false)
const poolQuery = ref('')
const poolPathway = ref('')
const poolSort = ref<'powerScore' | 'pathway'>('powerScore')
const poolOrder = ref<'asc' | 'desc'>('desc')
/** 游戏模式：Tab 切团；全览模式：一行两团缩小展示 */
const viewMode = ref<'game' | 'overview'>('game')
const activeWarbandIndex = ref(0)
/** 游戏模式 Tab：拖过则抑制 click 切团 */
let suppressTabClick = false

type DragMember = {
  type: 'member'
  memberId: string
  from: { kind: 'pool' } | { kind: 'slot'; wi: number; si: number; slot: number }
}
type DragSquad = { type: 'squad'; wi: number; si: number }
type DragWarband = { type: 'warband'; wi: number }
type DragPayload = DragMember | DragSquad | DragWarband

const dragPayload = ref<DragPayload | null>(null)
const dragging = ref(false)
const dropHoverKey = ref('')
/** 拖起后源卡片半透明占位 */
const liftedMemberId = ref<string | null>(null)
/** 被挤走成员半透明占位 */
const displacedMemberId = ref<string | null>(null)
/** 拖起后整小队半透明占位 */
const liftedSquadKey = ref('')
/** 被挤走的小队半透明占位 */
const displacedSquadKey = ref('')
/** 拖起 / 被挤走的整团 */
const liftedWarbandKey = ref('')
const displacedWarbandKey = ref('')
/** 落入号位后播放撑满动画的目标 */
const settleSlotKey = ref('')

type GhostSquadSlot = {
  slot: number
  empty: boolean
  characterName: string
  powerScore: number
  pathway: string
  isLeader: boolean
}

type GhostWarbandSquad = {
  title: string
  slots: GhostSquadSlot[]
}

type GhostState = {
  kind: 'member' | 'chip' | 'squad' | 'warband'
  x: number
  y: number
  w: number
  h: number
  ox: number
  oy: number
  label: string
  memberId?: string
  characterName?: string
  powerScore?: number
  pathway?: string
  squadTitle?: string
  squadSlots?: GhostSquadSlot[]
  warbandName?: string
  warbandSquads?: GhostWarbandSquad[]
  /** 全览号位紧凑浮层（跟号位牌同尺寸/字号） */
  compact?: boolean
  /** 正在飞入目标格子 */
  flying: boolean
}
const ghost = ref<GhostState | null>(null)
const ghostEl = ref<HTMLElement | null>(null)
/** 被挤走小队的飞走浮层 */
const displaceGhost = ref<GhostState | null>(null)
const displaceGhostEl = ref<HTMLElement | null>(null)
const rosterScrollEl = ref<HTMLElement | null>(null)
const poolGridEl = ref<HTMLElement | null>(null)
let moveRaf = 0
let pendingMove: { x: number; y: number; clientX: number; clientY: number } | null = null
let autoScrollRaf = 0
let lastDragClientX = 0
let lastDragClientY = 0
/** 在边缘停留满此时长后才开始滚，避免从待入团掠过时点一下滚一下 */
let edgeHold: { key: string; since: number } | null = null
/** 游戏模式：姓名牌/小队在团 Tab 上停留后切团 */
let tabHold: { wi: number; since: number } | null = null
const dragOverTabWi = ref<number | null>(null)
const AUTO_SCROLL_EDGE = 56
const AUTO_SCROLL_MAX = 22
const AUTO_SCROLL_HOLD_MS = 320
const SQUAD_NAMES = ['一', '二', '三', '四', '五']

type ArmedDrag = {
  payload: DragPayload
  label: string
  x: number
  y: number
  ox: number
  oy: number
  w: number
  h: number
  memberId?: string
  characterName?: string
  powerScore?: number
  pathway?: string
  squadTitle?: string
  squadSlots?: GhostSquadSlot[]
  warbandName?: string
  warbandSquads?: GhostWarbandSquad[]
  compact?: boolean
  sourceEl: HTMLElement
}
let pointerArmed: ArmedDrag | null = null
let flyTimer: ReturnType<typeof setTimeout> | null = null
const DRAG_THRESHOLD = 5
const POOL_CARD_W = 110
const POOL_CARD_H = 52
const FLY_MS = 200

const assignedCount = computed(() => {
  let n = 0
  for (const wb of warbands.value) {
    for (const sq of wb.squads) {
      for (const id of sq.slots) if (id) n += 1
    }
  }
  return n
})

const capacity = computed(() => warbands.value.length * SQUAD_COUNT * SLOTS)

function poolPathwayLabel(pathway?: string) {
  return normalizePathwayFormValue(pathway) || '未填写'
}

const unassigned = computed(() => {
  const used = new Set<string>()
  for (const wb of warbands.value) {
    for (const sq of wb.squads) {
      for (const id of sq.slots) if (id) used.add(id)
    }
  }
  const q = poolQuery.value.trim()
  const pathway = poolPathway.value
  const sortKey = poolSort.value
  const asc = poolOrder.value === 'asc'
  return Object.values(memberById)
    .filter((m) => !used.has(m.id))
    .filter((m) => !q || nameFuzzyMatch(m.characterName, q))
    .filter((m) => !pathway || poolPathwayLabel(m.pathway) === pathway)
    .sort((a, b) => {
      let cmp = 0
      if (sortKey === 'pathway') {
        cmp =
          poolPathwayLabel(a.pathway).localeCompare(poolPathwayLabel(b.pathway), 'zh') ||
          a.characterName.localeCompare(b.characterName, 'zh')
      } else {
        cmp =
          a.powerScore - b.powerScore ||
          a.characterName.localeCompare(b.characterName, 'zh')
      }
      return asc ? cmp : -cmp
    })
})

function markDirty() {
  dirty.value = true
}

function emptySquad() {
  return { slots: Array.from({ length: SLOTS }, () => null as string | null) }
}

function emptyWarband(index: number): RosterWarband {
  return {
    id: `wb_local_${Date.now().toString(36)}_${index}`,
    name: WARBAND_LABELS[index] || `团${index + 1}`,
    squads: Array.from({ length: SQUAD_COUNT }, () => emptySquad()),
  }
}

function warbandFilled(wb: RosterWarband) {
  let n = 0
  for (const sq of wb.squads) for (const id of sq.slots) if (id) n += 1
  return n
}

function applyDetail(detail: RosterSchemeDetail) {
  schemeId.value = detail.id
  schemeName.value = detail.name
  isActive.value = detail.isActive
  warbands.value = JSON.parse(JSON.stringify(detail.warbands)) as RosterWarband[]
  for (const k of Object.keys(memberById)) delete memberById[k]
  for (const [id, m] of Object.entries(detail.members || {})) {
    memberById[id] = { ...m }
  }
  for (const m of detail.unassigned || []) {
    memberById[m.id] = { ...m }
  }
  dirty.value = false
}

async function loadSchemeList() {
  schemes.value = await fetchRosterSchemes()
}

async function loadScheme(id: string) {
  loading.value = true
  try {
    const detail = await fetchRosterScheme(id)
    applyDetail(detail)
  } finally {
    loading.value = false
  }
}

async function ensureInitial() {
  loading.value = true
  try {
    await loadSchemeList()
    if (!schemes.value.length) {
      const detail = await createRosterScheme({ name: '默认方案' })
      await loadSchemeList()
      applyDetail(detail)
      return
    }
    const active = schemes.value.find((s) => s.isActive) || schemes.value[0]
    await loadScheme(active.id)
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '加载失败')
  } finally {
    loading.value = false
  }
}

async function confirmLeaveDirty() {
  if (!dirty.value) return true
  try {
    await ElMessageBox.confirm('当前方案有未保存改动，确定丢弃？', '未保存', {
      type: 'warning',
      confirmButtonText: '丢弃',
      cancelButtonText: '返回',
    })
    return true
  } catch {
    return false
  }
}

async function onSelectScheme(id: string) {
  if (id === schemeId.value) return
  if (!(await confirmLeaveDirty())) return
  await loadScheme(id)
}

async function onSave() {
  if (!schemeId.value) return
  saving.value = true
  try {
    const detail = await updateRosterScheme(schemeId.value, {
      name: schemeName.value.trim(),
      warbands: warbands.value,
    })
    applyDetail(detail)
    await loadSchemeList()
    ElMessage.success('已保存')
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '保存失败')
  } finally {
    saving.value = false
  }
}

async function onCreate() {
  if (!(await confirmLeaveDirty())) return
  try {
    const { value } = await ElMessageBox.prompt('方案名称', '新建方案', {
      inputValue: `方案 ${schemes.value.length + 1}`,
      confirmButtonText: '创建',
      cancelButtonText: '取消',
    })
    const detail = await createRosterScheme({ name: String(value || '').trim() || undefined })
    await loadSchemeList()
    applyDetail(detail)
    ElMessage.success('已创建')
  } catch (e) {
    if (e === 'cancel') return
    ElMessage.error(e instanceof Error ? e.message : '创建失败')
  }
}

/** 按途径优先级选人 + 评分靠前团；小队从前往后塞满，号位连续不留空 */
async function onAutoRoster() {
  if (!schemeId.value) return
  try {
    await ElMessageBox.confirm(
      '将按「战士→歌颂→学徒→刺客→占卜→窥秘→观众」优先选人、评分高靠前团的规则重新编排（缺途径则用其他人填满号位，不留空档；覆盖现有编组，需再点「保存」）。确定？',
      '自动编组',
      { type: 'warning', confirmButtonText: '开始编组', cancelButtonText: '取消' },
    )
  } catch {
    return
  }

  const byScore = (a: RosterMember, b: RosterMember) =>
    b.powerScore - a.powerScore || a.characterName.localeCompare(b.characterName, 'zh')

  const remaining = Object.values(memberById).slice().sort(byScore)
  if (!remaining.length) {
    ElMessage.warning('没有可编组的成员')
    return
  }

  const perWb = SQUAD_COUNT * SLOTS
  const needWb = Math.min(MAX_WARBANDS, Math.max(1, Math.ceil(remaining.length / perWb)))
  const targetWb = Math.min(MAX_WARBANDS, Math.max(warbands.value.length, needWb))
  while (warbands.value.length < targetWb) {
    warbands.value.push(emptyWarband(warbands.value.length))
  }

  for (const wb of warbands.value) {
    for (const sq of wb.squads) {
      for (let i = 0; i < SLOTS; i++) sq.slots[i] = null
    }
  }

  function pathwayOf(m: RosterMember) {
    return resolvePathwayKey(m.pathway)
  }

  function takePreferred(pref: PathwayKey | null): RosterMember | null {
    if (!pref) return null
    const idx = remaining.findIndex((m) => pathwayOf(m) === pref)
    if (idx < 0) return null
    return remaining.splice(idx, 1)[0] || null
  }

  function takeBestForSquad(have: Set<PathwayKey | 'other'>): RosterMember | null {
    if (!remaining.length) return null
    // 缺观众优先补观众；再补小队尚未有的途径；否则最高分
    const preferAudience = !have.has('audience')
    let bestIdx = 0
    let bestScore = -Infinity
    for (let i = 0; i < remaining.length; i++) {
      const m = remaining[i]
      const key = pathwayOf(m) || 'other'
      let score = m.powerScore
      if (preferAudience && key === 'audience') score += 1e12
      else if (key !== 'other' && !have.has(key)) score += 1e9
      if (score > bestScore) {
        bestScore = score
        bestIdx = i
      }
    }
    return remaining.splice(bestIdx, 1)[0] || null
  }

  /** 为本小队选出至多 6 人：先按位次优先途径各尽量 1 人，再用其他人补满 */
  function selectSquadMembers(): RosterMember[] {
    const selected: RosterMember[] = []
    const have = new Set<PathwayKey | 'other'>()
    for (const pref of AUTO_SLOT_PATHWAYS) {
      if (selected.length >= SLOTS) break
      const m = takePreferred(pref)
      if (!m) continue
      selected.push(m)
      have.add(pathwayOf(m) || 'other')
    }
    while (selected.length < SLOTS && remaining.length) {
      const m = takeBestForSquad(have)
      if (!m) break
      selected.push(m)
      have.add(pathwayOf(m) || 'other')
    }
    return selected
  }

  /** 号位从 1 号起连续入座；同途径紧挨成块（按战士→…→观众顺序），不交叉间隔 */
  function placeSquadDense(slots: (string | null)[], selected: RosterMember[]) {
    const pathwayRank = (m: RosterMember) => {
      const key = pathwayOf(m)
      if (!key) return AUTO_SLOT_PATHWAYS.length + 1
      const i = AUTO_SLOT_PATHWAYS.indexOf(key)
      return i >= 0 ? i : AUTO_SLOT_PATHWAYS.length
    }
    const ordered = selected.slice().sort((a, b) => {
      const ra = pathwayRank(a)
      const rb = pathwayRank(b)
      if (ra !== rb) return ra - rb
      return byScore(a, b)
    })
    for (let slot = 0; slot < ordered.length; slot++) {
      slots[slot] = ordered[slot].id
    }
  }

  outer: for (let wi = 0; wi < warbands.value.length; wi++) {
    for (let si = 0; si < SQUAD_COUNT; si++) {
      if (!remaining.length) break outer
      // 上一小队未满就不可能走到这里：每次尽量取满 6 人
      const selected = selectSquadMembers()
      if (!selected.length) break outer
      placeSquadDense(warbands.value[wi].squads[si].slots, selected)
    }
  }

  const leftOut = remaining.length
  markDirty()
  clampActiveWarband()
  if (leftOut) {
    ElMessage.warning(
      `已自动编组（${warbands.value.length} 团）；仍有 ${leftOut} 人未入团（最多 ${MAX_WARBANDS} 团）`,
    )
  } else {
    ElMessage.success(`已自动编组（${warbands.value.length} 团），请检查后保存`)
  }
}

async function onRename() {
  if (!schemeId.value) return
  try {
    const { value } = await ElMessageBox.prompt('方案名称', '重命名', {
      inputValue: schemeName.value,
      confirmButtonText: '确定',
      cancelButtonText: '取消',
    })
    const name = String(value || '').trim()
    if (!name) return
    schemeName.value = name
    markDirty()
    await onSave()
  } catch (e) {
    if (e === 'cancel') return
  }
}

async function onActivate() {
  if (!schemeId.value) return
  if (dirty.value) {
    ElMessage.warning('请先保存再设为启用')
    return
  }
  try {
    const detail = await activateRosterScheme(schemeId.value)
    applyDetail(detail)
    await loadSchemeList()
    ElMessage.success('已设为当前启用')
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '操作失败')
  }
}

async function onDeleteScheme() {
  if (!schemeId.value) return
  try {
    await ElMessageBox.confirm(`确定删除方案「${schemeName.value}」？不可恢复。`, '删除方案', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '返回',
    })
    await deleteRosterScheme(schemeId.value)
    dirty.value = false
    await ensureInitial()
    ElMessage.success('已删除')
  } catch (e) {
    if (e === 'cancel') return
    ElMessage.error(e instanceof Error ? e.message : '删除失败')
  }
}

function onAddWarband() {
  if (warbands.value.length >= MAX_WARBANDS) {
    ElMessage.warning(`最多 ${MAX_WARBANDS} 个团`)
    return
  }
  warbands.value.push(emptyWarband(warbands.value.length))
  activeWarbandIndex.value = warbands.value.length - 1
  markDirty()
}

function clampActiveWarband() {
  if (!warbands.value.length) {
    activeWarbandIndex.value = 0
    return
  }
  if (activeWarbandIndex.value >= warbands.value.length) {
    activeWarbandIndex.value = warbands.value.length - 1
  }
  if (activeWarbandIndex.value < 0) activeWarbandIndex.value = 0
}

function onSelectGameTab(wi: number) {
  if (suppressTabClick) {
    suppressTabClick = false
    return
  }
  activeWarbandIndex.value = wi
}

function setViewMode(mode: 'game' | 'overview') {
  viewMode.value = mode
  clampActiveWarband()
}

async function onRemoveWarband(wi: number) {
  if (warbands.value.length <= 1) {
    ElMessage.warning('至少保留 1 个团')
    return
  }
  const wb = warbands.value[wi]
  const filled = warbandFilled(wb)
  if (filled > 0) {
    try {
      await ElMessageBox.confirm(
        `「${wb.name}」有 ${filled} 人，删除后将回到未入团。确定删除？`,
        '删除团',
        { type: 'warning', confirmButtonText: '删除', cancelButtonText: '返回' },
      )
    } catch {
      return
    }
  }
  warbands.value.splice(wi, 1)
  clampActiveWarband()
  markDirty()
}

function memberOf(id: string | null | undefined) {
  if (!id) return null
  return memberById[id] || null
}

function pathwayClass(pathway?: string) {
  const key = resolvePathwayKey(pathway)
  return key ? `card-pathway-${key}` : ''
}

function swapSlots(
  a: { wi: number; si: number; slot: number },
  b: { wi: number; si: number; slot: number },
) {
  const sa = warbands.value[a.wi].squads[a.si].slots
  const sb = warbands.value[b.wi].squads[b.si].slots
  const next = sa[a.slot]
  sa[a.slot] = sb[b.slot]
  sb[b.slot] = next
}

function applyMemberDrop(
  p: DragMember,
  target: { kind: 'pool' } | { kind: 'slot'; wi: number; si: number; slot: number },
) {
  if (target.kind === 'pool') {
    if (p.from.kind === 'slot') {
      warbands.value[p.from.wi].squads[p.from.si].slots[p.from.slot] = null
      markDirty()
    }
    return
  }
  const slots = warbands.value[target.wi].squads[target.si].slots
  if (p.from.kind === 'pool') {
    slots[target.slot] = p.memberId
    markDirty()
    return
  }
  if (p.from.wi === target.wi && p.from.si === target.si && p.from.slot === target.slot) return
  swapSlots(p.from, target)
  markDirty()
}

function applySquadDrop(p: DragSquad, wi: number, si: number) {
  if (p.wi === wi && p.si === si) return
  const a = warbands.value[p.wi].squads[p.si]
  const b = warbands.value[wi].squads[si]
  const tmp = [...a.slots]
  a.slots = [...b.slots]
  b.slots = tmp
  markDirty()
}

function applyWarbandDrop(p: DragWarband, wi: number) {
  if (p.wi === wi) return
  const a = warbands.value[p.wi]
  const b = warbands.value[wi]
  if (!a || !b) return
  // 只互换各小队编制，一团/二团等名称留在原位（与小队标题不换同理）
  const tmpSquads = a.squads.map((sq) => ({ slots: [...sq.slots] }))
  a.squads = b.squads.map((sq) => ({ slots: [...sq.slots] }))
  b.squads = tmpSquads
  markDirty()
}

type DropTarget = {
  key: string
  kind: 'pool' | 'slot' | 'squad' | 'warband'
  wi?: number
  si?: number
  slot?: number
  el: HTMLElement
}

function resolveDropTarget(el: Element | null): DropTarget | null {
  let node: Element | null = el
  while (node && node !== document.body) {
    const html = node as HTMLElement
    const drop = html.dataset?.drop
    if (drop === 'pool') {
      return { key: 'pool', kind: 'pool', el: html }
    }
    if (drop === 'slot') {
      const wi = Number(html.dataset.wi)
      const si = Number(html.dataset.si)
      const slot = Number(html.dataset.slot)
      if (Number.isFinite(wi) && Number.isFinite(si) && Number.isFinite(slot)) {
        return { key: `slot-${wi}-${si}-${slot}`, kind: 'slot', wi, si, slot, el: html }
      }
    }
    if (drop === 'squad') {
      const wi = Number(html.dataset.wi)
      const si = Number(html.dataset.si)
      if (Number.isFinite(wi) && Number.isFinite(si)) {
        return { key: `squad-${wi}-${si}`, kind: 'squad', wi, si, el: html }
      }
    }
    if (drop === 'warband') {
      const wi = Number(html.dataset.wi)
      if (Number.isFinite(wi)) {
        return { key: `warband-${wi}`, kind: 'warband', wi, el: html }
      }
    }
    node = node.parentElement
  }
  return null
}

function isDragGhostNode(node: Element | null): boolean {
  if (!(node instanceof HTMLElement)) return false
  return node.classList.contains('drag-ghost') || Boolean(node.closest('.drag-ghost'))
}

/** 成员拖：只认号位/未入团；忽略小队缝隙、标题命中，避免整列边框闪烁 */
function resolveMemberDropTarget(clientX: number, clientY: number): DropTarget | null {
  const stack = document.elementsFromPoint(clientX, clientY)
  for (const node of stack) {
    if (isDragGhostNode(node)) continue
    if (!(node instanceof HTMLElement)) continue
    const drop = node.dataset?.drop
    if (drop === 'slot' || drop === 'pool') {
      return resolveDropTarget(node)
    }
    // 继续往下找，不要在小队/团容器上停
    if (drop === 'squad' || drop === 'warband') continue
  }
  return null
}

function memberTargetFromHoverKey(): DropTarget | null {
  const key = dropHoverKey.value
  const m = /^slot-(\d+)-(\d+)-(\d+)$/.exec(key)
  if (!m) {
    if (key === 'pool') {
      const el = document.querySelector('.pool[data-drop="pool"]') as HTMLElement | null
      return el ? { key: 'pool', kind: 'pool', el } : null
    }
    return null
  }
  const wi = Number(m[1])
  const si = Number(m[2])
  const slot = Number(m[3])
  const el = document.querySelector(
    `.slot[data-drop="slot"][data-wi="${wi}"][data-si="${si}"][data-slot="${slot}"]`,
  ) as HTMLElement | null
  if (!el) return null
  return { key, kind: 'slot', wi, si, slot, el }
}

function detachPointerListeners() {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerUp)
}

function stopAutoScroll() {
  if (autoScrollRaf) {
    cancelAnimationFrame(autoScrollRaf)
    autoScrollRaf = 0
  }
  edgeHold = null
  tabHold = null
  dragOverTabWi.value = null
}

type ScrollEdgeZone = { el: HTMLElement; dir: 'up' | 'down'; key: string }

function edgeZoneOf(
  el: HTMLElement | null,
  key: string,
  clientX: number,
  clientY: number,
): ScrollEdgeZone | null {
  if (!el) return null
  const rect = el.getBoundingClientRect()
  if (clientX < rect.left - 12 || clientX > rect.right + 12) return null
  if (clientY < rect.top - 12 || clientY > rect.bottom + 12) return null
  if (clientY <= rect.top + AUTO_SCROLL_EDGE) return { el, dir: 'up', key: `${key}-up` }
  if (clientY >= rect.bottom - AUTO_SCROLL_EDGE) return { el, dir: 'down', key: `${key}-down` }
  return null
}

/** 已确认停留边缘后，按靠近程度平滑滚动 */
function scrollEdgeZone(zone: ScrollEdgeZone, clientY: number) {
  const rect = zone.el.getBoundingClientRect()
  let dy = 0
  if (zone.dir === 'up') {
    const t = Math.min(1, (rect.top + AUTO_SCROLL_EDGE - clientY) / AUTO_SCROLL_EDGE)
    dy = -Math.ceil(AUTO_SCROLL_MAX * t * t)
  } else {
    const t = Math.min(1, (clientY - (rect.bottom - AUTO_SCROLL_EDGE)) / AUTO_SCROLL_EDGE)
    dy = Math.ceil(AUTO_SCROLL_MAX * t * t)
  }
  if (!dy) return false
  const prev = zone.el.scrollTop
  zone.el.scrollTop = prev + dy
  return zone.el.scrollTop !== prev
}

function updateDropHoverAtPoint(clientX: number, clientY: number) {
  const el = document.elementFromPoint(clientX, clientY)
  let target: DropTarget | null = null
  if (dragPayload.value?.type === 'member') {
    target = resolveMemberDropTarget(clientX, clientY)
    if (!target) return
  } else {
    target = resolveDropTarget(el)
    if (dragPayload.value?.type === 'squad' && target?.kind === 'slot' && target.wi != null && target.si != null) {
      target = {
        key: `squad-${target.wi}-${target.si}`,
        kind: 'squad',
        wi: target.wi,
        si: target.si,
        el: target.el,
      }
    }
    if (dragPayload.value?.type === 'warband' && target && target.kind !== 'warband') {
      const tab =
        viewMode.value === 'game'
          ? (target.el.closest('.game-tab') as HTMLElement | null)
          : null
      const wb = tab || (target.el.closest('.warband') as HTMLElement | null) || null
      const wi = wb ? Number(wb.dataset.warbandIndex) : NaN
      if (wb && Number.isFinite(wi)) {
        target = { key: `warband-${wi}`, kind: 'warband', wi, el: wb }
      }
    }
  }
  const key = target?.key || ''
  if (key !== dropHoverKey.value) dropHoverKey.value = key
}

/** 游戏模式拖成员/小队：指针下的团 Tab 索引 */
function gameTabUnderPoint(clientX: number, clientY: number): number | null {
  if (viewMode.value !== 'game') return null
  const type = dragPayload.value?.type
  if (type !== 'member' && type !== 'squad') return null
  const stack = document.elementsFromPoint(clientX, clientY)
  for (const node of stack) {
    if (isDragGhostNode(node)) continue
    if (!(node instanceof HTMLElement)) continue
    const tab = node.classList.contains('game-tab')
      ? node
      : (node.closest('.game-tab') as HTMLElement | null)
    if (!tab) continue
    const wi = Number(tab.dataset.warbandIndex)
    if (Number.isFinite(wi)) return wi
  }
  return null
}

function tickTabHoverSwitch(now: number) {
  const wi = gameTabUnderPoint(lastDragClientX, lastDragClientY)
  dragOverTabWi.value = wi
  if (wi == null || wi === activeWarbandIndex.value) {
    tabHold = null
    return wi != null
  }
  if (!tabHold || tabHold.wi !== wi) {
    tabHold = { wi, since: now }
  } else if (now - tabHold.since >= AUTO_SCROLL_HOLD_MS) {
    activeWarbandIndex.value = wi
    tabHold = null
  }
  return true
}

function tickAutoScroll() {
  autoScrollRaf = 0
  if (!dragging.value || ghost.value?.flying) return
  const now = performance.now()
  // 停在团 Tab 上优先切团，此时不触发编组区边缘滚动，避免顶栏 Tab 误滚
  const onTab = tickTabHoverSwitch(now)
  if (onTab) {
    edgeHold = null
  } else {
    const zone =
      edgeZoneOf(rosterScrollEl.value, 'roster', lastDragClientX, lastDragClientY) ||
      edgeZoneOf(poolGridEl.value, 'pool', lastDragClientX, lastDragClientY)
    if (!zone) {
      edgeHold = null
    } else if (!edgeHold || edgeHold.key !== zone.key) {
      edgeHold = { key: zone.key, since: now }
    } else if (now - edgeHold.since >= AUTO_SCROLL_HOLD_MS) {
      if (scrollEdgeZone(zone, lastDragClientY)) {
        updateDropHoverAtPoint(lastDragClientX, lastDragClientY)
      }
    }
  }
  autoScrollRaf = requestAnimationFrame(tickAutoScroll)
}

function ensureAutoScrollLoop() {
  if (!autoScrollRaf && dragging.value && !ghost.value?.flying) {
    autoScrollRaf = requestAnimationFrame(tickAutoScroll)
  }
}

function resetDragVisual() {
  stopAutoScroll()
  pointerArmed = null
  dragPayload.value = null
  dragging.value = false
  ghost.value = null
  displaceGhost.value = null
  dropHoverKey.value = ''
  liftedMemberId.value = null
  displacedMemberId.value = null
  liftedSquadKey.value = ''
  displacedSquadKey.value = ''
  liftedWarbandKey.value = ''
  displacedWarbandKey.value = ''
  pendingMove = null
  if (moveRaf) {
    cancelAnimationFrame(moveRaf)
    moveRaf = 0
  }
}

/** 动画结束后：先露底（数据已提前写入），浮层再淡出，减轻闪一下 */
function softEndDragVisual() {
  stopAutoScroll()
  pointerArmed = null
  dragPayload.value = null
  dragging.value = false
  dropHoverKey.value = ''
  liftedMemberId.value = null
  displacedMemberId.value = null
  liftedSquadKey.value = ''
  displacedSquadKey.value = ''
  liftedWarbandKey.value = ''
  displacedWarbandKey.value = ''
  pendingMove = null
  if (moveRaf) {
    cancelAnimationFrame(moveRaf)
    moveRaf = 0
  }

  const fadeOut = (el: HTMLElement | null) => {
    if (!el) return
    el.style.transition = 'opacity 0.15s ease'
    el.style.opacity = '0'
  }
  fadeOut(ghostEl.value)
  fadeOut(displaceGhostEl.value)

  window.setTimeout(() => {
    ghost.value = null
    displaceGhost.value = null
  }, 160)
}

function buildSquadGhostSlots(wi: number, si: number): GhostSquadSlot[] {
  const sq = warbands.value[wi]?.squads[si]
  return Array.from({ length: SLOTS }, (_, slot) => {
    const mid = sq?.slots[slot] || null
    const m = mid ? memberById[mid] : null
    return {
      slot,
      empty: !m,
      characterName: m?.characterName || '',
      powerScore: m?.powerScore || 0,
      pathway: m?.pathway || '',
      isLeader: si === 0 && slot === 0,
    }
  })
}

function buildWarbandGhostSquads(wi: number): GhostWarbandSquad[] {
  return Array.from({ length: SQUAD_COUNT }, (_, si) => ({
    title: `第${SQUAD_NAMES[si]}小队`,
    slots: buildSquadGhostSlots(wi, si),
  }))
}

function rectLike(el: Element | null | undefined, fallback: { left: number; top: number; width: number; height: number }) {
  if (!el) return fallback
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

/** 先挂被挤走浮层，再与主浮层对飞 */
function startDisplacePairFly(
  displace: GhostState,
  displaceTo: { left: number; top: number; width: number; height: number },
  mainTo: DOMRect | { left: number; top: number; width: number; height: number },
  then: () => void,
  mainFixedHeight?: number,
) {
  displaceGhost.value = { ...displace, flying: false }
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (displaceGhost.value) {
        const dg = displaceGhost.value
        dg.flying = true
        dg.x = displaceTo.left
        dg.y = displaceTo.top
        dg.w = displaceTo.width
        dg.h = displaceTo.height
        displaceGhost.value = { ...dg }
        if (displaceGhostEl.value) {
          const node = displaceGhostEl.value
          node.style.left = `${displaceTo.left}px`
          node.style.top = `${displaceTo.top}px`
          node.style.width = `${displaceTo.width}px`
          node.style.height = `${displaceTo.height}px`
        }
      }
      const mainRect =
        mainTo instanceof DOMRect
          ? mainTo
          : new DOMRect(mainTo.left, mainTo.top, mainTo.width, mainTo.height)
      flyGhostToRect(mainRect, then, mainFixedHeight)
    })
  })
}

function commitDrop(payload: DragPayload, target: DropTarget) {
  if (payload.type === 'member') {
    if (target.kind === 'pool') {
      applyMemberDrop(payload, { kind: 'pool' })
    } else if (target.kind === 'slot' && target.wi != null && target.si != null && target.slot != null) {
      applyMemberDrop(payload, {
        kind: 'slot',
        wi: target.wi,
        si: target.si,
        slot: target.slot,
      })
      settleSlotKey.value = `slot-${target.wi}-${target.si}-${target.slot}`
      window.setTimeout(() => {
        if (settleSlotKey.value === `slot-${target.wi}-${target.si}-${target.slot}`) {
          settleSlotKey.value = ''
        }
      }, 420)
    } else if (target.kind === 'squad' && target.wi != null && target.si != null) {
      applyMemberDrop(payload, { kind: 'slot', wi: target.wi, si: target.si, slot: 0 })
      settleSlotKey.value = `slot-${target.wi}-${target.si}-0`
      window.setTimeout(() => {
        settleSlotKey.value = ''
      }, 420)
    }
  } else if (payload.type === 'squad' && target.wi != null && target.si != null) {
    if (target.kind === 'slot' || target.kind === 'squad') {
      applySquadDrop(payload, target.wi, target.si)
    }
  } else if (payload.type === 'warband' && target.kind === 'warband' && target.wi != null) {
    applyWarbandDrop(payload, target.wi)
  }
}

function flyGhostToRect(rect: DOMRect, then: () => void, fixedHeight?: number) {
  const g = ghost.value
  if (!g) {
    then()
    return
  }
  const h = fixedHeight ?? rect.height
  g.flying = true
  g.x = rect.left
  g.y = rect.top
  g.w = rect.width
  g.h = h
  ghost.value = { ...g }
  if (ghostEl.value) {
    const node = ghostEl.value
    node.style.left = `${rect.left}px`
    node.style.top = `${rect.top}px`
    node.style.width = `${rect.width}px`
    node.style.height = `${h}px`
  }
  if (flyTimer) clearTimeout(flyTimer)
  flyTimer = setTimeout(() => {
    flyTimer = null
    then()
  }, FLY_MS)
}

function endPointerDrag(ev?: PointerEvent) {
  detachPointerListeners()
  const payload = dragPayload.value
  const wasDragging = dragging.value
  pointerArmed = null

  if (!wasDragging || !payload || !ev) {
    resetDragVisual()
    return
  }

  const el = document.elementFromPoint(ev.clientX, ev.clientY)
  let target =
    payload.type === 'member'
      ? resolveMemberDropTarget(ev.clientX, ev.clientY) || memberTargetFromHoverKey()
      : resolveDropTarget(el)
  if (payload.type === 'warband' && target && target.kind !== 'warband') {
    const tab =
      viewMode.value === 'game'
        ? (target.el.closest('.game-tab') as HTMLElement | null)
        : null
    const wb = tab || (target.el.closest('.warband') as HTMLElement | null)
    const wi = wb ? Number(wb.dataset.warbandIndex) : NaN
    if (wb && Number.isFinite(wi)) {
      target = { key: `warband-${wi}`, kind: 'warband', wi, el: wb }
    }
  }
  if (payload.type === 'squad' && target?.kind === 'slot' && target.wi != null && target.si != null) {
    target = {
      key: `squad-${target.wi}-${target.si}`,
      kind: 'squad',
      wi: target.wi,
      si: target.si,
      el: target.el,
    }
  }

  // 有动画时：先写入数据再飞，结束只收浮层，避免「数据突变 + 浮层消失」叠闪
  const finishAnim = () => softEndDragVisual()
  const finishInstant = () => {
    if (target) commitDrop(payload, target)
    resetDragVisual()
  }

  // 成员落入号位：若有人则对飞互换，否则单飞入（不再把小队容器当成 1 号位）
  if (payload.type === 'member' && ghost.value && target?.kind === 'slot') {
    const destWi = target.wi!
    const destSi = target.si!
    const destSlot = target.slot!
    const slotEl = target.el
    const targetRect = (slotEl || target.el).getBoundingClientRect()
    const occupantId = warbands.value[destWi]?.squads[destSi]?.slots[destSlot] || null

    let sourceRect = {
      left: ghost.value.x,
      top: ghost.value.y,
      width: ghost.value.w,
      height: ghost.value.h,
    }
    if (payload.from.kind === 'slot') {
      const fromEl = document.querySelector(
        `.slot[data-drop="slot"][data-wi="${payload.from.wi}"][data-si="${payload.from.si}"][data-slot="${payload.from.slot}"]`,
      )
      sourceRect = rectLike(fromEl, sourceRect)
    } else {
      const poolEl = document.querySelector('.pool[data-drop="pool"]')
      const pr = poolEl?.getBoundingClientRect()
      if (pr) {
        sourceRect = {
          left: pr.left + 12,
          top: pr.top + 48,
          width: POOL_CARD_W,
          height: POOL_CARD_H,
        }
      }
    }

    if (occupantId && occupantId !== payload.memberId) {
      const m = memberById[occupantId]
      displacedMemberId.value = occupantId
      const displaceSnap: GhostState = {
        kind: 'member',
        x: targetRect.left,
        y: targetRect.top,
        w: targetRect.width,
        h: targetRect.height,
        ox: 0,
        oy: 0,
        label: m?.characterName || '成员',
        memberId: occupantId,
        characterName: m?.characterName,
        powerScore: m?.powerScore,
        pathway: m?.pathway,
        compact: viewMode.value === 'overview',
        flying: false,
      }
      commitDrop(payload, target)
      startDisplacePairFly(displaceSnap, sourceRect, targetRect, finishAnim)
      return
    }

    commitDrop(payload, target)
    flyGhostToRect(targetRect, finishAnim)
    return
  }

  // 整小队互换：拖入列飞向目标，被挤走列飞向原位
  if (
    payload.type === 'squad' &&
    ghost.value &&
    target &&
    (target.kind === 'squad' || target.kind === 'slot') &&
    target.wi != null &&
    target.si != null
  ) {
    const srcWi = payload.wi
    const srcSi = payload.si
    if (srcWi === target.wi && srcSi === target.si) {
      finishInstant()
      return
    }
    const targetEl =
      (document.querySelector(
        `.squad[data-drop="squad"][data-wi="${target.wi}"][data-si="${target.si}"]`,
      ) as HTMLElement | null) || target.el
    const sourceEl = document.querySelector(
      `.squad[data-drop="squad"][data-wi="${srcWi}"][data-si="${srcSi}"]`,
    ) as HTMLElement | null
    const targetRect = targetEl.getBoundingClientRect()
    const sourceRect = rectLike(sourceEl, {
      left: ghost.value.x,
      top: ghost.value.y,
      width: ghost.value.w,
      height: ghost.value.h,
    })

    displacedSquadKey.value = `squad-${target.wi}-${target.si}`
    const displaceSnap: GhostState = {
      kind: 'squad',
      x: targetRect.left,
      y: targetRect.top,
      w: targetRect.width,
      h: targetRect.height,
      ox: 0,
      oy: 0,
      label: `第${SQUAD_NAMES[target.si]}小队`,
      squadTitle: `第${SQUAD_NAMES[target.si]}小队`,
      squadSlots: buildSquadGhostSlots(target.wi, target.si),
      compact: viewMode.value === 'overview',
      flying: false,
    }
    commitDrop(payload, target)
    startDisplacePairFly(displaceSnap, sourceRect, targetRect, finishAnim)
    return
  }

  // 整团互换：对飞
  if (payload.type === 'warband' && ghost.value && target?.kind === 'warband' && target.wi != null) {
    if (payload.wi === target.wi) {
      finishInstant()
      return
    }
    const tabSwap = viewMode.value === 'game'
    const targetEl = tabSwap
      ? ((document.querySelector(
          `.game-tab[data-warband-index="${target.wi}"]`,
        ) as HTMLElement | null) ||
          target.el)
      : ((document.querySelector(
          `.warband[data-warband-index="${target.wi}"]`,
        ) as HTMLElement | null) ||
          target.el.closest('.warband'))
    const sourceEl = tabSwap
      ? (document.querySelector(
          `.game-tab[data-warband-index="${payload.wi}"]`,
        ) as HTMLElement | null)
      : (document.querySelector(
          `.warband[data-warband-index="${payload.wi}"]`,
        ) as HTMLElement | null)
    const targetRect = (targetEl || target.el).getBoundingClientRect()
    const sourceRect = rectLike(sourceEl, {
      left: ghost.value.x,
      top: ghost.value.y,
      width: ghost.value.w,
      height: ghost.value.h,
    })

    displacedWarbandKey.value = `warband-${target.wi}`
    const tName = warbands.value[target.wi]?.name || '团'
    const displaceSnap: GhostState = tabSwap
      ? {
          kind: 'chip',
          x: targetRect.left,
          y: targetRect.top,
          w: Math.max(targetRect.width, 72),
          h: Math.max(targetRect.height, 32),
          ox: 0,
          oy: 0,
          label: tName,
          warbandName: tName,
          flying: false,
        }
      : {
          kind: 'warband',
          x: targetRect.left,
          y: targetRect.top,
          w: targetRect.width,
          h: targetRect.height,
          ox: 0,
          oy: 0,
          label: tName,
          warbandName: tName,
          warbandSquads: buildWarbandGhostSquads(target.wi),
          compact: viewMode.value === 'overview',
          flying: false,
        }
    commitDrop(payload, target)
    startDisplacePairFly(displaceSnap, sourceRect, targetRect, finishAnim)
    return
  }

  // 拖回未入团：飞向池区域缩成小牌
  if (payload.type === 'member' && ghost.value && target?.kind === 'pool') {
    const rect = target.el.getBoundingClientRect()
    commitDrop(payload, target)
    const g = ghost.value
    g.flying = true
    g.x = rect.left + 12
    g.y = rect.top + 48
    g.w = POOL_CARD_W
    g.h = POOL_CARD_H
    ghost.value = { ...g }
    if (flyTimer) clearTimeout(flyTimer)
    flyTimer = setTimeout(() => {
      flyTimer = null
      finishAnim()
    }, FLY_MS)
    return
  }

  finishInstant()
}

function flushGhostMove() {
  moveRaf = 0
  if (!pendingMove || !ghost.value || ghost.value.flying) {
    pendingMove = null
    return
  }
  const { x, y, clientX, clientY } = pendingMove
  pendingMove = null
  ghost.value.x = x
  ghost.value.y = y
  if (ghostEl.value) {
    ghostEl.value.style.left = `${x}px`
    ghostEl.value.style.top = `${y}px`
  }
  updateDropHoverAtPoint(clientX, clientY)
}

function onPointerMove(ev: PointerEvent) {
  lastDragClientX = ev.clientX
  lastDragClientY = ev.clientY
  if (pointerArmed && !dragging.value) {
    const dx = ev.clientX - pointerArmed.x
    const dy = ev.clientY - pointerArmed.y
    if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    dragging.value = true
    dragPayload.value = pointerArmed.payload
    if (pointerArmed.memberId) liftedMemberId.value = pointerArmed.memberId
    if (pointerArmed.payload.type === 'squad') {
      liftedSquadKey.value = `squad-${pointerArmed.payload.wi}-${pointerArmed.payload.si}`
    }
    if (pointerArmed.payload.type === 'warband') {
      liftedWarbandKey.value = `warband-${pointerArmed.payload.wi}`
      suppressTabClick = true
    }
    const kind =
      pointerArmed.payload.type === 'member'
        ? 'member'
        : pointerArmed.payload.type === 'squad'
          ? 'squad'
          : pointerArmed.payload.type === 'warband' &&
              pointerArmed.warbandSquads &&
              pointerArmed.warbandSquads.length
            ? 'warband'
            : pointerArmed.payload.type === 'warband'
              ? 'chip'
              : 'chip'
    ghost.value = {
      kind,
      x: ev.clientX - pointerArmed.ox,
      y: ev.clientY - pointerArmed.oy,
      w: pointerArmed.w,
      h: pointerArmed.h,
      ox: pointerArmed.ox,
      oy: pointerArmed.oy,
      label: pointerArmed.label,
      memberId: pointerArmed.memberId,
      characterName: pointerArmed.characterName,
      powerScore: pointerArmed.powerScore,
      pathway: pointerArmed.pathway,
      squadTitle: pointerArmed.squadTitle,
      squadSlots: pointerArmed.squadSlots,
      warbandName: pointerArmed.warbandName,
      warbandSquads: pointerArmed.warbandSquads,
      compact: pointerArmed.compact,
      flying: false,
    }
    ensureAutoScrollLoop()
  }
  if (!dragging.value || !ghost.value || ghost.value.flying) return

  pendingMove = {
    x: ev.clientX - ghost.value.ox,
    y: ev.clientY - ghost.value.oy,
    clientX: ev.clientX,
    clientY: ev.clientY,
  }
  if (!moveRaf) moveRaf = requestAnimationFrame(flushGhostMove)
  ensureAutoScrollLoop()
}

function onPointerUp(ev: PointerEvent) {
  endPointerDrag(ev)
}

function armPointerDrag(ev: PointerEvent, armed: Omit<ArmedDrag, 'x' | 'y' | 'ox' | 'oy' | 'w' | 'h' | 'sourceEl'> & { sourceEl: HTMLElement }) {
  if (ev.button !== 0) return
  ev.preventDefault()
  const rect = armed.sourceEl.getBoundingClientRect()
  const isMember = armed.payload.type === 'member'
  // 成员浮层跟源牌同尺寸（全览号位约 40px 高）；勿抬到未入团牌的 96×48
  pointerArmed = {
    ...armed,
    x: ev.clientX,
    y: ev.clientY,
    ox: ev.clientX - rect.left,
    oy: ev.clientY - rect.top,
    w: isMember ? Math.max(rect.width, 1) : Math.max(rect.width, 72),
    h: isMember ? Math.max(rect.height, 1) : Math.max(rect.height, 32),
  }
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)
}

function startMemberDrag(
  ev: PointerEvent,
  memberId: string,
  from: DragMember['from'],
) {
  const m = memberById[memberId]
  const sourceEl = ev.currentTarget as HTMLElement
  armPointerDrag(ev, {
    payload: { type: 'member', memberId, from },
    label: m?.characterName || '成员',
    memberId,
    characterName: m?.characterName,
    powerScore: m?.powerScore,
    pathway: m?.pathway,
    compact: viewMode.value === 'overview' && from.kind === 'slot',
    sourceEl,
  })
}

function startSquadDrag(ev: PointerEvent, wi: number, si: number) {
  // 点在成员牌上时由成员拖拽接管，不整队拖
  const t = ev.target as HTMLElement | null
  if (t?.closest?.('.card')) return
  const sourceEl = ev.currentTarget as HTMLElement
  const title = `第${SQUAD_NAMES[si]}小队`
  armPointerDrag(ev, {
    payload: { type: 'squad', wi, si },
    label: `${warbands.value[wi]?.name || ''}·${title}`,
    squadTitle: title,
    squadSlots: buildSquadGhostSlots(wi, si),
    compact: viewMode.value === 'overview',
    sourceEl,
  })
}

function startWarbandDrag(ev: PointerEvent, wi: number, opts?: { tab?: boolean }) {
  const head = ev.currentTarget as HTMLElement
  const name = warbands.value[wi]?.name || '团'
  // 游戏模式拖 Tab：小浮层；全览拖团块：整团浮层
  const asTab = Boolean(opts?.tab) || viewMode.value === 'game'
  const block = asTab ? head : (head.closest('.warband') as HTMLElement | null) || head
  armPointerDrag(ev, {
    payload: { type: 'warband', wi },
    label: name,
    warbandName: name,
    warbandSquads: asTab ? undefined : buildWarbandGhostSquads(wi),
    compact: !asTab && viewMode.value === 'overview',
    sourceEl: block,
  })
}

onMounted(ensureInitial)
onBeforeUnmount(() => {
  if (flyTimer) clearTimeout(flyTimer)
  if (moveRaf) cancelAnimationFrame(moveRaf)
  stopAutoScroll()
  endPointerDrag()
})
</script>

<template>
  <div
    class="page"
    :class="{ 'is-dragging': dragging, 'is-game-mode': viewMode === 'game' }"
    v-loading="loading"
  >
    <header class="toolbar">
      <div class="toolbar-left">
        <h2>团队编组</h2>
        <div class="scheme-now" :title="schemeName || ''">
          <span class="scheme-now-label">
            当前方案
            <el-icon class="scheme-now-arrow"><ArrowRight /></el-icon>
          </span>
          <strong class="scheme-now-name">{{ schemeName || '—' }}</strong>
        </div>
        <el-select
          :model-value="schemeId || ''"
          placeholder="切换方案"
          class="scheme-select"
          @change="onSelectScheme"
        >
          <el-option
            v-for="s in schemes"
            :key="s.id"
            :label="`${s.name}${s.isActive ? ' · 启用' : ''}`"
            :value="s.id"
          />
        </el-select>
        <el-tag v-if="isActive" type="success" effect="plain" size="small">当前启用</el-tag>
        <el-tag v-if="dirty" type="warning" effect="plain" size="small">未保存</el-tag>
        <span class="stat">入编 {{ assignedCount }} / {{ capacity }}</span>
      </div>
      <div class="toolbar-right">
        <el-button @click="onCreate">新建方案</el-button>
        <el-button :disabled="!schemeId" @click="onAutoRoster">自动编组</el-button>
        <el-button :disabled="!schemeId" @click="onRename">重命名</el-button>
        <el-button :disabled="!schemeId || isActive" @click="onActivate">设为启用</el-button>
        <el-button :disabled="!schemeId" type="danger" plain @click="onDeleteScheme">
          删除方案
        </el-button>
        <el-button type="primary" :loading="saving" :disabled="!dirty" @click="onSave">
          保存
        </el-button>
      </div>
    </header>

    <div ref="rosterScrollEl" class="roster-scroll" :class="`mode-${viewMode}`">
      <div class="warbands-head">
        <span class="muted">「成员」、「小队」、「团队」、「团队切换按钮」都可以拖动排位或互换</span>
        <div class="warbands-head-right">
          <div class="mode-switch" role="group" aria-label="展示模式">
            <span
              class="text-action mode-link"
              :class="{ 'mode-link-active': viewMode === 'game' }"
              role="button"
              tabindex="0"
              @click="setViewMode('game')"
              @keydown.enter.prevent="setViewMode('game')"
            >
              <el-icon><Monitor /></el-icon>
              <span>游戏模式</span>
            </span>
            <span
              class="text-action mode-link"
              :class="{ 'mode-link-active': viewMode === 'overview' }"
              role="button"
              tabindex="0"
              @click="setViewMode('overview')"
              @keydown.enter.prevent="setViewMode('overview')"
            >
              <el-icon><Grid /></el-icon>
              <span>全览模式</span>
            </span>
          </div>
          <span class="head-divider" aria-hidden="true" />
          <button
            type="button"
            class="text-action text-action-brand"
            :disabled="warbands.length >= MAX_WARBANDS"
            @click="onAddWarband"
          >
            <el-icon><Plus /></el-icon>
            <span>增加团</span>
          </button>
        </div>
      </div>

      <div v-if="viewMode === 'game'" class="game-tabs">
        <button
          v-for="(wb, wi) in warbands"
          :key="wb.id + '-tab'"
          type="button"
          class="game-tab"
          data-drop="warband"
          :data-wi="wi"
          :data-warband-index="wi"
          :class="{
            active: activeWarbandIndex === wi,
            'drop-hot': dropHoverKey === `warband-${wi}`,
            'tab-drag-over':
              dragOverTabWi === wi && activeWarbandIndex !== wi,
            'tab-lifted':
              liftedWarbandKey === `warband-${wi}` ||
              displacedWarbandKey === `warband-${wi}`,
          }"
          title="点击切换；拖团按钮互换编制；拖成员/小队在此停留可切团"
          @pointerdown="startWarbandDrag($event, wi, { tab: true })"
          @click="onSelectGameTab(wi)"
        >
          <span class="game-tab-name">{{ wb.name }}</span>
          <span class="game-tab-count">{{ warbandFilled(wb) }}/{{ SQUAD_COUNT * SLOTS }}</span>
        </button>
      </div>

      <div :class="viewMode === 'overview' ? 'warbands-overview' : 'warbands-game'">
      <section
        v-for="(wb, wi) in warbands"
        :key="wb.id"
        v-show="viewMode === 'overview' || wi === activeWarbandIndex"
        class="warband"
        data-drop="warband"
        :data-wi="wi"
        :data-warband-index="wi"
        :class="{
          'drop-hot': viewMode === 'overview' && dropHoverKey === `warband-${wi}`,
          'warband-lifted':
            viewMode === 'overview' &&
            (liftedWarbandKey === `warband-${wi}` ||
              displacedWarbandKey === `warband-${wi}`),
        }"
      >
        <header
          class="warband-head"
          data-drop="warband"
          :data-wi="wi"
          :title="viewMode === 'overview' ? '按住拖动整团，与其它团互换' : undefined"
          @pointerdown="viewMode === 'overview' ? startWarbandDrag($event, wi) : undefined"
        >
          <div class="warband-title">
            <strong>{{ wb.name }}</strong>
            <span class="muted">{{ warbandFilled(wb) }} / {{ SQUAD_COUNT * SLOTS }}</span>
            <span v-if="viewMode === 'overview'" class="drag-tip">拖团互换</span>
          </div>
          <button
            type="button"
            class="text-action text-action-danger"
            :disabled="warbands.length <= 1"
            @pointerdown.stop
            @click.stop="onRemoveWarband(wi)"
          >
            <el-icon><Delete /></el-icon>
            <span>删除团</span>
          </button>
        </header>

        <div class="squads">
          <div
            v-for="(sq, si) in wb.squads"
            :key="si"
            class="squad"
            data-drop="squad"
            :data-wi="wi"
            :data-si="si"
            :class="{
              'drop-hot': dropHoverKey === `squad-${wi}-${si}`,
              'squad-lifted':
                liftedSquadKey === `squad-${wi}-${si}` ||
                displacedSquadKey === `squad-${wi}-${si}`,
            }"
            title="按住小队空白处拖动，整队与其它小队互换"
            @pointerdown="startSquadDrag($event, wi, si)"
          >
            <div class="squad-head">
              第{{ ['一', '二', '三', '四', '五'][si] }}小队
            </div>
            <div
              v-for="(mid, slot) in sq.slots"
              :key="slot"
              class="slot"
              data-drop="slot"
              :data-wi="wi"
              :data-si="si"
              :data-slot="slot"
              :class="{
                empty:
                  !mid ||
                  liftedMemberId === mid ||
                  displacedMemberId === mid,
                leader: si === 0 && slot === 0,
                'drop-hot':
                  liftedSquadKey !== `squad-${wi}-${si}` &&
                  dropHoverKey === `slot-${wi}-${si}-${slot}`,
                'slot-settle': settleSlotKey === `slot-${wi}-${si}-${slot}`,
              }"
            >
              <div
                v-if="
                  mid &&
                  memberOf(mid) &&
                  liftedMemberId !== mid &&
                  displacedMemberId !== mid
                "
                class="card card-in-slot"
                :class="[
                  pathwayClass(memberOf(mid)?.pathway),
                  settleSlotKey === `slot-${wi}-${si}-${slot}` ? 'card-settle' : '',
                ]"
                @pointerdown.stop="
                  startMemberDrag($event, mid, { kind: 'slot', wi, si, slot })
                "
              >
                <div class="slot-corner">
                  <span class="slot-no">{{ slot + 1 }}号</span>
                  <span v-if="si === 0 && slot === 0" class="leader-badge">团长</span>
                </div>
                <div class="card-name">{{ memberOf(mid)?.characterName }}</div>
                <div class="card-score">评分 {{ memberOf(mid)?.powerScore ?? 0 }}</div>
              </div>
              <div v-else class="slot-empty">{{ slot + 1 }}号 · 空</div>
            </div>
          </div>
        </div>
      </section>
      </div>
    </div>

    <section
      class="pool"
      data-drop="pool"
      :class="{ 'drop-hot': dropHoverKey === 'pool' }"
    >
      <header class="pool-head">
        <h3>未入团 <span class="muted">{{ unassigned.length }} 人</span></h3>
        <div class="pool-tools">
          <el-select
            v-model="poolPathway"
            clearable
            placeholder="途径"
            class="pool-pathway"
            @pointerdown.stop
          >
            <el-option
              v-for="p in PATHWAY_FILTER_OPTIONS"
              :key="p"
              :label="p"
              :value="p"
            />
          </el-select>
          <el-select v-model="poolSort" class="pool-sort" @pointerdown.stop>
            <el-option label="按评分" value="powerScore" />
            <el-option label="按途径" value="pathway" />
          </el-select>
          <el-select v-model="poolOrder" class="pool-order" @pointerdown.stop>
            <el-option label="降序" value="desc" />
            <el-option label="升序" value="asc" />
          </el-select>
          <el-input
            v-model="poolQuery"
            clearable
            placeholder="搜角色名 / 拼音首字母"
            class="pool-search"
            @pointerdown.stop
          />
        </div>
      </header>
      <div ref="poolGridEl" class="pool-grid">
        <div
          v-for="m in unassigned"
          :key="m.id"
          class="card pool-card"
          :class="[
            pathwayClass(m.pathway),
            liftedMemberId === m.id || displacedMemberId === m.id
              ? 'card-lifted'
              : '',
          ]"
          @pointerdown.stop="startMemberDrag($event, m.id, { kind: 'pool' })"
        >
          <div class="card-name">{{ m.characterName }}</div>
          <div class="card-score">评分 {{ m.powerScore }}</div>
        </div>
        <p v-if="!unassigned.length" class="muted pool-empty">暂无未入团成员</p>
      </div>
    </section>

    <div
      v-if="ghost"
      ref="ghostEl"
      class="drag-ghost"
      :class="[
        ghost.kind === 'member'
          ? 'drag-ghost-card'
          : ghost.kind === 'squad'
            ? 'drag-ghost-squad'
            : ghost.kind === 'warband'
              ? 'drag-ghost-warband'
              : 'drag-ghost-chip',
        ghost.kind === 'member' && ghost.compact ? 'drag-ghost-card--compact' : '',
        (ghost.kind === 'squad' || ghost.kind === 'warband') && ghost.compact
          ? 'drag-ghost--compact'
          : '',
        ghost.kind === 'member' ? pathwayClass(ghost.pathway) : '',
        ghost.flying ? 'is-flying' : '',
      ]"
      :style="{
        left: `${ghost.x}px`,
        top: `${ghost.y}px`,
        width: `${ghost.w}px`,
        height: `${ghost.h}px`,
      }"
    >
      <template v-if="ghost.kind === 'member'">
        <div class="card-name">{{ ghost.characterName || ghost.label }}</div>
        <div class="card-score">评分 {{ ghost.powerScore ?? 0 }}</div>
      </template>
      <template v-else-if="ghost.kind === 'squad'">
        <div class="ghost-squad-head">{{ ghost.squadTitle || ghost.label }}</div>
        <div
          v-for="s in ghost.squadSlots || []"
          :key="s.slot"
          class="ghost-squad-slot"
          :class="[s.empty ? 'is-empty' : pathwayClass(s.pathway)]"
        >
          <template v-if="!s.empty">
            <span class="ghost-slot-no">{{ s.slot + 1 }}号</span>
            <span v-if="s.isLeader" class="leader-badge">团长</span>
            <div class="card-name">{{ s.characterName }}</div>
            <div class="card-score">评分 {{ s.powerScore }}</div>
          </template>
          <template v-else>
            <span class="muted">{{ s.slot + 1 }}号 · 空</span>
          </template>
        </div>
      </template>
      <template v-else-if="ghost.kind === 'warband'">
        <div class="ghost-warband-head">{{ ghost.warbandName || ghost.label }}</div>
        <div class="ghost-warband-squads">
          <div
            v-for="(sq, idx) in ghost.warbandSquads || []"
            :key="idx"
            class="ghost-warband-squad"
          >
            <div class="ghost-squad-head">{{ sq.title }}</div>
            <div
              v-for="s in sq.slots"
              :key="s.slot"
              class="ghost-squad-slot"
              :class="[s.empty ? 'is-empty' : pathwayClass(s.pathway)]"
            >
              <template v-if="!s.empty">
                <span class="ghost-slot-no">{{ s.slot + 1 }}号</span>
                <span v-if="s.isLeader" class="leader-badge">团长</span>
                <div class="card-name">{{ s.characterName }}</div>
                <div class="card-score">评分 {{ s.powerScore }}</div>
              </template>
              <template v-else>
                <span class="muted">{{ s.slot + 1 }}号 · 空</span>
              </template>
            </div>
          </div>
        </div>
      </template>
      <template v-else>{{ ghost.label }}</template>
    </div>

    <div
      v-if="displaceGhost"
      ref="displaceGhostEl"
      class="drag-ghost drag-ghost-displace"
      :class="[
        displaceGhost.kind === 'member'
          ? 'drag-ghost-card'
          : displaceGhost.kind === 'squad'
            ? 'drag-ghost-squad'
            : displaceGhost.kind === 'warband'
              ? 'drag-ghost-warband'
              : 'drag-ghost-chip',
        displaceGhost.kind === 'member' && displaceGhost.compact
          ? 'drag-ghost-card--compact'
          : '',
        (displaceGhost.kind === 'squad' || displaceGhost.kind === 'warband') &&
        displaceGhost.compact
          ? 'drag-ghost--compact'
          : '',
        displaceGhost.kind === 'member' ? pathwayClass(displaceGhost.pathway) : '',
        displaceGhost.flying ? 'is-flying' : '',
      ]"
      :style="{
        left: `${displaceGhost.x}px`,
        top: `${displaceGhost.y}px`,
        width: `${displaceGhost.w}px`,
        height: `${displaceGhost.h}px`,
      }"
    >
      <template v-if="displaceGhost.kind === 'member'">
        <div class="card-name">{{ displaceGhost.characterName || displaceGhost.label }}</div>
        <div class="card-score">评分 {{ displaceGhost.powerScore ?? 0 }}</div>
      </template>
      <template v-else-if="displaceGhost.kind === 'squad'">
        <div class="ghost-squad-head">{{ displaceGhost.squadTitle || displaceGhost.label }}</div>
        <div
          v-for="s in displaceGhost.squadSlots || []"
          :key="s.slot"
          class="ghost-squad-slot"
          :class="[s.empty ? 'is-empty' : pathwayClass(s.pathway)]"
        >
          <template v-if="!s.empty">
            <span class="ghost-slot-no">{{ s.slot + 1 }}号</span>
            <span v-if="s.isLeader" class="leader-badge">团长</span>
            <div class="card-name">{{ s.characterName }}</div>
            <div class="card-score">评分 {{ s.powerScore }}</div>
          </template>
          <template v-else>
            <span class="muted">{{ s.slot + 1 }}号 · 空</span>
          </template>
        </div>
      </template>
      <template v-else-if="displaceGhost.kind === 'warband'">
        <div class="ghost-warband-head">{{ displaceGhost.warbandName || displaceGhost.label }}</div>
        <div class="ghost-warband-squads">
          <div
            v-for="(sq, idx) in displaceGhost.warbandSquads || []"
            :key="idx"
            class="ghost-warband-squad"
          >
            <div class="ghost-squad-head">{{ sq.title }}</div>
            <div
              v-for="s in sq.slots"
              :key="s.slot"
              class="ghost-squad-slot"
              :class="[s.empty ? 'is-empty' : pathwayClass(s.pathway)]"
            >
              <template v-if="!s.empty">
                <span class="ghost-slot-no">{{ s.slot + 1 }}号</span>
                <span v-if="s.isLeader" class="leader-badge">团长</span>
                <div class="card-name">{{ s.characterName }}</div>
                <div class="card-score">评分 {{ s.powerScore }}</div>
              </template>
              <template v-else>
                <span class="muted">{{ s.slot + 1 }}号 · 空</span>
              </template>
            </div>
          </div>
        </div>
      </template>
      <template v-else>{{ displaceGhost.label }}</template>
    </div>
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  /* 与其它管理页一致：顶栏 + content 上下 padding */
  height: calc(100vh - var(--header-height) - 2 * var(--space-5));
  min-height: 360px;
  gap: var(--space-3);
  position: relative;
  overflow: hidden;
  user-select: none;
  -webkit-user-select: none;
}

.page :deep(input),
.page :deep(textarea) {
  user-select: text;
  -webkit-user-select: text;
}

.page.is-dragging {
  cursor: grabbing;
}

.drag-ghost {
  position: fixed;
  z-index: 4000;
  pointer-events: none;
  box-sizing: border-box;
  border-radius: 6px;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.45);
  /* 拖动跟手：无过渡；仅飞入落地时加 transition */
  transition: none;
  will-change: left, top, width, height, transform;
}

.drag-ghost.is-flying {
  transition:
    left 0.2s cubic-bezier(0.2, 0.8, 0.2, 1),
    top 0.2s cubic-bezier(0.2, 0.8, 0.2, 1),
    width 0.2s cubic-bezier(0.2, 0.8, 0.2, 1),
    height 0.2s cubic-bezier(0.2, 0.8, 0.2, 1),
    transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1);
  transform: scale(1) rotate(0deg);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
}

.drag-ghost-chip {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px 10px;
  background: var(--color-surface);
  border: 1px solid var(--color-brand);
  color: var(--color-brand-hover);
  font-size: var(--font-size-sm);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.drag-ghost-card {
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 8px 10px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-left-width: 3px;
  overflow: hidden;
  box-sizing: border-box;
}

.drag-ghost-card .card-name {
  font-size: var(--font-size-sm);
  font-weight: 600;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.drag-ghost-card .card-score {
  margin-top: 2px;
  font-size: 11px;
  color: var(--color-text-secondary);
}

/* 全览号位拖出：跟号位牌同尺寸与字号 */
.drag-ghost-card--compact {
  padding: 1px 4px;
  justify-content: stretch;
}

.drag-ghost-card--compact .card-name,
.drag-ghost-card--compact .card-score {
  flex: 1 1 0;
  display: flex;
  align-items: center;
  min-height: 0;
  margin: 0;
  line-height: 1.15;
}

.drag-ghost-card--compact .card-name {
  font-size: 10px;
}

.drag-ghost-card--compact .card-score {
  font-size: 9px;
}

.drop-hot {
  outline: 1px solid var(--color-brand);
  outline-offset: 0;
  background: color-mix(in srgb, var(--color-brand) 12%, transparent);
}

.card-lifted {
  opacity: 0.28;
  transform: scale(0.96);
}

.card-in-slot {
  position: relative;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: stretch;
  /* 号位角标绝对定位，不预留顶栏空白 */
  padding: 2px 6px;
}

.card-in-slot .card-name,
.card-in-slot .card-score {
  flex: 1 1 0;
  display: flex;
  align-items: center;
  min-height: 0;
  margin: 0;
  line-height: 1.2;
}

/* 仅角色名行避让右上角号位，不影响垂直均分 */
.card-in-slot .card-name {
  padding-right: 28px;
}

/* 落定只做淡入，避免 scale 造成二次抖动 */
.card-settle {
  animation: roster-settle-fade 0.2s ease;
}

@keyframes roster-settle-fade {
  from {
    opacity: 0.55;
  }
  to {
    opacity: 1;
  }
}

.slot-settle {
  outline-color: var(--color-brand);
}

.slot-corner {
  position: absolute;
  top: 3px;
  right: 5px;
  left: auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  line-height: 1;
  pointer-events: none;
  z-index: 1;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-shrink: 0;
}

.toolbar-left,
.toolbar-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.toolbar-right {
  gap: 6px;
}

.toolbar-right :deep(.el-button + .el-button) {
  margin-left: 0;
}

.toolbar-right :deep(.el-button) {
  --el-button-padding-horizontal: 11px;
  padding-left: 11px;
  padding-right: 11px;
}

.toolbar h2 {
  margin: 0;
  font-size: var(--font-size-lg);
  color: var(--color-brand-hover);
}

.scheme-now {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 280px;
  min-width: 0;
  padding: 4px 10px;
  border-radius: 6px;
  border: none;
  background: color-mix(in srgb, var(--color-brand) 10%, var(--color-surface-elevated));
  line-height: 1.2;
}

.scheme-now-label {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  font-size: 12px;
  line-height: 1;
  color: var(--color-text-muted);
}

.scheme-now-arrow {
  font-size: 12px;
  line-height: 1;
}

.scheme-now-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-md);
  font-weight: 600;
  line-height: 1.2;
  color: var(--color-brand-hover);
}

.scheme-select {
  width: 160px;
}

.stat {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.muted {
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.roster-scroll {
  flex: 1;
  overflow: auto;
  min-height: 0;
  padding-right: var(--space-1);
}

.warbands-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
}

.warbands-head-right {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-shrink: 0;
}

.mode-switch {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.mode-link {
  position: relative;
  color: var(--color-text-muted);
  font-weight: 500;
  padding: 4px 8px;
  border-radius: var(--radius-sm, 6px);
}

.mode-link:hover {
  color: var(--color-success-hover);
  background: color-mix(in srgb, var(--color-success) 12%, transparent);
}

.mode-link-active {
  color: var(--color-success-hover);
  background: color-mix(in srgb, var(--color-success) 24%, var(--color-bg));
}

.mode-link-active:hover {
  color: var(--color-success-hover);
  background: color-mix(in srgb, var(--color-success) 30%, var(--color-bg));
}

.head-divider {
  display: inline-block;
  width: 1px;
  height: 14px;
  background: var(--color-border-strong);
  flex-shrink: 0;
}

.game-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}

.game-tab {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
  margin: 0;
  padding: 8px 14px;
  border: 1px solid color-mix(in srgb, var(--color-border) 70%, transparent);
  border-radius: var(--radius-sm, 6px);
  background: var(--color-surface);
  color: var(--color-text-secondary);
  cursor: grab;
  user-select: none;
  touch-action: none;
  transition: opacity 0.15s ease, border-color 0.12s ease, background 0.12s ease;
}

.game-tab:hover {
  border-color: color-mix(in srgb, var(--color-brand) 45%, var(--color-border));
  color: var(--color-brand-hover);
}

.game-tab.active {
  border-color: color-mix(in srgb, var(--color-brand) 40%, var(--color-border));
  color: var(--color-brand-hover);
  background: color-mix(in srgb, var(--color-brand) 12%, var(--color-surface));
}

.game-tab.drop-hot {
  outline: 2px solid var(--color-brand);
  outline-offset: 2px;
}

.game-tab.tab-drag-over {
  color: var(--color-brand-hover);
  background: color-mix(in srgb, var(--color-brand) 14%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-brand) 50%, var(--color-border));
}

.game-tab.tab-lifted {
  opacity: 0.22;
}

.game-tab-name {
  font-weight: 700;
  font-size: var(--font-size-sm);
}

.game-tab-count {
  font-size: 12px;
  color: var(--color-text-muted);
}

.mode-game .warband-head {
  cursor: default;
  touch-action: auto;
  margin-bottom: var(--space-2);
}

.mode-game .warband {
  margin-bottom: 0;
  padding: var(--space-2);
}

/* 游戏模式略收尺寸，常见视口下一团可一屏放下；窗口特别矮仍可滚 */
.mode-game .squads {
  gap: var(--space-2);
}

.mode-game .squad {
  gap: 4px;
  padding: 4px;
}

.mode-game .squad-head {
  padding: 5px 4px;
}

.mode-game .slot {
  height: 48px;
  min-height: 48px;
  max-height: 48px;
}

.mode-game .card.card-in-slot {
  padding: 2px 6px;
}

.mode-game .card-name {
  font-size: 12px;
}

.mode-game .card-score {
  font-size: 10px;
}

/* 游戏模式：团队区按内容高度且不收缩（避免被未入团挤出滚动条）；
   未入团吃掉底部剩余高度；窗口特别矮时团队区才可滚 */
.page.is-game-mode {
  gap: var(--space-2);
}

.page.is-game-mode .roster-scroll {
  flex: 0 0 auto;
  max-height: calc(100% - 140px);
  overflow: auto;
  min-height: 0;
}

.page.is-game-mode .pool {
  flex: 1 1 auto;
  min-height: 140px;
  max-height: none;
  padding-top: var(--space-2);
}

.warbands-overview {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);
  align-items: start;
}

.mode-overview .warband {
  margin-bottom: 0;
  padding: var(--space-2);
}

.mode-overview .warband-head {
  margin-bottom: var(--space-2);
}

.mode-overview .warband-title {
  gap: var(--space-2);
}

.mode-overview .warband-title strong {
  font-size: var(--font-size-sm);
}

.mode-overview .drag-tip {
  font-size: 11px;
}

.mode-overview .squads {
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 4px;
}

.mode-overview .squad {
  gap: 4px;
  padding: 4px;
}

.mode-overview .squad-head {
  padding: 4px 2px;
  font-size: 11px;
}

.mode-overview .slot {
  height: 40px;
  min-height: 40px;
  max-height: 40px;
}

.mode-overview .slot-empty {
  font-size: 10px;
}

.mode-overview .card {
  padding: 4px 6px;
}

.mode-overview .card.card-in-slot {
  padding: 1px 4px;
}

.mode-overview .card-in-slot .card-name {
  padding-right: 22px;
}

.mode-overview .card-name {
  font-size: 10px;
}

.mode-overview .card-score {
  font-size: 9px;
  margin-top: 0;
}

.mode-overview .slot-no,
.mode-overview .leader-badge {
  font-size: 9px;
}

.mode-overview .slot .card {
  height: 100%;
  box-sizing: border-box;
}

.mode-overview .slot-corner {
  top: 2px;
  right: 3px;
}

.text-action {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin: 0;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: var(--font-size-sm);
  line-height: 1.2;
  user-select: none;
}

.text-action .el-icon {
  font-size: 15px;
}

.text-action:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.text-action-brand {
  color: var(--color-brand);
}

.text-action-brand:hover:not(:disabled) {
  color: var(--color-brand-hover);
}

.text-action-danger {
  color: var(--color-danger, #e47470);
}

.text-action-danger:hover:not(:disabled) {
  filter: brightness(1.15);
}

.warband {
  margin-bottom: var(--space-4);
  padding: var(--space-3);
  border: 1px solid color-mix(in srgb, var(--color-border) 70%, transparent);
  border-radius: var(--radius-md, 8px);
  background: var(--color-surface);
  transition: opacity 0.15s ease, outline-color 0.12s ease;
}

.warband-lifted {
  opacity: 0.22;
}

.warband-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--space-3);
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.warband-title {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
}

.drag-tip {
  font-size: 12px;
  color: var(--color-text-muted);
  opacity: 0.8;
}

.squads {
  display: grid;
  grid-template-columns: repeat(5, minmax(120px, 1fr));
  gap: var(--space-2);
}

.squad {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 6px;
  border-radius: 8px;
  border: 1px solid transparent;
  cursor: grab;
  touch-action: none;
  transition: background 0.12s ease, outline-color 0.12s ease, opacity 0.15s ease;
}

.squad-lifted {
  opacity: 0.22;
}

.squad-head {
  text-align: center;
  padding: 6px 4px;
  border-radius: 6px;
  border: none;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--color-brand) 18%, var(--color-surface-elevated)) 0%,
    color-mix(in srgb, var(--color-brand) 8%, var(--color-surface)) 100%
  );
  color: var(--color-brand-hover);
  font-size: var(--font-size-sm);
  font-weight: 600;
  user-select: none;
}

.drag-ghost-squad {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px;
  overflow: hidden;
  background: var(--color-surface);
  border: 1px solid var(--color-brand);
  box-sizing: border-box;
}

.drag-ghost-displace {
  border-color: var(--color-text-muted);
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.4);
  opacity: 0.95;
}

.drag-ghost-warband {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3);
  overflow: hidden;
  background: var(--color-surface);
  border: 1px solid var(--color-brand);
  box-sizing: border-box;
}

.ghost-warband-head {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
  font-weight: 700;
  color: var(--color-brand-hover);
  font-size: var(--font-size-sm);
  flex-shrink: 0;
}

.ghost-warband-squads {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: var(--space-2);
  min-height: 0;
  flex: 1;
  overflow: hidden;
}

.ghost-warband-squad {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 6px;
  border-radius: 8px;
  overflow: hidden;
}

.ghost-squad-head {
  text-align: center;
  padding: 6px 4px;
  border-radius: 6px;
  border: none;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--color-brand) 18%, var(--color-surface-elevated)) 0%,
    color-mix(in srgb, var(--color-brand) 8%, var(--color-surface)) 100%
  );
  color: var(--color-brand-hover);
  font-size: var(--font-size-sm);
  font-weight: 600;
  flex-shrink: 0;
}

.ghost-squad-slot {
  position: relative;
  height: 56px;
  min-height: 56px;
  max-height: 56px;
  box-sizing: border-box;
  padding: 2px 6px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  border-left-width: 3px;
  background: var(--color-bg);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  justify-content: stretch;
}

.ghost-squad-slot.is-empty {
  border-style: dashed;
  border-left-width: 1px;
  align-items: center;
  justify-content: center;
  padding: 0;
}

.ghost-slot-no {
  position: absolute;
  top: 3px;
  right: 5px;
  font-size: 10px;
  color: var(--color-text-muted);
}

.ghost-squad-slot .card-name,
.ghost-squad-slot .card-score {
  flex: 1 1 0;
  display: flex;
  align-items: center;
  min-height: 0;
  margin: 0;
  line-height: 1.15;
}

.ghost-squad-slot .card-name {
  padding-right: 28px;
}

/* 全览：小队/整团浮层内姓名牌跟号位同尺寸 */
.drag-ghost--compact .ghost-squad-slot {
  height: 40px;
  min-height: 40px;
  max-height: 40px;
  padding: 1px 4px;
}

.drag-ghost--compact .ghost-squad-slot .card-name {
  font-size: 10px;
  padding-right: 22px;
}

.drag-ghost--compact .ghost-squad-slot .card-score {
  font-size: 9px;
}

.drag-ghost--compact .ghost-slot-no,
.drag-ghost--compact .ghost-squad-slot .leader-badge {
  font-size: 9px;
}

.drag-ghost--compact .ghost-squad-head {
  padding: 4px 2px;
  font-size: 11px;
}

.slot {
  height: 56px;
  min-height: 56px;
  max-height: 56px;
  border-radius: 6px;
  border: 1px solid transparent;
  box-sizing: border-box;
  overflow: hidden;
  transition: background 0.12s ease, outline-color 0.12s ease;
}

.slot.empty {
  border: 1px dashed var(--color-border);
  background: color-mix(in srgb, var(--color-bg) 80%, transparent);
}

.slot-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--color-text-muted);
  font-size: 12px;
}

.card {
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-left-width: 3px;
  cursor: grab;
  user-select: none;
  touch-action: none;
}

/* 盖过 .card 的内边距，号位牌上下贴齐、名/评分均分 */
.card.card-in-slot {
  padding: 2px 6px;
}

.slot-no {
  font-size: 10px;
  color: var(--color-text-muted);
}

.leader-badge {
  font-size: 10px;
  color: var(--color-brand-hover);
  border: 1px solid var(--color-brand);
  border-radius: 3px;
  padding: 0 3px;
}

.card-name {
  font-size: var(--font-size-sm);
  font-weight: 600;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.25;
}

.card-score {
  margin-top: 2px;
  font-size: 11px;
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.2;
}

.card-pathway-audience {
  border-left-color: var(--color-pathway-audience);
  background: linear-gradient(
    90deg,
    var(--color-pathway-audience-muted) 0%,
    var(--color-bg) 40%
  );
}
.card-pathway-warrior {
  border-left-color: var(--color-pathway-warrior);
  background: linear-gradient(
    90deg,
    var(--color-pathway-warrior-muted) 0%,
    var(--color-bg) 40%
  );
}
.card-pathway-bard {
  border-left-color: var(--color-pathway-bard);
  background: linear-gradient(90deg, var(--color-pathway-bard-muted) 0%, var(--color-bg) 40%);
}
.card-pathway-apprentice {
  border-left-color: var(--color-pathway-apprentice);
  background: linear-gradient(
    90deg,
    var(--color-pathway-apprentice-muted) 0%,
    var(--color-bg) 40%
  );
}
.card-pathway-assassin {
  border-left-color: var(--color-pathway-assassin);
  background: linear-gradient(
    90deg,
    var(--color-pathway-assassin-muted) 0%,
    var(--color-bg) 40%
  );
}
.card-pathway-diviner {
  border-left-color: var(--color-pathway-diviner);
  background: linear-gradient(
    90deg,
    var(--color-pathway-diviner-muted) 0%,
    var(--color-bg) 40%
  );
}
.card-pathway-pryer {
  border-left-color: var(--color-pathway-pryer);
  background: linear-gradient(90deg, var(--color-pathway-pryer-muted) 0%, var(--color-bg) 40%);
}

.pool {
  flex-shrink: 0;
  max-height: 220px;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid color-mix(in srgb, var(--color-border) 70%, transparent);
  padding-top: var(--space-3);
  background: var(--color-bg);
}

.pool-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-2);
  flex-shrink: 0;
}

.pool-head h3 {
  margin: 0;
  font-size: var(--font-size-md);
}

.pool-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  min-width: 0;
  flex: 1;
}

.pool-pathway {
  width: 110px;
}

.pool-sort,
.pool-order {
  width: 100px;
}

.pool-search {
  width: 220px;
  max-width: 100%;
}

.pool-grid {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(110px, 1fr));
  gap: 8px;
  align-content: start;
  overflow: auto;
  min-height: 0;
  padding-bottom: 4px;
}

.pool-card {
  width: auto;
  min-width: 0;
}

.pool-empty {
  margin: 8px 0;
}

@media (max-width: 1100px) {
  .mode-game .squads {
    grid-template-columns: repeat(3, minmax(120px, 1fr));
  }

  .warbands-overview {
    grid-template-columns: 1fr;
  }

  .mode-overview .squads {
    grid-template-columns: repeat(5, minmax(0, 1fr));
  }
}
</style>
