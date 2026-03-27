import * as fs from 'fs'
import * as path from 'path'
import { resolveWritableDataFile } from './runtimePaths'

const LEARNING_DB_PATH = resolveWritableDataFile('learning-model.json')

export type LearningFeedbackType = 'high_priority' | 'not_important' | 'spam' | 'ignore_sender'

export interface SenderSignal {
  email: string
  domain?: string
  name?: string
  replyCount: number
  followUpCount: number
  scheduleCount: number
  archiveCount: number
  highPriorityCount: number
  notImportantCount: number
  spamCount: number
  ignoreSenderCount: number
  lastInteractionAt: string
  firstSeenAt: string
}

export interface FeedbackRecord {
  id: string
  senderEmail: string
  domain?: string
  feedbackType: LearningFeedbackType
  timestamp: string
  messageId?: string
  threadId?: string
}

export interface KeywordPattern {
  keyword: string
  frequencyInFollowUps: number
  frequencyInSchedules: number
  lastSeenAt: string
}

export interface LearningModel {
  version: string
  createdAt: string
  lastUpdatedAt: string
  senderSignals: Record<string, SenderSignal>
  feedbackHistory: FeedbackRecord[]
  keywords: Record<string, KeywordPattern>
  actionCounts: {
    totalReplies: number
    totalFollowUpsCreated: number
    totalSchedulesCreated: number
    totalArchives: number
    totalHighPriorityFeedback: number
    totalNotImportantFeedback: number
    totalSpamFeedback: number
    totalIgnoreSenderFeedback: number
  }
}

function getEmailDomain(email: string): string {
  const normalized = String(email || '').trim().toLowerCase()
  if (!normalized.includes('@')) return ''
  return normalized.split('@')[1] || ''
}

function normalizeSenderSignal(raw: any, email: string): SenderSignal {
  const now = new Date().toISOString()
  const normalizedEmail = String(raw?.email || email || '').trim().toLowerCase()
  return {
    email: normalizedEmail,
    domain: String(raw?.domain || getEmailDomain(normalizedEmail) || '').trim().toLowerCase() || undefined,
    name: typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined,
    replyCount: Number(raw?.replyCount || 0),
    followUpCount: Number(raw?.followUpCount || 0),
    scheduleCount: Number(raw?.scheduleCount || 0),
    archiveCount: Number(raw?.archiveCount || 0),
    highPriorityCount: Number(raw?.highPriorityCount || 0),
    notImportantCount: Number(raw?.notImportantCount || 0),
    spamCount: Number(raw?.spamCount || 0),
    ignoreSenderCount: Number(raw?.ignoreSenderCount || 0),
    firstSeenAt: typeof raw?.firstSeenAt === 'string' && raw.firstSeenAt ? raw.firstSeenAt : now,
    lastInteractionAt: typeof raw?.lastInteractionAt === 'string' && raw.lastInteractionAt ? raw.lastInteractionAt : now,
  }
}

function normalizeFeedbackRecord(raw: any, index: number): FeedbackRecord | null {
  const senderEmail = String(raw?.senderEmail || '').trim().toLowerCase()
  const feedbackType = String(raw?.feedbackType || '').trim().toLowerCase() as LearningFeedbackType
  if (!senderEmail || !senderEmail.includes('@')) return null
  if (!['high_priority', 'not_important', 'spam', 'ignore_sender'].includes(feedbackType)) return null

  return {
    id: typeof raw?.id === 'string' && raw.id.trim() ? raw.id.trim() : `feedback_${index + 1}`,
    senderEmail,
    domain: String(raw?.domain || getEmailDomain(senderEmail) || '').trim().toLowerCase() || undefined,
    feedbackType,
    timestamp: typeof raw?.timestamp === 'string' && raw.timestamp ? raw.timestamp : new Date().toISOString(),
    messageId: typeof raw?.messageId === 'string' && raw.messageId.trim() ? raw.messageId.trim() : undefined,
    threadId: typeof raw?.threadId === 'string' && raw.threadId.trim() ? raw.threadId.trim() : undefined,
  }
}

