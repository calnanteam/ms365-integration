import fs from 'fs'
import path from 'path'
import { getLocalDayKey } from './dailySummaryStore'
import { resolveWritableDataFile } from './runtimePaths'

export type MorningBriefingType = 'manual'

export interface StoredMorningBriefing {
  generatedAt: string
  dayKey: string
  type: MorningBriefingType
  status: 'ready_for_review'
  briefing: string
  approvedBrainUpdatesUsed: number
  sourceCounts: {
    priorityEmails: number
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

interface MorningBriefingStoreState {
  latest: StoredMorningBriefing | null
}

const STORE_PATH = resolveWritableDataFile('morning_briefing_store.json')

function ensureStoreFile() {
  const dirPath = path.dirname(STORE_PATH)
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }

  if (!fs.existsSync(STORE_PATH)) {
    const initial: MorningBriefingStoreState = { latest: null }
    fs.writeFileSync(STORE_PATH, JSON.stringify(initial, null, 2), 'utf8')
  }
}

function readStore(): MorningBriefingStoreState {
  try {
    ensureStoreFile()
    const raw = fs.readFileSync(STORE_PATH, 'utf8')
    const parsed = JSON.parse(raw)
    const latest = parsed?.latest && typeof parsed.latest === 'object' ? parsed.latest : null
    return { latest }
  } catch {
    return { latest: null }
  }
}

function writeStore(state: MorningBriefingStoreState) {
  ensureStoreFile()
  fs.writeFileSync(STORE_PATH, JSON.stringify(state, null, 2), 'utf8')
}

export function getLatestMorningBriefing(): StoredMorningBriefing | null {
  return readStore().latest
}

export function saveMorningBriefing(input: Omit<StoredMorningBriefing, 'dayKey'> & { dayKey?: string }): StoredMorningBriefing {
  const store = readStore()
  const generatedAtDate = new Date(input.generatedAt)
  const dayKey = input.dayKey || getLocalDayKey(Number.isNaN(generatedAtDate.getTime()) ? new Date() : generatedAtDate)

  const saved: StoredMorningBriefing = {
    generatedAt: input.generatedAt,
    dayKey,
    type: 'manual',
    status: 'ready_for_review',
    briefing: input.briefing,
    approvedBrainUpdatesUsed: Number(input.approvedBrainUpdatesUsed || 0),
    sourceCounts: {
      priorityEmails: Number(input.sourceCounts?.priorityEmails || 0),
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
  writeStore(store)
  return saved
}
