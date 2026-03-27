# MS365 Assistant — Master System Context

**Classification:** Internal System Document — High Authority  
**System:** MS365 Assistant (Execution Layer)  
**Last Updated:** 2026-03-27  
**Maintained By:** System architects, AI agents continuing development  
**Purpose:** Persistent context for AI agents, developers, and contributors. This file defines what the system is, what it owns, what it must never do, and how it must evolve. Read this before making any change to this codebase.

---

## 1. System Purpose

The MS365 Assistant is the **execution layer** of the CLAW system. It owns all communication workflows that touch Microsoft Graph: reading email, scoring, drafting, sending, managing inbox organisation, and logging outcomes.

Its core job is to act on decisions — not to make strategic decisions itself.

It translates user intent and CLAW-originated instructions into concrete actions on the Microsoft 365 mailbox. Every capability in this system exists to increase the speed, quality, and safety of email communication without requiring the user to operate Outlook directly.

The system is designed for a single operator (Matt Calnan, matt@calnan.co), running against a personal and professional mailbox, with direct access to Microsoft Graph APIs via a registered Entra ID application.

---

## 2. Position in Architecture

```
CLAW (Orchestration / Decision Layer)
        |
        | decisions, priorities, context
        v
MS365 Assistant (Execution Layer — THIS SYSTEM)
        |
        | API calls, structured results
        v
Microsoft Graph API (Email, Calendar, Folders, Rules)
        |
        v
Microsoft 365 / Outlook Mailbox
```

**CLAW** is the orchestration and decision layer. It determines strategy: which emails matter, what patterns to look for, when to escalate, how to prioritise across multiple systems. CLAW may instruct this system to act, read its outputs, or incorporate its signals into broader planning.

**MS365 Assistant** is subordinate to CLAW. It executes. It classifies emails in the context of inbox management (not organizational strategy), drafts replies based on learned patterns, and performs inbox operations when instructed. It surfaces structured output for CLAW to consume.

**Microsoft Graph** is the integration layer to the actual mailbox. All reads, writes, sends, folder operations, and rule management go through Graph API calls from within this system. This system never accesses Outlook directly — everything is via authenticated REST calls to `https://graph.microsoft.com/v1.0/me/...`.

**Critical constraint:** The MS365 Assistant must never replicate or override CLAW's orchestration decisions. It must never introduce independent priority systems beyond inbox-scope email scoring. If a capability would require cross-system reasoning or higher-level strategy, it belongs in CLAW, not here.

---

## System State Ownership

This section defines which layer owns which state. Ownership determines who is authorised to read, write, and make decisions about a given piece of data.

**This system owns:**

- Inbox structure — folders created under the Microsoft 365 mailbox Inbox
- Message rules — Outlook message rules created on behalf of the user
- Communication execution state — drafts, follow-ups, replies, sends
- Email scoring signals — priority overrides, learning multipliers, awaiting-me flags
- Audit records — system task log, action analysis store, follow-up store

**This system does NOT own:**

- Business logic — which deal matters, which client is high priority, what the correct strategic response is
- Deal tracking — opportunity status, pipeline stage, CRM state
- Relationship scoring — how important a person is to the business overall
- Cross-system prioritisation — ranking actions across email, tasks, calendar, and other systems simultaneously

**CLAW owns orchestration and global state.** CLAW determines what should be done. This system determines how to execute what has been decided. Any state that crosses Microsoft 365 boundaries, or that requires reasoning across multiple systems, belongs to CLAW.

When a new capability is considered for this system, the test is: does it require knowledge this system doesn't already have from the mailbox and the brain context? If yes, it belongs in CLAW.

---

## 3. Core Responsibilities

This system owns the following capabilities end-to-end:

- OAuth connection and token management for the Microsoft 365 mailbox
- Email ingestion from Microsoft Graph (polling and webhook)
- Email normalisation (HTML stripping, field extraction, sensitive data redaction)
- Priority scoring per email (scale 1–5, based on learned signals + classifier output)
- Awaiting Me detection — identifying emails that require a response from the user
- Needs Attention classification — surfacing emails that should not be silently archived
- Draft generation — reply drafts and follow-up drafts via OpenAI
- Follow-up system — creating, tracking, updating, and closing follow-ups with reply-aware logic
- Learning system — tracking user actions per sender to improve future scoring
- Ask Assistant command interface — natural language commands executed against selected emails
- System task handling — inbox organisation via natural language (folder creation, inbox rules)
- Inbox cleanup suggestions
- Calendar scheduling hooks from email context
- Attachment handling and risk flagging
- Reply vs reply-all logic — correct recipient selection based on thread context
- Recipient awareness — To / CC / group detection
- Daily summary generation and morning briefing
- Brain context — persistent personal context (style, company facts, playbooks) loaded into prompts
- Audit logging — structured records for all significant execution events
- Structured output — all API responses formatted for downstream CLAW consumption

---

## Assistant Authority Boundary

This section defines the authority model under which this system operates. It must be consulted before any new automated behaviour is added.

**Current authority level: Explicit User Authority Only**

- The system executes only what the user has explicitly instructed, within the current session
- No actions are executed without user confirmation at the current Stage 2 maturity level
- No assumptions are made about user intent beyond what the parser has extracted with high confidence
- No inferred cross-thread or cross-email actions are allowed — a command against one email does not affect other emails
- No cross-system actions are allowed — this system acts only on the Microsoft 365 mailbox

**Authorised sources of instruction:**

1. Explicit user input via the Ask Assistant interface
2. Future CLAW-originated structured task objects — not yet active; authentication/trust mechanism not yet designed

