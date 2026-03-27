# MS365 Inbox Integration — Architecture

_Last updated: 2026-03-21_

---

## Stack Assumptions
- Runtime: Node.js / TypeScript
- ORM: Prisma
- DB: PostgreSQL (or SQLite for local dev)
- Job queue: BullMQ (Redis-backed)
- HTTP framework: Express or Fastify
- Graph SDK: @microsoft/microsoft-graph-client
- Encryption: Node crypto (AES-256-GCM) for token storage
- Classification: OpenAI or local model call

---

## Pipeline

```
CONNECT → INGEST → NORMALIZE → CLASSIFY → RISK CHECK → DRAFT → PRESENT → APPROVE → SEND → LOG
```

### Stage Detail

| Stage | Description | Actor |
|-------|-------------|-------|
| CONNECT | OAuth flow completes; mailbox stored; subscription registered | User (Matt) |
| INGEST | Poll Graph or receive webhook; raw message pulled | System |
| NORMALIZE | Strip HTML, extract sender/recipients/subject/body, flag attachments | System |
| CLASSIFY | Urgency, category, action, risk flags, confidence score assigned | System (LLM) |
| RISK CHECK | Risk flags evaluated; sensitive data redacted from card | System |
| DRAFT | Draft policy decided; reply generated if appropriate | System (LLM) |
| PRESENT | Review card shown to Matt | System → Matt |
| APPROVE | Matt reviews, edits if needed, approves | Matt |
| SEND | Draft hash verified; mailbox active check; Graph send API called | System (controlled) |
| LOG | Full audit trail written | System |

---

## Ingestion Architecture

### MVP: Polling
- BullMQ repeatable job polls Graph `/me/messages?$filter=isRead eq false` every 5 minutes
- Deduplication by `externalMessageId`

### Target: Graph Change Notifications (Webhooks)
- Register subscription on `users/{userId}/messages` for `created` events
- Graph POSTs to `/api/webhooks/graph` on new mail
- Subscription lifecycle: max 4230 minutes (~3 days); auto-renew job required
- Validation: Graph sends a `validationToken`; endpoint must echo it back within 10s

---

## Microsoft Entra ID OAuth Flow

```
1. Matt clicks "Connect matt@calnan.co"
2. Server generates state + PKCE verifier, stores in session
3. Server redirects to:
   https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/authorize
   ?client_id=...
   &response_type=code
   &redirect_uri=https://your-app/api/mailbox/connect/microsoft/callback
   &scope=Mail.Read Mail.ReadWrite Mail.Send offline_access openid profile
   &state=...
   &code_challenge=...
   &code_challenge_method=S256
4. Matt authenticates in browser
5. Entra redirects to callback with ?code=...&state=...
6. Server validates state, exchanges code for tokens:
   POST https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token
7. Access token + refresh token received server-side
8. Refresh token encrypted and stored in mailbox_connections
9. Access token held in memory / Redis only (never DB)
10. Graph subscription registered immediately
```

### Required Delegated Permissions (OAuth Scopes)
| Scope | Purpose |
|-------|---------|
| Mail.Read | Read messages |
| Mail.ReadWrite | Create drafts |
| Mail.Send | Send approved drafts |
| offline_access | Get refresh tokens |
| openid | Identity |
| profile | User profile (email, name) |

### App Registration (Azure Portal)
- Platform: Web application
- Redirect URI: `https://{your-host}/api/mailbox/connect/microsoft/callback`
- Supported account type: Single tenant (your org only) OR multitenant if needed
- Client secret: stored as env var `MS_CLIENT_SECRET` — never in DB or code
- Token store: refresh token encrypted in DB; access token in Redis with TTL

---

## Security Controls

- Server-side secrets only — no tokens in client
- AES-256-GCM encryption for all stored tokens
- Sensitive data redacted before LLM sees message body
- Attachment risk flags before any processing
- Full audit log on every state change
- Hash verification before send (draft hash must match approved version)
- Mailbox active check before send
- Kill switch: `INTAKE_READ_ONLY=true` env var disables all send paths
- Token revocation endpoint available
- No auto-send, no auto-archive, no silent actions

---

## Environment Variables Required

```env
# Microsoft Entra ID
MS_TENANT_ID=
MS_CLIENT_ID=
MS_CLIENT_SECRET=
MS_REDIRECT_URI=https://your-host/api/mailbox/connect/microsoft/callback

# Token encryption
TOKEN_ENCRYPTION_KEY=   # 32-byte hex key, generated once

# Redis (BullMQ)
REDIS_URL=

# Database
DATABASE_URL=

# Kill switch
INTAKE_READ_ONLY=false

# Classification model
OPENAI_API_KEY=   # or whichever model provider
```
