/**
 * 组队面板 OCR 名 ↔ 在职成员模糊匹配。
 * - 全等
 * - 截断前缀（疼点总比 → 疼点总比xxx）
 * - 缺首字后缀（禾 → 一禾）
 * - 编辑距离（冷枞 → 冷枫）
 */

/** 常见 OCR 易混字归一（双向） */
const CONFUSION_GROUPS = [
  ['枞', '枫'],
  ['楊', '杨', '棂'],
  ['苑', '菟'],
  ['杭', '枕'],
]

function buildConfusionMap() {
  /** @type {Map<string, string>} */
  const map = new Map()
  for (const group of CONFUSION_GROUPS) {
    const canon = group[0]
    for (const ch of group) map.set(ch, canon)
  }
  return map
}

const CONFUSION = buildConfusionMap()

export function normalizeNameForMatch(name) {
  return Array.from(String(name || ''))
    .map((ch) => CONFUSION.get(ch) || ch)
    .join('')
}

function levenshtein(a, b) {
  const s = String(a)
  const t = String(b)
  const n = s.length
  const m = t.length
  if (!n) return m
  if (!m) return n
  /** @type {number[]} */
  let prev = Array.from({ length: m + 1 }, (_, j) => j)
  for (let i = 1; i <= n; i++) {
    const cur = [i]
    for (let j = 1; j <= m; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
    }
    prev = cur
  }
  return prev[m]
}

/**
 * @param {{ name: string, truncated?: boolean, rawText?: string, score?: number }} hit
 * @param {{ id: string, characterName: string, pathway?: string }[]} members
 */
export function matchPartyNameToMembers(hit, members) {
  const raw = String(hit.name || '').trim()
  if (!raw) {
    return { status: 'empty', ocrName: raw, member: null, candidates: [], method: '', confidence: 0 }
  }
  const truncated = Boolean(hit.truncated)
  const norm = normalizeNameForMatch(raw)
  const list = (members || []).map((m) => ({
    ...m,
    _norm: normalizeNameForMatch(m.characterName),
  }))

  const exact = list.filter((m) => m.characterName === raw || m._norm === norm)
  if (exact.length === 1) {
    return {
      status: 'matched',
      ocrName: raw,
      truncated,
      member: exact[0],
      candidates: exact,
      method: 'exact',
      confidence: 1,
    }
  }

  // 截断 / 前缀：成员名以 OCR 为前缀；截断时若全长无命中则逐级缩短前缀（≥2 字）
  const tryPrefix = (prefix, method) => {
    const pNorm = normalizeNameForMatch(prefix)
    const pool = list.filter(
      (m) => m.characterName.startsWith(prefix) || m._norm.startsWith(pNorm),
    )
    if (pool.length === 1) {
      return {
        status: 'matched',
        ocrName: raw,
        truncated,
        member: pool[0],
        candidates: pool,
        method,
        confidence: method.includes('short') ? 0.8 : truncated ? 0.92 : 0.85,
      }
    }
    if (pool.length > 1) {
      return {
        status: 'ambiguous',
        ocrName: raw,
        truncated,
        member: null,
        candidates: pool.slice(0, 8),
        method: 'prefix_ambiguous',
        confidence: 0.5,
      }
    }
    return null
  }

  let prefixResult = tryPrefix(raw, truncated ? 'prefix_truncated' : 'prefix')
  // 截断名仅允许再短 1 字重试（OCR 末字易错），且前缀至少 3 字，避免「无敌」误命中
  if (!prefixResult && truncated && raw.length >= 4) {
    prefixResult = tryPrefix(raw.slice(0, raw.length - 1), 'prefix_truncated_short')
  }
  if (prefixResult) return prefixResult

  // 缺首字：成员以 OCR 结尾，且多 1～2 字
  const suffixHits = list.filter((m) => {
    const n = m.characterName
    if (!n.endsWith(raw) && !m._norm.endsWith(norm)) return false
    const extra = n.length - raw.length
    return extra >= 1 && extra <= 2
  })
  if (suffixHits.length === 1) {
    return {
      status: 'matched',
      ocrName: raw,
      truncated,
      member: suffixHits[0],
      candidates: suffixHits,
      method: 'suffix',
      confidence: 0.78,
    }
  }
  if (suffixHits.length > 1) {
    return {
      status: 'ambiguous',
      ocrName: raw,
      truncated,
      member: null,
      candidates: suffixHits.slice(0, 8),
      method: 'suffix_ambiguous',
      confidence: 0.45,
    }
  }

  // 编辑距离
  const maxDist = raw.length <= 2 ? 1 : raw.length <= 4 ? 1 : 2
  /** @type {{ m: typeof list[0], d: number }[]} */
  const scored = []
  for (const m of list) {
    const d = Math.min(
      levenshtein(raw, m.characterName),
      levenshtein(norm, m._norm),
    )
    if (d <= maxDist) scored.push({ m, d })
  }
  scored.sort((a, b) => a.d - b.d || a.m.characterName.length - b.m.characterName.length)
  if (scored.length === 1 || (scored.length > 1 && scored[0].d < scored[1].d)) {
    const best = scored[0]
    return {
      status: 'matched',
      ocrName: raw,
      truncated,
      member: best.m,
      candidates: scored.slice(0, 5).map((x) => x.m),
      method: `edit_${best.d}`,
      confidence: best.d === 0 ? 1 : best.d === 1 ? 0.8 : 0.65,
    }
  }
  if (scored.length > 1 && scored[0].d === scored[1].d) {
    return {
      status: 'ambiguous',
      ocrName: raw,
      truncated,
      member: null,
      candidates: scored.slice(0, 8).map((x) => x.m),
      method: 'edit_ambiguous',
      confidence: 0.4,
    }
  }

  return {
    status: 'unmatched',
    ocrName: raw,
    truncated,
    member: null,
    candidates: [],
    method: '',
    confidence: 0,
  }
}

/**
 * @param {{ name: string, truncated?: boolean, rawText?: string, score?: number }[]} hits
 * @param {{ id: string, characterName: string, pathway?: string }[]} members
 */
export function matchPartyHitsToMembers(hits, members) {
  const used = new Set()
  const results = []
  for (const hit of hits) {
    let r = matchPartyNameToMembers(hit, members)
    // 避免多人抢同一成员：已被占用则从候选里再找
    if (r.status === 'matched' && r.member && used.has(String(r.member.id))) {
      const rest = members.filter((m) => !used.has(String(m.id)))
      r = matchPartyNameToMembers(hit, rest)
    }
    if (r.status === 'matched' && r.member) used.add(String(r.member.id))
    results.push({
      rawText: hit.rawText || hit.name,
      ocrName: r.ocrName,
      truncated: Boolean(hit.truncated || r.truncated),
      ocrScore: hit.score,
      status: r.status,
      method: r.method,
      confidence: r.confidence,
      memberId: r.member?.id || null,
      characterName: r.member?.characterName || null,
      pathway: r.member?.pathway || null,
      candidates: (r.candidates || []).map((m) => m.characterName),
    })
  }
  return results
}
