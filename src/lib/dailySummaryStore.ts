import fs from 'fs'
import path from 'path'
import { resolveWritableDataFile } from './runtimePaths'

export type DailySummaryType = 'automatic' | 'manual'

export interface StoredDailySummary {
  generatedAt: string
  dayKey: string
  type: DailySummaryType
  status: 'ready_for_review'
  summary: string
  brainUpdateCandidates: Array<{ id: string; text: string; source: string; alreadyApproved: boolean }>
  approvedBrainUpdatesUsed: number
  sourceCounts: {
    inbox: number
    replies: number
    calendar: number
    openLoops: number
  }
  followUpCounts?: {
    total: number
    open: number
    done: number
    overdue: number
    dueToday: number
    noDueDate: number
    createdToday: number
  }
  inboxCounts?: {
    all: number
    unread: number
    needsAttention: number
    awaitingMe: number
  }
  calendarCounts?: {
    totalToday: number
    completedToday: number
    upcomingToday: number
    remainingToday: number
  }
  dueCounts?: {
    overdue: number
    dueToday: number
    dueNext24h: number
    dueNext3Days: number
  }
  reminderCounts?: {
    dueNow: number
    upcoming24h: number
    upcoming3Days: number
    dismissed: number
  }
}

interface DailySummaryStoreState {
  latest: StoredDailySummary | null
  automaticRunDays: string[]
}

const STORE_PATH = resolveWritableDataFile('daily_summary_store.json')

function ensureStoreFile() {
  const dirPath = path.dirname(STORE_PATH)
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }

  if (!fs.existsSync(STORE_PATH)) {
    const initial: DailySummaryStoreState = { latest: null, automaticRunDays: [] }
    fs.writeFileSync(STORE_PATH, JSON.stringify(initial, null, 2), 'utf8')
  }
}

function readStore(): DailySummaryStoreState {
  try {
    ensureStoreFile()
    const raw = fs.readFileSync(STORE_PATH, 'utf8')
    const parsed = JSON.parse(raw)

    const latest = parsed?.latest && typeof parsed.latest === 'object' ? parsed.latest : null
    const automaticRunDays = Array.isArray(parsed?.automaticRunDays)
      ? parsed.automaticRunDays.filter((item: unknown) => typeof item === 'string')
      : []

    return { latest, automaticRunDays }
  } catch {
    return { latest: null, automaticRunDays: [] }
  }
}

function writeStore(state: DailySummaryStoreState) {
  ensureStoreFile()
  fs.writeFileSync(STORE_PATH, JSON.stringify(state, null, 2), 'utf8')
}

export function getLocalDayKey(date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function getLatestDailySummary(): StoredDailySummary | null {
  const store = readStore()
  return store.latest
}

export function hasAutomaticDailySummaryForDay(dayKey: string): boolean {
  const store = readStore()
  return store.automaticRunDays.includes(dayKey)
}

export function saveDailySummary(input: Omit<StoredDailySummary, 'dayKey'> & { dayKey?: string }): StoredDailySummary {
  const store = readStore()
  const generatedAtDate = new Date(input.generatedAt)
  const dayKey = input.dayKey || getLocalDayKey(Number.isNaN(generatedAtDate.getTime()) ? new Date() : generatedAtDate)

  const saved: StoredDailySummary = {
    generatedAt: input.generatedAt,
    dayKey,
    type: input.type,
    status: input.status,
    summary: input.summary,
    brainUpdateCandidates: Array.isArray(input.brainUpdateCandidates) ? input.brainUpdateCandidates : [],
    approvedBrainUpdatesUsed: Number(input.approvedBrainUpdatesUsed || 0),
    sourceCounts: {
      inbox: Number(input.sourceCounts?.inbox || 0),
      replies: Number(input.sourceCounts?.replies || 0),
      calendar: Number(input.sourceCounts?.calendar || 0),
      openLoops: Number(input.sourceCounts?.openLoops || 0),
    },
    followUpCounts: {
      total: Number(input.followUpCounts?.total || 0),
      open: Number(input.followUpCounts?.open || 0),
      done: Number(input.followUpCounts?.done || 0),
      overdue: Number(input.followUpCounts?.overdue || 0),
      dueToday: Number(input.followUpCounts?.dueToday || 0),
      noDueDate: Number(input.followUpCounts?.noDueDate || 0),
      createdToday: Number(input.followUpCounts?.createdToday || 0),
    },
    inboxCounts: {
      all: Number(input.inboxCounts?.all || 0),
      unread: Number(input.inboxCounts?.unread || 0),
      needsAttention: Number(input.inboxCounts?.needsAttention || 0),
      awaitingMe: Number(input.inboxCounts?.awaitingMe || 0),
    },
    calendarCounts: {
      totalToday: Number(input.calendarCounts?.totalToday || 0),
      completedToday: Number(input.calendarCounts?.completedToday || 0),
      upcomingToday: Number(input.calendarCounts?.upcomingToday || 0),
      remainingToday: Number(input.calendarCounts?.remainingToday || 0),
    },
    dueCounts: {
      overdue: Number(input.dueCounts?.overdue || 0),
      dueToday: Number(input.dueCounts?.dueToday || 0),
      dueNext24h: Number(input.dueCounts?.dueNext24h || 0),
      dueNext3Days: Number(input.dueCounts?.dueNext3Days || 0),
    },
    reminderCounts: {
      dueNow: Number(input.reminderCounts?.dueNow || 0),
      upcoming24h: Number(input.reminderCounts?.upcoming24h || 0),
      upcoming3Days: Number(input.reminderCounts?.upcoming3Days || 0),
      dismissed: Number(input.reminderCounts?.dismissed || 0),
    },
  }

  store.latest = saved

  if (saved.type === 'automatic' && !store.automaticRunDays.includes(saved.dayKey)) {
    store.automaticRunDays.push(saved.dayKey)
    store.automaticRunDays = store.automaticRunDays.slice(-120)
  }

  writeStore(store)
  return saved
}