**No other instruction source is authorised.** Webhooks, scheduled jobs, or third-party integrations must not trigger system task execution without explicit user or CLAW authorisation routed through the confirmed execution flow.

**Future automation authority — conditions required before any expansion:**

Low-risk automation (Stage 3 and above) may only be enabled when all three conditions are met simultaneously:

1. The automation is explicitly configured by the user on a per-task-type basis
2. Every automated execution is fully logged to the audit log before the action is taken
3. The action is reversible — either via a rollback endpoint or by documented manual steps

If any condition cannot be met for a proposed automation, the automation must not proceed beyond Stage 2 (user confirmation required).

---

## 4. Explicit Non-Responsibilities

This system must **never** do the following:

- Make strategic decisions about what matters beyond inbox scope. That is CLAW's job.
- Duplicate CLAW's prioritisation logic. This system scores emails for inbox management only. CLAW assigns strategic priority across systems.
- Introduce autonomous multi-step workflows without user confirmation. Every destructive or structural action requires explicit user approval before execution.
- Access data outside the authenticated Microsoft 365 mailbox. This system does not reach into CRM, project management, or other systems — those integrations are CLAW's domain.
- Auto-send any email. No send path is automatic. Every send requires an approved draft hash and a manual trigger.
- Auto-archive, auto-delete, or auto-move emails without explicit user instruction. Even when rules are created, the rule itself is created only after user confirmation.
- Store tokens, emails, or user data anywhere except the designated data directory and the approved encryption-protected stores.
- Add AI inference to paths that are currently deterministic. The classification and parsing layers for system tasks are intentionally rule-based. Do not introduce LLM calls there.
- Operate system-wide task scheduling or cross-mailbox operations. This system manages a single mailbox connection.

---

## 5. Core Capabilities (Detailed)

### 5.1 Email Ingestion

Emails are pulled from Microsoft Graph via polling (`GET /me/messages?$filter=isRead eq false`). The system deduplicates by `externalMessageId` to prevent reprocessing. Graph Change Notifications (webhooks) are the architectural target but polling is the current implementation.

Raw messages are normalised before any processing: HTML is stripped, fields are extracted (from, to, cc, subject, body preview, receivedDateTime, attachments), and sensitive data patterns (account numbers, routing numbers, credit card patterns, government ID patterns) are redacted before any content reaches the LLM.

### 5.2 Priority Scoring

Each email receives a priority score from 1 (lowest) to 5 (highest). The score is computed from:

- Classifier output (LLM-assigned urgency signal)
- Learned sender priority multiplier from `learningModel.ts`
- Manual priority overrides set by the user (stored in `priorityStore.ts`)
- Contextual signals (subject keywords, awaiting-me detection, scheduling signals)

Priority overrides are permanent per message ID until explicitly cleared. The learning multiplier is a floating coefficient applied to the base classifier signal.

### 5.3 Awaiting Me Detection

The system identifies emails where a response from the user is expected. Detection signals include: direct questions in body, explicit requests ("please let me know", "can you confirm"), action-required language, and thread context showing the user has not replied.

### 5.4 Follow-Up System

Follow-ups are user-defined tracking records linked to emails or threads. Key features:

- Create follow-ups manually or via Ask Assistant
- Reply-aware follow-ups: the system can monitor a thread and auto-flag when no reply has been received within a set window (uses `evaluateNoReplyConditions` in `followUps.ts`)
- No-reply detection queries the conversation thread via Graph to check for incoming responses from non-user addresses
- Follow-ups carry: title, due date, priority, notes, status (active / done), sourceEmailId, conversationId
- Stored in `data/follow_ups.json` via `followUps.ts`

### 5.5 Draft Generation

Drafts are generated via OpenAI (`gpt-4o` or equivalent). The system loads:

- Brain context (personal style from `brain/matt-style.md`, company facts from `brain/company-facts.md`, applicable playbooks from `brain/playbooks/`)
- Approved brain updates from `brainUpdates.ts`
- Email content (latest or full thread, depending on `summaryScope`)
- User instruction (if provided via Ask Assistant)

Drafts are cleaned, normalised, and cached per instruction key. Draft regeneration invalidates the cache.

Reply vs reply-all is determined by analysing the To/CC fields and group detection. The user can override this.

### 5.6 Learning System

The learning system (`learningModel.ts`, `learningStore.ts`) tracks user behaviour per sender:

- Reply count
- Follow-up count
- Schedule count
- Archive count
- Explicit high-priority and not-important feedback

From these signals, a priority multiplier is calculated per sender and applied during scoring. Signals decay conceptually with time (last interaction timestamp tracked). The system also tracks keyword patterns from follow-up titles and schedule event titles.

Learning data is stored locally in JSON. The system records actions automatically when the user replies, creates follow-ups, or archives via the assistant interface.

### 5.7 Ask Assistant Command Interface

The Ask Assistant input field (`#askAssistantInput` in `assistant.html`) accepts natural language commands against a selected email. Existing commands:

| User Input Pattern | Action |
|---|---|
| `reply to this`, `draft reply`, `write reply` | Triggers draft generation |
| `summarize this`, `summary` | Runs email summariser |
| `follow up in N days` | Creates a follow-up due in N days |
| `schedule a call`, `book time`, `calendar` | Opens scheduling helper |
| `what should I do`, `next action`, `what now` | Runs AI action analysis |
| `mark important` | Records high-priority learning signal |
| `mark not important` | Records not-important learning signal |
| `mark spam` | Records spam learning signal |
| System task patterns (see Section 6) | Triggers system task flow |

