import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { resolveWritableDataFile } from './runtimePaths'

export interface ScheduleLinkItem {
  id: string
  createdAt: string
  eventId: string
  eventTitle: string
  eventStart: string
  eventEnd: string
  sourceEmailId: string
  sourceThreadId: string
  followUpId: string
}

const STORE_PATH = resolveWritableDataFile('schedule_links.json')

function ensureStoreFile() {
  const dirPath = path.dirname(STORE_PATH)
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }

  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(STORE_PATH, '[]', 'utf8')
  }
}

function normalizeText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function normalizeIsoDate(value: unknown): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return ''
  return parsed.toISOString()
}

function normalizeItem(raw: any): ScheduleLinkItem | null {
  if (!raw || typeof raw !== 'object') return null

  const eventId = normalizeText(raw.eventId)
  if (!eventId) return null

  const createdAt = normalizeIsoDate(raw.createdAt) || new Date().toISOString()

  return {
    id: normalizeText(raw.id) || crypto.randomBytes(8).toString('hex'),
    createdAt,
    eventId,
    eventTitle: normalizeText(raw.eventTitle) || '(untitled event)',
    eventStart: normalizeIsoDate(raw.eventStart),
    eventEnd: normalizeIsoDate(raw.eventEnd),
    sourceEmailId: normalizeText(raw.sourceEmailId),
    sourceThreadId: normalizeText(raw.sourceThreadId),
    followUpId: normalizeText(raw.followUpId),
  }
}

function readStore(): ScheduleLinkItem[] {
  try {
    ensureStoreFile()
    const raw = fs.readFileSync(STORE_PATH, 'utf8')
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []

    return parsed
      .map(normalizeItem)
      .filter(Boolean) as ScheduleLinkItem[]
  } catch {
    return []
  }
}

function writeStore(items: ScheduleLinkItem[]) {
  ensureStoreFile()
  fs.writeFileSync(STORE_PATH, JSON.stringify(items, null, 2), 'utf8')
}

function sortItems(items: ScheduleLinkItem[]): ScheduleLinkItem[] {
  return items.slice().sort((a, b) => {
    const aStart = a.eventStart ? new Date(a.eventStart).getTime() : Number.POSITIVE_INFINITY
    const bStart = b.eventStart ? new Date(b.eventStart).getTime() : Number.POSITIVE_INFINITY
    if (aStart !== bStart) return aStart - bStart

    const aCreated = new Date(a.createdAt).getTime()
    const bCreated = new Date(b.createdAt).getTime()
    return bCreated - aCreated
  })
}

export function listScheduleLinks(): ScheduleLinkItem[] {
  return sortItems(readStore())
}

export function listScheduleLinksByEmail(sourceEmailId: string): ScheduleLinkItem[] {
  const normalized = normalizeText(sourceEmailId)
  if (!normalized) return []
  return sortItems(readStore().filter((item) => item.sourceEmailId === normalized))
}

export function listScheduleLinksByFollowUp(followUpId: string): ScheduleLinkItem[] {
  const normalized = normalizeText(followUpId)
  if (!normalized) return []
  return sortItems(readStore().filter((item) => item.followUpId === normalized))
}

export function listUpcomingScheduleLinks(limit = 8): ScheduleLinkItem[] {
  const now = Date.now()
  return sortItems(
    readStore().filter((item) => {
      const start = item.eventStart ? new Date(item.eventStart).getTime() : 0
      return !!start && !Number.isNaN(start) && start >= now
    })
  ).slice(0, Math.max(1, limit))
}

export function createScheduleLink(input: {
  eventId: unknown
  eventTitle?: unknown
  eventStart?: unknown
  eventEnd?: unknown
  sourceEmailId?: unknown
  sourceThreadId?: unknown
  followUpId?: unknown
}): ScheduleLinkItem {
  const eventId = normalizeText(input.eventId)
  if (!eventId) {
    throw new Error('eventId is required')
  }

  const item: ScheduleLinkItem = {
    id: crypto.randomBytes(8).toString('hex'),
    createdAt: new Date().toISOString(),
    eventId,
    eventTitle: normalizeText(input.eventTitle) || '(untitled event)',
    eventStart: normalizeIsoDate(input.eventStart),
    eventEnd: normalizeIsoDate(input.eventEnd),
    sourceEmailId: normalizeText(input.sourceEmailId),
    sourceThreadId: normalizeText(input.sourceThreadId),
    followUpId: normalizeText(input.followUpId),
  }

  const items = readStore()
  const alreadyExists = items.find((existing) =>
    existing.eventId === item.eventId
    && existing.sourceEmailId === item.sourceEmailId
    && existing.followUpId === item.followUpId
  )

  if (alreadyExists) {
    return alreadyExists
  }

  items.push(item)
  writeStore(items)
  return item
}
