import { pinyin } from 'pinyin-pro'

/** 角色名拼音首字母串，如「沁菟」→「qt」 */
export function nameInitials(name: string): string {
  const parts = pinyin(String(name || ''), {
    pattern: 'first',
    toneType: 'none',
    type: 'array',
    nonZh: 'consecutive',
  }) as string[]
  return parts
    .join('')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

/**
 * 角色名模糊匹配：汉字子串 / 字序，或纯字母数字时按拼音首字母。
 * 例：`qt`、`qint` 可命中「沁菟」。
 */
export function nameFuzzyMatch(name: string, query: string): boolean {
  const n = String(name || '').toLowerCase()
  const q = String(query || '').trim().toLowerCase()
  if (!q) return false
  if (n.includes(q)) return true
  let i = 0
  for (const ch of n) {
    if (ch === q[i]) i += 1
    if (i >= q.length) return true
  }
  if (/^[a-z0-9]+$/.test(q)) {
    const ini = nameInitials(name)
    if (!ini) return false
    if (ini.startsWith(q) || ini.includes(q)) return true
  }
  return false
}
