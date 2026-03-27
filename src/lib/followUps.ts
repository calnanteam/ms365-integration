import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { resolveWritableDataFile } from './runtimePaths'

export type FollowUpStatus = 'active' | 'completed' | 'auto-completed'
export type FollowUpPriority = 'high' | 'medium' | 'low'
export type ReminderStatus = 'pending' | 'triggered' | 'dismissed'
export type FollowUpLifecycleStatus = FollowUpStatus | 'overdue'

export type FollowUpDueBucket = 'overdue' | 'due-today' | 'due-next-24h' | 'due-next-3d' | 'upcoming' | 'no-due'
export type FollowUpReminderBucket = 'reminder-due-now' | 'reminder-next-24h' | 'reminder-next-3d' | 'reminder-later' | 'no-reminder'

export interface FollowUpItem {
  id: string
  sourceEmailId: string
  sourceThreadId: string
  conversationId: string
  subject: string
  sender: string
  recipient: string
  createdAt: string
  updatedAt: string
  dueAt: string
  remindAt: string
  reminderStatus: ReminderStatus
  status: FollowUpStatus
  followUpIfNoReply: boolean
  completedAt: string
  autoCompletedAt: string
  lastCheckedAt: string
  priority: FollowUpPriority
  notes: string
  createdFrom: 'manual'
}

export interface FollowUpAwareness {
  lifecycleStatus: FollowUpLifecycleStatus
  dueBucket: FollowUpDueBucket
  reminderBucket: FollowUpReminderBucket
  dueStateLabel: string
  reminderStateLabel: string
  statusLabel: string
  isActive: boolean
  isCompleted: boolean
  isAutoCompleted: boolean
  isOverdue: boolean
  isDueToday: boolean
  isDueNext24h: boolean
  isDueNext3Days: boolean
  isReminderDueNow: boolean
  isReminderUpcoming24h: boolean
  isReminderUpcoming3Days: boolean
}

export interface FollowUpAwarenessCounts {
  total: number
  open: number
  done: number
  overdue: number
  dueToday: number
  dueNext24h: number
  dueNext3Days: number
  upcoming: number
  noDueDate: number
  remindersDueNow: number
  remindersUpcoming24h: number
  remindersUpcoming3Days: number
  remindersDismissed: number
  createdToday: number
}

const STORE_PATH = resolveWritableDataFile('follow_ups.json')

function ensureStoreFile() {
  const dirPath = path.dirname(STORE_PATH)
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }

  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(STORE_PATH, '[]', 'utf8')
  }
}

function readStore(): FollowUpItem[] {
  try {
    ensureStoreFile()
    const raw = fs.readFileSync(STORE_PATH, 'utf8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(normalizeStoredItem).filter(Boolean) : []
  } catch {
    return []
  }
}

function writeStore(items: FollowUpItem[]) {
  ensureStoreFile()
  fs.writeFileSync(STORE_PATH, JSON.stringify(items, null, 2), 'utf8')
}

function normalizeText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function normalizeDueAt(value: unknown): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return ''
  return date.toISOString()
}

function normalizeRemindAt(value: unknown): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return ''
  return date.toISOString()
}

function normalizePriority(value: unknown): FollowUpPriority {
  const priority = String(value ?? '').trim().toLowerCase()
  if (priority === 'high' || priority === 'low') return priority
  return 'medium'
}

function normalizeStatus(value: unknown): FollowUpStatus {
  const status = String(value ?? '').trim().toLowerCase()
  if (status === 'done' || status === 'completed') return 'completed'
  if (status === 'auto-completed' || status === 'auto_completed' || status === 'autocompleted') return 'auto-completed'
  return 'active'
}

function normalizeBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true
    if (normalized === 'false' || normalized === '0' || normalized === 'no') return false
  }
  return fallback
}

