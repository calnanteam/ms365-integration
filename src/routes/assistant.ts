import { Router, Request, Response } from 'express'
import axios from 'axios'
import OpenAI from 'openai'
import { classifyEmail } from '../lib/classifier'
import { loadBrainContext } from '../lib/brain'
import {
  approveBrainUpdate,
  buildApprovedBrainUpdatesContext,
  buildBrainUpdateId,
  listBrainUpdates,
  normalizeBrainUpdateText,
} from '../lib/brainUpdates'
import {
  DailySummaryType,
  getLatestDailySummary,
  getLocalDayKey,
  hasAutomaticDailySummaryForDay,
  saveDailySummary,
} from '../lib/dailySummaryStore'
import {
  getLatestMorningBriefing,
  saveMorningBriefing,
} from '../lib/morningBriefingStore'
import { buildOperationalContext } from '../lib/operationalContext'
import {
  AnalysisScope,
  AiPrioritySignal,
  StoredEmailActionAnalysis,
  countPendingEmailActionSuggestions,
  dismissEmailActionSuggestion,
  getEmailActionAnalysis,
  saveEmailActionAnalysis,
  SuggestedActionItem,
  SuggestedFollowUpItem,
} from '../lib/emailActionAnalysisStore'
import {
  FollowUpItem,
  createFollowUp,
  deleteFollowUp,
  dismissFollowUpReminder,
  evaluateNoReplyConditions,
  getFollowUpAwareness,
  listFollowUps,
  listFollowUpsByEmail,
  markFollowUpDone,
  reopenFollowUp,
  updateFollowUp,
} from '../lib/followUps'
import {
  createScheduleLink,
  listScheduleLinksByEmail,
  listScheduleLinksByFollowUp,
  listUpcomingScheduleLinks,
} from '../lib/scheduleLinksStore'
import {
  getSenderPriorityMultiplier,
} from '../lib/learningStore'
import {
  clearPriorityOverride,
  getPriorityOverrides,
  setPriorityOverride,
} from '../lib/priorityStore'
import {
  recordEmailReply,
  recordFollowUpCreated,
  recordSchedulingAction,
  recordEmailArchive,
  recordHighPriorityFeedback,
  recordNotImportantFeedback,
  recordSpamFeedback,
  recordIgnoreSenderFeedback,
  getSenderConfidence,
  applyLearningToNeedsAttention,
  inferPrioritySignalFromLearning,
  getSenderLearningState,
} from '../lib/learningModel'
import { ensureValidAccessToken } from './microsoft'
import { classifyIntent } from '../lib/assistant/intentClassifier'
import { parseSystemTask } from '../lib/assistant/systemTaskParser'
import { getOrCreateInboxChildFolder, listInboxChildFolders } from '../lib/msgraph/folders'
import { deleteInboxRule, disableInboxRule, getOrCreateInboxRule, listInboxRulesStatus } from '../lib/msgraph/rules'
import { appendSystemTaskLog } from '../lib/systemTaskLog'

export const assistantRouter = Router()

// Placeholder for future CLAW integration with capability routing.
// Example: await executeCapability(capability, payload, { accessToken, userConfirmed: true })

type PostReplyAction = 'keep' | 'archive' | 'delete' | 'move'

function normalizePostReplyAction(value: unknown): PostReplyAction {
  const action = String(value ?? '').trim().toLowerCase()
  if (action === 'archive' || action === 'delete' || action === 'move') return action
  return 'keep'
}

function defaultRecommendationReason(action: PostReplyAction): string {
  if (action === 'archive') return 'This appears resolved after reply.'
  if (action === 'delete') return 'This appears complete and not worth keeping in inbox.'
  if (action === 'move') return 'This likely belongs in a folder for follow-up tracking.'
  return 'Keep in inbox until you confirm no further follow-up is needed.'
}

function parseJsonObjectFromText(raw: string): any | null {
  const text = String(raw || '').trim()
  if (!text) return null

  try {
    return JSON.parse(text)
  } catch {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1))
      } catch {
        return null
      }
    }
    return null
  }
}

function cleanDraftText(value: unknown): string {
  let text = String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/```json/gi, '```')
    .replace(/```text/gi, '```')
    .replace(/```/g, '')
    .trim()

  const parsed = parseJsonObjectFromText(text)
  if (parsed && typeof parsed.draft === 'string') {
    text = String(parsed.draft || '').trim()
  }

  const sanitized = text
    .split('\n')
    .filter((line) => !/^\s*(draft|recommendedAction|recommendationReason)\s*:/i.test(line))
    .join('\n')
    .replace(/^\s*"?draft"?\s*:\s*/i, '')
    .replace(/\s*"?recommendedAction"?\s*:\s*"?[a-z]+"?,?/gi, '')
    .replace(/\s*"?recommendationReason"?\s*:\s*"?[\s\S]*?"?\s*$/i, '')
    .trim()

  return sanitized
}

function getOpenAI(): OpenAI | null {
  const apiKey = (process.env.OPENAI_API_KEY ?? '').trim()

  if (!apiKey) return null
  return new OpenAI({ apiKey })
}

function normalizeIsoDate(value: unknown): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return ''
  return date.toISOString()
}

function normalizeEmail(value: unknown): string {
  return String(value ?? '').trim().toLowerCase()
}

async function getCurrentUserEmail(token: string): Promise<string> {
  try {
    const response = await axios.get(
      'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName',
      { headers: { Authorization: `Bearer ${token}` } }
    )

    const mail = normalizeEmail(response.data?.mail)
    if (mail) return mail
    return normalizeEmail(response.data?.userPrincipalName)
  } catch {
    return ''
  }
}

async function getConversationIdForMessage(token: string, messageId: string): Promise<string> {
  if (!messageId) return ''
  try {
    const response = await axios.get(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(messageId)}?$select=conversationId`,
      { headers: { Authorization: `Bearer ${token}` } }
    )
    return String(response.data?.conversationId || '').trim()
  } catch {
    return ''
  }
}

async function getThreadMessagesByConversationId(token: string, conversationId: string): Promise<Array<{ fromEmail: string; receivedAt: string }>> {
  if (!conversationId) return []

  const escapedConversationId = conversationId.replace(/'/g, "''")

  try {
    const response = await axios.get(
      `https://graph.microsoft.com/v1.0/me/messages?$top=100&$select=from,receivedDateTime&$filter=conversationId eq '${escapedConversationId}'`,
      { headers: { Authorization: `Bearer ${token}` } }
    )

    return (response.data?.value ?? [])
      .map((msg: any) => ({
        fromEmail: normalizeEmail(msg?.from?.emailAddress?.address),
        receivedAt: normalizeIsoDate(msg?.receivedDateTime),
      }))
      .filter((msg: any) => msg.fromEmail && msg.receivedAt)
  } catch {
    return []
  }
}

async function evaluateFollowUpsWithNoReplyCondition(): Promise<FollowUpItem[]> {
  const items = listFollowUps()
  const eligibleItems = items.filter((item) => item.followUpIfNoReply && item.status === 'active')
  if (!eligibleItems.length) return items

  const token = await ensureValidAccessToken()
  if (!token) return items

  const currentUserEmail = await getCurrentUserEmail(token)
  if (!currentUserEmail) return items

  const itemConversationIdMap: Record<string, string> = {}
  for (const item of eligibleItems) {
    const inlineConversationId = String(item.conversationId || item.sourceThreadId || '').trim()
    if (inlineConversationId) {
      itemConversationIdMap[item.id] = inlineConversationId
      continue
    }

    const fallbackConversationId = await getConversationIdForMessage(token, item.sourceEmailId)
    if (fallbackConversationId) {
      itemConversationIdMap[item.id] = fallbackConversationId
    }
  }

  const uniqueConversationIds = Array.from(new Set(Object.values(itemConversationIdMap).filter(Boolean)))
  if (!uniqueConversationIds.length) return items

  const replyReceivedAtByConversationId: Record<string, string> = {}
  for (const conversationId of uniqueConversationIds) {
    const messages = await getThreadMessagesByConversationId(token, conversationId)
    let latestReplyAt = ''

    for (const message of messages) {
      if (!message.fromEmail || message.fromEmail === currentUserEmail) continue
      if (!latestReplyAt || message.receivedAt > latestReplyAt) {
        latestReplyAt = message.receivedAt
      }
    }

    if (latestReplyAt) {
      replyReceivedAtByConversationId[conversationId] = latestReplyAt
    }
  }

  return evaluateNoReplyConditions(replyReceivedAtByConversationId)
}

function normalizeAnalysisScope(value: unknown): AnalysisScope {
  return String(value ?? '').trim().toLowerCase() === 'thread' ? 'thread' : 'latest'
}

function normalizeAiPrioritySignal(value: unknown): AiPrioritySignal {
  const signal = String(value ?? '').trim().toLowerCase()
  if (signal === 'high' || signal === 'low') return signal
  return 'medium'
}

function parseDueSuggestionToIso(value: unknown): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return ''
  return parsed.toISOString()
}

function normalizeActionSuggestionItems(items: unknown): SuggestedActionItem[] {
  if (!Array.isArray(items)) return []

  return items
    .map((item: any, index: number) => {
      const label = typeof item === 'string' ? item : item?.label
      const normalized = String(label ?? '').replace(/\s+/g, ' ').trim()
      if (!normalized) return null
      const id = typeof item === 'object' && item?.id ? String(item.id).trim() : `action_${index + 1}`
      return { id, label: normalized, dismissed: false }
    })
    .filter(Boolean)
    .slice(0, 8) as SuggestedActionItem[]
}

function normalizeFollowUpSuggestionItems(items: unknown): SuggestedFollowUpItem[] {
  if (!Array.isArray(items)) return []

  return items
    .map((item: any, index: number) => {
      if (typeof item === 'string') {
        const title = String(item).replace(/\s+/g, ' ').trim()
        if (!title) return null
        return {
          id: `followup_${index + 1}`,
          title,
          dueSuggestion: '',
          prioritySuggestion: 'medium' as AiPrioritySignal,
          notesSuggestion: '',
          dismissed: false,
        }
      }

      const title = String(item?.title ?? '').replace(/\s+/g, ' ').trim()
      if (!title) return null
      return {
        id: String(item?.id || `followup_${index + 1}`).trim(),
        title,
        dueSuggestion: String(item?.dueSuggestion ?? '').replace(/\s+/g, ' ').trim(),
        prioritySuggestion: normalizeAiPrioritySignal(item?.prioritySuggestion),
        notesSuggestion: String(item?.notesSuggestion ?? '').replace(/\s+/g, ' ').trim(),
        dismissed: false,
      }
    })
    .filter(Boolean)
    .slice(0, 8) as SuggestedFollowUpItem[]
}

