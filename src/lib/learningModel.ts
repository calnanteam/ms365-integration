import {
  getSenderSignal,
  getSenderPriorityMultiplier,
  recordSenderAction,
  recordUserFeedback,
  trackKeyword,
} from './learningStore'

/**
 * Enhanced scoring system that incorporates learned signals
 * from user behavior (replies, follow-ups, scheduling, archiving)
 * and explicit feedback (high priority, not important).
 *
 * This module works by adjusting base scores with multipliers derived
 * from sender priority signals, rather than replacing core logic.
 */

export interface EnhancedScore {
  baseScore: number
  multiplier: number
  finalScore: number
  confidence: 'low' | 'medium' | 'high'
}

export interface SenderLearningState {
  senderEmail: string
  domain: string
  counts: {
    reply: number
    followUp: number
    schedule: number
    archive: number
    highPriority: number
    notImportant: number
    spam: number
    ignoreSender: number
  }
  confidence: 'new' | 'learning' | 'known'
  priorityMultiplier: number
  priorityScore: number
  isHighPriority: boolean
  isNotImportant: boolean
  isSpam: boolean
  isIgnored: boolean
  needsAttentionAdjustment: number
  awaitingMeAdjustment: number
  rankingAdjustment: number
}

/**
 * Apply learned signals to a base score using sender priority multiplier.
 * Returns enhanced score with confidence indicator.
 */
export function enhanceScoreWithLearning(
  baseScore: number,
  senderEmail: string,
): EnhancedScore {
  const multiplier = getSenderPriorityMultiplier(senderEmail)
  const finalScore = baseScore * multiplier

  // Determine confidence: high if we have strong signal, medium if moderate, low if new
  let confidence: 'low' | 'medium' | 'high' = 'low'
  if (multiplier > 1.3) {
    confidence = 'high'
  } else if (multiplier > 1.05) {
    confidence = 'medium'
  }

  return { baseScore, multiplier, finalScore, confidence }
}

/**
 * Adjust needs attention score when processing an email.
 * Called after initial scoring to factor in learned signals.
 */
export function applyLearningToNeedsAttention(
  email: string,
  baseScore: number,
): EnhancedScore {
  return enhanceScoreWithLearning(baseScore, email)
}

/**
 * Adjust awaiting me classification by incorporating learned signals.
 * If sender has high priority, we're more likely to mark as awaiting attention.
 */
export function applyLearningToAwaitingMe(
  senderEmail: string,
  baseScore: number,
): EnhancedScore {
  const enhanced = enhanceScoreWithLearning(baseScore, senderEmail)
  // No threshold change, just return enhanced for reference
  return enhanced
}

/**
 * Determine AI priority signal strength using learned patterns.
 * Returns 'high', 'medium', or 'low' with confidence.
 */
export function inferPrioritySignalFromLearning(
  senderEmail: string,
): { signal: 'high' | 'medium' | 'low'; confidence: 'low' | 'medium' | 'high' } {
  const state = getSenderLearningState(senderEmail)
  if (state.isIgnored || state.isSpam) {
    return { signal: 'low', confidence: state.confidence === 'known' ? 'high' : 'medium' }
  }

  const multiplier = getSenderPriorityMultiplier(senderEmail)

  let signal: 'high' | 'medium' | 'low' = 'medium'
  let confidence: 'low' | 'medium' | 'high' = 'low'

  if (multiplier > 1.4) {
    signal = 'high'
    confidence = 'high'
  } else if (multiplier > 1.15) {
    signal = 'high'
    confidence = 'medium'
  } else if (multiplier > 0.95) {
    signal = 'medium'
    confidence = 'medium'
  } else {
    signal = 'low'
    confidence = 'low'
  }

  return { signal, confidence }
}

/**
 * Record that a user replied to an email.
 * This trains the learning model to recognize this sender as important.
 */
export function recordEmailReply(senderEmail: string, senderName?: string): void {
  recordSenderAction(senderEmail, senderName, 'reply')
}

/**
 * Record that a user created a follow-up from an email.
 * This trains the model to recognize the sender as needing follow-ups.
 */
export function recordFollowUpCreated(
  senderEmail: string,
  senderName?: string,
  followUpTitle?: string,
): void {
  recordSenderAction(senderEmail, senderName, 'follow_up')
  if (followUpTitle) {
    // Extract keywords from follow-up title
    const words = followUpTitle
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 3)
    words.forEach((word) => trackKeyword(word, 'follow_up'))
  }
}

/**
 * Record that a user scheduled time related to an email.
 * This trains the model to recognize scheduling-heavy senders.
 */
export function recordSchedulingAction(
  senderEmail: string,
  senderName?: string,
  eventTitle?: string,
): void {
  recordSenderAction(senderEmail, senderName, 'schedule')
  if (eventTitle) {
    const words = eventTitle
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 3)
    words.forEach((word) => trackKeyword(word, 'schedule'))
  }
}

/**
 * Record that a user archived an email (quick dismiss).
 * Light negative signal: sender may be lower priority.
 */