The command dispatcher is in `runAskAssistantCommand()` in `assistant.html`. It is a sequential if-else chain evaluated client-side, with the system task branch added as the final pre-fallback case.

### 5.8 Daily Summary and Morning Briefing

A daily summary job (`jobs/dailySummary.ts`) runs on a schedule and compiles a summary of the day's email activity. Morning briefings capture priority context for the start of the day. Both are stored in `data/daily_summary_store.json` and `data/morning_briefing_store.json` respectively.

### 5.9 Brain Context

Persistent personal context is stored in the `brain/` directory:

- `brain/matt-style.md` — personal communication style guide injected into draft prompts
- `brain/company-facts.md` — company, client, and project facts injected for context
- `brain/email-rules.md` — explicit rules for email handling
- `brain/playbooks/` — situation-specific response playbooks (internal, investor, tenant)

Brain updates can be proposed by the AI and approved by the user. Approved updates are persisted and injected into future prompts.

---

## 6. System Task Architecture

System tasks are inbox management operations triggered by natural language input. They are distinct from email actions (reply, summarise, follow up) because they modify mailbox structure rather than act on a specific email.

### 6.1 Intent Classification

**File:** `src/lib/assistant/intentClassifier.ts`  
**Function:** `classifyIntent(input: string): AssistantIntent`

Returns one of: `EMAIL_ACTION` | `SYSTEM_TASK` | `QUESTION` | `UNKNOWN`

Classification is purely deterministic — substring matching on lowercased input. No LLM is involved. This is intentional: classification must be fast, predictable, and auditable.

SYSTEM_TASK triggers on: `create folder`, `new folder`, `filter`, `rule`, `move emails`, `organize inbox`

The classifier runs **client-side first** (`classifyIntentClient()` in `assistant.html`) to gate the UI response, and is also available server-side via `POST /api/assistant/system-task/classify`.

### 6.2 System Task Parsing

**File:** `src/lib/assistant/systemTaskParser.ts`  
**Function:** `parseSystemTask(input: string): SystemTask | null`

Currently supports one task type: `CREATE_FOLDER_AND_RULE`

The parser uses three pattern strategies in priority order:

1. **Quoted keyword + subject mention** — `folder` and `subject` both present, extracts first quoted string as keyword  
   Example: `create a folder for emails with "BNI" in subject` → `{ folderName: "BNI", subjectContains: "BNI" }`

2. **"folder for X" pattern** — regex: `/create\s+(?:a\s+)?(?:folder\s+for\s+|new\s+folder\s+for\s+)([name]+)/i`  
   Example: `create a folder for BNI emails` → `{ folderName: "BNI", subjectContains: "BNI" }`

3. **"create X folder" pattern** — regex: `/create\s+(?:a\s+)?([name]+?)\s+folder/i`  
   Example: `create a BNI folder and filter emails` → `{ folderName: "BNI", subjectContains: "BNI" }`

The parser returns `null` if none of the patterns match, which causes a guided error message directing the user to a parseable format.

Currently `folderName` and `subjectContains` are always set to the same keyword. Future iterations will allow them to differ.

### 6.3 Confirmation Model

System tasks are never executed immediately. The flow is:

1. Input classified as SYSTEM_TASK
2. Parser extracts task parameters
3. `showSystemTaskConfirmation(task)` renders a confirmation panel inline below the Ask Assistant input
4. Panel displays: folder name, subject keyword, Confirm and Cancel buttons
5. Pending task is held in `window._pendingSystemTask` (client-side state only; not persisted)
6. User clicks Confirm → `executeSystemTask(task)` fires the API call
7. User clicks Cancel → confirmation panel cleared, no action taken

No API call is made until Confirm is clicked. This is non-negotiable for all system tasks.

### 6.4 Execution Flow

```
User input
  → classifyIntentClient() [client-side]
    → SYSTEM_TASK detected
      → parseSystemTaskClient() [client-side]
        → task confirmed
          → showSystemTaskConfirmation(task) [UI]
            → user clicks Confirm
              → POST /api/assistant/execute-system-task
                → ensureValidAccessToken()
                → getOrCreateInboxChildFolder()
                  → GET /me/mailFolders/inbox/childFolders (dedup check)
                  → POST /me/mailFolders/inbox/childFolders (if new)
                → getOrCreateInboxRule()
                  → GET /me/mailFolders/inbox/messageRules (dedup check)
                  → POST /me/mailFolders/inbox/messageRules (if new)
                → appendSystemTaskLog() [audit]
                → return structured result
              → UI: display outcome (created / already existed)
```

### 6.5 Graph API Integration

**Folder operations** — `src/lib/msgraph/folders.ts`  
`getOrCreateInboxChildFolder(accessToken, folderName)`

- Reads: `GET /me/mailFolders/inbox/childFolders?$select=id,displayName&$top=100`
- Creates: `POST /me/mailFolders/inbox/childFolders` with `{ displayName }`
- Folders are created as children of Inbox, not at mailbox root. This is required for Outlook to correctly apply message rules that move mail into those folders.
- Dedup: case-insensitive trim match on `displayName`

**Rule operations** — `src/lib/msgraph/rules.ts`  
`getOrCreateInboxRule(accessToken, folderId, keyword)`

