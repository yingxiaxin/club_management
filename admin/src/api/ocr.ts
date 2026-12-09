import http from './http'
import type { OcrCommitResult, OcrParseResult } from '@/types/ocr'

type ApiOk<T> = { ok: true; data: T }
type ApiErr = { ok: false; message: string; data?: unknown }

async function unwrap<T>(p: Promise<{ data: ApiOk<T> | ApiErr }>): Promise<T> {
  const { data } = await p
  if (!data.ok) throw new Error(data.message || '请求失败')
  return data.data
}

/** OCR 识别 / 批量导入可能数十秒；勿用手写 multipart Content-Type（会丢 boundary） */
const OCR_TIMEOUT_MS = 180_000

export function parseOcrImages(files: File[]) {
  const form = new FormData()
  for (const f of files) form.append('images', f)
  return unwrap(
    http.post('/api/ocr/parse', form, {
      timeout: OCR_TIMEOUT_MS,
    }) as Promise<{ data: ApiOk<OcrParseResult> | ApiErr }>,
  )
}

export type PartyOcrMatch = {
  localId: string
  rawText: string
  ocrName: string
  truncated: boolean
  ocrScore?: number
  status: 'matched' | 'ambiguous' | 'unmatched' | 'empty'
  method: string
  confidence: number
  memberId: string | null
  characterName: string | null
  pathway: string | null
  candidates: string[]
  selected: boolean
}

export type PartyOcrParseResult = {
  provider: string
  tip: string
  itemCount: number
  matches: PartyOcrMatch[]
  summary: {
    ocrNames: number
    matched: number
    ambiguous: number
    unmatched: number
    activeMembers: number
  }
}

/** 组队面板截图 → 匹配在职成员（点名预填） */
export function parsePartyOcrImages(files: File[]) {
  const form = new FormData()
  for (const f of files) form.append('images', f)
  return unwrap(
    http.post('/api/ocr/party-parse', form, {
      timeout: OCR_TIMEOUT_MS,
    }) as Promise<{ data: ApiOk<PartyOcrParseResult> | ApiErr }>,
  )
}

export function commitOcrImport(
  jobId: string,
  rows: Array<{
    characterName: string
    title: string
    pathway: string
    powerScore: number
    fashionScore: number
    selected: boolean
    remark?: string
  }>,
) {
  return unwrap(
    http.post('/api/ocr/commit', { jobId, rows }, { timeout: OCR_TIMEOUT_MS }) as Promise<{
      data: ApiOk<OcrCommitResult> | ApiErr
    }>,
  )
}
