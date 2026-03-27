import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { resolveWritableDataFile } from './runtimePaths'

export type AiPrioritySignal = 'high' | 'medium' | 'low'
export type AnalysisScope = 'latest' | 'thread'

export interface SuggestedActionItem {
  id: string
  label: string
  dismissed?: boolean
}

export interface SuggestedFollowUpItem {
  id: string
  title: string
  dueSuggestion: string
  prioritySuggestion: AiPrioritySignal
  notesSuggestion: string
  dismissed?: boolean
}

export interface StoredEmailActionAnalysis {
  emailId: string
  sourceThreadId: string
  generatedAt: string
  scope: AnalysisScope
  status: 'ready_for_review'
  approvedBrainUpdatesUsed: number
  prioritySignal: AiPrioritySignal
  responseLikelyNeeded: boolean
  schedulingSignal: boolean
  shortReasoning: string
  suggestedActions: SuggestedActionItem[]
  suggestedFollowUps: SuggestedFollowUpItem[]
}

type StoreState = Record<string, StoredEmailActionAnalysis>

const STORE_PATH = resolveWritableDataFile('email_action_analysis.json')

function ensureStoreFile() {
  const dirPath = path.dirname(STORE_PATH)
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }

  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(STORE_PATH, '{}', 'utf8')
  }
}

function readStore(): StoreState {
  try {
    ensureStoreFile()
    const raw = fs.readFileSync(STORE_PATH, 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}

    const state: StoreState = {}
    Object.keys(parsed).forEach((key) => {
      const normalized = normalizeStoredAnalysis(parsed[key])
      if (normalized) {
        state[key] = normalized
      }
    })

    return state
  } catch {
    return {}
  }
}

function writeStore(state: StoreState) {
  ensureStoreFile()
  fs.writeFileSync(STORE_PATH, JSON.stringify(state, null, 2), 'utf8')
}

function normalizeText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function normalizePrioritySignal(value: unknown): AiPrioritySignal {
  const signal = String(value ?? '').trim().toLowerCase()
  if (signal === 'high' || signal === 'low') return signal
  return 'medium'
}

function toBoolean(value: unknown): boolean {
  return value === true || String(value ?? '').trim().toLowerCase() === 'true'
}

function normalizeScope(value: unknown): AnalysisScope {
  return String(value ?? '').trim().toLowerCase() === 'thread' ? 'thread' : 'latest'
}

function suggestionId(prefix: string, input: string): string {
  return crypto
    .createHash('sha1')
    .update(prefix + ':' + normalizeText(input).toLowerCase())
    .digest('hex')
    .slice(0, 14)
}

function normalizeSuggestedActions(items: unknown): SuggestedActionItem[] {
  if (!Array.isArray(items)) return []

  return items
    .map((item) => {
      if (typeof item === 'string') {
        const label = normalizeText(item)
        if (!label) return null
        return { id: suggestionId('action', label), label, dismissed: false }
      }

      if (!item || typeof item !== 'object') return null
      const label = normalizeText((item as any).label)
      if (!label) return null
      const id = normalizeText((item as any).id) || suggestionId('action', label)
      return {
        id,
        label,
        dismissed: toBoolean((item as any).dismissed),
      }
    })
    .filter(Boolean)
    .slice(0, 8) as SuggestedActionItem[]
}

function normalizeSuggestedFollowUps(items: unknown): SuggestedFollowUpItem[] {
  if (!Array.isArray(items)) return []

  return items
    .map((item) => {
      if (typeof item === 'string') {
        const title = normalizeText(item)
        if (!title) return null
        return {
          id: suggestionId('followup', title),
          title,
          dueSuggestion: '',
          prioritySuggestion: 'medium' as AiPrioritySignal,
          notesSuggestion: '',
          dismissed: false,
        }
      }

      if (!item || typeof item !== 'object') return null
      const title = normalizeText((item as any).title)
      if (!title) return null
      const dueSuggestion = normalizeText((item as any).dueSuggestion)
      const notesSuggestion = normalizeText((item as any).notesSuggestion)
      const prioritySuggestion = normalizePrioritySignal((item as any).prioritySuggestion)
      const id = normalizeText((item as any).id) || suggestionId('followup', [title, dueSuggestion, prioritySuggestion, notesSuggestion].join('|'))

      return {
        id,
        title,
        dueSuggestion,
        prioritySuggestion,
        notesSuggestion,
        dismissed: toBoolean((item as any).dismissed),
      }
    })
    .filter(Boolean)
    .slice(0, 8) as SuggestedFollowUpItem[]
}