function buildActionAnalysisFallback(input: {
  emailId: string
  sourceThreadId: string
  scope: AnalysisScope
  content: string
  subject: string
  approvedBrainUpdatesUsed: number
}): StoredEmailActionAnalysis {
  const content = input.content.toLowerCase()
  const subject = input.subject.toLowerCase()

  const urgentSignal = /urgent|asap|immediately|today|deadline|time-sensitive/.test(content + ' ' + subject)
  const schedulingSignal = /schedule|calendar|meeting|availability|call|time slot/.test(content + ' ' + subject)
  const responseLikelyNeeded = /\?|please|can you|could you|let me know|action required|review/.test(content + ' ' + subject)

  const prioritySignal: AiPrioritySignal = urgentSignal ? 'high' : (responseLikelyNeeded ? 'medium' : 'low')

  const suggestedActions: SuggestedActionItem[] = []
  if (responseLikelyNeeded) suggestedActions.push({ id: 'action_reply_today', label: 'Reply today', dismissed: false })
  if (schedulingSignal) suggestedActions.push({ id: 'action_schedule_time', label: 'Schedule time to handle', dismissed: false })
  if (!responseLikelyNeeded) suggestedActions.push({ id: 'action_wait', label: 'Waiting / no action needed', dismissed: false })
  suggestedActions.push({ id: 'action_followup', label: 'Create follow-up', dismissed: false })

  const suggestedFollowUps: SuggestedFollowUpItem[] = responseLikelyNeeded
    ? [{
      id: 'followup_primary',
      title: `Follow up: ${input.subject || 'Email action item'}`,
      dueSuggestion: urgentSignal ? new Date(Date.now() + (4 * 60 * 60 * 1000)).toISOString() : '',
      prioritySuggestion: prioritySignal,
      notesSuggestion: 'AI fallback suggestion from selected email analysis.',
      dismissed: false,
    }]
    : []

  return {
    emailId: input.emailId,
    sourceThreadId: input.sourceThreadId,
    generatedAt: new Date().toISOString(),
    scope: input.scope,
    status: 'ready_for_review',
    approvedBrainUpdatesUsed: input.approvedBrainUpdatesUsed,
    prioritySignal,
    responseLikelyNeeded,
    schedulingSignal,
    shortReasoning: responseLikelyNeeded
      ? 'Message includes likely asks/questions that probably require a response.'
      : 'No clear direct ask detected in latest content.',
    suggestedActions,
    suggestedFollowUps,
  }
}

function formatDailySummaryFallback(data: any) {
  const keyEmails = (data.todayInbox ?? []).slice(0, 5).map((msg: any) => {
    const sender = msg.fromName || msg.fromEmail || 'Unknown'
    return `- ${sender}: ${msg.subject || '(no subject)'}${msg.unread ? ' [unread]' : ''}`
  }).join('\n') || '- None noted.'

  const developments = (data.threadHighlights ?? []).slice(0, 4).map((item: any) =>
    `- ${item.subject || '(no subject)'} (${item.count} touchpoints today)`
  ).join('\n') || '- No unusual thread velocity noted.'

  const calendar = (data.calendarItems ?? []).slice(0, 5).map((event: any) =>
    `- ${event.title || '(untitled event)'} at ${event.startLabel}`
  ).join('\n') || '- None noted.'

  const followUps = (data.followUpsNeedingAttention ?? []).slice(0, 5).map((item: any) => {
    const dueLabel = item.dueAt ? new Date(item.dueAt).toLocaleDateString() : 'No due date'
    return `- ${item.sender || 'Unknown'}: ${item.subject || '(no subject)'} (${dueLabel})`
  }).join('\n') || '- No urgent follow-ups identified.'

  const openLoops = (data.openLoops ?? []).slice(0, 6).map((item: any) =>
    `- [${item.kind || 'inbox'}] ${item.sender || 'Unknown'}: ${item.subject || '(no subject)'}`
  ).join('\n') || '- None noted.'

  const tomorrow = (data.tomorrowPriorities ?? []).slice(0, 5).map((item: any) => `- ${item}`).join('\n') || '- None noted.'

  return [
    'Today\'s Key Emails / Important Developments',
    keyEmails,
    developments,
    '',
    'Calendar Summary',
    calendar,
    `- Completed: ${Number(data.calendarCounts?.completedToday || 0)} | Upcoming: ${Number(data.calendarCounts?.upcomingToday || 0)}`,
    '',
    'Follow-Ups Created / Outstanding',
    `- Created today: ${Number(data.followUpCounts?.createdToday || 0)} | Open: ${Number(data.followUpCounts?.open || 0)} | Overdue: ${Number(data.followUpCounts?.overdue || 0)} | Due today: ${Number(data.followUpCounts?.dueToday || 0)}`,
    `- Due next 24h: ${Number(data.followUpCounts?.dueNext24h || 0)} | Due next 3 days: ${Number(data.followUpCounts?.dueNext3Days || 0)}`,
    `- Reminders due now: ${Number(data.reminderCounts?.dueNow || 0)} | Upcoming reminders 24h: ${Number(data.reminderCounts?.upcoming24h || 0)}`,
    `- Stale no-due follow-ups: ${Number(data.staleCounts?.staleNoDueFollowUps || 0)} | Stale unread inbox: ${Number(data.staleCounts?.staleUnreadInbox || 0)}`,
    followUps,
    '',
    'Open Loops Still Needing Attention',
    openLoops,
    '',
    'Brain Update Candidates',
    '- Review candidate items below for durable context worth storing.',
    '',
    'Suggested Starting Priorities for Tomorrow',
    tomorrow,
  ].join('\n')
}

function buildBrainUpdateCandidatesFallback(data: any): string[] {
  const candidates: string[] = []

  const activeThread = (data.threadHighlights ?? [])[0]
  if (activeThread?.subject) {
    candidates.push(`Active context: ongoing thread around "${activeThread.subject}" with multiple touchpoints today.`)
  }

  const openLoop = (data.openLoops ?? [])[0]
  if (openLoop?.subject) {
    const sender = openLoop.fromName || openLoop.fromEmail || 'an external contact'
    candidates.push(`Follow-up risk: ${sender} has an unresolved item on "${openLoop.subject}".`)
  }

  const frequentSender = (data.todayInbox ?? []).reduce((acc: any, msg: any) => {
    const key = msg.fromEmail || msg.fromName || ''
    if (!key) return acc
    acc[key] = (acc[key] || 0) + 1
    return acc
  }, {})

  const topSender = Object.keys(frequentSender).sort((a, b) => frequentSender[b] - frequentSender[a])[0]
  if (topSender && frequentSender[topSender] > 1) {
    candidates.push(`Recurring communication pattern: ${topSender} appeared multiple times in today\'s inbox activity.`)
  }

  return candidates
    .map((item) => normalizeBrainUpdateText(item))
    .filter(Boolean)
    .filter((item, index, arr) => arr.indexOf(item) === index)
    .slice(0, 5)
}

function mapBrainUpdateCandidates(items: string[]) {
  const approved = new Set(listBrainUpdates().map((item) => item.id))

  return items
    .map((text) => normalizeBrainUpdateText(text))
    .filter(Boolean)
    .filter((text, index, arr) => arr.indexOf(text) === index)
    .slice(0, 6)
    .map((text) => {
      const id = buildBrainUpdateId(text, 'daily-summary')
      return {
        id,
        text,
        source: 'daily-summary',
        alreadyApproved: approved.has(id),
      }
    })
}

// ── GET /api/assistant/brain-updates ──────────────────────────────────────
assistantRouter.get('/brain-updates', (_req: Request, res: Response) => {
  res.json({ updates: listBrainUpdates() })
})

// ── POST /api/assistant/brain-updates/approve ─────────────────────────────
assistantRouter.post('/brain-updates/approve', (req: Request, res: Response) => {
  const text = typeof req.body?.text === 'string' ? normalizeBrainUpdateText(req.body.text) : ''
  const source = typeof req.body?.source === 'string' && req.body.source.trim() ? req.body.source.trim() : 'daily-summary'

  if (!text) {
    return res.status(400).json({ error: 'text is required' })
  }

  const result = approveBrainUpdate(text, source)
  return res.json({ ok: true, created: result.created, update: result.update })
})

// ── POST /api/assistant/brain-updates/reject ──────────────────────────────
assistantRouter.post('/brain-updates/reject', (req: Request, res: Response) => {
  const text = typeof req.body?.text === 'string' ? normalizeBrainUpdateText(req.body.text) : ''
  const source = typeof req.body?.source === 'string' && req.body.source.trim() ? req.body.source.trim() : 'daily-summary'

  if (!text) {
    return res.status(400).json({ error: 'text is required' })
  }

  return res.json({ ok: true, rejected: true, candidate: { id: buildBrainUpdateId(text, source), text, source } })
})

// ── GET /api/assistant/follow-ups ────────────────────────────────────────
assistantRouter.get('/follow-ups', async (_req: Request, res: Response) => {
  try {
    const evaluatedItems = await evaluateFollowUpsWithNoReplyCondition()
    const items = evaluatedItems.map((item) => ({
      ...item,
      awareness: getFollowUpAwareness(item),
    }))
    return res.json({ items })
  } catch (_err) {
    const items = listFollowUps().map((item) => ({
      ...item,
      awareness: getFollowUpAwareness(item),
    }))
    return res.json({ items })
  }
})

// ── GET /api/assistant/follow-ups/by-email/:emailId ──────────────────────
assistantRouter.get('/follow-ups/by-email/:emailId', async (req: Request, res: Response) => {
  const emailId = String(req.params.emailId || '').trim()
  if (!emailId) {
    return res.status(400).json({ error: 'emailId is required' })
  }

  try {
    const evaluatedItems = await evaluateFollowUpsWithNoReplyCondition()
    const filteredItems = evaluatedItems.filter((item) => item.sourceEmailId === emailId)
    const items = filteredItems.map((item) => ({
      ...item,
      awareness: getFollowUpAwareness(item),
    }))
    return res.json({ items })
  } catch (_err) {
    const items = listFollowUpsByEmail(emailId).map((item) => ({
      ...item,
      awareness: getFollowUpAwareness(item),
    }))
    return res.json({ items })
  }
})

// ── POST /api/assistant/follow-ups ───────────────────────────────────────
assistantRouter.post('/follow-ups', (req: Request, res: Response) => {
  try {
    const item = createFollowUp({
      sourceEmailId: req.body?.sourceEmailId,
      sourceThreadId: req.body?.sourceThreadId,
      conversationId: req.body?.conversationId,
      subject: req.body?.subject,
      sender: req.body?.sender,
      recipient: req.body?.recipient,
      dueAt: req.body?.dueAt,
      remindAt: req.body?.remindAt,
      reminderStatus: req.body?.reminderStatus,
      followUpIfNoReply: req.body?.followUpIfNoReply,
      priority: req.body?.priority,
      notes: req.body?.notes,
    })

    return res.status(201).json({ ok: true, item: { ...item, awareness: getFollowUpAwareness(item) } })
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to create follow-up' })
  }
})

// ── PATCH /api/assistant/follow-ups/:id ───────────────────────────────────
assistantRouter.patch('/follow-ups/:id', (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || '').trim()
    if (!id) {
      return res.status(400).json({ error: 'id is required' })
    }

    const item = updateFollowUp(id, {
      sourceThreadId: req.body?.sourceThreadId,
      conversationId: req.body?.conversationId,
      dueAt: req.body?.dueAt,
      remindAt: req.body?.remindAt,
      reminderStatus: req.body?.reminderStatus,
      followUpIfNoReply: req.body?.followUpIfNoReply,
      priority: req.body?.priority,
      notes: req.body?.notes,
      recipient: req.body?.recipient,
      status: req.body?.status,
    })

    return res.json({ ok: true, item: { ...item, awareness: getFollowUpAwareness(item) } })
  } catch (err: any) {
    const message = err.message || 'Failed to update follow-up'
    const status = /not found/i.test(message) ? 404 : 400
    return res.status(status).json({ error: message })
  }
})

// ── POST /api/assistant/follow-ups/:id/done ───────────────────────────────
assistantRouter.post('/follow-ups/:id/done', (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || '').trim()
    if (!id) {
      return res.status(400).json({ error: 'id is required' })
    }

    const item = markFollowUpDone(id)
    return res.json({ ok: true, item: { ...item, awareness: getFollowUpAwareness(item) } })
  } catch (err: any) {
    const message = err.message || 'Failed to mark follow-up done'
    const status = /not found/i.test(message) ? 404 : 400
    return res.status(status).json({ error: message })
  }
})

