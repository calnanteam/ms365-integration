import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { resolveWritableDataFile } from './runtimePaths'

export interface StoredBrainUpdate {
  id: string
  text: string
  source: string
  approvedAt: string
}

const STORE_PATH = resolveWritableDataFile('brain_updates.json')

function ensureStoreFile() {
  const dirPath = path.dirname(STORE_PATH)
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }

  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(STORE_PATH, '[]', 'utf8')
  }
}

function readStore(): StoredBrainUpdate[] {
  try {
    ensureStoreFile()
    const raw = fs.readFileSync(STORE_PATH, 'utf8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeStore(items: StoredBrainUpdate[]) {
  ensureStoreFile()
  fs.writeFileSync(STORE_PATH, JSON.stringify(items, null, 2), 'utf8')
}

export function normalizeBrainUpdateText(text: string): string {
  return String(text || '').replace(/\s+/g, ' ').trim()
}

export function buildBrainUpdateId(text: string, source = 'daily-summary'): string {
  return crypto
    .createHash('sha1')
    .update(`${source}:${normalizeBrainUpdateText(text).toLowerCase()}`)
    .digest('hex')
    .slice(0, 16)
}

export function listBrainUpdates(): StoredBrainUpdate[] {
  return readStore().sort((a, b) => b.approvedAt.localeCompare(a.approvedAt))
}

export function buildApprovedBrainUpdatesContext(limit = 8): {
  count: number
  block: string
  updates: StoredBrainUpdate[]
} {
  const updates = listBrainUpdates().slice(0, Math.max(0, limit))

  if (!updates.length) {
    return {
      count: 0,
      block: '- None available.',
      updates,
    }
  }

  const lines = updates.map((item) => {
    const text = normalizeBrainUpdateText(item.text).slice(0, 260)
    const source = (item.source || 'unknown').trim()
    return `- ${text} (source: ${source})`
  })

  return {
    count: updates.length,
    block: lines.join('\n'),
    updates,
  }
}

export function approveBrainUpdate(text: string, source = 'daily-summary') {
  const normalizedText = normalizeBrainUpdateText(text)
  const id = buildBrainUpdateId(normalizedText, source)
  const items = readStore()
  const existing = items.find((item) => item.id === id)

  if (existing) {
    return { update: existing, created: false }
  }

  const update: StoredBrainUpdate = {
    id,
    text: normalizedText,
    source,
    approvedAt: new Date().toISOString(),
  }

  items.push(update)
  writeStore(items)

  return { update, created: true }
}
