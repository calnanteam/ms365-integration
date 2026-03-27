import axios from 'axios'
import { buildApprovedBrainUpdatesContext, StoredBrainUpdate } from './brainUpdates'
import { FollowUpAwareness, FollowUpItem, getFollowUpAwareness, listFollowUps, summarizeFollowUpAwareness } from './followUps'
import { getSenderPriorityMultiplier } from './learningStore'

export interface OperationalInboxMessage {
  id: string
  conversationId: string
  subject: string
  fromName: string
  fromEmail: string
  preview: string
  receivedAt: string
  unread: boolean
}

export interface OperationalSentMessage {
  id: string
  conversationId: string
  subject: string
  to: string[]
  preview: string
  sentAt: string
}

export interface OperationalCalendarEvent {
  id: string
  title: string
  start: string
  end: string
  location: string
  organizer: string
  attendeeCount: number
  startLabel: string
}

export interface OperationalInboxCounts {
  all: number
  unread: number
  needsAttention: number
  awaitingMe: number
}

export interface OperationalFollowUpCounts {
  total: number
  open: number
  done: number
  overdue: number
  dueToday: number
  dueNext24h: number
  dueNext3Days: number
  noDueDate: number
  remindersDueNow: number
  remindersUpcoming24h: number
  remindersUpcoming3Days: number
  remindersDismissed: number
  createdToday: number
}

export interface OperationalDueCounts {
  overdue: number
  dueToday: number
  dueNext24h: number
  dueNext3Days: number
}

export interface OperationalReminderCounts {
  dueNow: number
  upcoming24h: number
  upcoming3Days: number
  dismissed: number
}

export interface OperationalStaleCounts {
  staleNoDueFollowUps: number
  staleUnreadInbox: number
  staleAwaitingMeInbox: number
  overdueFollowUps: number
}

export interface OperationalCalendarCounts {
  totalToday: number
  completedToday: number
  upcomingToday: number
  remainingToday: number
}

export interface OperationalSourceCounts {
  inbox: number
  replies: number
  calendar: number
  openLoops: number
}

export interface OperationalContext {
  nowIso: string
  startIso: string
  endIso: string
  inboxMessages: OperationalInboxMessage[]
  sentMessages: OperationalSentMessage[]
  calendarEvents: OperationalCalendarEvent[]
  followUps: FollowUpItem[]
  followUpAwareness: Record<string, FollowUpAwareness>
  approvedBrainUpdates: StoredBrainUpdate[]
  approvedBrainUpdatesBlock: string
  approvedBrainUpdatesUsed: number
  inboxCounts: OperationalInboxCounts
  followUpCounts: OperationalFollowUpCounts
  dueCounts: OperationalDueCounts
  reminderCounts: OperationalReminderCounts
  staleCounts: OperationalStaleCounts
  calendarCounts: OperationalCalendarCounts
  sourceCounts: OperationalSourceCounts
  needsAttentionItems: OperationalInboxMessage[]
  awaitingMeItems: OperationalInboxMessage[]
}

function isSystemStyleEmail(message: OperationalInboxMessage): boolean {
  const sender = String(message.fromEmail || '').toLowerCase()
  const subject = String(message.subject || '').toLowerCase()
  return /no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster/.test(sender)
    || (/notification|automated message|system alert/.test(subject) && /no-?reply|notify|system/.test(sender))
}

function isRecentInboxEmail(message: OperationalInboxMessage, days: number): boolean {
  const receivedAt = message.receivedAt ? new Date(message.receivedAt).getTime() : 0
  if (!receivedAt || Number.isNaN(receivedAt)) return false
  return receivedAt >= Date.now() - (Math.max(1, days) * 24 * 60 * 60 * 1000)
}

function looksAutomatedCompletion(message: OperationalInboxMessage): boolean {
  const subject = String(message.subject || '').toLowerCase()
  const preview = String(message.preview || '').toLowerCase()
  return /receipt|invoice paid|completed|resolved|closed|notification|digest|newsletter|summary|system message|automated/.test(subject)
    || (/this is an automated|do not reply|no action required|for your information/.test(preview) && /notification|update|alert/.test(subject + ' ' + preview))
}

