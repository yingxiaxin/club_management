/**
 * 组队面板截图 → RapidOCR → 解析名 → 匹配在职成员
 */
import * as cloudMembers from '../cloudMembers.js'
import { isRapidOcrAvailable, recognizeRapidItems } from './rapidOcr.js'
import { parsePartyPanelItems } from './parsePartyPanel.js'
import { matchPartyHitsToMembers } from './matchPartyNames.js'

/**
 * @param {Buffer[]} buffers
 */
export async function recognizePartyScreenshots(buffers) {
  if (!(await isRapidOcrAvailable())) {
    throw Object.assign(new Error('本机 RapidOCR 不可用，无法识别组队截图'), { status: 503 })
  }
  const list = Array.isArray(buffers) ? buffers.filter(Boolean) : []
  if (!list.length) {
    throw Object.assign(new Error('请上传至少一张截图'), { status: 400 })
  }

  /** @type {Map<string, { name: string, truncated: boolean, rawText: string, score: number }>} */
  const byKey = new Map()
  let itemCount = 0
  for (const buf of list) {
    const { items } = await recognizeRapidItems(buf)
    itemCount += (items || []).length
    for (const hit of parsePartyPanelItems(items || [])) {
      const key = hit.name
      const prev = byKey.get(key)
      if (!prev || (hit.score || 0) > (prev.score || 0)) {
        byKey.set(key, {
          name: hit.name,
          truncated: hit.truncated,
          rawText: hit.rawText,
          score: hit.score,
        })
      }
    }
  }

  const hits = [...byKey.values()]
  const members = await cloudMembers.listMembers({ sort: 'characterName', order: 'asc' })
  const matches = matchPartyHitsToMembers(hits, members).map((row, index) => ({
    localId: `p-${index + 1}`,
    ...row,
    selected: row.status === 'matched' && Boolean(row.memberId),
  }))

  const matched = matches.filter((m) => m.status === 'matched').length
  const ambiguous = matches.filter((m) => m.status === 'ambiguous').length
  const unmatched = matches.filter((m) => m.status === 'unmatched' || m.status === 'empty').length

  return {
    provider: 'rapidocr',
    tip: '识别结果须人工确认；勾选后写入点名「出勤」。截断名按前缀匹配；未在职成员不会自动选中。',
    itemCount,
    hits,
    matches,
    summary: {
      ocrNames: matches.length,
      matched,
      ambiguous,
      unmatched,
      activeMembers: members.length,
    },
  }
}