function normalizeReminderStatus(value: unknown, remindAt: string): ReminderStatus {
  const status = String(value ?? '').trim().toLowerCase()
  if (status === 'dismissed') return 'dismissed'
  if (status === 'triggered') return 'triggered'
  return remindAt ? 'pending' : 'dismissed'
}

function normalizeStoredItem(raw: any): FollowUpItem {
  const dueAt = normalizeDueAt(raw?.dueAt)
  const remindAt = normalizeRemindAt(raw?.remindAt)
  const createdAt = normalizeDueAt(raw?.createdAt) || new Date().toISOString()
  const updatedAt = normalizeDueAt(raw?.updatedAt) || createdAt
  const status = normalizeStatus(raw?.status)
  const completedAt = normalizeDueAt(raw?.completedAt) || (status !== 'active' ? updatedAt : '')
  const autoCompletedAt = normalizeDueAt(raw?.autoCompletedAt) || ''
  const conversationId = normalizeText(raw?.conversationId || raw?.sourceThreadId)
  const followUpIfNoReply = normalizeBoolean(raw?.followUpIfNoReply, false)

  return {
    id: normalizeText(raw?.id) || crypto.randomBytes(8).toString('hex'),
    sourceEmailId: normalizeText(raw?.sourceEmailId),
    sourceThreadId: conversationId,
    conversationId,
    subject: normalizeText(raw?.subject) || '(no subject)',
    sender: normalizeText(raw?.sender) || 'Unknown',
    recipient: normalizeText(raw?.recipient || raw?.sender) || 'Unknown',
    createdAt,
    updatedAt,
    dueAt,
    remindAt,
    reminderStatus: normalizeReminderStatus(raw?.reminderStatus, remindAt),
    status,
    followUpIfNoReply,
    completedAt,
    autoCompletedAt,
    lastCheckedAt: normalizeDueAt(raw?.lastCheckedAt),
    priority: normalizePriority(raw?.priority),
    notes: normalizeText(raw?.notes),
    createdFrom: 'manual',
  }
}

function getLocalDayStart(date = new Date()): Date {
  const start = new Date(date)
  start.setHours(0, 0, 0, 0)
  return start
}

function isSameLocalDay(date: Date, referenceDate: Date): boolean {
  return date.getFullYear() === referenceDate.getFullYear()
    && date.getMonth() === referenceDate.getMonth()
    && date.getDate() === referenceDate.getDate()
}

