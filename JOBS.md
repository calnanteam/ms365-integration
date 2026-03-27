# Background Jobs — BullMQ Design

_Last updated: 2026-03-21_

---

## Queue: `mail-ingestion`

### Job: `poll-mailbox`
Triggered by: Repeatable job (every 5 min) during MVP phase; replaced by webhook once subscriptions are live.

```typescript
// Job payload
{
  mailboxConnectionId: string
}

// Logic
1. Load mailbox connection, check isActive + tokenStatus
2. Refresh access token if needed (Graph token endpoint)
3. GET /me/messages?$filter=isRead eq false&$top=25&$orderby=receivedDateTime desc
4. For each message:
   a. Check externalMessageId not already in DB
   b. Enqueue normalize-and-classify job
5. Update lastRefreshedAt on mailbox
```

### Job: `ingest-graph-notification`
Triggered by: POST /api/webhooks/graph (webhook path; target architecture)

```typescript
// Job payload
{
  subscriptionId: string
  changeType: "created" | "updated"
  resourceId: string      // Graph message ID
  mailboxConnectionId: string
}

// Logic
1. Fetch full message from Graph: GET /me/messages/{resourceId}
2. Enqueue normalize-and-classify
```

---

## Queue: `message-processing`

### Job: `normalize-and-classify`

```typescript
// Job payload
{
  mailboxConnectionId: string
  rawGraphMessage: object   // Full Graph message object
}

// Logic
1. Normalize:
   - Strip HTML from body (use cheerio or similar)
   - Extract sender, recipients, subject, receivedAt, hasAttachments
   - Build attachmentFlags array: [{ name, mimeType, sizeBytes }]
   - Truncate body to safe length before model access

2. Redact before LLM:
   - Run regex passes to mask: credit card numbers, SINs, bank account numbers, wire routing numbers
   - Replace with [REDACTED-FINANCIAL] / [REDACTED-ID] placeholders
   - Log that redaction occurred (not what was redacted)

3. Classify (LLM call):
   Input: sender, subject, body_redacted, attachmentFlags
   Output:
   {
     urgency: "URGENT" | "NORMAL" | "LOW" | "NOISE"
     category: MessageCategory
     actionRequired: ActionRequired
     riskFlags: RiskFlag[]
     confidenceScore: number
     needsContext: boolean
     summary: string          // 1-2 lines, no sensitive data
   }

4. Risk check:
   - If riskFlags.length > 0: set state = IN_REVIEW, approvalRequired = true
   - If confidenceScore < 0.6: set needsContext = true, state = ESCALATED
   - If category = NOISE: set state = CLOSED, actionRequired = NO_ACTION

5. Draft policy decision:
   - If NOISE or NO_ACTION: draftPolicy = NO_DRAFT
   - If LEGAL_REGULATORY or TENANT_EVICTION flag: draftPolicy = ESCALATE_ONLY
   - If ACCOUNTING_BANKING or LENDER_FINANCING flag: draftPolicy = ACKNOWLEDGE_ONLY (no commitments)
   - If INVESTOR_CAPITAL_RAISING flag: draftPolicy = ACKNOWLEDGE_ONLY
   - If low confidence: draftPolicy = CLARIFYING_REPLY or ESCALATE_ONLY
   - Otherwise: draftPolicy = FULL_REPLY

6. Draft generation (if policy !== NO_DRAFT and !== ESCALATE_ONLY):
   - Load communication-playbook.md context
   - LLM call to generate reply
   - Compute SHA-256 hash of draft body
   - Save OutboundDraft with graphDraftId = null (not yet saved to Graph)
   - Set message state = DRAFT_READY

7. Save InboundMessage to DB
8. Write audit log: message.ingested + message.classified + draft.generated
```

---

## Queue: `graph-subscriptions`

### Job: `renew-subscriptions` (repeatable, every 24h)

```typescript
// Logic
1. Query GraphSubscription where expiresAt < now() + 48h AND isActive = true
2. For each:
   PATCH https://graph.microsoft.com/v1.0/subscriptions/{id}
   body: { expirationDateTime: new Date(Date.now() + 4230 * 60 * 1000) }
3. Update subscriptionExpiration on MailboxConnection
4. Log renewal
5. On failure: mark subscription inactive, fall back to polling, alert
```

### Job: `refresh-tokens` (repeatable, every 50 min)

```typescript
// Logic
1. Query MailboxConnection where isActive = true and tokenStatus != REVOKED
2. For each: POST to Graph token endpoint with refresh_token grant
3. Encrypt new refresh token, update DB
4. Access token stored in Redis with 55-minute TTL
5. On failure: set tokenStatus = REFRESH_FAILED, pause ingestion for mailbox, alert
```

---

## Queue: `send-approved`

### Job: `send-draft`

```typescript
// Job payload
{
  inboundMessageId: string
  outboundDraftId: string
  approvedByHash: string
}

// Logic — all checks must pass before any send attempt

1. Load OutboundDraft
2. Verify: draft.draftHash === approvedByHash (reject if mismatch)
3. Load MailboxConnection: verify isActive === true, tokenStatus === ACTIVE
4. Check INTAKE_READ_ONLY env — reject immediately if true
5. Check InboundMessage for any new riskFlags added after approvedAt — reject if found
6. Get fresh access token from Redis (or refresh if needed)
7. Build Graph send payload:
   POST /me/sendMail
   {
     message: {
       subject: draft.subject,
       body: { contentType: "Text", content: draft.bodyText },
       toRecipients: draft.toRecipients,
       ccRecipients: draft.ccRecipients ?? []
     },
     saveToSentItems: true
   }
8. On success:
   - Set draft.sentAt, draft.graphSentMessageId
   - Set message.state = SENT
   - Write audit log: message.sent
9. On failure:
   - Do not retry automatically for send jobs (safety)
   - Set state = ESCALATED, write error to audit log
   - Alert for manual review
```

---

## Error Handling

- Ingestion failures: retry up to 3x with exponential backoff, then dead-letter queue
- Send failures: NO automatic retry — requires manual re-approval
- Token failures: pause mailbox ingestion, alert, do not silently skip
- All dead-letter items: logged with full payload for inspection
