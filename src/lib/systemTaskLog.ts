import fs from 'fs'
import path from 'path'
import { resolveWritableDataFile } from './runtimePaths'

export interface SystemTaskLogEntry {
  id: string
  timestamp: string
  userInstruction: string
  task: {
    type: string
    moveToFolder?: string
    ruleId?: string
    folderId?: string
    folderName?: string
    subjectContains?: string[]
    senderContains?: string[]
    fromAddresses?: string[]
  }
  outcome: {
    folderCreated: boolean
    folderAlreadyExisted: boolean
    ruleCreated: boolean
    ruleAlreadyExisted: boolean
    folderId?: string
    ruleId?: string
    error?: string
  }
}

const LOG_PATH = resolveWritableDataFile('system_task_log.json')

function ensureLogFile() {
  const dir = path.dirname(LOG_PATH)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  if (!fs.existsSync(LOG_PATH)) fs.writeFileSync(LOG_PATH, '[]', 'utf8')
}

function readLog(): SystemTaskLogEntry[] {
  ensureLogFile()
  try {
    return JSON.parse(fs.readFileSync(LOG_PATH, 'utf8')) as SystemTaskLogEntry[]
  } catch {
    return []
  }
}

export function appendSystemTaskLog(entry: Omit<SystemTaskLogEntry, 'id' | 'timestamp'>): void {
  try {
    const log = readLog()
    const full: SystemTaskLogEntry = {
      id: `stl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    }
    log.push(full)
    fs.writeFileSync(LOG_PATH, JSON.stringify(log, null, 2), 'utf8')
  } catch (err: any) {
    console.error('[systemTaskLog] Failed to write audit log:', err.message)
  }
}