- Reads: `GET /me/mailFolders/inbox/messageRules`
- Creates: `POST /me/mailFolders/inbox/messageRules` with `{ displayName, sequence: 1, isEnabled: true, conditions: { subjectContains: [keyword] }, actions: { moveToFolder: folderId } }`
- Dedup: checks that an existing **enabled** rule already has the exact `folderId` in `actions.moveToFolder` AND the keyword (case-insensitive) in `conditions.subjectContains`
- Rules increment from sequence 1; future iterations should manage sequencing properly

### 6.6 Constraints on System Task Expansion

When adding new system task types, these rules apply:

- All new task types must pass through the confirm-before-execute model. No exceptions.
- Classification must remain deterministic (no LLM in `intentClassifier.ts` or `systemTaskParser.ts`)
- Each new task type must implement its own idempotency check against Graph before writing
- All execution outcomes must be written to `systemTaskLog.ts`
- New Graph helpers belong in `src/lib/msgraph/` — one file per resource type

---

## 7. Execution Model

### 7.1 Deterministic Parsing

Intent classification and task parsing use rule-based substring matching and regex — not LLM inference. This is deliberate. It makes the system predictable, fast, and auditable. LLM calls are appropriate for draft generation and email summarisation where language understanding is required. They are not appropriate for routing decisions.

### 7.2 Confirmation-First

Every action that modifies mailbox structure requires explicit user confirmation before execution. Read operations (summarise, analyse) do not require confirmation. Draft generation does not require confirmation. Sends require approval and a manual trigger. Folder/rule creation requires a confirmation UI step. This progression will be maintained as new capabilities are added.

### 7.3 Idempotent Behaviour

All write operations to Microsoft Graph are guarded by a pre-read check. The system reads the current state before writing. If the desired state already exists, the operation is skipped and the existing resource is reused. This makes every execution safe to retry and prevents duplicate data in the mailbox.

### 7.4 Structured Outputs

All API endpoints return typed JSON. The shape of execute-system-task responses:

```json
{
  "success": true,
  "folderCreated": boolean,
  "folderAlreadyExisted": boolean,
  "ruleCreated": boolean,
  "ruleAlreadyExisted": boolean,
  "folderId": "string",
  "ruleId": "string",
  "message": "string"
}
```

All responses include the specific outcome of each sub-operation, not just a top-level success flag. The `message` field is human-readable for display in the UI. Structured boolean fields are for programmatic consumption by CLAW or logging systems.

---

## Failure Handling Model

This section defines how execution failures must be handled across all paths in this system. It applies to all current and future capabilities.

### Core Requirement

Execution must always fail safely. A partial state — where some sub-operations succeeded and others failed — must never be left in the mailbox without the user being explicitly informed of the partial outcome. No path in this system is permitted to return ambiguous results.

### Failure Categories

**Microsoft Graph API failures**  
Any non-2xx response from a Graph API call is a failure. The error body from Graph (`error.code`, `error.message`) must be extracted and returned to the caller. The operation is never retried automatically. Graph failures are logged to the audit log before the error response is returned to the client.

**Authentication and token failures**  
`ensureValidAccessToken()` returns `null` if the token cannot be refreshed. Any null token result must immediately return HTTP 401 with the message: "Not authenticated. Please reconnect Microsoft account." No Graph call is attempted when the token is null. Token failures are not audit-logged (the user has not authenticated a session to log against).

**Parsing failures**  
When `parseSystemTask()` returns `null`, the system does not attempt to execute anything. A guided error message is shown directing the user to a valid input pattern. Parsing failures are not execution failures — no API calls are made and nothing is logged to the system task audit log. The user is returned to the input state.

**Execution mismatches**  
An execution mismatch occurs when the task parameters are valid but the Graph state at execution time differs from what the confirmation UI showed. For example: a folder was deleted between confirmation and execution. In this case the operation proceeds normally (creates again). The structured result reflects the actual outcome, not the expected outcome.

**Partial execution failures**  
If folder creation succeeds but rule creation fails, the response returns HTTP 400 with the message "Folder ready but rule failed: {error.message}". The partial outcome is logged to the audit log with the folder outcome recorded and the rule outcome marked as failed. The folder is not rolled back automatically — partial rollback is a future capability.

### User Response Requirements

Every execution path — success or failure — must return:

- A clear `success: true` or HTTP error status
- A human-readable `message` field describing exactly what happened
- Structured boolean fields for programmatic consumption where applicable
- No response is permitted that leaves the user uncertain whether an action occurred

The UI must display the outcome immediately after execution. Status messages must not be generic ("something went wrong") — they must identify which sub-operation failed and why.

### Silent Failure Prohibition

No execution path is permitted to silently succeed when a sub-operation has failed, and no execution path is permitted to silently fail without an error response. The only permitted silent failure in this system is the audit log writer itself, which swallows write errors to prevent the logging mechanism from blocking execution. All other failures must be visible.

---

## 8. Idempotency and Safety Design

### 8.1 Folder Duplicate Protection

Before creating an Inbox child folder:

1. `GET /me/mailFolders/inbox/childFolders` is called to retrieve up to 100 existing folders
2. The result is scanned for a case-insensitive, trimmed match on `displayName`
3. If a match is found: the existing folder's `id` is returned with `alreadyExisted: true`
4. If no match: the folder is created via POST
5. The creation response is returned with `alreadyExisted: false`

This prevents duplicate folders when the same command is run twice. The user sees an informative outcome either way.

### 8.2 Rule Duplicate Protection

Before creating an Inbox message rule:

1. `GET /me/mailFolders/inbox/messageRules` is called to retrieve all rules
2. Each rule is evaluated against three conditions simultaneously:
   - `isEnabled === true`
   - `actions.moveToFolder === folderId` (exact match)
   - `conditions.subjectContains` array contains the keyword (case-insensitive)