function normalizeLearningModel(raw: any): LearningModel {
  const base = getDefaultModel()
  const senderSignals = Object.entries(raw?.senderSignals || {}).reduce<Record<string, SenderSignal>>((acc, entry) => {
    const email = String(entry[0] || '').trim().toLowerCase()
    if (!email) return acc
    acc[email] = normalizeSenderSignal(entry[1], email)
    return acc
  }, {})

  const feedbackHistory = Array.isArray(raw?.feedbackHistory)
    ? raw.feedbackHistory
        .map((item: any, index: number) => normalizeFeedbackRecord(item, index))
        .filter(Boolean) as FeedbackRecord[]
    : []

  return {
    version: typeof raw?.version === 'string' && raw.version ? raw.version : base.version,
    createdAt: typeof raw?.createdAt === 'string' && raw.createdAt ? raw.createdAt : base.createdAt,
    lastUpdatedAt: typeof raw?.lastUpdatedAt === 'string' && raw.lastUpdatedAt ? raw.lastUpdatedAt : base.lastUpdatedAt,
    senderSignals,
    feedbackHistory,
    keywords: raw?.keywords && typeof raw.keywords === 'object' ? raw.keywords : {},
    actionCounts: {
      totalReplies: Number(raw?.actionCounts?.totalReplies || 0),
      totalFollowUpsCreated: Number(raw?.actionCounts?.totalFollowUpsCreated || 0),
      totalSchedulesCreated: Number(raw?.actionCounts?.totalSchedulesCreated || 0),
      totalArchives: Number(raw?.actionCounts?.totalArchives || 0),
      totalHighPriorityFeedback: Number(raw?.actionCounts?.totalHighPriorityFeedback || 0),
      totalNotImportantFeedback: Number(raw?.actionCounts?.totalNotImportantFeedback || 0),
      totalSpamFeedback: Number(raw?.actionCounts?.totalSpamFeedback || 0),
      totalIgnoreSenderFeedback: Number(raw?.actionCounts?.totalIgnoreSenderFeedback || 0),
    },
  }
}

function ensureDataDir() {
  const dataDir = path.dirname(LEARNING_DB_PATH)
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true })
  }
}

function getDefaultModel(): LearningModel {
  return {
    version: '1.0',
    createdAt: new Date().toISOString(),
    lastUpdatedAt: new Date().toISOString(),
    senderSignals: {},
    feedbackHistory: [],
    keywords: {},
    actionCounts: {
      totalReplies: 0,
      totalFollowUpsCreated: 0,
      totalSchedulesCreated: 0,
      totalArchives: 0,
      totalHighPriorityFeedback: 0,
      totalNotImportantFeedback: 0,
      totalSpamFeedback: 0,
      totalIgnoreSenderFeedback: 0,
    },
  }
}

export function loadLearningModel(): LearningModel {
  ensureDataDir()
  if (fs.existsSync(LEARNING_DB_PATH)) {
    try {
      const data = fs.readFileSync(LEARNING_DB_PATH, 'utf-8')
      const model = JSON.parse(data)
      return normalizeLearningModel(model)
    } catch (error) {
      console.error('Failed to load learning model:', error)
      return getDefaultModel()
    }
  }
  return getDefaultModel()
}

export function saveLearningModel(model: LearningModel) {
  ensureDataDir()
  model.lastUpdatedAt = new Date().toISOString()
  try {
    fs.writeFileSync(LEARNING_DB_PATH, JSON.stringify(model, null, 2), 'utf-8')
  } catch (error) {
    console.error('Failed to save learning model:', error)
  }
}

export function recordSenderAction(
  email: string,
  name?: string,
  actionType?: 'reply' | 'follow_up' | 'schedule' | 'archive',
) {
  const model = loadLearningModel()
  const normalizedEmail = email.toLowerCase().trim()

  if (!model.senderSignals[normalizedEmail]) {
    model.senderSignals[normalizedEmail] = {
      email: normalizedEmail,
      domain: getEmailDomain(normalizedEmail) || undefined,
      name,
      replyCount: 0,
      followUpCount: 0,
      scheduleCount: 0,
      archiveCount: 0,
      highPriorityCount: 0,
      notImportantCount: 0,
      spamCount: 0,
      ignoreSenderCount: 0,
      firstSeenAt: new Date().toISOString(),
      lastInteractionAt: new Date().toISOString(),
    }
  }

  const signal = model.senderSignals[normalizedEmail]
  signal.lastInteractionAt = new Date().toISOString()
  signal.domain = signal.domain || getEmailDomain(normalizedEmail) || undefined
  if (name) signal.name = name

  if (actionType === 'reply') {
    signal.replyCount += 1
    model.actionCounts.totalReplies += 1
  } else if (actionType === 'follow_up') {
    signal.followUpCount += 1
    model.actionCounts.totalFollowUpsCreated += 1
  } else if (actionType === 'schedule') {
    signal.scheduleCount += 1
    model.actionCounts.totalSchedulesCreated += 1
  } else if (actionType === 'archive') {
    signal.archiveCount += 1
    model.actionCounts.totalArchives += 1
  }

  saveLearningModel(model)
  return signal
}

