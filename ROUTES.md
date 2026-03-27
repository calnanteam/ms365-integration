# API Routes

_Last updated: 2026-03-21_

---

## Mailbox Connection

| Method | Route | Description |
|--------|-------|-------------|
| GET | /api/mailbox/connect/microsoft | Initiates OAuth flow — generates state/PKCE, redirects to Entra |
| GET | /api/mailbox/connect/microsoft/callback | OAuth callback — exchanges code for tokens, stores mailbox, registers Graph subscription |
| GET | /api/mailbox | List all mailbox connections (status, scopes, last refreshed) |
| PATCH | /api/mailbox/:id | Update mailbox (toggle active/inactive) |
| DELETE | /api/mailbox/:id | Disconnect mailbox — revokes token, cancels Graph subscription, marks inactive |

---

## Webhook (Graph Change Notifications)

| Method | Route | Description |
|--------|-------|-------------|
| POST | /api/webhooks/graph | Receives Graph change notifications; echoes validationToken for new subscriptions; enqueues ingest job on new mail events |

Validation logic:
```
if (req.query.validationToken) {
  res.status(200).send(req.query.validationToken)  // Must respond within 10s
  return
}
// otherwise process notification payload
```

---

## Message Intake & Review

| Method | Route | Description |
|--------|-------|-------------|
| GET | /api/messages | List messages (filterable by state, urgency, category) |
| GET | /api/messages/:id | Get full message card (summary + draft) |
| PATCH | /api/messages/:id/state | Update state (e.g. defer, escalate, close) |
| POST | /api/messages/:id/draft | Generate or regenerate draft for a message |
| PATCH | /api/messages/:id/draft/:draftId | Edit draft content |

---

## Approval & Send

| Method | Route | Description |
|--------|-------|-------------|
| POST | /api/messages/:id/draft/:draftId/approve | Approve a draft — records approval + hash |
| POST | /api/messages/:id/draft/:draftId/send | Send approved draft — verifies hash, active mailbox, no new risk flags; calls Graph send |

Send pre-flight checks (all must pass):
1. Draft exists and is in AWAITING_APPROVAL or APPROVED state
2. `approvedByHash === draft.draftHash` — content has not changed since approval
3. Mailbox `isActive === true` and `tokenStatus === ACTIVE`
4. No new risk flags added to message after approval timestamp
5. `INTAKE_READ_ONLY` env var is false

If any check fails: reject with specific error, do not send.

---

## Audit

| Method | Route | Description |
|--------|-------|-------------|
| GET | /api/audit | Query audit log (filterable by message, action, actor, date range) |
| GET | /api/audit/:messageId | Full audit trail for a specific message |

---

## Admin / Kill Switch

| Method | Route | Description |
|--------|-------|-------------|
| POST | /api/admin/read-only | Engage kill switch — disables all send paths immediately |
| DELETE | /api/admin/read-only | Disengage kill switch |
| GET | /api/admin/status | System status: connected mailboxes, job queue health, kill switch state |
