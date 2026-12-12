import http from './http'

export type RosterMember = {
  id: string
  characterName: string
  powerScore: number
  pathway: string
}

export type RosterSquad = {
  slots: (string | null)[]
}

export type RosterWarband = {
  id: string
  name: string
  squads: RosterSquad[]
}

export type RosterSchemeSummary = {
  id: string
  name: string
  isActive: boolean
  warbandCount: number
  assignedCount: number
  capacity: number
  createdAt?: string | null
  updatedAt?: string | null
}

export type RosterSchemeDetail = {
  id: string
  name: string
  isActive: boolean
  warbands: RosterWarband[]
  unassigned: RosterMember[]
  members: Record<string, RosterMember>
  assignedCount: number
  capacity: number
  createdAt?: string | null
  updatedAt?: string | null
}

async function unwrap<T>(p: Promise<{ data: { ok: boolean; data?: T; message?: string } }>) {
  const { data } = await p
  if (!data.ok) throw new Error(data.message || '请求失败')
  return data.data as T
}

export function fetchRosterSchemes() {
  return unwrap<RosterSchemeSummary[]>(http.get('/api/roster/schemes'))
}

export function fetchRosterScheme(id: string) {
  return unwrap<RosterSchemeDetail>(http.get(`/api/roster/schemes/${id}`))
}

export function createRosterScheme(body?: { name?: string; copyFrom?: string }) {
  return unwrap<RosterSchemeDetail>(http.post('/api/roster/schemes', body || {}))
}

export function updateRosterScheme(
  id: string,
  body: { name?: string; warbands?: RosterWarband[] },
) {
  return unwrap<RosterSchemeDetail>(http.put(`/api/roster/schemes/${id}`, body))
}

export function activateRosterScheme(id: string) {
  return unwrap<RosterSchemeDetail>(http.post(`/api/roster/schemes/${id}/activate`))
}

export function deleteRosterScheme(id: string) {
  return unwrap<{ id: string; deleted: boolean }>(http.delete(`/api/roster/schemes/${id}`))
}