export function getFollowUpAwareness(item: FollowUpItem, now = new Date()): FollowUpAwareness {
  const nowMs = now.getTime()
  const dayStart = getLocalDayStart(now)
  const dayEnd = new Date(dayStart)
  dayEnd.setDate(dayEnd.getDate() + 1)
  const plus24h = new Date(nowMs + (24 * 60 * 60 * 1000))
  const plus3d = new Date(nowMs + (3 * 24 * 60 * 60 * 1000))

  const dueAtDate = item?.dueAt ? new Date(item.dueAt) : null
  const dueMs = dueAtDate && !Number.isNaN(dueAtDate.getTime()) ? dueAtDate.getTime() : 0

  let dueBucket: FollowUpDueBucket = 'no-due'
  if (dueMs) {
    if (dueMs < dayStart.getTime()) dueBucket = 'overdue'
    else if (dueMs < dayEnd.getTime()) dueBucket = 'due-today'
    else if (dueMs <= plus24h.getTime()) dueBucket = 'due-next-24h'
    else if (dueMs <= plus3d.getTime()) dueBucket = 'due-next-3d'
    else dueBucket = 'upcoming'
  }

  const remindAtDate = item?.remindAt ? new Date(item.remindAt) : null
  const remindMs = remindAtDate && !Number.isNaN(remindAtDate.getTime()) ? remindAtDate.getTime() : 0
  const status = item?.reminderStatus || (item?.remindAt ? 'pending' : 'dismissed')

  let reminderBucket: FollowUpReminderBucket = 'no-reminder'
  const isActive = item.status === 'active'
  const isCompleted = item.status === 'completed'
  const isAutoCompleted = item.status === 'auto-completed'

  if (remindMs && isActive && status !== 'dismissed') {
    if (remindMs <= nowMs) reminderBucket = 'reminder-due-now'
    else if (remindMs <= plus24h.getTime()) reminderBucket = 'reminder-next-24h'
    else if (remindMs <= plus3d.getTime()) reminderBucket = 'reminder-next-3d'
    else reminderBucket = 'reminder-later'
  }

  const lifecycleStatus: FollowUpLifecycleStatus = isActive
    ? (dueBucket === 'overdue' ? 'overdue' : 'active')
    : (isAutoCompleted ? 'auto-completed' : 'completed')

  const statusLabel =
    lifecycleStatus === 'overdue' ? 'Overdue' :
      lifecycleStatus === 'auto-completed' ? 'Auto-completed (reply received)' :
        lifecycleStatus === 'completed' ? 'Completed' : 'Active'

  const dueStateLabel =
    dueBucket === 'overdue' ? 'Overdue' :
      dueBucket === 'due-today' ? 'Due today' :
        dueBucket === 'due-next-24h' ? 'Due next 24h' :
          dueBucket === 'due-next-3d' ? 'Due next 3 days' :
            dueBucket === 'upcoming' ? 'Upcoming' : 'No due date'

  const reminderStateLabel =
    reminderBucket === 'reminder-due-now' ? 'Reminder due now' :
      reminderBucket === 'reminder-next-24h' ? 'Reminder next 24h' :
        reminderBucket === 'reminder-next-3d' ? 'Reminder next 3 days' :
          reminderBucket === 'reminder-later' ? 'Reminder scheduled' : 'No reminder'

  return {
    lifecycleStatus,
    dueBucket,
    reminderBucket,
    dueStateLabel,
    reminderStateLabel,
    statusLabel,
    isActive,
    isCompleted,
    isAutoCompleted,
    isOverdue: dueBucket === 'overdue',
    isDueToday: dueBucket === 'due-today',
    isDueNext24h: dueBucket === 'due-next-24h',
    isDueNext3Days: dueBucket === 'due-next-3d',
    isReminderDueNow: reminderBucket === 'reminder-due-now',
    isReminderUpcoming24h: reminderBucket === 'reminder-next-24h',
    isReminderUpcoming3Days: reminderBucket === 'reminder-next-3d',
  }
}

export function summarizeFollowUpAwareness(items: FollowUpItem[], now = new Date()): FollowUpAwarenessCounts {
  const openItems = items.filter((item) => item.status === 'active')
  const dayReference = now

  const initial: FollowUpAwarenessCounts = {
    total: items.length,
    open: openItems.length,
    done: items.length - openItems.length,
    overdue: 0,
    dueToday: 0,
    dueNext24h: 0,
    dueNext3Days: 0,
    upcoming: 0,
    noDueDate: 0,
    remindersDueNow: 0,
    remindersUpcoming24h: 0,
    remindersUpcoming3Days: 0,
    remindersDismissed: 0,
    createdToday: items.filter((item) => {
      const createdAt = new Date(item.createdAt)
      return !Number.isNaN(createdAt.getTime()) && isSameLocalDay(createdAt, dayReference)
    }).length,
  }

  openItems.forEach((item) => {
    const awareness = getFollowUpAwareness(item, now)
    if (awareness.dueBucket === 'overdue') initial.overdue += 1
    else if (awareness.dueBucket === 'due-today') initial.dueToday += 1
    else if (awareness.dueBucket === 'due-next-24h') initial.dueNext24h += 1
    else if (awareness.dueBucket === 'due-next-3d') initial.dueNext3Days += 1
    else if (awareness.dueBucket === 'upcoming') initial.upcoming += 1
    else initial.noDueDate += 1

    if (awareness.reminderBucket === 'reminder-due-now') initial.remindersDueNow += 1
    else if (awareness.reminderBucket === 'reminder-next-24h') initial.remindersUpcoming24h += 1
    else if (awareness.reminderBucket === 'reminder-next-3d') initial.remindersUpcoming3Days += 1

    if (item.reminderStatus === 'dismissed' && item.remindAt) {
      initial.remindersDismissed += 1
    }
  })

  return initial
}