export function recordUserFeedback(
  email: string,
  feedbackType: LearningFeedbackType,
  options?: {
    domain?: string
    name?: string
    messageId?: string
    threadId?: string
  },
) {
  const model = loadLearningModel()
  const normalizedEmail = email.toLowerCase().trim()
  const now = new Date().toISOString()
  const domain = String(options?.domain || getEmailDomain(normalizedEmail) || '').trim().toLowerCase()

  if (!model.senderSignals[normalizedEmail]) {
    model.senderSignals[normalizedEmail] = {
      email: normalizedEmail,
      domain: domain || undefined,
      name: options?.name,
      replyCount: 0,
      followUpCount: 0,
      scheduleCount: 0,
      archiveCount: 0,
      highPriorityCount: 0,
      notImportantCount: 0,
      spamCount: 0,
      ignoreSenderCount: 0,
      firstSeenAt: now,
      lastInteractionAt: now,
    }
  }

  const signal = model.senderSignals[normalizedEmail]
  signal.lastInteractionAt = now
  signal.domain = signal.domain || domain || undefined
  if (options?.name) signal.name = options.name

  if (feedbackType === 'high_priority') {
    signal.highPriorityCount += 1
    model.actionCounts.totalHighPriorityFeedback += 1
  } else if (feedbackType === 'not_important') {
    signal.notImportantCount += 1
    model.actionCounts.totalNotImportantFeedback += 1
  } else if (feedbackType === 'spam') {
    signal.spamCount += 1
    model.actionCounts.totalSpamFeedback += 1
  } else if (feedbackType === 'ignore_sender') {
    signal.ignoreSenderCount += 1
    model.actionCounts.totalIgnoreSenderFeedback += 1
  }

  model.feedbackHistory.push({
    id: `feedback_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    senderEmail: normalizedEmail,
    domain: domain || undefined,
    feedbackType,
    timestamp: now,
    messageId: typeof options?.messageId === 'string' && options.messageId.trim() ? options.messageId.trim() : undefined,
    threadId: typeof options?.threadId === 'string' && options.threadId.trim() ? options.threadId.trim() : undefined,
  })

  saveLearningModel(model)
  return signal
}

export function getSenderSignal(email: string): SenderSignal | null {
  const model = loadLearningModel()
  const normalizedEmail = email.toLowerCase().trim()
  return model.senderSignals[normalizedEmail] || null
}

export function trackKeyword(keyword: string, context: 'follow_up' | 'schedule') {
  const model = loadLearningModel()
  const normalized = keyword.toLowerCase().trim().slice(0, 50)

  if (!normalized) return

  if (!model.keywords[normalized]) {
    model.keywords[normalized] = {
      keyword: normalized,
      frequencyInFollowUps: 0,
      frequencyInSchedules: 0,
      lastSeenAt: new Date().toISOString(),
    }
  }

  const kw = model.keywords[normalized]
  if (context === 'follow_up') {
    kw.frequencyInFollowUps += 1
  } else if (context === 'schedule') {
    kw.frequencyInSchedules += 1
  }
  kw.lastSeenAt = new Date().toISOString()

  saveLearningModel(model)
}

export function getTopKeywords(context: 'follow_up' | 'schedule', limit = 10): KeywordPattern[] {
  const model = loadLearningModel()
  const field = context === 'follow_up' ? 'frequencyInFollowUps' : 'frequencyInSchedules'

  return Object.values(model.keywords)
    .filter((kw) => kw[field] > 0)
    .sort((a, b) => b[field] - a[field])
    .slice(0, limit)
}

export function getTopSenders(action: 'reply' | 'follow_up' | 'schedule', limit = 10): SenderSignal[] {
  const model = loadLearningModel()
  const field =
    action === 'reply'
      ? 'replyCount'
      : action === 'follow_up'
        ? 'followUpCount'
        : 'scheduleCount'

  return Object.values(model.senderSignals)
    .filter((s) => s[field] > 0)
    .sort((a, b) => b[field] - a[field])
    .slice(0, limit)
}

export function calculateSenderPriority(email: string): number {
  const signal = getSenderSignal(email)
  if (!signal) return 0

  // Priority algorithm:
  // - High priority feedback: +3 points each
  // - Create follow-up: +2 points each
  // - Schedule action: +2 points each
  // - Reply: +1 point each
  // - Not important feedback: -2 points
  // - Archive: -0.5 points each

  let score = 0
  score += signal.highPriorityCount * 3
  score += signal.followUpCount * 2
  score += signal.scheduleCount * 2
  score += signal.replyCount * 1
  score -= signal.notImportantCount * 2
  score -= signal.spamCount * 5
  score -= signal.ignoreSenderCount * 6
  score -= signal.archiveCount * 0.5

  // Decay old signals (6 months old = 50% weight)
  const ageMs = Date.now() - new Date(signal.lastInteractionAt).getTime()
  const sixMonthsMs = 180 * 24 * 60 * 60 * 1000
  const decayFactor = Math.max(0.1, 1 - ageMs / (sixMonthsMs * 2))

  return score * decayFactor
}

export function getSenderPriorityMultiplier(email: string): number {
  const score = calculateSenderPriority(email)
  // Convert score to a multiplier: 0-5 points = 0x (neutral), 10+ = 1.5x, etc.
  // Linear scale: 0 score = 1.0x, 5 score = 1.25x, 10 score = 1.5x, 20 score = 2.0x
  return Math.max(0.15, Math.min(2.5, 1.0 + score * 0.05))
}

export function clearLearningModel() {
  const model = getDefaultModel()
  saveLearningModel(model)
}
