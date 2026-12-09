/**
 * 游戏「组队面板」截图：从 RapidOCR items 抽出角色名候选。
 * 版面：左右两列名牌；长名 UI 常截断为 ··· / ...
 */

const NOISE =
  /^(团|队长|邀请|\+?\s*邀请|十邀请|\+|语音|静音|全部|确定|取消|关闭|\d+[-–—]\d+)$/u
const TRUNC_TAIL = /[·.•．⋯…\.]{1,}$/u

/**
 * @param {string} raw
 */
export function stripPartyNameNoise(raw) {
  let s = String(raw || '').trim()
  s = s.replace(/\s+/g, '')
  // OCR 常把截断点认成 · / .
  const truncated = TRUNC_TAIL.test(s) || /··|…|\.\.\./.test(s)
  s = s.replace(TRUNC_TAIL, '').replace(/[·.•．⋯…\.]+$/g, '')
  return { text: s, truncated }
}

/**
 * @param {{ text?: string, score?: number, cx?: number, cy?: number }[]} items
 * @returns {{ rawText: string, name: string, truncated: boolean, score: number, cx: number, cy: number }[]}
 */
export function parsePartyPanelItems(items) {
  const rows = []
  for (const it of items || []) {
    const rawText = String(it.text || '').trim()
    if (!rawText || NOISE.test(rawText)) continue
    // 「十邀请」等
    if (/邀请/.test(rawText)) continue
    if (rawText.length === 1 && rawText !== '禾') {
      // 单字多为角标；「禾」可能是「一禾」缺字，暂留后面匹配再滤
      if (!/[\u4e00-\u9fff]/.test(rawText)) continue
    }
    const { text, truncated } = stripPartyNameNoise(rawText)
    if (!text || text.length < 1) continue
    if (NOISE.test(text)) continue
    rows.push({
      rawText,
      name: text,
      truncated: truncated || /[·.•．⋯…]/.test(rawText),
      score: Number(it.score) || 0,
      cx: Number(it.cx) || 0,
      cy: Number(it.cy) || 0,
    })
  }
  // 从上到下、左到右
  rows.sort((a, b) => {
    const dy = a.cy - b.cy
    if (Math.abs(dy) > 18) return dy
    return a.cx - b.cx
  })
  // 去重：同名只留分高的
  const seen = new Set()
  const out = []
  for (const r of rows) {
    const key = r.name
    if (seen.has(key)) continue
    seen.add(key)
    out.push(r)
  }
  return out
}