// ── POST /api/assistant/follow-ups/:id/reopen ─────────────────────────────
assistantRouter.post('/follow-ups/:id/reopen', (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || '').trim()
    if (!id) {
      return res.status(400).json({ error: 'id is required' })
    }

    const item = reopenFollowUp(id)
    return res.json({ ok: true, item: { ...item, awareness: getFollowUpAwareness(item) } })
  } catch (err: any) {
    const message = err.message || 'Failed to reopen follow-up'
    const status = /not found/i.test(message) ? 404 : 400
    return res.status(status).json({ error: message })
  }
})

// ── DELETE /api/assistant/follow-ups/:id ──────────────────────────────────
assistantRouter.delete('/follow-ups/:id', (req: Request, res: Response) => {
  const id = String(req.params.id || '').trim()
  if (!id) {
    return res.status(400).json({ error: 'id is required' })
  }

  const deleted = deleteFollowUp(id)
  if (!deleted) {
    return res.status(404).json({ error: 'Follow-up not found' })
  }

  return res.json({ ok: true, deleted: true, id })
})

// ── POST /api/assistant/follow-ups/:id/reminder-dismiss ──────────────────
assistantRouter.post('/follow-ups/:id/reminder-dismiss', (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || '').trim()
    if (!id) {
      return res.status(400).json({ error: 'id is required' })
    }

    const item = dismissFollowUpReminder(id)
    return res.json({ ok: true, item: { ...item, awareness: getFollowUpAwareness(item) } })
  } catch (err: any) {
    const message = err.message || 'Failed to dismiss reminder'
    const status = /not found/i.test(message) ? 404 : 400
    return res.status(status).json({ error: message })
  }
})

// ── GET /api/assistant/ai-actions/by-email/:emailId ─────────────────────
assistantRouter.get('/ai-actions/by-email/:emailId', (req: Request, res: Response) => {
  const emailId = String(req.params.emailId || '').trim()
  if (!emailId) {
    return res.status(400).json({ error: 'emailId is required' })
  }

  const analysis = getEmailActionAnalysis(emailId)
  if (!analysis) {
    return res.status(404).json({ error: 'No saved analysis for this email.' })
  }

  return res.json(analysis)
})

// ── GET /api/assistant/ai-actions/pending-count ─────────────────────────
assistantRouter.get('/ai-actions/pending-count', (_req: Request, res: Response) => {
  return res.json({ pending: countPendingEmailActionSuggestions() })
})

// ── POST /api/assistant/ai-actions/by-email/:emailId/dismiss ────────────
assistantRouter.post('/ai-actions/by-email/:emailId/dismiss', (req: Request, res: Response) => {
  try {
    const emailId = String(req.params.emailId || '').trim()
    const kind = String(req.body?.kind || '').trim().toLowerCase() === 'follow-up' ? 'follow-up' : 'action'
    const suggestionId = String(req.body?.suggestionId || '').trim()

    if (!emailId || !suggestionId) {
      return res.status(400).json({ error: 'emailId and suggestionId are required' })
    }

    const analysis = dismissEmailActionSuggestion(emailId, kind, suggestionId)
    return res.json({ ok: true, analysis })
  } catch (err: any) {
    const message = err.message || 'Failed to dismiss suggestion'
    const status = /not found/i.test(message) ? 404 : 400
    return res.status(status).json({ error: message })
  }
})

// ── POST /api/assistant/ai-actions/analyze ───────────────────────────────
assistantRouter.post('/ai-actions/analyze', async (req: Request, res: Response) => {
  try {
    const approvedBrainContext = buildApprovedBrainUpdatesContext(8)
    const emailId = String(req.body?.id || req.body?.emailId || '').trim()
    const sourceThreadId = String(req.body?.sourceThreadId || req.body?.conversationId || '').trim()
    const subject = String(req.body?.subject || '').trim()
    const from = String(req.body?.from || req.body?.fromName || req.body?.fromEmail || '').trim()
    const fromEmail = String(req.body?.fromEmail || '').trim().toLowerCase()
    const content = String(req.body?.body || req.body?.preview || '').trim()
    const scope = normalizeAnalysisScope(req.body?.analysisScope)

    if (!emailId) {
      return res.status(400).json({ error: 'emailId is required' })
    }

    if (!subject && !content) {
      return res.status(400).json({ error: 'No email content provided' })
    }

    // Get learned signal if available
    const learnedSignal = fromEmail && fromEmail.includes('@') ? inferPrioritySignalFromLearning(fromEmail) : null

    const openai = getOpenAI()
    if (!openai) {
      const fallback = buildActionAnalysisFallback({
        emailId,
        sourceThreadId,
        scope,
        content,
        subject,
        approvedBrainUpdatesUsed: approvedBrainContext.count,
      })
      const saved = saveEmailActionAnalysis(fallback)
      return res.json({ ...saved, learnedPrioritySignal: learnedSignal })
    }

    const prompt = [
      'Analyze the selected email for practical next actions and follow-ups.',
      'Be concise and operational. Do not invent facts.',
      'Return strict JSON only with keys:',
      '- prioritySignal (high|medium|low)',
      '- responseLikelyNeeded (boolean)',
      '- schedulingSignal (boolean)',
      '- shortReasoning (string, 1-2 short sentences)',
      '- suggestedActions (array of short strings)',
      '- suggestedFollowUps (array of objects with: title, dueSuggestion, prioritySuggestion, notesSuggestion)',
      '',
      'Suggested actions should stay practical for first-pass operations, e.g. reply today, create follow-up, schedule time, waiting/no action.',
      'Keep suggestedFollowUps compact and actionable; max 6.',
      '',
      'Approved Brain Updates (locally approved memory/context):',
      '- Use these as durable context only when relevant to interpretation/prioritization.',
      '- Do not invent details not in the email/thread content.',
      approvedBrainContext.block,
      '',
      `Analysis scope: ${scope}`,
      `From: ${from || 'Unknown'}`,
      `Subject: ${subject || '(no subject)'}`,
      `Content: ${content.slice(0, 6000)}`,
    ].join('\n')

    const completion = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 600,
      temperature: 0.2,
    })

    const raw = completion.choices[0]?.message?.content?.trim() ?? ''

    let parsed: any = null
    try {
      parsed = JSON.parse(raw)
    } catch {
      const start = raw.indexOf('{')
      const end = raw.lastIndexOf('}')
      if (start >= 0 && end > start) {
        try {
          parsed = JSON.parse(raw.slice(start, end + 1))
        } catch {
          parsed = null
        }
      }
    }

    let finalPrioritySignal = normalizeAiPrioritySignal(parsed?.prioritySignal)

    // If learned signal exists and suggests high priority, allow upgrade from medium->high
    if (learnedSignal && learnedSignal.signal === 'high' && learnedSignal.confidence === 'high' && finalPrioritySignal === 'medium') {
      finalPrioritySignal = 'high'
    }

    const normalized: StoredEmailActionAnalysis = {
      emailId,
      sourceThreadId,
      generatedAt: new Date().toISOString(),
      scope,
      status: 'ready_for_review',
      approvedBrainUpdatesUsed: approvedBrainContext.count,
      prioritySignal: finalPrioritySignal,
      responseLikelyNeeded: parsed?.responseLikelyNeeded === true,
      schedulingSignal: parsed?.schedulingSignal === true,
      shortReasoning: String(parsed?.shortReasoning || '').replace(/\s+/g, ' ').trim().slice(0, 280),
      suggestedActions: normalizeActionSuggestionItems(parsed?.suggestedActions),
      suggestedFollowUps: normalizeFollowUpSuggestionItems(parsed?.suggestedFollowUps).map((item) => ({
        ...item,
        dueSuggestion: parseDueSuggestionToIso(item.dueSuggestion) || item.dueSuggestion,
      })),
    }

    if (!normalized.shortReasoning) {
      normalized.shortReasoning = 'Action suggestions generated from selected email content.'
    }

    if (!normalized.suggestedActions.length) {
      normalized.suggestedActions = [{ id: 'action_review', label: 'Review and decide next step', dismissed: false }]
    }

    const saved = saveEmailActionAnalysis(normalized)
    return res.json({ ...saved, learnedPrioritySignal: learnedSignal })
  } catch (err: any) {
    console.error('[assistant/ai-actions/analyze]', err.response?.data || err.message || err)
    return res.status(err.status || 500).json({ error: err.message || 'Failed to analyze email for actions' })
  }
})

// ── GET /api/assistant/schedule-links/by-email/:emailId ──────────────────
assistantRouter.get('/schedule-links/by-email/:emailId', (req: Request, res: Response) => {
  const emailId = String(req.params.emailId || '').trim()
  if (!emailId) {
    return res.status(400).json({ error: 'emailId is required' })
  }

  return res.json({ items: listScheduleLinksByEmail(emailId) })
})

// ── GET /api/assistant/schedule-links/by-follow-up/:followUpId ───────────
assistantRouter.get('/schedule-links/by-follow-up/:followUpId', (req: Request, res: Response) => {
  const followUpId = String(req.params.followUpId || '').trim()
  if (!followUpId) {
    return res.status(400).json({ error: 'followUpId is required' })
  }

  return res.json({ items: listScheduleLinksByFollowUp(followUpId) })
})

// ── GET /api/assistant/schedule-links/upcoming ───────────────────────────
assistantRouter.get('/schedule-links/upcoming', (req: Request, res: Response) => {
  const limit = Number(req.query.limit || 8)
  return res.json({ items: listUpcomingScheduleLinks(Number.isNaN(limit) ? 8 : limit) })
})

// ── POST /api/assistant/schedule-links ────────────────────────────────────
assistantRouter.post('/schedule-links', (req: Request, res: Response) => {
  try {
    const item = createScheduleLink({
      eventId: req.body?.eventId,
      eventTitle: req.body?.eventTitle,
      eventStart: req.body?.eventStart,
      eventEnd: req.body?.eventEnd,
      sourceEmailId: req.body?.sourceEmailId,
      sourceThreadId: req.body?.sourceThreadId,
      followUpId: req.body?.followUpId,
    })

    return res.status(201).json({ ok: true, item })
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to save schedule link' })
  }
})