3. If all three match: the existing rule is returned with `alreadyExisted: true`
4. If no match: the rule is created via POST

This prevents stack-up of redundant rules that would create processing conflicts in Outlook. Disabled rules are excluded from the match intentionally — if a rule was disabled, creating a new active one is the correct behaviour.

### 8.3 Non-Destructive by Default

This system never deletes mailbox data automatically. It has no delete-email path, no auto-archive path, and no rule-deletion capability in the current implementation. All current operations are additive. When deletion or modification capabilities are added, they must follow the same confirm-before-execute model.

### 8.4 Token Safety

Access tokens are obtained via `ensureValidAccessToken()` from `routes/microsoft.ts` on every execution. This function handles refresh automatically and returns `null` if authentication has lapsed. All execute-system-task calls check for null and return a 401 with a clear reconnection message before attempting any Graph call.

Tokens are never passed from the client side. The `execute-system-task` endpoint does not accept an `accessToken` in the request body. Token retrieval is always server-side only.

---

## 9. Audit Logging

### 9.1 Purpose

The system task audit log captures a record of every system task execution attempt. It provides:

- Evidence that a task was attempted and what the outcome was
- The original user instruction that triggered the task
- Full task parameters at time of execution
- Whether resources were created or reused
- Any error that occurred

This log supports debugging, historical review, and future CLAW integration where executed tasks need to be referenced.

### 9.2 Log Location and Structure

**File:** `src/lib/systemTaskLog.ts`  
**Data path:** `data/system_task_log.json`  
**Format:** Newline-delimited JSON array, written as formatted JSON

Each entry conforms to `SystemTaskLogEntry`:

```typescript
{
  id: string          // "stl_{timestamp}_{random6}"
  timestamp: string   // ISO 8601 UTC
  userInstruction: string  // original user input (may be empty if not passed)
  task: {
    type: string          // e.g. "CREATE_FOLDER_AND_RULE"
    folderName: string
    subjectContains: string
  }
  outcome: {
    folderCreated: boolean
    folderAlreadyExisted: boolean
    ruleCreated: boolean
    ruleAlreadyExisted: boolean
    folderId?: string
    ruleId?: string
    error?: string    // present only on failure
  }
}
```

### 9.3 Non-Blocking Design

`appendSystemTaskLog()` is wrapped in a try/catch that swallows all errors and logs them to `console.error` only. A failure to write the audit log never propagates to the caller and never causes an execution failure. The audit log is observational — it must not become a failure point in the execution path.

### 9.4 Log on All Paths

The log is written on both success and failure:

- On folder creation failure: logged before returning a 400 error
- On rule creation failure: logged with partial outcome (folder outcome recorded)
- On full success: logged with complete outcome including both IDs

---

## 10. Output Contract for CLAW

The MS365 Assistant produces structured data that CLAW can consume. The output contract defines what shape this data takes and why it must remain consistent.

### 10.1 Email Priority Signals

Each email processed by the assistant produces:

- Priority score (1–5 integer)
- Awaiting-me boolean
- Needs-attention boolean
- AI priority signal (high / medium / low) from action analysis
- Suggested actions (array of labelled items with IDs)
- Suggested follow-ups (with due and priority suggestions)
- Category classification
- Learning-adjusted sender confidence level

These signals are available via the `/api/assistant/ai-actions/analyze` endpoint and are stored in `emailActionAnalysisStore.ts`.

### 10.2 Follow-Up State

Follow-up items are available via `/api/assistant/follow-ups`. Each item carries:

- Status (active / done)
- Priority
- Due date (ISO)
- Source email ID and thread ID
- No-reply condition flag and trigger window
- Reply-received-at timestamp (when detected)

### 10.3 System Task Execution Results

The following schema is the authoritative contract for `POST /api/assistant/execute-system-task` responses. All fields must be present on success. The `folderId` and `ruleId` fields are optional and absent only on failure paths where the resource was not created.

```json
{
  "success": true,
  "folderCreated": boolean,
  "folderAlreadyExisted": boolean,
  "ruleCreated": boolean,
  "ruleAlreadyExisted": boolean,
  "folderId": "string | undefined",
  "ruleId": "string | undefined",
  "message": "string"
}
```

On failure, the response is an HTTP error (400 or 401 or 500) with shape:

```json
{
  "error": "string"
}
```

### 10.4 Email Thread Output (Reference)

The following schema documents the signals produced per email for CLAW consumption. This is a reference shape — the live endpoint is `POST /api/assistant/ai-actions/analyze`.

```json
{
  "priorityScore": "number (1-5)",
  "awaitingMe": "boolean",
  "needsAttention": "boolean",
  "followUp": {
    "dueDate": "string (ISO 8601)",
    "conditionalOnReply": "boolean"
  },
  "draftStatus": "none | recommended | ready"
}
```

The `followUp` field is present only when a follow-up has been created or suggested for the thread. `draftStatus` reflects whether no draft exists, a draft is recommended by AI analysis, or a draft has been generated and is ready for review.

### 10.5 Consistency Requirement

Response shapes must not change without updating this document. If a field is added, it must be documented here. If a field is removed, it must be treated as a breaking change and the downstream consumer (CLAW) must be updated simultaneously.

---

## Instruction Interface Contract (CLAW → Execution Layer)

This section defines the structured instruction format this system must accept from CLAW. It is the inbound counterpart to the Output Contract in Section 10 — that section defines what this system returns to CLAW; this section defines what CLAW sends to this system.

All instructions passed from CLAW to this system must be:

- **Explicit** — the instruction specifies exactly what to do, with no dependency on context inference by this system
- **Scoped** — the instruction targets a single resource (thread, message, folder, rule) and does not implicitly affect others
- **Non-ambiguous** — every required field is present and typed; no field should require interpretation before execution
- **Executable without interpretation** — this system maps the instruction directly to an execution function; it does not analyse, infer, or decide

### Instruction Types

#### 1. Create Follow-Up

```json
{
  "type": "CREATE_FOLLOW_UP",
  "threadId": "string",
  "dueDate": "string (ISO 8601)",
  "conditionalOnReply": "boolean"
}
```

Maps to: `createFollowUp()` in `src/lib/followUps.ts`  
If `conditionalOnReply` is true, the follow-up activates only when no reply has been received by `dueDate`. The system monitors the thread for inbound replies from non-user addresses.

#### 2. Prepare Draft

```json
{
  "type": "PREPARE_DRAFT",
  "threadId": "string",
  "intent": "reply | follow-up",
  "tone": "string (optional)"
}
```

Maps to: draft generation via `POST /api/assistant/draft-reply`  
`tone` is passed as part of the user instruction string to the prompt. If omitted, the system applies the default style from `brain/matt-style.md`. Brain context and applicable playbooks are loaded as normal.

#### 3. Create System Task (Inbox Rule)

```json
{
  "type": "CREATE_RULE",
  "subjectContains": "string",
  "moveToFolder": "string"
}
```

Maps to: `POST /api/assistant/execute-system-task` with a `CREATE_FOLDER_AND_RULE` task  
`moveToFolder` is the desired folder display name. The system will resolve or create the folder via `getOrCreateInboxChildFolder()` before creating the rule. Idempotency guarantees apply: duplicate folders and rules will not be created.

#### 4. Update Priority

```json
{
  "type": "UPDATE_PRIORITY",
  "threadId": "string",
  "priorityScore": "number (1-5 integer)"
}
```

Maps to: `setPriorityOverride()` in `src/lib/priorityStore.ts`  
`priorityScore` must be an integer between 1 and 5 inclusive. Values outside this range must be rejected with a validation error before any store write is attempted. Priority overrides persist until explicitly cleared.

### Execution Requirements

- Instructions must not require inference by this system. If an instruction is ambiguous, it must be rejected with a structured error, not interpreted.
- Every instruction type maps to exactly one execution path. There is no routing logic that selects between multiple implementations based on context.
- All instruction executions must return a structured result following the output shapes defined in Section 10.
- All instruction executions must produce an audit log entry. For system tasks, this is `appendSystemTaskLog()`. For email actions and follow-ups, the existing audit mechanisms apply.

### Constraint

This system does not interpret business intent.

CLAW is responsible for deciding **what** should happen: which emails matter, which follow-ups to create, which inbox rules reflect the operator's priorities.

This system is responsible for executing **how** it happens: calling the correct Graph APIs, applying the correct parameters, returning structured results, and logging outcomes.

Any instruction that would require this system to infer what should happen — rather than execute what has been specified — exceeds this system's authority boundary and must be rejected or returned to CLAW for resolution.

### Future Note

This contract must remain stable to ensure:

- **Predictable automation** — CLAW can rely on consistent behaviour from defined instruction types across sessions and releases
- **Safe scaling** — new instruction types are added explicitly; existing types are never silently changed in behaviour
- **Cross-system compatibility** — as additional execution layers are added under CLAW, the instruction contract pattern established here serves as the reference interface model

New instruction types must be added to this section before implementation begins. Removing or changing the shape of an existing instruction type is a breaking change.

---

## 11. Design Principles

### No Logic Duplication

Every piece of logic should exist in exactly one place. If folderName normalisation exists in the parser, it does not need to be re-implemented in the executor. If the classifier runs client-side, it replicates the server-side classifier exactly in structure — they are kept in sync, not diverged.

### Clarity Over Complexity

The classification system is substring matching because substring matching is sufficient and understandable. The parser uses named regex groups and ordered patterns because ordered patterns are auditable. The first developer (or AI agent) reading the code should be able to predict exactly what will happen for any input without running the code.

### Execution Focus

This system does not think. It executes. Thinking is CLAW's job. When a task arrives here, the path to execution should be as direct as possible. Confirmation steps are the only deliberate friction in the flow, and that friction is intentional for safety.

### Safe Automation Progression

Automation is introduced incrementally. The current model is: parse → confirm → execute. Future models may shorten or eventually remove the confirm step for low-risk operations, but only after the execution model has proven reliable across repeated use. See Section 13 for the full maturity model.

### Separation of Read and Write

Read operations (list folders, list rules) are always performed before write operations as a guard. This keeps the system idempotent without requiring external locking or transaction management.

### Fail Visible, Not Silently

All errors from Graph calls are surfaced to the user as structured error messages. The system never silently swallows a Graph failure and returns a false success. The one exception is the audit log writer itself, which swallows write errors to prevent log failures from breaking execution.

---

## 12. Current Limitations

The following limitations are known and intentional given the current implementation phase:

**Parser coverage is narrow.** The system task parser handles one task type (`CREATE_FOLDER_AND_RULE`) via three regex patterns. It cannot handle compound tasks, tasks with separate folder names and subject keywords, numeric sequences, or natural language variations significantly outside those patterns. Inputs outside the patterns return `null` and display a guidance message.

**Folder pagination.** `listInboxChildFolders` retrieves `$top=100`. A mailbox with more than 100 Inbox child folders will not find folders past the 100th. In practice this is unlikely, but it is a real ceiling.