export function recordEmailArchive(senderEmail: string, senderName?: string): void {
  recordSenderAction(senderEmail, senderName, 'archive')
}

/**
 * User explicitly marked an email/sender as "High Priority".
 * Strong positive signal in the learning model.
 */
export function recordHighPriorityFeedback(
  senderEmail: string,
  options?: { domain?: string; name?: string; messageId?: string; threadId?: string },
): void {
  recordUserFeedback(senderEmail, 'high_priority', options)
}

/**
 * User explicitly marked an email/sender as "Not Important".
 * Negative signal to reduce future prominence.
 */
export function recordNotImportantFeedback(
  senderEmail: string,
  options?: { domain?: string; name?: string; messageId?: string; threadId?: string },
): void {
  recordUserFeedback(senderEmail, 'not_important', options)
}

export function recordSpamFeedback(
  senderEmail: string,
  options?: { domain?: string; name?: string; messageId?: string; threadId?: string },
): void {
  recordUserFeedback(senderEmail, 'spam', options)
}

export function recordIgnoreSenderFeedback(
  senderEmail: string,
  options?: { domain?: string; name?: string; messageId?: string; threadId?: string },
): void {
  recordUserFeedback(senderEmail, 'ignore_sender', options)
}

export function getSenderLearningState(senderEmail: string): SenderLearningState {
  const normalizedEmail = String(senderEmail || '').trim().toLowerCase()
  const signal = normalizedEmail ? getSenderSignal(normalizedEmail) : null
  const priorityMultiplier = normalizedEmail ? getSenderPriorityMultiplier(normalizedEmail) : 1
  const confidence = normalizedEmail ? getSenderConfidence(normalizedEmail) : 'new'

  const counts = {
    reply: Number(signal?.replyCount || 0),
    followUp: Number(signal?.followUpCount || 0),
    schedule: Number(signal?.scheduleCount || 0),
    archive: Number(signal?.archiveCount || 0),
    highPriority: Number(signal?.highPriorityCount || 0),
    notImportant: Number(signal?.notImportantCount || 0),
    spam: Number(signal?.spamCount || 0),
    ignoreSender: Number(signal?.ignoreSenderCount || 0),
  }

  const positiveWeight = counts.highPriority * 3 + counts.followUp * 2 + counts.schedule * 2 + counts.reply
  const negativeWeight = counts.notImportant * 2 + counts.spam * 5 + counts.ignoreSender * 6 + counts.archive * 0.5
  const priorityScore = positiveWeight - negativeWeight

  const isIgnored = counts.ignoreSender > 0 && (counts.ignoreSender * 2 >= counts.highPriority + counts.reply + 1)
  const isSpam = !isIgnored && counts.spam > 0 && (counts.spam * 2 >= counts.highPriority + counts.reply + 1)
  const isHighPriority = !isIgnored && !isSpam && counts.highPriority > counts.notImportant && counts.highPriority > 0
  const isNotImportant = !isIgnored && !isSpam && counts.notImportant > counts.highPriority && counts.notImportant > 0

  let needsAttentionAdjustment = 0
  needsAttentionAdjustment += Math.min(32, counts.highPriority * 12)
  needsAttentionAdjustment += Math.min(10, counts.followUp * 2)
  needsAttentionAdjustment -= Math.min(30, counts.notImportant * 10)
  needsAttentionAdjustment -= Math.min(80, counts.spam * 35)
  needsAttentionAdjustment -= Math.min(100, counts.ignoreSender * 45)

  let awaitingMeAdjustment = 0
  awaitingMeAdjustment += Math.min(20, counts.highPriority * 8)
  awaitingMeAdjustment -= Math.min(30, counts.notImportant * 12)
  awaitingMeAdjustment -= Math.min(80, counts.spam * 35)
  awaitingMeAdjustment -= Math.min(100, counts.ignoreSender * 45)

  let rankingAdjustment = 0
  rankingAdjustment += Math.min(24, counts.highPriority * 8)
  rankingAdjustment -= Math.min(20, counts.notImportant * 6)
  rankingAdjustment -= Math.min(70, counts.spam * 20)
  rankingAdjustment -= Math.min(90, counts.ignoreSender * 25)

  return {
    senderEmail: normalizedEmail,
    domain: String(signal?.domain || (normalizedEmail.includes('@') ? normalizedEmail.split('@')[1] : '') || ''),
    counts,
    confidence,
    priorityMultiplier,
    priorityScore,
    isHighPriority,
    isNotImportant,
    isSpam,
    isIgnored,
    needsAttentionAdjustment,
    awaitingMeAdjustment,
    rankingAdjustment,
  }
}

/**
 * Get a confidence indicator for how well we understand this sender's priority.
 * Useful for UI to show "Learn more..." or confidence badges.
 */
export function getSenderConfidence(senderEmail: string): 'new' | 'learning' | 'known' {
  const multiplier = getSenderPriorityMultiplier(senderEmail)
  if (multiplier < 1.05) return 'new'
  if (multiplier < 1.2) return 'learning'
  return 'known'
}