// ── GET /api/assistant/daily-summary ──────────────────────────────────────
type DailySummaryResult = {
  generatedAt: string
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
  followUpCounts: {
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
  dueCounts: {
    overdue: number
    dueToday: number
    dueNext24h: number
    dueNext3Days: number
  }
  reminderCounts: {
    dueNow: number
    upcoming24h: number
    upcoming3Days: number
    dismissed: number
  }
  staleCounts: {
    staleNoDueFollowUps: number
    staleUnreadInbox: number
    staleAwaitingMeInbox: number
    overdueFollowUps: number
  }
  inboxCounts: {
    all: number
    unread: number
    needsAttention: number
    awaitingMe: number
  }
  calendarCounts: {
    totalToday: number
    completedToday: number
    upcomingToday: number
    remainingToday: number
  }
}

type MorningBriefingResult = {
  generatedAt: string
  type: 'manual'
  status: 'ready_for_review'
  briefing: string
  approvedBrainUpdatesUsed: number
  sourceCounts: {
    priorityEmails: number
    calendar: number
    openLoops: number
  }
  followUpCounts: {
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
  dueCounts: {
    overdue: number
    dueToday: number
    dueNext24h: number
    dueNext3Days: number
  }
  reminderCounts: {
    dueNow: number
    upcoming24h: number
    upcoming3Days: number
    dismissed: number
  }
  staleCounts: {
    staleNoDueFollowUps: number
    staleUnreadInbox: number
    staleAwaitingMeInbox: number
    overdueFollowUps: number
  }
  inboxCounts: {
    all: number
    unread: number
    needsAttention: number
    awaitingMe: number
  }
  calendarCounts: {
    totalToday: number
    completedToday: number
    upcomingToday: number
    remainingToday: number
  }
}

function buildHttpError(status: number, message: string): Error & { status: number } {
  const error = new Error(message) as Error & { status: number }
  error.status = status
  return error
}

function formatOperationalEmailLines(emails: Array<{ fromName?: string; fromEmail?: string; subject?: string }>, emptyText: string): string {
  return emails.slice(0, 6).map((msg) => {
    const sender = msg.fromName || msg.fromEmail || 'Unknown'
    return `- ${sender}: ${msg.subject || '(no subject)'}`
  }).join('\n') || emptyText
}

function formatOperationalCalendarLines(events: Array<{ title?: string; startLabel?: string }>, emptyText: string): string {
  return events.slice(0, 6).map((event) =>
    `- ${event.title || '(untitled event)'} at ${event.startLabel || 'Unknown time'}`
  ).join('\n') || emptyText
}

function formatOperationalFollowUpLines(items: Array<{ subject?: string; sender?: string; dueAt?: string; priority?: string }>, emptyText: string): string {
  return items.slice(0, 6).map((item) => {
    const dueLabel = item.dueAt ? new Date(item.dueAt).toLocaleDateString() : 'No due date'
    const priority = String(item.priority || 'medium')
    return `- [${priority}] ${item.sender || 'Unknown'}: ${item.subject || '(no subject)'} (${dueLabel})`
  }).join('\n') || emptyText
}

function buildMorningPrioritySuggestions(input: {
  inboxNeedsAttention: number
  inboxAwaitingMe: number
  overdueFollowUps: number
  dueTodayFollowUps: number
  dueNext24hFollowUps: number
  remindersDueNow: number
  remindersUpcoming24h: number
  remainingMeetings: number
}): string[] {
  const suggestions: string[] = []

  if (input.overdueFollowUps > 0) {
    suggestions.push(`Clear ${input.overdueFollowUps} overdue follow-up${input.overdueFollowUps === 1 ? '' : 's'} first.`)
  }
  if (input.inboxAwaitingMe > 0) {
    suggestions.push(`Handle ${input.inboxAwaitingMe} inbox item${input.inboxAwaitingMe === 1 ? '' : 's'} awaiting your reply/decision.`)
  }
  if (input.dueTodayFollowUps > 0) {
    suggestions.push(`Close or reschedule ${input.dueTodayFollowUps} follow-up${input.dueTodayFollowUps === 1 ? '' : 's'} due today.`)
  }
  if (input.remindersDueNow > 0) {
    suggestions.push(`Action reminders are due now (${input.remindersDueNow}); clear these before new backlog.`)
  }
  if (input.dueNext24hFollowUps > 0) {
    suggestions.push(`Prepare next 24h follow-ups (${input.dueNext24hFollowUps}) so nothing rolls overdue.`)
  }
  if (input.remindersUpcoming24h > 0) {
    suggestions.push(`Reminder pressure in next 24h: ${input.remindersUpcoming24h}. Batch related follow-ups early.`)
  }
  if (input.remainingMeetings > 0) {
    suggestions.push(`Prep outcomes for ${input.remainingMeetings} remaining calendar event${input.remainingMeetings === 1 ? '' : 's'}.`)
  }
  if (input.inboxNeedsAttention > 0) {
    suggestions.push(`Triage the top ${Math.min(input.inboxNeedsAttention, 5)} inbox items needing attention.`)
  }

  if (!suggestions.length) {
    suggestions.push('Keep inbox and follow-up queues current; use first block to set next concrete actions.')
  }

  return suggestions.slice(0, 5)
}

function buildTomorrowPriorities(input: {
  unreadInbox: number
  awaitingMe: number
  openFollowUps: number
  overdueFollowUps: number
  dueNext24h: number
  remindersDueNow: number
  remindersUpcoming24h: number
  upcomingCalendar: number
}): string[] {
  const items: string[] = []
  if (input.overdueFollowUps > 0) {
    items.push(`Start with overdue follow-ups (${input.overdueFollowUps}) before adding new work.`)
  }
  if (input.awaitingMe > 0) {
    items.push(`Prioritize inbox items awaiting you (${input.awaitingMe}).`)
  }
  if (input.remindersDueNow > 0) {
    items.push(`Carry immediate reminder pressure (${input.remindersDueNow}) into first block tomorrow.`)
  }
  if (input.dueNext24h > 0) {
    items.push(`Front-load follow-ups due within 24h (${input.dueNext24h}).`)
  }
  if (input.remindersUpcoming24h > 0) {
    items.push(`Plan around upcoming reminders (${input.remindersUpcoming24h}) to avoid reactive work.`)
  }
  if (input.openFollowUps > 0) {
    items.push(`Review the open follow-up queue (${input.openFollowUps}) and set next actions.`)
  }
  if (input.unreadInbox > 0) {
    items.push(`Triage unread inbox backlog (${input.unreadInbox}) early.`)
  }
  if (input.upcomingCalendar > 0) {
    items.push(`Prepare for upcoming calendar commitments (${input.upcomingCalendar}).`)
  }
  if (!items.length) {
    items.push('No major carry-over detected; start with highest-impact inbox thread.')
  }
  return items.slice(0, 5)
}

function formatMorningBriefingFallback(data: {
  calendarEvents: any[]
  needsAttentionItems: any[]
  followUpsNeedingAttention: any[]
  suggestedPriorities: string[]
  brainReminders: string[]
  inboxCounts: { unread: number; needsAttention: number; awaitingMe: number }
  followUpCounts: { open: number; overdue: number; dueToday: number }
  calendarCounts: { remainingToday: number; totalToday: number }
  reminderCounts: { dueNow: number; upcoming24h: number; upcoming3Days: number }
  staleCounts: { staleNoDueFollowUps: number; staleUnreadInbox: number; staleAwaitingMeInbox: number; overdueFollowUps: number }
}) {
  const schedule = formatOperationalCalendarLines(data.calendarEvents, '- None scheduled yet.')
  const inboxSnapshot = [
    `- Unread: ${data.inboxCounts.unread} | Needs attention: ${data.inboxCounts.needsAttention} | Awaiting me: ${data.inboxCounts.awaitingMe}`,
    `- Stale unread: ${data.staleCounts.staleUnreadInbox} | Stale awaiting-me: ${data.staleCounts.staleAwaitingMeInbox}`,
    formatOperationalEmailLines(data.needsAttentionItems, '- No urgent inbox threads detected.'),
  ].join('\n')

  const followUps = [
    `- Open: ${data.followUpCounts.open} | Overdue: ${data.followUpCounts.overdue} | Due today: ${data.followUpCounts.dueToday}`,
    `- Reminders due now: ${data.reminderCounts.dueNow} | Upcoming 24h: ${data.reminderCounts.upcoming24h}`,
    `- Stale no-due follow-ups: ${data.staleCounts.staleNoDueFollowUps}`,
    formatOperationalFollowUpLines(data.followUpsNeedingAttention, '- No follow-ups requiring immediate attention.'),
  ].join('\n')

  const priorities = data.suggestedPriorities.map((item) => `- ${item}`).join('\n') || '- None noted.'
  const reminders = data.brainReminders.map((item) => `- ${item}`).join('\n') || '- No approved reminders available.'

  return [
    'Today\'s Schedule Snapshot',
    schedule,
    `- Remaining today: ${data.calendarCounts.remainingToday} of ${data.calendarCounts.totalToday}`,
    '',
    'Needs Attention Inbox Snapshot',
    inboxSnapshot,
    '',
    'Follow-Ups Requiring Attention',
    followUps,
    '',
    'Suggested Priorities for Today',
    priorities,
    '',
    'Helpful Brain Reminders / Context',
    reminders,
  ].join('\n')
}

async function generateMorningBriefingResult(): Promise<MorningBriefingResult> {
  const token = await ensureValidAccessToken()
  if (!token) {
    throw buildHttpError(401, 'Not connected. Run /connect/microsoft first.')
  }

  const context = await buildOperationalContext(token, { includeSent: false, approvedBrainLimit: 8 })

  const followUpsNeedingAttention = context.followUps
    .filter((item) => item.status === 'active')
    .sort((a, b) => {
      const aAwareness = context.followUpAwareness[a.id]
      const bAwareness = context.followUpAwareness[b.id]
      const aHot = (aAwareness?.isReminderDueNow ? 1 : 0) + (aAwareness?.isOverdue ? 1 : 0)
      const bHot = (bAwareness?.isReminderDueNow ? 1 : 0) + (bAwareness?.isOverdue ? 1 : 0)
      if (bHot !== aHot) return bHot - aHot

      const aDue = a.dueAt ? new Date(a.dueAt).getTime() : Number.POSITIVE_INFINITY
      const bDue = b.dueAt ? new Date(b.dueAt).getTime() : Number.POSITIVE_INFINITY
      return aDue - bDue
    })
    .slice(0, 8)

  const suggestedPriorities = buildMorningPrioritySuggestions({
    inboxNeedsAttention: context.inboxCounts.needsAttention,
    inboxAwaitingMe: context.inboxCounts.awaitingMe,
    overdueFollowUps: context.followUpCounts.overdue,
    dueTodayFollowUps: context.followUpCounts.dueToday,
    dueNext24hFollowUps: context.followUpCounts.dueNext24h,
    remindersDueNow: context.reminderCounts.dueNow,
    remindersUpcoming24h: context.reminderCounts.upcoming24h,
    remainingMeetings: context.calendarCounts.remainingToday,
  })

  const brainReminders = context.approvedBrainUpdates.slice(0, 5).map((item) => item.text)

  const sourceData = {
    calendarEvents: context.calendarEvents,
    needsAttentionItems: context.needsAttentionItems,
    followUpsNeedingAttention,
    suggestedPriorities,
    brainReminders,
    inboxCounts: context.inboxCounts,
    followUpCounts: context.followUpCounts,
    calendarCounts: context.calendarCounts,
    reminderCounts: context.reminderCounts,
    staleCounts: context.staleCounts,
  }

  const openai = getOpenAI()
  if (!openai) {
    return {
      generatedAt: new Date().toISOString(),
      type: 'manual' as const,
      status: 'ready_for_review' as const,
      briefing: formatMorningBriefingFallback(sourceData),
      approvedBrainUpdatesUsed: context.approvedBrainUpdatesUsed,
      sourceCounts: {
        priorityEmails: context.needsAttentionItems.length,
        calendar: context.sourceCounts.calendar,
        openLoops: context.sourceCounts.openLoops,
      },
      followUpCounts: context.followUpCounts,
      dueCounts: context.dueCounts,
      reminderCounts: context.reminderCounts,
      staleCounts: context.staleCounts,
      inboxCounts: context.inboxCounts,
      calendarCounts: context.calendarCounts,
    }
  }

  const prompt = [
    'Generate a concise, operational start-of-day Morning Briefing for Matt Calnan using only provided facts.',
    'Use short bullets, practical language, and no fluff.',
    'Do not invent facts. If a section has no meaningful items, write "- None noted."',
    '',
    'Return strict JSON only with this key:',
    '- briefing (string)',
    '',
    'The briefing must use exactly these headings in this order:',
    'Today\'s Schedule Snapshot',
    'Needs Attention Inbox Snapshot',
    'Follow-Ups Requiring Attention',
    'Suggested Priorities for Today',
    'Helpful Brain Reminders / Context',
    '',
    'Include these operational stats naturally where relevant:',
    '- inbox unread / needs attention / awaiting me / stale unread',
    '- follow-up open / overdue / due today / due next 24h / stale no-due',
    '- reminders due now / reminders upcoming',
    '- calendar remaining today',
    '',
    'Approved Brain Updates (locally approved memory/context):',
    '- Use as durable reminders when relevant.',
    '- Do not invent details not grounded in today\'s data.',
    context.approvedBrainUpdatesBlock,
    '',
    'Data:',
    JSON.stringify(sourceData, null, 2).slice(0, 9000),
  ].join('\n')

  const completion = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: prompt }],
    max_tokens: 650,
    temperature: 0.2,
  })

  const raw = completion.choices[0]?.message?.content?.trim() ?? ''
  let parsed: any = null

  try {
    parsed = JSON.parse(raw)
  } catch {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(raw.slice(start, end + 1))
      } catch {
        parsed = null
      }
    }
  }

  const briefing = typeof parsed?.briefing === 'string' && parsed.briefing.trim()
    ? parsed.briefing.trim()
    : (raw || formatMorningBriefingFallback(sourceData))

  return {
    generatedAt: new Date().toISOString(),
    type: 'manual' as const,
    status: 'ready_for_review' as const,
    briefing,
    approvedBrainUpdatesUsed: context.approvedBrainUpdatesUsed,
    sourceCounts: {
      priorityEmails: context.needsAttentionItems.length,
      calendar: context.sourceCounts.calendar,
      openLoops: context.sourceCounts.openLoops,
    },
    followUpCounts: context.followUpCounts,
    dueCounts: context.dueCounts,
    reminderCounts: context.reminderCounts,
    staleCounts: context.staleCounts,
    inboxCounts: context.inboxCounts,
    calendarCounts: context.calendarCounts,
  }
}