function hasActionSignal(message: OperationalInboxMessage): boolean {
  const subject = String(message.subject || '').toLowerCase()
  const preview = String(message.preview || '').toLowerCase()
  return /action required|please review|please confirm|approval|decision|urgent|follow up|follow-up|can you|could you|need your/.test(subject + ' ' + preview)
}

function scoreNeedsAttention(message: OperationalInboxMessage): number {
  const recent = isRecentInboxEmail(message, 5)
  const unread = !!message.unread
  const systemish = isSystemStyleEmail(message)
  const automatedCompletion = looksAutomatedCompletion(message)
  const actionSignal = hasActionSignal(message)
  const senderEmail = String(message.fromEmail || '').toLowerCase()
  const senderLooksHuman = !!senderEmail && !/no-?reply|donotreply|mailer-daemon|postmaster/.test(senderEmail)

  let score = 0
  if (unread) score += 90
  if (recent) score += 25
  if (senderLooksHuman) score += 10
  if (actionSignal) score += 20
  if (systemish) score -= 45
  if (automatedCompletion) score -= 35

  // Apply learned sender priority multiplier (light boost only)
  const multiplier = getSenderPriorityMultiplier(senderEmail)
  if (multiplier > 1.0) {
    // Only apply multiplier if learned signal is positive
    // Cap the boost to max 20% to keep deterministic logic primary
    const cappedMultiplier = Math.min(multiplier, 1.2)
    score = score * cappedMultiplier
  }

  return score
}

function isNeedsAttentionEmail(message: OperationalInboxMessage): boolean {
  return isRecentInboxEmail(message, 5) && scoreNeedsAttention(message) >= 55
}

function isAwaitingMeEmail(message: OperationalInboxMessage): boolean {
  return !!message.unread
    && isRecentInboxEmail(message, 5)
    && !isSystemStyleEmail(message)
    && !looksAutomatedCompletion(message)
    && (hasActionSignal(message) || scoreNeedsAttention(message) >= 70)
}

function startOfLocalDay(referenceDate = new Date()): Date {
  const dayStart = new Date(referenceDate)
  dayStart.setHours(0, 0, 0, 0)
  return dayStart
}

function endOfLocalDay(referenceDate = new Date()): Date {
  const dayEnd = new Date(referenceDate)
  dayEnd.setHours(23, 59, 59, 999)
  return dayEnd
}

function isSameLocalDay(date: Date, referenceDate: Date): boolean {
  return date.getFullYear() === referenceDate.getFullYear()
    && date.getMonth() === referenceDate.getMonth()
    && date.getDate() === referenceDate.getDate()
}

