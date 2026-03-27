export type SystemTask = {
  type: 'CREATE_RULE'
  moveToFolder: string
  subjectContains?: string[]
  senderContains?: string[]
  fromAddresses?: string[]
}

function dedupe(values: string[]): string[] {
  return Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)))
}

function normalizeEmails(values: string[]): string[] {
  return dedupe(values.map((v) => v.trim().toLowerCase()))
}

function normalizeDomains(values: string[]): string[] {
  return dedupe(
    values
      .map((v) => v.trim().toLowerCase().replace(/^@+/, ''))
      .filter((v) => /[a-z0-9.-]+\.[a-z]{2,}/i.test(v))
  )
}

function normalizeKeywords(values: string[]): string[] {
  return dedupe(values.map((v) => v.trim()))
}

function extractFolderName(input: string): string {
  const toNamedFolderMatch = input.match(
    /to\s+(?:an?\s+)?([A-Za-z0-9][A-Za-z0-9\s\-_]{0,60}?)\s+folder\b/i
  )
  if (toNamedFolderMatch) return toNamedFolderMatch[1].trim()

  const folderTargetMatch = input.match(
    /to\s+(?:an?\s+)?(?:folder\s+(?:called|named)\s+)?([A-Za-z0-9][A-Za-z0-9\s\-_]{0,60})(?:\s*(?:[.,]|$))/i
  )
  if (folderTargetMatch) return folderTargetMatch[1].trim()

  const namedFolderMatch = input.match(/create\s+(?:a\s+)?([A-Za-z0-9][A-Za-z0-9\s\-_]{0,60}?)\s+folder\b/i)
  if (namedFolderMatch && namedFolderMatch[1].trim().toLowerCase() !== 'new') {
    return namedFolderMatch[1].trim()
  }

  const folderForMatch = input.match(
    /create\s+(?:a\s+)?(?:folder\s+for\s+|new\s+folder\s+for\s+)([A-Za-z0-9][A-Za-z0-9\s\-_]{0,60}?)(?:\s+emails?)?(?:\s+and|\s+with|\s+where|\s+from|$)/i
  )
  if (folderForMatch) return folderForMatch[1].trim()

  return ''
}

function extractSubjectKeyword(input: string): string {
  const quotedSubjectMatch = input.match(/(?:with|where)\s+["'](.+?)["']\s+in\s+(?:the\s+)?subject/i)
  if (quotedSubjectMatch) return quotedSubjectMatch[1].trim()

  const subjectContainsQuoted = input.match(/subject\s+contains\s+["'](.+?)["']/i)
  if (subjectContainsQuoted) return subjectContainsQuoted[1].trim()

  const subjectContainsPlain = input.match(/subject\s+contains\s+([A-Za-z0-9][A-Za-z0-9\s\-_]{0,60})(?:\s*(?:[.,]|$))/i)
  if (subjectContainsPlain) return subjectContainsPlain[1].trim()

  const quotedAny = input.match(/["'](.+?)["']/)
  if (quotedAny && /subject/i.test(input)) return quotedAny[1].trim()

  return ''
}

function extractFromEmail(input: string): string {
  const fromEmailMatch = input.match(/from\s+([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i)
  return fromEmailMatch ? fromEmailMatch[1].trim().toLowerCase() : ''
}

function extractFromDomain(input: string): string {
  const fromDomainMatch = input.match(/from\s+(@?[A-Z0-9.-]+\.[A-Z]{2,})(?:\s|$|[.,])/i)
  if (!fromDomainMatch) return ''
  const raw = fromDomainMatch[1].trim().toLowerCase()
  if (raw.includes('@') && !raw.startsWith('@')) return ''
  return raw.replace(/^@+/, '')
}

export function parseSystemTask(input: string): SystemTask | null {
  const raw = String(input || '').trim()
  if (!raw) return null

  const parsedFromEmail = extractFromEmail(raw)
  const parsedFromDomain = parsedFromEmail ? '' : extractFromDomain(raw)
  const parsedSubject = extractSubjectKeyword(raw)

  let moveToFolder = extractFolderName(raw)

  const fromAddresses = normalizeEmails(parsedFromEmail ? [parsedFromEmail] : [])
  const senderContains = normalizeDomains(parsedFromDomain ? [parsedFromDomain] : [])
  const subjectContains = normalizeKeywords(parsedSubject ? [parsedSubject] : [])

  if (!moveToFolder.trim()) return null
  const hasSubject = subjectContains.length > 0
  const hasSender = senderContains.length > 0
  const hasFrom = fromAddresses.length > 0
  if (!hasSubject && !hasSender && !hasFrom) return null

  const task: SystemTask = {
    type: 'CREATE_RULE',
    moveToFolder: moveToFolder.trim(),
  }
  if (hasSubject) task.subjectContains = subjectContains
  if (hasSender) task.senderContains = senderContains
  if (hasFrom) task.fromAddresses = fromAddresses

  return task
}
