import fs from 'fs'
import path from 'path'
import { resolveWritableDataFile } from './runtimePaths'

const PRIORITY_DATA_PATH = resolveWritableDataFile('priorities.json')

export interface PriorityOverride {
  messageId: string
  rank: number
  setAt: string
  senderEmail?: string
  subject?: string
}

interface PriorityData {
  version: string
  overrides: Record<string, PriorityOverride>
}

function ensureDataDir(): void {
  const dir = path.dirname(PRIORITY_DATA_PATH)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
}

function loadPriorityData(): PriorityData {
  try {
    if (!fs.existsSync(PRIORITY_DATA_PATH)) return { version: '1', overrides: {} }
    const raw = fs.readFileSync(PRIORITY_DATA_PATH, 'utf-8')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return { version: '1', overrides: {} }
    const p = parsed as Record<string, unknown>
    return {
      version: '1',
      overrides:
        p.overrides && typeof p.overrides === 'object'
          ? (p.overrides as Record<string, PriorityOverride>)
          : {},
    }
  } catch {
    return { version: '1', overrides: {} }
  }
}

function savePriorityData(data: PriorityData): void {
  ensureDataDir()
  fs.writeFileSync(PRIORITY_DATA_PATH, JSON.stringify(data, null, 2), 'utf-8')
}

export function setPriorityOverride(
  messageId: string,
  rank: number,
  meta?: { senderEmail?: string; subject?: string }
): PriorityOverride {
  const data = loadPriorityData()
  const entry: PriorityOverride = {
    messageId,
    rank: Math.max(1, Math.min(5, Math.round(rank))),
    setAt: new Date().toISOString(),
    senderEmail: meta?.senderEmail || undefined,
    subject: meta?.subject || undefined,
  }
  data.overrides[messageId] = entry
  savePriorityData(data)
  return entry
}

export function clearPriorityOverride(messageId: string): void {
  const data = loadPriorityData()
  delete data.overrides[messageId]
  savePriorityData(data)
}

export function getPriorityOverrides(messageIds: string[]): Record<string, PriorityOverride> {
  const data = loadPriorityData()
  const result: Record<string, PriorityOverride> = {}
  for (const id of messageIds) {
    if (id && data.overrides[id]) result[id] = data.overrides[id]
  }
  return result
}