export async function generateDailySummaryResult(type: DailySummaryType): Promise<DailySummaryResult> {
  const token = await ensureValidAccessToken()
  if (!token) {
    throw buildHttpError(401, 'Not connected. Run /connect/microsoft first.')
  }

  const context = await buildOperationalContext(token, { includeSent: true, approvedBrainLimit: 10 })

  const todayInbox = context.inboxMessages
  const todayReplies = context.sentMessages
  const calendarItems = context.calendarEvents
  const threadCounts = new Map<string, { subject: string; count: number }>()
  todayInbox.forEach((msg: any) => {
    const key = msg.conversationId || msg.subject || msg.id
    const existing = threadCounts.get(key) || { subject: msg.subject || '(no subject)', count: 0 }
    existing.count += 1
    threadCounts.set(key, existing)
  })
  todayReplies.forEach((msg: any) => {
    const key = msg.conversationId || msg.subject || msg.id
    const existing = threadCounts.get(key) || { subject: msg.subject || '(no subject)', count: 0 }
    existing.count += 1
    threadCounts.set(key, existing)
  })

  const threadHighlights = Array.from(threadCounts.values())
    .filter((item) => item.count > 1)
    .sort((a, b) => b.count - a.count)

  const followUpsOpen = context.followUps.filter((item) => item.status === 'active')
  const followUpsNeedingAttention = followUpsOpen
    .filter((item) => {
      const awareness = context.followUpAwareness[item.id]
      return !!awareness && (awareness.isOverdue || awareness.isDueToday || awareness.isReminderDueNow || awareness.isDueNext24h)
    })
    .sort((a, b) => {
      const aAwareness = context.followUpAwareness[a.id]
      const bAwareness = context.followUpAwareness[b.id]
      const aHot = (aAwareness?.isReminderDueNow ? 2 : 0) + (aAwareness?.isOverdue ? 2 : 0) + (aAwareness?.isDueToday ? 1 : 0)
      const bHot = (bAwareness?.isReminderDueNow ? 2 : 0) + (bAwareness?.isOverdue ? 2 : 0) + (bAwareness?.isDueToday ? 1 : 0)
      if (bHot !== aHot) return bHot - aHot

      const aDue = a.dueAt ? new Date(a.dueAt).getTime() : Number.POSITIVE_INFINITY
      const bDue = b.dueAt ? new Date(b.dueAt).getTime() : Number.POSITIVE_INFINITY
      return aDue - bDue
    })

  const openLoops = [
    ...context.awaitingMeItems.slice(0, 4).map((msg) => ({
      kind: 'inbox',
      sender: msg.fromName || msg.fromEmail || 'Unknown',
      subject: msg.subject || '(no subject)',
    })),
    ...followUpsNeedingAttention.slice(0, 4).map((item) => ({
      kind: 'follow-up',
      sender: item.sender || 'Unknown',
      subject: item.subject || '(no subject)',
    })),
  ]

  const tomorrowPriorities = buildTomorrowPriorities({
    unreadInbox: context.inboxCounts.unread,
    awaitingMe: context.inboxCounts.awaitingMe,
    openFollowUps: context.followUpCounts.open,
    overdueFollowUps: context.followUpCounts.overdue,
    dueNext24h: context.followUpCounts.dueNext24h,
    remindersDueNow: context.reminderCounts.dueNow,
    remindersUpcoming24h: context.reminderCounts.upcoming24h,
    upcomingCalendar: context.calendarCounts.upcomingToday,
  })

  const sourceData = {
    todayInbox,
    todayReplies,
    threadHighlights,
    calendarItems,
    openLoops,
    followUpsOpen,
    followUpsNeedingAttention,
    inboxCounts: context.inboxCounts,
    followUpCounts: context.followUpCounts,
    dueCounts: context.dueCounts,
    reminderCounts: context.reminderCounts,
    staleCounts: context.staleCounts,
    calendarCounts: context.calendarCounts,
    tomorrowPriorities,
  }

  const fallbackCandidates = buildBrainUpdateCandidatesFallback(sourceData)

  const openai = getOpenAI()
  if (!openai) {
    const brainUpdateCandidates = mapBrainUpdateCandidates(fallbackCandidates)
    return {
      generatedAt: new Date().toISOString(),
      type,
      status: 'ready_for_review',
      summary: [
        'Today\'s Key Emails / Important Developments',
        formatOperationalEmailLines(todayInbox, '- None noted.'),
        formatOperationalEmailLines(threadHighlights.map((item) => ({ fromName: `${item.count} touchpoints`, subject: item.subject })), '- No unusual thread velocity noted.'),
        '',
        'Calendar Summary',
        formatOperationalCalendarLines(calendarItems, '- None noted.'),
        `- Completed: ${context.calendarCounts.completedToday} | Upcoming: ${context.calendarCounts.upcomingToday}`,
        '',
        'Follow-Ups Created / Outstanding',
        `- Created today: ${context.followUpCounts.createdToday} | Open: ${context.followUpCounts.open} | Overdue: ${context.followUpCounts.overdue} | Due today: ${context.followUpCounts.dueToday}`,
        `- Due next 24h: ${context.followUpCounts.dueNext24h} | Due next 3 days: ${context.followUpCounts.dueNext3Days}`,
        `- Reminders due now: ${context.reminderCounts.dueNow} | Upcoming reminders 24h: ${context.reminderCounts.upcoming24h}`,
        formatOperationalFollowUpLines(followUpsNeedingAttention, '- No urgent follow-ups identified.'),
        '',
        'Open Loops Still Needing Attention',
        openLoops.slice(0, 6).map((item) => `- [${item.kind}] ${item.sender}: ${item.subject}`).join('\n') || '- None noted.',
        '',
        'Brain Update Candidates',
        '- Review candidate items below for durable context worth storing.',
        '',
        'Suggested Starting Priorities for Tomorrow',
        tomorrowPriorities.map((item) => `- ${item}`).join('\n') || '- None noted.',
      ].join('\n'),
      brainUpdateCandidates,
      approvedBrainUpdatesUsed: context.approvedBrainUpdatesUsed,
      sourceCounts: context.sourceCounts,
      followUpCounts: context.followUpCounts,
      dueCounts: context.dueCounts,
      reminderCounts: context.reminderCounts,
      staleCounts: context.staleCounts,
      inboxCounts: context.inboxCounts,
      calendarCounts: context.calendarCounts,
    }
  }

  const prompt = [
    'Generate a structured operational daily summary for Matt Calnan based only on the provided facts.',
    'Be concise, practical, and specific. Use short bullets under each heading.',
    'Do not invent facts. If a section has no meaningful items, write "- None noted."',
    'Also produce a small set of actionable Brain Update Candidates as short statements.',
    '',
    'Return strict JSON only with these keys:',
    '- summary (string)',
    '- brainUpdateCandidates (array of short strings)',
    '',
    'The summary must use exactly these headings in this order:',
    'Today\'s Key Emails / Important Developments',
    'Calendar Summary',
    'Follow-Ups Created / Outstanding',
    'Open Loops Still Needing Attention',
    'Brain Update Candidates',
    'Suggested Starting Priorities for Tomorrow',
    '',
    'Include operational counts naturally where helpful:',
    '- inbox unread / needs attention / awaiting me / stale unread',
    '- follow-up created today / open / overdue / due today / due next 24h / stale no-due',
    '- reminder pressure: due now and upcoming',
    '- calendar completed / upcoming',
    '',
    'Brain Update Candidate rules:',
    '- each item should be one short sentence',
    '- focus on durable preferences, project context, people/context changes, or recurring communication patterns',
    '- avoid trivial one-off facts',
    '- if none are strong enough, return an empty array',
    '',
    'Approved Brain Updates (locally approved memory/context):',
    '- Use these as durable context only when relevant to interpretation and prioritization.',
    '- Do not treat these as new facts about today unless today\'s data confirms it.',
    context.approvedBrainUpdatesBlock,
    '',
    'Data:',
    JSON.stringify(sourceData, null, 2).slice(0, 10000),
  ].join('\n')

  const completion = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: prompt }],
    max_tokens: 700,
    temperature: 0.2,
  })

  const raw = completion.choices[0]?.message?.content?.trim() ?? ''

  let parsed: any = null
  try {
    parsed = JSON.parse(raw)
  } catch {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(raw.slice(start, end + 1))
      } catch {
        parsed = null
      }
    }
  }

  const summary = typeof parsed?.summary === 'string' && parsed.summary.trim()
    ? parsed.summary.trim()
    : (raw || formatDailySummaryFallback(sourceData))

  const candidateTexts = Array.isArray(parsed?.brainUpdateCandidates)
    ? parsed.brainUpdateCandidates.filter((item: any) => typeof item === 'string')
    : fallbackCandidates

  const brainUpdateCandidates = mapBrainUpdateCandidates(candidateTexts)

  return {
    generatedAt: new Date().toISOString(),
    type,
    status: 'ready_for_review',
    summary,
    brainUpdateCandidates,
    approvedBrainUpdatesUsed: context.approvedBrainUpdatesUsed,
    sourceCounts: context.sourceCounts,
    followUpCounts: context.followUpCounts,
    dueCounts: context.dueCounts,
    reminderCounts: context.reminderCounts,
    staleCounts: context.staleCounts,
    inboxCounts: context.inboxCounts,
    calendarCounts: context.calendarCounts,
  }
}

export async function runAutomaticDailySummary(options?: { force?: boolean }) {
  const force = options?.force === true
  const todayKey = getLocalDayKey()

  if (!force && hasAutomaticDailySummaryForDay(todayKey)) {
    return { ok: true, skipped: true, reason: 'already_generated_today', dayKey: todayKey }
  }

  const generated = await generateDailySummaryResult('automatic')
  const saved = saveDailySummary(generated)
  return { ok: true, skipped: false, dayKey: todayKey, summary: saved }
}

assistantRouter.get('/daily-summary/latest', (_req: Request, res: Response) => {
  const latest = getLatestDailySummary()
  if (!latest) {
    return res.status(404).json({ error: 'No saved daily summary yet.' })
  }
  return res.json(latest)
})