**Rule sequencing.** New rules are created with `sequence: 1`. The Graph API evaluates rules in sequence order. Multiple rules created by this system will all have sequence 1, and Outlook's tiebreaking is unspecified. Rule sequence management is not currently implemented.

**Single keyword per rule.** Each parsed task maps one keyword to one folder. The parser cannot currently create a rule that matches multiple subject keywords or routes to different destination folders based on additional conditions.

**Client-side parser replication.** The JS parser in `assistant.html` and the TypeScript parser in `systemTaskParser.ts` must be kept manually in sync. There is currently no single-source-of-truth compilation step for this logic.

**No rule editing or deletion.** The system can only create rules. It cannot update existing rules (e.g. to add a new keyword to an existing rule's `subjectContains` array) or delete rules it created. This limits the system's ability to manage a growing set of rules over time.

**Authentication is server-only.** The frontend has no visibility into token status. If the authentication has lapsed, the error message is returned as a 401 from the API, which the JS error handler then displays. There is no proactive auth-state indicator in the UI.

**Parser confidence is not measured.** The current parser has no confidence scoring mechanism. It either matches a pattern and returns a task, or returns null. There is no intermediate state for low-confidence matches. This means a partially-matching input may produce an incorrect parse result rather than triggering the clarification path. The system must only execute when the parse result is unambiguous. Ambiguous inputs must trigger a clarification message, never a best-guess execution.

**No clarification loop.** When parsing fails, the system returns a static guidance message. There is no interactive clarification flow — the system cannot ask "did you mean X?" and refine the parse based on the answer. Until a clarification loop is implemented, the system must never guess user intent from an ambiguous input.

**No guess execution.** The system must never attempt to execute a partially-parsed task. If the parser cannot fully resolve `folderName` and `subjectContains` from the input, it must return null and surface the guidance message. Substituting a default value (e.g. hardcoded "BNI") for a missing field is only acceptable when the default is explicitly derived from context — not invented.

---

## 13. Automation Maturity Model

The system task capability follows a defined progression. Each stage increases automation while preserving safety. Current status is Stage 2.

### Stage 1 — Suggestion Only

System offers to perform an action but takes no automated steps. User must manually execute in Outlook or another tool. This system has passed Stage 1.

### Stage 2 — User Approval Required (Current)

System parses the user's intent, previews the action, and waits for explicit confirmation before calling any API. The confirmation step is a UI modal/inline panel. Nothing changes in the mailbox until the user clicks Confirm. This is the current state.

### Stage 3 — Assisted Execution

System executes a set of pre-approved, low-risk task types without a per-execution confirmation step, but only for task types the user has explicitly enabled as trusted. For example: the user approves "BNI folder and rule" once, and the system can recreate it without re-confirmation in future sessions. A trust-list of approved task patterns is maintained.

### Stage 4 — Controlled Autonomy

System monitors mailbox patterns and proactively suggests structural improvements (e.g. "You receive 20+ emails per week from BNI — want me to create a folder rule?"). Suggestions are surfaced in the UI. Execution still requires confirmation, but the system initiates the suggestion cycle rather than waiting for user input.

### Stage 5 — Full Assistant Mode

System manages inbox structure on an ongoing basis: creating, updating, and retiring rules and folders as email patterns change. Each action is still logged and reversible, but does not require per-action confirmation. This stage requires a trust model, a rollback system, and demonstrated reliability at Stage 4.

**Stage 5 must not be approached until the audit log has proven reliable and CLAW has been given visibility into all automated actions taken.**

---

## Assistant Operating Mode

The operating mode defines the level of autonomous behaviour the assistant is currently permitted to exercise. This is distinct from the Automation Maturity Model (Section 13), which describes the progressive capability stages. The operating mode describes the active behavioural posture at any given point in time.

### Mode Definitions

**Mode 1 — Passive**  
The assistant reads and surfaces information only. No actions are executed. No drafts are prepared without explicit request. The assistant answers questions and presents signals. This mode would be used during initial deployment or after a system incident.

**Mode 2 — Assistive (CURRENT)**  
The assistant parses user intent, prepares actions, and presents them for confirmation. Nothing is executed until the user confirms. All email actions, system tasks, draft generation, and follow-up creation require an explicit user trigger. The system may surface suggestions proactively (AI action analysis, daily summary) but does not act on them autonomously.

**Mode 3 — Semi-Autonomous**  
The assistant executes a defined set of pre-approved, low-risk task types without per-execution confirmation. Trust-listed task patterns are configured explicitly by the user. All executions are logged before the action is taken. Rollback paths exist for all semi-autonomous actions. This mode is not active and must not be activated until the conditions in Section "Assistant Authority Boundary" are met.

**Mode 4 — Autonomous**  
The assistant manages inbox structure and communication workflows on an ongoing basis. CLAW provides strategic input. The assistant executes and logs. Human confirmation is not required for routine actions. This mode requires a full trust model, a complete rollback system, and active CLAW oversight. This mode is not defined in sufficient detail to implement and must not be approached before Mode 3 is stable.

### Current Mode

**Mode 2 — Assistive**

Assistive mode means:  
- All actions require user confirmation before execution  
- No autonomous execution is permitted under any circumstance  
- Suggestions may be generated and displayed but are never acted upon without confirmation  
- This mode applies to all system task types, all email actions, all sends, and all inbox structural changes

Changing the operating mode is an architectural decision. It requires updating this section, updating the Automation Maturity Model section, and explicit sign-off. It must not happen as a side effect of feature development.

---

## 14. Future Direction

The following capabilities are the realistic next steps for the system task layer, in rough priority order:

**Sender-based rules.** Create rules that filter by `from` address rather than subject. Parser extension: extract email address or domain from input like "move all emails from bob@company.com to a folder".

**Rule and folder management UI.** A read-only view of existing Inbox child folders and message rules. This gives the user visibility into what the system has created. Requires adding a `GET /api/assistant/system-tasks/status` endpoint.

**Separate folderName and subjectContains.** Allow the user to specify a folder name different from the filter keyword. For example: "create a Clients folder and move emails with 'invoice' in subject to it". The parser currently forces them to be the same value.

**Multi-keyword rules.** Allow a rule to match on multiple subject keywords (a single rule with multiple entries in `subjectContains`). Currently each task creates one keyword per rule.

**Rule sequence management.** Read `sequence` values of existing rules before creating new ones, and insert at `max(sequence) + 1` to avoid all rules having sequence 1.

**Bulk folder/rule operations.** Allow the user to describe multiple folders in a single instruction and create them in a batch with a single confirmation step.

**Undo/rollback.** Given the audit log records folder IDs and rule IDs, a rollback path could delete the created folder (if empty) and rule. This would allow safe experimentation and recovery from accidental task executions.

**CLAW-initiated system tasks.** CLAW passes a structured `SystemTask` object directly to `POST /api/assistant/execute-system-task` without going through the natural language parsing path. This requires an authentication/trust mechanism between CLAW and this system, not yet designed.

### Priority Order

The following ordered list supersedes the prose ordering above for planning and backlog purposes:

1. Sender-based rules — highest-value parser extension for real-world inbox patterns
2. Rule management (view / edit / delete) — user visibility and control over what has been created
3. Bulk inbox actions — batch folder/rule creation from a single confirmation step
4. Rule suggestions — system-initiated proactive suggestions based on email volume patterns (CLAW-informed)
5. Controlled automation — Stage 3 trust-listed task execution without per-execution confirmation

Items 4 and 5 are contingent on the audit log being proven reliable and the CLAW integration being active. They must not be implemented before items 1–3 are complete and stable.

---

## 15. Known Challenges

### Context Loss Across AI Sessions

This document exists specifically to address this. AI agents working on this codebase in isolated sessions (VS Code Copilot, GPT, Claude) have no persistent memory of architecture decisions made in previous sessions. Without this file, each session risks:

- Re-implementing logic that already exists
- Introducing patterns that conflict with the existing architecture
- Making local changes that break the CLAW contract
- Drifting the execution layer into the orchestration layer

Every significant architectural decision made in this codebase should be reflected here before the session ends. This file should be the first thing read and the last thing updated.

### Parser Brittleness

The current parser handles a small, known set of linguistic patterns. Real user input is unpredictable. As the system is demonstrated to colleagues or users outside the primary operator, the percentage of unparseable input will increase. The right response to parse failures is always a clear, specific error message pointing to a working example — not a silent failure or a generic "I don't understand."

Do not fix parser brittleness with an LLM call in the parser. Fix it by expanding the pattern set deterministically.

### Risk of Overreach into CLAW

This is the most significant architectural risk in this system. As the execution layer grows, there is a persistent temptation to add "just a little" orchestration logic: "if the user gets more than 10 emails from a sender per week, automatically suggest a rule." This is strategic reasoning, not execution. It belongs in CLAW.

The rule: if a capability requires the system to decide what should be done (not just how to do it), it should not be in the MS365 Assistant.

### Balancing Flexibility and Safety

The confirmation model currently requires a click for every system task. This is safe but will become friction if the system is used frequently. The path from Stage 2 to Stage 3 in the maturity model requires a trust mechanism that has not yet been designed. Without it, either safety is compromised or usability suffers. This tension is unresolved in the current implementation and requires deliberate design work before Stage 3 is attempted.

### Single-Operator Assumptions

The current implementation assumes a single operator (Matt Calnan) and a single mailbox connection. The token storage (`ms_tokens.json`), priority overrides, and learning store are not multi-user scoped. If the system ever needs to support multiple operators, all stores will require a user/mailbox scoping key. This is not retroactively difficult, but it is a non-trivial refactor.

---

## 16. Current Priority Focus

The following items represent the most impactful near-term improvements to the system task layer, in priority order:

1. **Rule sequence management** — Fix the `sequence: 1` issue before the rule count grows. Multiple rules at sequence 1 create undefined evaluation order in Outlook.

2. **Folder/rule visibility endpoint** — The user currently has no way to see what folders and rules the system has created without opening Outlook. A lightweight `GET /api/assistant/system-tasks/status` that returns current Inbox child folders and message rules would close this gap immediately.

3. **Parser expansion to sender-based rules** — The next most common inbox organisation task after subject rules is sender-based filtering. This is the highest-value parser extension given real-world use patterns.

4. **Client/server parser sync strategy** — Define and implement a mechanism that prevents the JS parser in `assistant.html` and the TypeScript `systemTaskParser.ts` from drifting. Options: a single compiled output, shared constant tables, or a test suite that validates both against the same input/output pairs.

5. **Audit log read endpoint** — The log is written but not readable via API. Adding `GET /api/assistant/system-tasks/log` would allow the morning briefing, daily summary, or CLAW to incorporate historical task execution into its context.

---

*This document is a living specification. Update it whenever the system task architecture changes, new capabilities are added, or architectural decisions are made that affect the contract with CLAW. An outdated version of this file is worse than no file.*
