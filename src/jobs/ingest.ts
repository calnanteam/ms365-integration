import { Queue, Worker } from 'bullmq'
import { load as cheerioLoad } from 'cheerio'
import { redactSensitive } from '../lib/redact'
import { prisma } from '../lib/prisma'
import { refreshAccessToken, getUnreadMessages } from '../lib/graph'

const connection = { host: process.env.REDIS_HOST ?? 'localhost', port: Number(process.env.REDIS_PORT ?? 6379) }

// ── Queues ────────────────────────────────────────────────────────────────────

export const pollQueue = new Queue('mail-poll', { connection })
export const processQueue = new Queue('mail-process', { connection })

// ── Poll Worker: fetch unread messages from Graph ─────────────────────────────

new Worker('mail-poll', async (job) => {
  const { mailboxConnectionId } = job.data

  const conn = await prisma.mailboxConnection.findUnique({ where: { id: mailboxConnectionId } })
  if (!conn || !conn.isActive || conn.tokenStatus === 'REVOKED') return

  const accessToken = await refreshAccessToken(mailboxConnectionId)
  const result = await getUnreadMessages(accessToken, 25)
  const messages: any[] = result.value ?? []

  for (const msg of messages) {
    // Deduplicate
    const exists = await prisma.inboundMessage.findUnique({
      where: { externalMessageId: msg.id },
    })
    if (exists) continue

    await processQueue.add('normalize-classify', {
      mailboxConnectionId,
      rawMessage: msg,
    })
  }
}, { connection })

// ── Process Worker: normalize → classify → draft ──────────────────────────────

new Worker('mail-process', async (job) => {
  const { mailboxConnectionId, rawMessage: m } = job.data

  // 1. Strip HTML body
  const $ = cheerioLoad(m.body?.content ?? '')
  const bodyClean = $.text().replace(/\s+/g, ' ').trim()

  // 2. Redact sensitive data before classification
  const { redacted, hadSensitiveContent } = redactSensitive(bodyClean)

  // 3. Build recipients array
  const recipients = [
    ...(m.toRecipients ?? []).map((r: any) => ({ name: r.emailAddress.name, email: r.emailAddress.address, type: 'to' })),
    ...(m.ccRecipients ?? []).map((r: any) => ({ name: r.emailAddress.name, email: r.emailAddress.address, type: 'cc' })),
  ]

  // 4. Classify via LLM
  const classification = await classifyMessage({
    subject: m.subject,
    senderEmail: m.from?.emailAddress?.address ?? '',
    bodyRedacted: redacted,
    hasAttachments: m.hasAttachments,
  })

  // 5. Save InboundMessage
  const saved = await prisma.inboundMessage.create({
    data: {
      mailboxConnectionId,
      sourceSystem: 'microsoft_graph',
      externalMessageId: m.id,
      externalThreadId: m.conversationId,
      internetMessageId: m.internetMessageId,
      senderName: m.from?.emailAddress?.name,
      senderEmail: m.from?.emailAddress?.address ?? '',
      recipients,
      subject: m.subject,
      bodyClean,
      bodyPreview: m.bodyPreview?.slice(0, 255),
      receivedAt: new Date(m.receivedDateTime),
      hasAttachments: m.hasAttachments ?? false,
      urgency: classification.urgency,
      category: classification.category,
      actionRequired: classification.actionRequired,
      riskFlags: classification.riskFlags,
      confidenceScore: classification.confidenceScore,
      needsContext: classification.confidenceScore < 0.6,
      classifiedAt: new Date(),
      state: classification.riskFlags.length > 0 ? 'IN_REVIEW' : 'DRAFT_READY',
      approvalRequired: true,
    },
  })

  // 6. Audit log
  await prisma.auditLog.create({
    data: {
      mailboxConnectionId,
      inboundMessageId: saved.id,
      action: 'message.ingested',
      actor: 'system',
      detail: {
        subject: m.subject,
        hadSensitiveContent,
        urgency: classification.urgency,
        riskFlags: classification.riskFlags,
      },
    },
  })
}, { connection })

// ── Classification (LLM call) ─────────────────────────────────────────────────

async function classifyMessage(input: {
  subject: string
  senderEmail: string
  bodyRedacted: string
  hasAttachments: boolean
}) {
  // Truncate body to limit tokens
  const body = input.bodyRedacted.slice(0, 1500)

  const prompt = `Classify this email for a real estate investment company. Return JSON only.

Subject: ${input.subject}
From: ${input.senderEmail}
Has attachments: ${input.hasAttachments}
Body: ${body}

Return exactly:
{
  "urgency": "URGENT"|"NORMAL"|"LOW"|"NOISE",
  "category": "TENANT_INQUIRY"|"TENANT_ACTIVE"|"TENANT_DISPUTE"|"TENANT_EVICTION"|"INVESTOR_LP"|"LENDER_FINANCE"|"INTERNAL"|"VENDOR_CONTRACTOR"|"LEGAL_REGULATORY"|"ACCOUNTING_BANKING"|"PERSONAL_EXECUTIVE"|"UNKNOWN",
  "actionRequired": "RESPONSE_REQUIRED"|"DECISION_REQUIRED"|"FYI_ONLY"|"NO_ACTION",
  "riskFlags": array of zero or more: "LEGAL_REGULATORY"|"LENDER_FINANCING"|"INVESTOR_CAPITAL_RAISING"|"TENANT_DISPUTE_EVICTION"|"ACCOUNTING_BANKING"|"SENSITIVE_PERSONAL_ID"|"SIGNED_DOCUMENT_FORMAL_NOTICE"|"UNKNOWN_NEEDS_REVIEW",
  "confidenceScore": 0.0-1.0,
  "summary": "1-2 sentence summary, no sensitive data"
}`

  try {
    const { OpenAI } = await import('openai')
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
    const completion = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: prompt }],
      response_format: { type: 'json_object' },
      max_tokens: 300,
    })
    return JSON.parse(completion.choices[0].message.content ?? '{}')
  } catch {
    // Fallback on classification failure
    return {
      urgency: 'NORMAL',
      category: 'UNKNOWN',
      actionRequired: 'RESPONSE_REQUIRED',
      riskFlags: ['UNKNOWN_NEEDS_REVIEW'],
      confidenceScore: 0.3,
      summary: 'Classification failed — requires manual review.',
    }
  }
}

// ── Schedule polling job (call on startup) ────────────────────────────────────

export async function schedulePollJob(mailboxConnectionId: string) {
  await pollQueue.add(
    'poll',
    { mailboxConnectionId },
    { repeat: { every: 5 * 60 * 1000 }, jobId: `poll-${mailboxConnectionId}` }
  )
}