function sortItems(items: FollowUpItem[]): FollowUpItem[] {
  return items.slice().sort((a, b) => {
    const aDue = a.dueAt ? new Date(a.dueAt).getTime() : Number.POSITIVE_INFINITY
    const bDue = b.dueAt ? new Date(b.dueAt).getTime() : Number.POSITIVE_INFINITY
    if (aDue !== bDue) return aDue - bDue

    const aCreated = a.createdAt ? new Date(a.createdAt).getTime() : 0
    const bCreated = b.createdAt ? new Date(b.createdAt).getTime() : 0
    return bCreated - aCreated
  })
}

export function listFollowUps(): FollowUpItem[] {
  return sortItems(readStore())
}

export function listFollowUpsByEmail(sourceEmailId: string): FollowUpItem[] {
  const emailId = normalizeText(sourceEmailId)
  if (!emailId) return []
  return sortItems(readStore().filter((item) => item.sourceEmailId === emailId))
}

export function createFollowUp(input: {
  sourceEmailId: unknown
  sourceThreadId?: unknown
  conversationId?: unknown
  subject?: unknown
  sender?: unknown
  recipient?: unknown
  dueAt?: unknown
  remindAt?: unknown
  reminderStatus?: unknown
  followUpIfNoReply?: unknown
  priority?: unknown
  notes?: unknown
}): FollowUpItem {
  const sourceEmailId = normalizeText(input.sourceEmailId)
  if (!sourceEmailId) {
    throw new Error('sourceEmailId is required')
  }

  const now = new Date().toISOString()
  const remindAt = normalizeRemindAt(input.remindAt)
  const conversationId = normalizeText(input.conversationId || input.sourceThreadId)
  const item: FollowUpItem = {
    id: crypto.randomBytes(8).toString('hex'),
    sourceEmailId,
    sourceThreadId: conversationId,
    conversationId,
    subject: normalizeText(input.subject) || '(no subject)',
    sender: normalizeText(input.sender) || 'Unknown',
    recipient: normalizeText(input.recipient || input.sender) || 'Unknown',
    createdAt: now,
    updatedAt: now,
    dueAt: normalizeDueAt(input.dueAt),
    remindAt,
    reminderStatus: normalizeReminderStatus(input.reminderStatus, remindAt),
    status: 'active',
    followUpIfNoReply: normalizeBoolean(input.followUpIfNoReply, false),
    completedAt: '',
    autoCompletedAt: '',
    lastCheckedAt: '',
    priority: normalizePriority(input.priority),
    notes: normalizeText(input.notes),
    createdFrom: 'manual',
  }

  const items = readStore()
  items.push(item)
  writeStore(items)
  return item
}