function normalizeStoredAnalysis(input: unknown): StoredEmailActionAnalysis | null {
  if (!input || typeof input !== 'object') return null

  const emailId = normalizeText((input as any).emailId)
  if (!emailId) return null

  const generatedAtRaw = normalizeText((input as any).generatedAt)
  const generatedAtDate = generatedAtRaw ? new Date(generatedAtRaw) : null
  const generatedAt = generatedAtDate && !Number.isNaN(generatedAtDate.getTime())
    ? generatedAtDate.toISOString()
    : new Date().toISOString()

  return {
    emailId,
    sourceThreadId: normalizeText((input as any).sourceThreadId),
    generatedAt,
    scope: normalizeScope((input as any).scope),
    status: 'ready_for_review',
    approvedBrainUpdatesUsed: Number((input as any).approvedBrainUpdatesUsed || 0),
    prioritySignal: normalizePrioritySignal((input as any).prioritySignal),
    responseLikelyNeeded: toBoolean((input as any).responseLikelyNeeded),
    schedulingSignal: toBoolean((input as any).schedulingSignal),
    shortReasoning: normalizeText((input as any).shortReasoning),
    suggestedActions: normalizeSuggestedActions((input as any).suggestedActions),
    suggestedFollowUps: normalizeSuggestedFollowUps((input as any).suggestedFollowUps),
  }
}

export function getEmailActionAnalysis(emailId: string): StoredEmailActionAnalysis | null {
  const normalizedEmailId = normalizeText(emailId)
  if (!normalizedEmailId) return null

  const store = readStore()
  return store[normalizedEmailId] || null
}

export function saveEmailActionAnalysis(input: StoredEmailActionAnalysis): StoredEmailActionAnalysis {
  const normalized = normalizeStoredAnalysis(input)
  if (!normalized) {
    throw new Error('Invalid analysis payload')
  }

  const store = readStore()
  store[normalized.emailId] = normalized
  writeStore(store)
  return normalized
}

export function dismissEmailActionSuggestion(emailId: string, kind: 'action' | 'follow-up', suggestionIdValue: string): StoredEmailActionAnalysis {
  const normalizedEmailId = normalizeText(emailId)
  const normalizedSuggestionId = normalizeText(suggestionIdValue)
  if (!normalizedEmailId || !normalizedSuggestionId) {
    throw new Error('emailId and suggestionId are required')
  }

  const store = readStore()
  const existing = store[normalizedEmailId]
  if (!existing) {
    throw new Error('Analysis not found')
  }

  if (kind === 'action') {
    existing.suggestedActions = existing.suggestedActions.map((item) =>
      item.id === normalizedSuggestionId
        ? { ...item, dismissed: true }
        : item
    )
  } else {
    existing.suggestedFollowUps = existing.suggestedFollowUps.map((item) =>
      item.id === normalizedSuggestionId
        ? { ...item, dismissed: true }
        : item
    )
  }

  existing.generatedAt = new Date().toISOString()
  store[normalizedEmailId] = existing
  writeStore(store)
  return existing
}

export function countPendingEmailActionSuggestions(): number {
  const store = readStore()
  return Object.values(store).filter((analysis) => {
    const pendingAction = analysis.suggestedActions.some((item) => !item.dismissed)
    const pendingFollowUp = analysis.suggestedFollowUps.some((item) => !item.dismissed)
    return pendingAction || pendingFollowUp
  }).length
}