export async function buildOperationalContext(token: string, options?: {
  includeSent?: boolean
  inboxTop?: number
  sentTop?: number
  calendarTop?: number
  approvedBrainLimit?: number
}): Promise<OperationalContext> {
  const now = new Date()
  const dayStart = startOfLocalDay(now)
  const dayEnd = endOfLocalDay(now)

  const startIso = dayStart.toISOString()
  const endIso = dayEnd.toISOString()
  const includeSent = options?.includeSent === true

  const inboxTop = Math.max(30, Number(options?.inboxTop || 80))
  const sentTop = Math.max(20, Number(options?.sentTop || 60))
  const calendarTop = Math.max(10, Number(options?.calendarTop || 25))

  const requests: Promise<any>[] = [
    axios.get('https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages', {
      headers: { Authorization: `Bearer ${token}` },
      params: {
        $top: inboxTop,
        $orderby: 'receivedDateTime desc',
        $filter: `receivedDateTime ge ${startIso} and receivedDateTime lt ${endIso}`,
        $select: 'id,conversationId,subject,from,bodyPreview,receivedDateTime,isRead',
      },
    }),
    axios.get('https://graph.microsoft.com/v1.0/me/calendarView', {
      headers: {
        Authorization: `Bearer ${token}`,
        Prefer: 'outlook.timezone="UTC"',
      },
      params: {
        startDateTime: startIso,
        endDateTime: endIso,
        $top: calendarTop,
        $orderby: 'start/dateTime',
        $select: 'id,subject,start,end,location,organizer,attendees',
      },
    }),
  ]

  if (includeSent) {
    requests.push(
      axios.get('https://graph.microsoft.com/v1.0/me/mailFolders/sentitems/messages', {
        headers: { Authorization: `Bearer ${token}` },
        params: {
          $top: sentTop,
          $orderby: 'sentDateTime desc',
          $filter: `sentDateTime ge ${startIso} and sentDateTime lt ${endIso}`,
          $select: 'id,conversationId,subject,toRecipients,bodyPreview,sentDateTime',
        },
      })
    )
  }

  const [inboxResponse, calendarResponse, sentResponse] = await Promise.all(requests)

  const inboxMessages: OperationalInboxMessage[] = (inboxResponse.data?.value ?? []).map((msg: any) => ({
    id: msg.id || '',
    conversationId: msg.conversationId || '',
    subject: msg.subject || '',
    fromName: msg.from?.emailAddress?.name || '',
    fromEmail: msg.from?.emailAddress?.address || '',
    preview: msg.bodyPreview || '',
    receivedAt: msg.receivedDateTime || '',
    unread: msg.isRead === false,
  }))

  const sentMessages: OperationalSentMessage[] = includeSent
    ? (sentResponse?.data?.value ?? []).map((msg: any) => ({
      id: msg.id || '',
      conversationId: msg.conversationId || '',
      subject: msg.subject || '',
      to: (msg.toRecipients ?? []).map((recipient: any) => recipient?.emailAddress?.address || '').filter(Boolean),
      preview: msg.bodyPreview || '',
      sentAt: msg.sentDateTime || '',
    }))
    : []

  const calendarEvents: OperationalCalendarEvent[] = (calendarResponse.data?.value ?? []).map((event: any) => {
    const rawStart = String(event.start?.dateTime || '')
    const rawEnd = String(event.end?.dateTime || '')
    const startIsoValue = rawStart ? (rawStart.endsWith('Z') ? rawStart : `${rawStart}Z`) : ''
    const endIsoValue = rawEnd ? (rawEnd.endsWith('Z') ? rawEnd : `${rawEnd}Z`) : ''

    return {
      id: event.id || '',
      title: event.subject || '',
      start: startIsoValue,
      end: endIsoValue,
      location: event.location?.displayName || '',
      organizer: event.organizer?.emailAddress?.name || event.organizer?.emailAddress?.address || '',
      attendeeCount: Array.isArray(event.attendees) ? event.attendees.length : 0,
      startLabel: startIsoValue ? new Date(startIsoValue).toLocaleString() : 'Unknown time',
    }
  })

  const followUps = listFollowUps()
  const approvedBrainContext = buildApprovedBrainUpdatesContext(options?.approvedBrainLimit || 8)

  const inboxCounts: OperationalInboxCounts = {
    all: inboxMessages.length,
    unread: inboxMessages.filter((item) => item.unread).length,
    needsAttention: inboxMessages.filter(isNeedsAttentionEmail).length,
    awaitingMe: inboxMessages.filter(isAwaitingMeEmail).length,
  }

  const nowMs = now.getTime()
  const followUpAwareness: Record<string, FollowUpAwareness> = {}
  followUps.forEach((item) => {
    followUpAwareness[item.id] = getFollowUpAwareness(item, now)
  })

  const awarenessCounts = summarizeFollowUpAwareness(followUps, now)

  const followUpCounts: OperationalFollowUpCounts = {
    total: awarenessCounts.total,
    open: awarenessCounts.open,
    done: awarenessCounts.done,
    overdue: awarenessCounts.overdue,
    dueToday: awarenessCounts.dueToday,
    dueNext24h: awarenessCounts.dueNext24h,
    dueNext3Days: awarenessCounts.dueNext3Days,
    noDueDate: awarenessCounts.noDueDate,
    remindersDueNow: awarenessCounts.remindersDueNow,
    remindersUpcoming24h: awarenessCounts.remindersUpcoming24h,
    remindersUpcoming3Days: awarenessCounts.remindersUpcoming3Days,
    remindersDismissed: awarenessCounts.remindersDismissed,
    createdToday: awarenessCounts.createdToday,
  }

  const dueCounts: OperationalDueCounts = {
    overdue: followUpCounts.overdue,
    dueToday: followUpCounts.dueToday,
    dueNext24h: followUpCounts.dueNext24h,
    dueNext3Days: followUpCounts.dueNext3Days,
  }

  const reminderCounts: OperationalReminderCounts = {
    dueNow: followUpCounts.remindersDueNow,
    upcoming24h: followUpCounts.remindersUpcoming24h,
    upcoming3Days: followUpCounts.remindersUpcoming3Days,
    dismissed: followUpCounts.remindersDismissed,
  }

  const staleNoDueFollowUps = followUps.filter((item) => {
    if (item.status !== 'active' || item.dueAt) return false
    const createdMs = item.createdAt ? new Date(item.createdAt).getTime() : 0
    if (!createdMs || Number.isNaN(createdMs)) return false
    return createdMs <= nowMs - (5 * 24 * 60 * 60 * 1000)
  }).length

  const staleUnreadInbox = inboxMessages.filter((item) => {
    if (!item.unread || isSystemStyleEmail(item)) return false
    const receivedMs = item.receivedAt ? new Date(item.receivedAt).getTime() : 0
    if (!receivedMs || Number.isNaN(receivedMs)) return false
    return receivedMs <= nowMs - (2 * 24 * 60 * 60 * 1000)
  }).length

  const staleAwaitingMeInbox = inboxMessages.filter((item) => {
    if (!isAwaitingMeEmail(item)) return false
    const receivedMs = item.receivedAt ? new Date(item.receivedAt).getTime() : 0
    if (!receivedMs || Number.isNaN(receivedMs)) return false
    return receivedMs <= nowMs - (3 * 24 * 60 * 60 * 1000)
  }).length

  const staleCounts: OperationalStaleCounts = {
    staleNoDueFollowUps,
    staleUnreadInbox,
    staleAwaitingMeInbox,
    overdueFollowUps: followUpCounts.overdue,
  }

  const calendarCounts: OperationalCalendarCounts = {
    totalToday: calendarEvents.length,
    completedToday: calendarEvents.filter((event) => {
      if (!event.end) return false
      const endTime = new Date(event.end).getTime()
      return !Number.isNaN(endTime) && endTime < nowMs
    }).length,
    upcomingToday: calendarEvents.filter((event) => {
      if (!event.start) return false
      const startTime = new Date(event.start).getTime()
      return !Number.isNaN(startTime) && startTime >= nowMs
    }).length,
    remainingToday: calendarEvents.filter((event) => {
      if (!event.end) return false
      const endTime = new Date(event.end).getTime()
      return !Number.isNaN(endTime) && endTime >= nowMs
    }).length,
  }

  const needsAttentionItems = inboxMessages
    .filter((item) => isRecentInboxEmail(item, 5) && !isSystemStyleEmail(item))
    .map((item) => {
      const receivedAt = item.receivedAt ? new Date(item.receivedAt).getTime() : 0
      return { item, score: scoreNeedsAttention(item), receivedAt: Number.isNaN(receivedAt) ? 0 : receivedAt }
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return b.receivedAt - a.receivedAt
    })
    .slice(0, 8)
    .map((entry) => entry.item)

  const awaitingMeItems = inboxMessages
    .filter(isAwaitingMeEmail)
    .slice(0, 8)

  const sourceCounts: OperationalSourceCounts = {
    inbox: inboxCounts.all,
    replies: sentMessages.length,
    calendar: calendarCounts.totalToday,
    openLoops: inboxCounts.awaitingMe + followUpCounts.open + reminderCounts.dueNow,
  }

  return {
    nowIso: now.toISOString(),
    startIso,
    endIso,
    inboxMessages,
    sentMessages,
    calendarEvents,
    followUps,
    followUpAwareness,
    approvedBrainUpdates: approvedBrainContext.updates,
    approvedBrainUpdatesBlock: approvedBrainContext.block,
    approvedBrainUpdatesUsed: approvedBrainContext.count,
    inboxCounts,
    followUpCounts,
    dueCounts,
    reminderCounts,
    staleCounts,
    calendarCounts,
    sourceCounts,
    needsAttentionItems,
    awaitingMeItems,
  }
}