export function updateFollowUp(id: string, patch: {
  conversationId?: unknown
  sourceThreadId?: unknown
  dueAt?: unknown
  remindAt?: unknown
  reminderStatus?: unknown
  followUpIfNoReply?: unknown
  priority?: unknown
  notes?: unknown
  recipient?: unknown
  status?: unknown
}): FollowUpItem {
  const items = readStore()
  const index = items.findIndex((item) => item.id === id)
  if (index < 0) {
    throw new Error('Follow-up not found')
  }

  const existing = items[index]
  const nextRemindAt = patch.remindAt !== undefined ? normalizeRemindAt(patch.remindAt) : existing.remindAt

  const nextConversationId = patch.conversationId !== undefined || patch.sourceThreadId !== undefined
    ? normalizeText(
      patch.conversationId !== undefined
        ? patch.conversationId
        : patch.sourceThreadId
    )
    : existing.conversationId

  const nextStatus = patch.status !== undefined ? normalizeStatus(patch.status) : existing.status

  const updated: FollowUpItem = {
    ...existing,
    sourceThreadId: nextConversationId,
    conversationId: nextConversationId,
    dueAt: patch.dueAt !== undefined ? normalizeDueAt(patch.dueAt) : existing.dueAt,
    remindAt: nextRemindAt,
    reminderStatus: patch.reminderStatus !== undefined
      ? normalizeReminderStatus(patch.reminderStatus, nextRemindAt)
      : (nextStatus !== 'active' ? 'dismissed' : normalizeReminderStatus(existing.reminderStatus, nextRemindAt)),
    followUpIfNoReply: patch.followUpIfNoReply !== undefined
      ? normalizeBoolean(patch.followUpIfNoReply, existing.followUpIfNoReply)
      : existing.followUpIfNoReply,
    recipient: patch.recipient !== undefined ? normalizeText(patch.recipient) : existing.recipient,
    priority: patch.priority !== undefined ? normalizePriority(patch.priority) : existing.priority,
    notes: patch.notes !== undefined ? normalizeText(patch.notes) : existing.notes,
    status: nextStatus,
    completedAt: nextStatus === 'active'
      ? ''
      : (existing.completedAt || new Date().toISOString()),
    autoCompletedAt: nextStatus === 'auto-completed'
      ? (existing.autoCompletedAt || existing.completedAt || new Date().toISOString())
      : (nextStatus === 'active' ? '' : existing.autoCompletedAt),
    updatedAt: new Date().toISOString(),
  }

  if (updated.status !== 'active' && updated.remindAt) {
    updated.reminderStatus = 'dismissed'
  }

  if (updated.status === 'active' && updated.remindAt && updated.reminderStatus === 'dismissed') {
    updated.reminderStatus = 'pending'
  }

  items[index] = updated
  writeStore(items)
  return updated
}

export function markFollowUpDone(id: string): FollowUpItem {
  return updateFollowUp(id, { status: 'completed' })
}

export function reopenFollowUp(id: string): FollowUpItem {
  return updateFollowUp(id, { status: 'active' })
}

export function dismissFollowUpReminder(id: string): FollowUpItem {
  return updateFollowUp(id, { reminderStatus: 'dismissed' })
}

export function deleteFollowUp(id: string): boolean {
  const items = readStore()
  const next = items.filter((item) => item.id !== id)
  if (next.length === items.length) return false
  writeStore(next)
  return true
}

export function evaluateNoReplyConditions(
  replyReceivedAtByConversationId: Record<string, string>,
  checkedAt = new Date().toISOString()
): FollowUpItem[] {
  const items = readStore()
  let changed = false

  const next = items.map((item) => {
    if (!item.followUpIfNoReply) return item

    const conversationId = normalizeText(item.conversationId || item.sourceThreadId)
    const replyReceivedAt = conversationId ? normalizeDueAt(replyReceivedAtByConversationId[conversationId]) : ''
    const createdMs = item.createdAt ? new Date(item.createdAt).getTime() : 0
    const replyMs = replyReceivedAt ? new Date(replyReceivedAt).getTime() : 0
    const hasValidReply = !!replyMs && !Number.isNaN(createdMs) && replyMs > createdMs

    let updated = item
    if (item.lastCheckedAt !== checkedAt) {
      updated = { ...updated, lastCheckedAt: checkedAt, updatedAt: checkedAt }
      changed = true
    }

    if (hasValidReply && updated.status === 'active') {
      updated = {
        ...updated,
        status: 'auto-completed',
        completedAt: replyReceivedAt,
        autoCompletedAt: replyReceivedAt,
        reminderStatus: updated.remindAt ? 'dismissed' : updated.reminderStatus,
        updatedAt: checkedAt,
      }
      changed = true
    }

    return updated
  })

  if (changed) {
    writeStore(next)
  }

  return sortItems(next)
}
