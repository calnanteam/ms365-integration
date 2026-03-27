# MVP Implementation Sequence

_Last updated: 2026-03-21_

---

## Phase 0 — Prerequisites (Before Writing Code)

- [ ] Register app in Azure Portal (Entra ID)
  - Platform: Web
  - Redirect URI: `https://{host}/api/mailbox/connect/microsoft/callback`
  - Permissions: Mail.Read, Mail.ReadWrite, Mail.Send, offline_access, openid, profile
  - Generate client secret, copy immediately
- [ ] Provision PostgreSQL database (or SQLite for local dev)
- [ ] Provision Redis instance (local or Upstash for cloud)
- [ ] Generate TOKEN_ENCRYPTION_KEY: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- [ ] Set all env vars (see ARCHITECTURE.md)

---

## Phase 1 — Foundation

- [ ] Init project: `npm init`, TypeScript, Prisma, Express/Fastify
- [ ] Add dependencies:
  ```
  @prisma/client prisma
  @microsoft/microsoft-graph-client
  @azure/msal-node
  bullmq ioredis
  express express-session
  cheerio          (HTML stripping)
  crypto           (built-in)
  openai           (or chosen classification model)
  zod              (input validation)
  ```
- [ ] Run `prisma init`, paste schema, `prisma migrate dev --name init`
- [ ] Implement `lib/crypto.ts` (token encryption)
- [ ] Implement `lib/redact.ts` (sensitive data redaction)
- [ ] Implement session middleware (express-session or equivalent)

---

## Phase 2 — OAuth + Mailbox Connection

- [ ] Implement `GET /api/mailbox/connect/microsoft`
  - Generate PKCE verifier + challenge
  - Store state + verifier in session
  - Redirect to Entra authorization URL
- [ ] Implement `GET /api/mailbox/connect/microsoft/callback`
  - Validate state
  - Exchange code for tokens (MSAL or raw fetch to token endpoint)
  - Fetch user profile from Graph: `GET /me`
  - Encrypt refresh token, store MailboxConnection
  - Store access token in Redis with TTL
- [ ] Implement `GET /api/mailbox` (list connections)
- [ ] Implement `DELETE /api/mailbox/:id` (disconnect + revoke)
- [ ] Test: connect matt@calnan.co, verify token stored, verify Graph call works

---

## Phase 3 — Ingestion Pipeline (Polling)

- [ ] Implement `poll-mailbox` BullMQ job
  - Fetch unread messages from Graph
  - Deduplicate by externalMessageId
  - Enqueue normalize-and-classify for each new message
- [ ] Implement `normalize-and-classify` job:
  - Strip HTML (cheerio)
  - Extract fields
  - Redact sensitive patterns
  - LLM classification call (urgency, category, action, riskFlags, confidence, summary)
  - Draft policy decision
  - Draft generation (if policy allows)
  - Draft hash computation
  - Save InboundMessage + OutboundDraft to DB
  - Write audit log
- [ ] Schedule poll-mailbox as repeatable job (every 5 min)
- [ ] Test: send test email to matt@calnan.co, verify it appears in DB classified

---

## Phase 4 — Review API

- [ ] Implement `GET /api/messages` with filters
- [ ] Implement `GET /api/messages/:id` (full card)
- [ ] Implement `PATCH /api/messages/:id/state` (defer, escalate, close)
- [ ] Implement `POST /api/messages/:id/draft` (regenerate draft)
- [ ] Implement `PATCH /api/messages/:id/draft/:draftId` (edit draft)

---

## Phase 5 — Approval + Send

- [ ] Implement `POST /api/messages/:id/draft/:draftId/approve`
  - Record approvedAt + approvedByHash (= current draftHash)
  - Set message state = AWAITING_APPROVAL
- [ ] Implement `POST /api/messages/:id/draft/:draftId/send`
  - All pre-flight checks (hash match, active mailbox, kill switch, no new risk flags)
  - Call Graph `POST /me/sendMail`
  - On success: update draft.sentAt, message.state = SENT, audit log
  - On failure: escalate, alert, NO retry
- [ ] Implement `POST /api/admin/read-only` (kill switch)
- [ ] Test full loop: receive → classify → draft → approve → send

---

## Phase 6 — Graph Webhooks (Replace Polling)

- [ ] Implement `POST /api/webhooks/graph`
  - validationToken echo
  - Notification processing → enqueue ingest-graph-notification
- [ ] Implement `ingest-graph-notification` BullMQ job
  - Fetch full message from Graph
  - Enqueue normalize-and-classify
- [ ] Implement `register-subscription` on mailbox connect
  - POST to `https://graph.microsoft.com/v1.0/subscriptions`
  - Store GraphSubscription record
- [ ] Implement `renew-subscriptions` repeatable job (every 24h)
- [ ] Test: send email, verify webhook fires and message appears without polling

---

## Phase 7 — Additional Inboxes

- [ ] Add rent@calnan.co (same OAuth path, separate connection record)
- [ ] Add accounting@calnan.co (flag-by-default config)
- [ ] Add fort macleod, taber, kitimat as needed
- [ ] Each inbox: separate MailboxConnection, separate Graph subscription, independent enable/disable

---

## Phase 8 — WhatsApp Classification Layer

- [ ] OpenClaw WhatsApp gateway already connected
- [ ] Apply same normalize → classify → draft pipeline to incoming WhatsApp messages
- [ ] Source_system = "whatsapp" in InboundMessage
- [ ] Send path via OpenClaw messaging tools (not Graph)

---

## Blockers / Assumptions

| Item | Assumption / Action Required |
|------|------------------------------|
| Azure app registration | Matt needs to create this in Azure Portal (or delegate to someone with Azure admin access to the calnan.co tenant) |
| matt@calnan.co tenant ID | Needed for single-tenant app registration; found in Azure Portal → Entra ID → Overview |
| Host/domain for redirect URI | OAuth callback needs a resolvable HTTPS URL; localhost works for dev with ngrok |
| Redis availability | Required for BullMQ and access token cache; Upstash works for low-volume |
| LLM for classification | OpenAI assumed; can swap for any provider with same interface |
| Calnan.co mail host | Confirmed Microsoft 365 — if any inboxes are on different hosts, they need separate treatment |
| Shared mailboxes | If rent@calnan.co or accounting@calnan.co are shared/delegated mailboxes rather than user mailboxes, OAuth flow differs slightly — use `Mail.Read.Shared` scope |