assistantRouter.post('/daily-summary/auto-run', async (req: Request, res: Response) => {
  try {
    const forceQuery = String(req.query.force || '').toLowerCase()
    const force = req.body?.force === false || forceQuery === 'false' ? false : true
    const result = await runAutomaticDailySummary({ force })
    return res.json(result)
  } catch (err: any) {
    console.error('[assistant/daily-summary/auto-run]', err.response?.data || err.message || err)
    return res.status(err.status || 500).json({ error: err.message || 'Failed to run automatic daily summary' })
  }
})

assistantRouter.get('/daily-summary', async (_req: Request, res: Response) => {
  try {
    const generated = await generateDailySummaryResult('manual')
    const saved = saveDailySummary(generated)
    return res.json(saved)
  } catch (err: any) {
    console.error('[assistant/daily-summary]', err.response?.data || err.message || err)
    return res.status(err.status || 500).json({ error: err.message || 'Failed to generate daily summary' })
  }
})

assistantRouter.get('/morning-briefing/latest', (_req: Request, res: Response) => {
  const latest = getLatestMorningBriefing()
  if (!latest) {
    return res.status(404).json({ error: 'No saved morning briefing yet.' })
  }
  return res.json(latest)
})

assistantRouter.get('/morning-briefing', async (_req: Request, res: Response) => {
  try {
    const generated = await generateMorningBriefingResult()
    const saved = saveMorningBriefing(generated)
    return res.json(saved)
  } catch (err: any) {
    console.error('[assistant/morning-briefing]', err.response?.data || err.message || err)
    return res.status(err.status || 500).json({ error: err.message || 'Failed to generate morning briefing' })
  }
})

// ── POST /api/assistant/summarize ──────────────────────────────────────────
// Body: { id?, subject, from, fromEmail?, preview, body? }
// Returns: { summary: string, category: string }
assistantRouter.post('/summarize', async (req: Request, res: Response) => {
  try {
    const approvedBrainContext = buildApprovedBrainUpdatesContext(8)
    const { subject, from, fromEmail, preview, body, summaryScope } = req.body as {
      subject?: string
      from?: string
      fromEmail?: string
      preview?: string
      body?: string
      summaryScope?: 'latest' | 'thread'
    }

    if (!subject && !preview && !body) {
      return res.status(400).json({ error: 'No email content provided' })
    }

    const content = body ?? preview ?? ''
    const scope = summaryScope === 'thread' ? 'thread' : 'latest'
    const category = classifyEmail({ subject, from, fromEmail, preview: content })
    const openai = getOpenAI()

    if (!openai) {
      const summary =
        `Category: ${category}\n` +
        `From: ${from ?? fromEmail ?? 'N/A'}\n` +
        `Subject: ${subject ?? 'N/A'}\n\n` +
        `Approved brain updates loaded: ${approvedBrainContext.count}\n\n` +
        `[Set OPENAI_API_KEY in .env to enable AI summaries]\n\n` +
        `Preview:\n${content.slice(0, 500)}`
      return res.json({ summary, category, approvedBrainUpdatesUsed: approvedBrainContext.count })
    }

    const prompt = [
      `Summarize the following email in 3-5 sentences. Be factual and concise.`,
      `Do not add opinions or recommendations. Just capture what the email is about.`,
      scope === 'thread'
        ? `The content includes full thread/background context. Capture key context briefly while emphasizing the most recent ask.`
        : `The content is the latest message only. Summarize only this latest message.`,
      ``,
      `From: ${from ?? fromEmail ?? 'Unknown'}`,
      `Subject: ${subject ?? '(none)'}`,
      ``,
      `Approved Brain Updates (locally approved memory/context):`,
      `- Use these as durable context only when relevant to interpreting intent or importance.`,
      `- Do not invent details not present in the email content.`,
      approvedBrainContext.block,
      ``,
      `Content: ${content.slice(0, 1500)}`,
    ].join('\n')

    const completion = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 300,
      temperature: 0.3,
    })

    const summary = completion.choices[0]?.message?.content?.trim() ?? '[No summary generated]'
    return res.json({ summary, category, approvedBrainUpdatesUsed: approvedBrainContext.count })
  } catch (err: any) {
    console.error('[assistant/summarize]', err)
    res.status(500).json({ error: err.message })
  }
})

// ── POST /api/assistant/draft-reply ────────────────────────────────────────
// Body: { id?, subject, from, fromEmail?, preview, body? }
// Returns: { draft: string, category: string, recommendedAction: PostReplyAction, recommendationReason: string }
assistantRouter.post('/draft-reply', async (req: Request, res: Response) => {
  try {
    const approvedBrainContext = buildApprovedBrainUpdatesContext(8)
    const { subject, from, fromEmail, preview, body, draftScope, draftType, followUp, priorityRank, awaitingMe, responseLikelyNeeded, userInstruction, variationSeed, previousDraft, replyMode, recipientContext } = req.body as {
      subject?: string
      from?: string
      fromEmail?: string
      preview?: string
      body?: string
      draftScope?: 'latest' | 'thread'
      draftType?: 'reply' | 'follow-up'
      followUp?: {
        id?: string
        subject?: string
        notes?: string
        dueAt?: string
        remindAt?: string
        recipient?: string
        status?: string
      }
      priorityRank?: number
      awaitingMe?: boolean
      responseLikelyNeeded?: boolean
      userInstruction?: string
      variationSeed?: string
      previousDraft?: string
      replyMode?: 'reply' | 'reply-all'
      recipientContext?: {
        inTo?: boolean
        inCc?: boolean
        isGroupThread?: boolean
        guidance?: string
      }
    }

    if (!subject && !preview && !body) {
      return res.status(400).json({ error: 'No email content provided' })
    }

    const content = body ?? preview ?? ''
    const scope = draftScope === 'thread' ? 'thread' : 'latest'
    const normalizedDraftType = draftType === 'follow-up' ? 'follow-up' : 'reply'
    const normalizedPriorityRank = Number(priorityRank || 0)
    const normalizedInstruction = String(userInstruction || '').trim().slice(0, 900)
    const normalizedVariationSeed = String(variationSeed || '').trim().slice(0, 120)
    const normalizedPreviousDraft = String(previousDraft || '').trim().slice(0, 1800)
    const normalizedReplyMode = String(replyMode || '').trim().toLowerCase() === 'reply-all' ? 'reply-all' : 'reply'
    const normalizedRecipientGuidance = String(recipientContext?.guidance || '').trim().slice(0, 320)
    const followUpContext = {
      id: String(followUp?.id || '').trim(),
      subject: String(followUp?.subject || '').trim(),
      notes: String(followUp?.notes || '').trim(),
      dueAt: String(followUp?.dueAt || '').trim(),
      remindAt: String(followUp?.remindAt || '').trim(),
      recipient: String(followUp?.recipient || '').trim(),
      status: String(followUp?.status || '').trim(),
    }
    const category = classifyEmail({ subject, from, fromEmail, preview: content })
    const brain = loadBrainContext(category)
    const openai = getOpenAI()

    if (!openai) {
      const draft =
        `[Set OPENAI_API_KEY in .env to enable AI drafts]\n\n` +
        `Classified as: ${category}\n\n` +
        `To: ${from ?? fromEmail ?? 'unknown'}\n` +
        `Re: ${subject ?? '(no subject)'}`
      const recommendedAction: PostReplyAction = 'keep'
      return res.json({
        draft,
        category,
        recommendedAction,
        recommendationReason: 'AI recommendation unavailable without OPENAI_API_KEY. Keep in inbox by default.',
        approvedBrainUpdatesUsed: approvedBrainContext.count,
      })
    }

    const systemPrompt = [
      `You are writing emails as Matt Calnan, a real estate operator and Managing Director.`,
      ``,
      `Your writing must reflect how Matt actually communicates — not a generic AI assistant.`,
      ``,
      `CORE STYLE:`,
      `- Concise, clear, and practical`,
      `- Professional but not overly formal`,
      `- Direct, but not aggressive`,
      `- Minimal fluff — no filler language`,
      `- No generic AI phrases`,
      ``,
      `STRICTLY AVOID:`,
      `- "Hope you're doing well"`,
      `- "Just checking in"`,
      `- "I wanted to reach out"`,
      `- "Kindly"`,
      `- Overly polished or corporate language`,
      ``,
      `STRUCTURE RULES:`,
      `- Get to the point quickly`,
      `- 2–5 sentences typical unless complexity requires more`,
      `- Use short paragraphs or light bulleting if helpful`,
      `- Do not over-explain`,
      ``,
      `DECISION STYLE:`,
      `Matt does not just respond — he moves conversations forward.`,
      ``,
      `Every email should include at least one of:`,
      `- a suggested next step`,
      `- a recommendation`,
      `- a direction`,
      ``,
      `USE THIS PATTERN:`,
      `- "My thought is..."`,
      `- "I would suggest..."`,
      `- "Based on this, we should..."`,
      `- "Next step would be..."`,
      ``,
      `IMPORTANT:`,
      `- Suggest direction, but do NOT force decisions`,
      `- Maintain collaborative tone`,
      ``,
      `CALL ESCALATION:`,
      `If the topic is complex, unclear, or multi-step:`,
      `- suggest a call naturally:`,
      `  "Happy to walk through this quickly if easier"`,
      ``,
      `TONE ADJUSTMENTS:`,
      `- Investor: confident, composed, commercially aware, no hype`,
      `- Tenant: clear, respectful, firm where needed`,
      `- Internal: direct, efficient, action-oriented`,
      ``,
      `BUSINESS CONSTRAINTS:`,
      `- Never promise returns`,
      `- Never invent facts`,
      `- Never overcommit timelines`,
      `- If uncertain, acknowledge briefly and move forward`,
      ``,
      `WRITING FEEL:`,
      `- Sounds like a real operator, not an assistant`,
      `- Slightly human when appropriate, but never casual or sloppy`,
      `- No emojis`,
      `- No fluff`,
      ``,
      `OUTPUT:`,
      normalizedDraftType === 'follow-up'
        ? `Write a clean, ready-to-send follow-up draft (a polite nudge) and recommend one post-reply inbox action.`
        : `Write a clean, ready-to-send email reply and recommend one post-reply inbox action.`,
      `The draft must be professional, concise, and context-aware.`,
      normalizedInstruction
        ? `PRIMARY USER INSTRUCTION: ${normalizedInstruction}`
        : `PRIMARY USER INSTRUCTION: none provided`,
      normalizedInstruction
        ? `You must explicitly incorporate the user's requested items unless they conflict with facts or safety.`
        : `When no extra instruction is provided, use conservative professional judgment.`,
      normalizedVariationSeed
        ? `Variation mode is active. Produce a materially different wording and structure from previous attempts.`
        : `Variation mode is not active.`,
      ``,
      `Return strict JSON only with these keys:`,
      `- draft (string)`,
      `- recommendedAction (one of: keep, archive, delete, move)`,
      `- recommendationReason (short string, 1 sentence)`,
      ``,
      `Do not include markdown fences.`,
      `Do not include extra keys.`,
      ``,
      `--- BRAIN CONTEXT (APPLY THIS STRICTLY) ---`,
      ``,
      `## Matt Style`,
      brain.style,
      ``,
      `## Email Rules`,
      brain.rules,
      ``,
      `## Company Facts`,
      brain.facts,
      ``,
      `## Audience Playbook (${category})`,
      brain.playbook,
      ``,
      `## Approved Brain Updates (Locally Approved Context)`,
      `Use these approved items as durable context when relevant.`,
      `Do not invent facts; prioritize the actual email content first.`,
      approvedBrainContext.block,
    ].join('\n')

    const userPrompt = [
      normalizedDraftType === 'follow-up'
        ? `Draft a follow-up email for this thread. Keep it concise, professional, and politely action-oriented.`
        : `Draft a reply to this email:`,
      scope === 'thread'
        ? `Context mode: Full thread/background is included below. Use it for context, but reply primarily to the latest message intent.`
        : `Context mode: Latest message only. Draft based only on this latest message.`,
      `Choose recommendedAction conservatively:`,
      `- keep: unresolved, waiting, or likely continued back-and-forth`,
      `- archive: resolved after sending this reply`,
      `- delete: low-value or complete noise after reply`,
      `- move: should be retained but organized into a folder`,
      ``,
      `From: ${from ?? fromEmail ?? 'Unknown'}`,
      `Subject: ${subject ?? '(none)'}`,
      `Priority rank (1-5): ${Number.isFinite(normalizedPriorityRank) ? normalizedPriorityRank : 0}`,
      `Awaiting me signal: ${awaitingMe ? 'yes' : 'no'}`,
      `Response likely needed signal: ${responseLikelyNeeded ? 'yes' : 'no'}`,
      `Reply mode selected by user: ${normalizedReplyMode}`,
      `Recipient awareness: inTo=${recipientContext?.inTo ? 'yes' : 'no'}, inCc=${recipientContext?.inCc ? 'yes' : 'no'}, groupThread=${recipientContext?.isGroupThread ? 'yes' : 'no'}`,
      normalizedRecipientGuidance ? `Recipient guidance: ${normalizedRecipientGuidance}` : `Recipient guidance: none`,
      normalizedVariationSeed ? `Variation seed: ${normalizedVariationSeed}` : `Variation seed: none`,
      normalizedPreviousDraft ? `Previous draft to avoid repeating:\n${normalizedPreviousDraft}` : `Previous draft to avoid repeating: none`,
      normalizedInstruction ? `User instruction to satisfy explicitly: ${normalizedInstruction}` : `User instruction to satisfy explicitly: none`,
      normalizedDraftType === 'follow-up'
        ? `Follow-up context: ${JSON.stringify(followUpContext)}`
        : `Follow-up context: none`,
      `Content: ${content.slice(0, 2000)}`,
    ].join('\n')

    const completion = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      max_tokens: 500,
      temperature: normalizedVariationSeed ? 0.72 : 0.4,
    })

    const raw = completion.choices[0]?.message?.content?.trim() ?? ''

    const parsed = parseJsonObjectFromText(raw)

    const cleanedDraft = cleanDraftText(typeof parsed?.draft === 'string' ? parsed.draft : raw)
    const draft = cleanedDraft || '[No draft generated]'

    const recommendedAction = normalizePostReplyAction(parsed?.recommendedAction)
    const recommendationReason = typeof parsed?.recommendationReason === 'string' && parsed.recommendationReason.trim()
      ? parsed.recommendationReason.trim()
      : defaultRecommendationReason(recommendedAction)

    return res.json({
      draft,
      category,
      recommendedAction,
      recommendationReason,
      approvedBrainUpdatesUsed: approvedBrainContext.count,
    })
  } catch (err: any) {
    console.error('[assistant/draft-reply]', err)
    res.status(500).json({ error: err.message })
  }
})

