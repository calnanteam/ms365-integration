# Security Controls Checklist

_Last updated: 2026-03-21_

---

## Token & Credential Security

- [ ] `MS_CLIENT_SECRET` stored as environment variable only — never in DB, never in code, never in logs
- [ ] `TOKEN_ENCRYPTION_KEY` is a randomly generated 32-byte key — stored in env, rotated on schedule
- [ ] Refresh tokens encrypted at rest using AES-256-GCM before DB write
- [ ] Access tokens stored in Redis with TTL only — never written to DB
- [ ] Token refresh runs server-side only — client never sees tokens
- [ ] PKCE used in OAuth flow (code_challenge / code_verifier) — prevents auth code interception
- [ ] OAuth `state` param validated on callback — prevents CSRF

## Data Handling

- [ ] Sensitive patterns (SIN, credit card, bank account, routing numbers) redacted before LLM access
- [ ] Redaction uses regex pass on normalized body before any external model call
- [ ] Redaction logged (occurrence, not content)
- [ ] Summaries and draft cards never reproduce raw sensitive data
- [ ] Attachment content never sent to LLM — only name, mimeType, size, risk flag
- [ ] Audit log `detail` field: no sensitive data, only structured metadata

## Send Controls

- [ ] `approvedByHash` must equal `draft.draftHash` at send time — any edit after approval invalidates
- [ ] Mailbox `isActive` and `tokenStatus` checked at send time
- [ ] `INTAKE_READ_ONLY=true` env var disables all send paths globally
- [ ] No auto-send path exists anywhere in the codebase
- [ ] Send only via `/api/messages/:id/draft/:draftId/send` — never from raw generated text
- [ ] New risk flags added after approval block send until re-reviewed

## Ingestion Safety

- [ ] Graph webhook endpoint validates `validationToken` correctly (respond within 10s)
- [ ] Webhook payload verified against Graph notification schema before processing
- [ ] Deduplication by `externalMessageId` — no double-processing
- [ ] NOISE category messages closed without drafts or notifications
- [ ] Low-confidence messages escalated, not auto-drafted

## Access Control

- [ ] All `/api/` routes require authenticated session (Matt only)
- [ ] Admin routes (`/api/admin/*`) require elevated session check
- [ ] No public endpoints except `/api/webhooks/graph` (validated via Graph token verification)

## Operational Controls

- [ ] Kill switch: `POST /api/admin/read-only` — disables all send paths immediately
- [ ] Mailbox disconnect: `DELETE /api/mailbox/:id` — revokes Graph token, cancels subscription, marks inactive
- [ ] Dead-letter queue monitored — failed jobs visible, never silently dropped
- [ ] Token refresh failure alerts Matt and pauses ingestion for that mailbox
- [ ] Subscription expiry renewal job running — fall back to polling on failure

## Audit

- [ ] Every state transition logged to `AuditLog`
- [ ] Every send attempt logged (success and failure)
- [ ] Every approval action logged with actor and timestamp
- [ ] Redaction occurrences logged
- [ ] Audit log is append-only — no updates or deletes on audit records

---

## Encryption Implementation

```typescript
// lib/crypto.ts

import { createCipheriv, createDecipheriv, randomBytes } from 'crypto'

const ALGORITHM = 'aes-256-gcm'
const KEY = Buffer.from(process.env.TOKEN_ENCRYPTION_KEY!, 'hex') // 32 bytes

export function encryptToken(plaintext: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv(ALGORITHM, KEY, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  // Store as: iv:tag:ciphertext (hex-encoded)
  return [iv.toString('hex'), tag.toString('hex'), encrypted.toString('hex')].join(':')
}

export function decryptToken(stored: string): string {
  const [ivHex, tagHex, encryptedHex] = stored.split(':')
  const iv = Buffer.from(ivHex, 'hex')
  const tag = Buffer.from(tagHex, 'hex')
  const encrypted = Buffer.from(encryptedHex, 'hex')
  const decipher = createDecipheriv(ALGORITHM, KEY, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
}
```

---

## Sensitive Data Redaction

```typescript
// lib/redact.ts

const PATTERNS = [
  { pattern: /\b\d{3}[-\s]?\d{3}[-\s]?\d{3}\b/g,          label: '[REDACTED-SIN]' },
  { pattern: /\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g, label: '[REDACTED-CARD]' },
  { pattern: /\b\d{7,12}\b(?=.*account|.*acct)/gi,           label: '[REDACTED-ACCOUNT]' },
  { pattern: /\b\d{9}\b(?=.*routing|.*transit)/gi,           label: '[REDACTED-ROUTING]' },
]

export function redactSensitive(text: string): { redacted: string; hadSensitiveContent: boolean } {
  let redacted = text
  let hadSensitiveContent = false
  for (const { pattern, label } of PATTERNS) {
    if (pattern.test(redacted)) {
      hadSensitiveContent = true
      redacted = redacted.replace(pattern, label)
    }
    pattern.lastIndex = 0  // reset regex state
  }
  return { redacted, hadSensitiveContent }
}
```