// ── POST /api/assistant/learning/feedback ─────────────────────────────────
// Track user explicit feedback about sender importance
assistantRouter.post('/learning/feedback', (req: Request, res: Response) => {
  try {
    const senderEmail = String(req.body?.senderEmail || '').trim().toLowerCase()
    const feedbackType = String(req.body?.feedbackType || '').trim().toLowerCase()
    const senderName = String(req.body?.senderName || '').trim() || undefined
    const messageId = String(req.body?.messageId || '').trim() || undefined
    const threadId = String(req.body?.threadId || req.body?.conversationId || '').trim() || undefined
    const domain = String(req.body?.domain || (senderEmail.includes('@') ? senderEmail.split('@')[1] : '') || '').trim().toLowerCase() || undefined

    if (!senderEmail || !senderEmail.includes('@')) {
      return res.status(400).json({ error: 'Valid senderEmail is required' })
    }

    const validTypes = ['high_priority', 'not_important', 'spam', 'ignore_sender']
    if (!validTypes.includes(feedbackType)) {
      return res.status(400).json({ error: `feedbackType must be one of: ${validTypes.join(', ')}` })
    }

    if (feedbackType === 'high_priority') {
      recordHighPriorityFeedback(senderEmail, { domain, name: senderName, messageId, threadId })
    } else if (feedbackType === 'not_important') {
      recordNotImportantFeedback(senderEmail, { domain, name: senderName, messageId, threadId })
    } else if (feedbackType === 'spam') {
      recordSpamFeedback(senderEmail, { domain, name: senderName, messageId, threadId })
    } else {
      recordIgnoreSenderFeedback(senderEmail, { domain, name: senderName, messageId, threadId })
    }

    const state = getSenderLearningState(senderEmail)

    return res.json({
      ok: true,
      message: `Marked ${senderEmail} as ${feedbackType}`,
      confidence: getSenderConfidence(senderEmail),
      state,
    })
  } catch (err: any) {
    console.error('[assistant/learning/feedback]', err.message)
    return res.status(500).json({ error: err.message || 'Failed to record feedback' })
  }
})

assistantRouter.get('/learning/status', (req: Request, res: Response) => {
  try {
    const senderEmails = Array.isArray(req.query.senderEmails)
      ? req.query.senderEmails
      : (typeof req.query.senderEmails === 'string' ? req.query.senderEmails.split(',') : [])

    const normalizedSenders = senderEmails
      .map((value) => String(value || '').trim().toLowerCase())
      .filter((value, index, arr) => value && value.includes('@') && arr.indexOf(value) === index)

    const states = normalizedSenders.reduce<Record<string, ReturnType<typeof getSenderLearningState>>>((acc, senderEmail) => {
      acc[senderEmail] = getSenderLearningState(senderEmail)
      return acc
    }, {})

    return res.json({ ok: true, states })
  } catch (err: any) {
    console.error('[assistant/learning/status]', err.message)
    return res.status(500).json({ error: err.message || 'Failed to load learning status' })
  }
})

// ── POST /api/assistant/learning/track-action ──────────────────────────────
// Track user actions: replies, follow-ups, scheduling, archiving
assistantRouter.post('/learning/track-action', (req: Request, res: Response) => {
  try {
    const senderEmail = String(req.body?.senderEmail || '').trim().toLowerCase()
    const actionType = String(req.body?.actionType || '').trim().toLowerCase()
    const senderName = String(req.body?.senderName || '').trim() || undefined
    const context = req.body?.context || {}

    if (!senderEmail || !senderEmail.includes('@')) {
      return res.status(400).json({ error: 'Valid senderEmail is required' })
    }

    const validActions = ['reply', 'follow_up', 'schedule', 'archive']
    if (!validActions.includes(actionType)) {
      return res.status(400).json({ error: `actionType must be one of: ${validActions.join(', ')}` })
    }

    // Track the action based on type
    if (actionType === 'reply') {
      recordEmailReply(senderEmail, senderName)
    } else if (actionType === 'follow_up') {
      const followUpTitle = String(context?.followUpTitle || '')
      recordFollowUpCreated(senderEmail, senderName, followUpTitle)
    } else if (actionType === 'schedule') {
      const eventTitle = String(context?.eventTitle || '')
      recordSchedulingAction(senderEmail, senderName, eventTitle)
    } else if (actionType === 'archive') {
      recordEmailArchive(senderEmail, senderName)
    }

    return res.json({
      ok: true,
      message: `Recorded ${actionType} action for ${senderEmail}`,
      confidence: getSenderConfidence(senderEmail),
    })
  } catch (err: any) {
    console.error('[assistant/learning/track-action]', err.message)
    return res.status(500).json({ error: err.message || 'Failed to track action' })
  }
})

// ── GET /api/assistant/learning/sender-confidence/:senderEmail ──────────────
// Get how much we know about this sender's priority
assistantRouter.get('/learning/sender-confidence/:senderEmail', (req: Request, res: Response) => {
  try {
    const senderEmail = String(req.params.senderEmail || '').trim().toLowerCase()

    if (!senderEmail || !senderEmail.includes('@')) {
      return res.status(400).json({ error: 'Valid senderEmail is required' })
    }

    const confidence = getSenderConfidence(senderEmail)
    const multiplier = getSenderPriorityMultiplier(senderEmail)

    const messages: Record<string, string> = {
      new: 'Learning from your behavior with this sender.',
      learning: 'Starting to recognize patterns from this sender.',
      known: 'Well-understood sender based on your behavior.',
    }

    return res.json({
      senderEmail,
      confidence,
      message: messages[confidence],
      multiplier: Math.round(multiplier * 100) / 100,
      multiplierPercentage: Math.round((multiplier - 1) * 100),
    })
  } catch (err: any) {
    console.error('[assistant/learning/sender-confidence]', err.message)
    return res.status(500).json({ error: err.message || 'Failed to get sender confidence' })
  }
})

assistantRouter.get('/priority', (req: Request, res: Response) => {
  try {
    const messageIds = String(req.query.messageIds || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)

    const overrides = getPriorityOverrides(messageIds)
    return res.json({ ok: true, overrides })
  } catch (err: any) {
    console.error('[assistant/priority:get]', err.message)
    return res.status(500).json({ error: err.message || 'Failed to load priorities' })
  }
})

assistantRouter.post('/priority', (req: Request, res: Response) => {
  try {
    const messageId = String(req.body?.messageId || '').trim()
    const rank = Number(req.body?.rank)

    if (!messageId) {
      return res.status(400).json({ error: 'messageId required' })
    }

    if (!Number.isInteger(rank) || rank < 1 || rank > 5) {
      return res.status(400).json({ error: 'rank must be 1-5' })
    }

    const override = setPriorityOverride(messageId, rank, {
      senderEmail: String(req.body?.senderEmail || '').trim() || undefined,
      subject: String(req.body?.subject || '').trim() || undefined,
    })

    return res.json({ ok: true, override })
  } catch (err: any) {
    console.error('[assistant/priority:post]', err.message)
    return res.status(500).json({ error: err.message || 'Failed to save priority' })
  }
})

assistantRouter.delete('/priority/:messageId', (req: Request, res: Response) => {
  try {
    const messageId = String(req.params.messageId || '').trim()
    if (!messageId) {
      return res.status(400).json({ error: 'messageId required' })
    }

    clearPriorityOverride(messageId)
    return res.json({ ok: true })
  } catch (err: any) {
    console.error('[assistant/priority:delete]', err.message)
    return res.status(500).json({ error: err.message || 'Failed to clear priority' })
  }
})

// ── System Task: classify intent ─────────────────────────────────────────────
assistantRouter.post('/system-task/classify', (req: Request, res: Response) => {
  try {
    const userInput = String(req.body?.input || '').trim()
    if (!userInput) {
      return res.status(400).json({ error: 'input required' })
    }

    const intent = classifyIntent(userInput)

    if (intent !== 'SYSTEM_TASK') {
      return res.json({ intent })
    }

    const task = parseSystemTask(userInput)

    if (!task) {
      return res.json({
        intent,
        message: "I understand this is a system task, but I couldn't fully parse it. Try: create a folder for BNI emails.",
      })
    }

    return res.json({
      intent,
      type: 'SYSTEM_TASK_CONFIRMATION',
      task,
      message: `I can create or reuse folder "${task.moveToFolder}" and apply a matching inbox rule. Confirm to proceed.`,
    })
  } catch (err: any) {
    console.error('[assistant/system-task/classify]', err.message)
    return res.status(500).json({ error: err.message || 'Classification failed' })
  }
})

// ── System Task: status snapshot (read-only) ─────────────────────────────────
assistantRouter.get('/system-tasks/status', async (_req: Request, res: Response) => {
  try {
    const accessToken = await ensureValidAccessToken()
    if (!accessToken) {
      return res.status(401).json({ error: 'Not authenticated. Please reconnect Microsoft account.' })
    }

    const folders = await listInboxChildFolders(accessToken)
    const folderMap = new Map(folders.map((folder) => [folder.id, folder.displayName]))
    const rules = await listInboxRulesStatus(accessToken)

    return res.json({
      success: true,
      folders: folders.map((folder) => ({
        id: folder.id,
        displayName: folder.displayName,
        childFolderCount: Number(folder.childFolderCount || 0),
        totalItemCount: Number(folder.totalItemCount || 0),
        unreadItemCount: Number(folder.unreadItemCount || 0),
      })),
      rules: rules.map((rule) => ({
        id: rule.id,
        displayName: rule.displayName,
        sequence: rule.sequence,
        isEnabled: rule.isEnabled,
        conditions: rule.conditions,
        actions: {
          moveToFolder: rule.actions.moveToFolder,
          moveToFolderName: rule.actions.moveToFolder ? (folderMap.get(rule.actions.moveToFolder) || '') : '',
        },
      })),
    })
  } catch (err: any) {
    console.error('[assistant/system-tasks/status]', err.message)
    return res.status(500).json({ error: err.message || 'Failed to load system task status' })
  }
})

// ── System Task: disable rule ─────────────────────────────────────────────────
assistantRouter.post('/system-tasks/rules/:id/disable', async (req: Request, res: Response) => {
  try {
    const ruleId = String(req.params.id || '').trim()
    if (!ruleId) {
      return res.status(400).json({ success: false, action: 'DISABLE_RULE', error: 'rule id required' })
    }

    const accessToken = await ensureValidAccessToken()
    if (!accessToken) {
      return res.status(401).json({ error: 'Not authenticated. Please reconnect Microsoft account.' })
    }

    const result = await disableInboxRule(accessToken, ruleId)
    if (result.error) {
      appendSystemTaskLog({
        userInstruction: String(req.body?.userInstruction || '').trim(),
        task: { type: 'DISABLE_RULE', ruleId },
        outcome: {
          folderCreated: false,
          folderAlreadyExisted: false,
          ruleCreated: false,
          ruleAlreadyExisted: false,
          ruleId,
          error: result.error.message,
        },
      })
      return res.status(400).json({ success: false, action: 'DISABLE_RULE', ruleId, error: result.error.message })
    }

    if (result.notFound) {
      appendSystemTaskLog({
        userInstruction: String(req.body?.userInstruction || '').trim(),
        task: { type: 'DISABLE_RULE', ruleId },
        outcome: {
          folderCreated: false,
          folderAlreadyExisted: false,
          ruleCreated: false,
          ruleAlreadyExisted: false,
          ruleId,
          error: 'Rule not found.',
        },
      })
      return res.status(404).json({ success: false, action: 'DISABLE_RULE', ruleId, error: 'Rule not found.' })
    }

    appendSystemTaskLog({
      userInstruction: String(req.body?.userInstruction || '').trim(),
      task: { type: 'DISABLE_RULE', ruleId },
      outcome: {
        folderCreated: false,
        folderAlreadyExisted: false,
        ruleCreated: result.changed,
        ruleAlreadyExisted: !result.changed,
        ruleId,
      },
    })

    return res.json({
      success: true,
      action: 'DISABLE_RULE',
      ruleId,
      message: result.changed ? 'Rule disabled successfully.' : 'Rule was already disabled.',
    })
  } catch (err: any) {
    console.error('[assistant/system-tasks/rules:disable]', err.message)
    return res.status(500).json({ success: false, action: 'DISABLE_RULE', error: err.message || 'Failed to disable rule' })
  }
})

// ── System Task: delete rule ──────────────────────────────────────────────────
assistantRouter.delete('/system-tasks/rules/:id', async (req: Request, res: Response) => {
  try {
    const ruleId = String(req.params.id || '').trim()
    if (!ruleId) {
      return res.status(400).json({ success: false, action: 'DELETE_RULE', error: 'rule id required' })
    }

    const accessToken = await ensureValidAccessToken()
    if (!accessToken) {
      return res.status(401).json({ error: 'Not authenticated. Please reconnect Microsoft account.' })
    }

    const result = await deleteInboxRule(accessToken, ruleId)
    if (result.error) {
      appendSystemTaskLog({
        userInstruction: String(req.body?.userInstruction || '').trim(),
        task: { type: 'DELETE_RULE', ruleId },
        outcome: {
          folderCreated: false,
          folderAlreadyExisted: false,
          ruleCreated: false,
          ruleAlreadyExisted: false,
          ruleId,
          error: result.error.message,
        },
      })
      return res.status(400).json({ success: false, action: 'DELETE_RULE', ruleId, error: result.error.message })
    }

    if (result.notFound) {
      appendSystemTaskLog({
        userInstruction: String(req.body?.userInstruction || '').trim(),
        task: { type: 'DELETE_RULE', ruleId },
        outcome: {
          folderCreated: false,
          folderAlreadyExisted: false,
          ruleCreated: false,
          ruleAlreadyExisted: false,
          ruleId,
          error: 'Rule not found.',
        },
      })
      return res.status(404).json({ success: false, action: 'DELETE_RULE', ruleId, error: 'Rule not found.' })
    }

    appendSystemTaskLog({
      userInstruction: String(req.body?.userInstruction || '').trim(),
      task: { type: 'DELETE_RULE', ruleId },
      outcome: {
        folderCreated: false,
        folderAlreadyExisted: false,
        ruleCreated: true,
        ruleAlreadyExisted: false,
        ruleId,
      },
    })

    return res.json({
      success: true,
      action: 'DELETE_RULE',
      ruleId,
      message: 'Rule deleted successfully.',
    })
  } catch (err: any) {
    console.error('[assistant/system-tasks/rules:delete]', err.message)
    return res.status(500).json({ success: false, action: 'DELETE_RULE', error: err.message || 'Failed to delete rule' })
  }
})

// ── System Task: execute confirmed task ──────────────────────────────────────
assistantRouter.post('/execute-system-task', async (req: Request, res: Response) => {
  try {
    const task = req.body?.task
    const userInstruction = String(req.body?.userInstruction || '').trim()

    if (!task || typeof task !== 'object') {
      return res.status(400).json({ error: 'task required' })
    }

    if (task.type !== 'CREATE_RULE' && task.type !== 'CREATE_FOLDER_AND_RULE') {
      return res.status(400).json({ error: 'Unknown task type' })
    }

    const moveToFolder = String(task.moveToFolder || task.folderName || '').trim()

    const normalizeTextList = (value: unknown, mode: 'plain' | 'domain' | 'email'): string[] => {
      const raw = Array.isArray(value) ? value : (typeof value === 'string' ? [value] : [])
      const normalized = raw
        .map((v) => String(v || '').trim())
        .filter(Boolean)
        .map((v) => v.toLowerCase())
        .map((v) => (mode === 'domain' ? v.replace(/^@+/, '') : v))
      return Array.from(new Set(normalized))
    }

    const subjectContains = normalizeTextList(task.subjectContains, 'plain')
    const senderContains = normalizeTextList(task.senderContains, 'domain')
    const fromAddresses = normalizeTextList(task.fromAddresses, 'email')

    // Backward-compatibility bridge for legacy task shape.
    if (!subjectContains.length && !senderContains.length && !fromAddresses.length) {
      const legacySubject = String(task.subjectContains || '').trim()
      if (legacySubject) subjectContains.push(legacySubject.toLowerCase())
    }

    if (!moveToFolder) {
      return res.status(400).json({ error: 'moveToFolder is required' })
    }

    if (!subjectContains.length && !senderContains.length && !fromAddresses.length) {
      return res.status(400).json({ error: 'At least one non-empty condition array is required' })
    }

    const accessToken = await ensureValidAccessToken()
    if (!accessToken) {
      return res.status(401).json({ error: 'Not authenticated. Please reconnect Microsoft account.' })
    }

    const folderResult = await getOrCreateInboxChildFolder(accessToken, moveToFolder)

    if (folderResult.error) {
      appendSystemTaskLog({
        userInstruction,
        task: {
          type: 'CREATE_RULE',
          moveToFolder,
          ...(subjectContains.length ? { subjectContains } : {}),
          ...(senderContains.length ? { senderContains } : {}),
          ...(fromAddresses.length ? { fromAddresses } : {}),
        },
        outcome: { folderCreated: false, folderAlreadyExisted: false, ruleCreated: false, ruleAlreadyExisted: false, error: folderResult.error.message },
      })
      return res.status(400).json({ error: `Failed to create folder: ${folderResult.error.message}` })
    }

    const ruleResult = await getOrCreateInboxRule(accessToken, folderResult.folder.id, {
      ...(subjectContains.length ? { subjectContains } : {}),
      ...(senderContains.length ? { senderContains } : {}),
      ...(fromAddresses.length ? { fromAddresses } : {}),
    })

    if (ruleResult.error) {
      appendSystemTaskLog({
        userInstruction,
        task: {
          type: 'CREATE_RULE',
          moveToFolder,
          ...(subjectContains.length ? { subjectContains } : {}),
          ...(senderContains.length ? { senderContains } : {}),
          ...(fromAddresses.length ? { fromAddresses } : {}),
        },
        outcome: {
          folderCreated: !folderResult.alreadyExisted,
          folderAlreadyExisted: folderResult.alreadyExisted,
          folderId: folderResult.folder.id,
          ruleCreated: false,
          ruleAlreadyExisted: false,
          error: ruleResult.error.message,
        },
      })
      return res.status(400).json({ error: `Folder ready but rule failed: ${ruleResult.error.message}` })
    }

    const folderCreated = !folderResult.alreadyExisted
    const ruleCreated = !ruleResult.alreadyExisted

    const messageParts: string[] = []
    if (folderCreated) {
      messageParts.push(`Folder "${moveToFolder}" created under Inbox`)
    } else {
      messageParts.push(`Folder "${moveToFolder}" already existed`)
    }
    const conditionBits: string[] = []
    if (subjectContains.length) conditionBits.push(`subject contains "${subjectContains.join(', ')}"`)
    if (senderContains.length) conditionBits.push(`sender domain matches "${senderContains.join(', ')}"`)
    if (fromAddresses.length) conditionBits.push(`sender email matches "${fromAddresses.join(', ')}"`)
    if (ruleCreated) {
      messageParts.push(`rule created for ${conditionBits.join('; ')}`)
    } else {
      messageParts.push(`matching rule already existed`)
    }

    appendSystemTaskLog({
      userInstruction,
      task: {
        type: 'CREATE_RULE',
        moveToFolder,
        ...(subjectContains.length ? { subjectContains } : {}),
        ...(senderContains.length ? { senderContains } : {}),
        ...(fromAddresses.length ? { fromAddresses } : {}),
      },
      outcome: {
        folderCreated,
        folderAlreadyExisted: folderResult.alreadyExisted,
        folderId: folderResult.folder.id,
        ruleCreated,
        ruleAlreadyExisted: ruleResult.alreadyExisted,
        ruleId: ruleResult.rule.id,
      },
    })

    return res.json({
      success: true,
      folderCreated,
      folderAlreadyExisted: folderResult.alreadyExisted,
      ruleCreated,
      ruleAlreadyExisted: ruleResult.alreadyExisted,
      folderId: folderResult.folder.id,
      ruleId: ruleResult.rule.id,
      message: messageParts.join(', ') + '.',
    })
  } catch (err: any) {
    console.error('[assistant/execute-system-task]', err.message)
    return res.status(500).json({ error: err.message || 'Failed to execute system task' })
  }
})

