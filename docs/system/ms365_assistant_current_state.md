# MS365 Assistant — Current State

**Last Updated:** 2026-03-27  
**Status:** Stable — production-safe after system-task rollout

---

## 1. What Was Just Built

### System Task Handling — Folders + Rules

Natural language inbox management via the Ask Assistant input. Users can type instructions like "create a BNI folder and filter emails with BNI in subject" and the system parses, confirms, and executes the operation against Microsoft Graph.

**Files added:**

| File | Purpose |
|---|---|
| `src/lib/assistant/intentClassifier.ts` | Classifies input as EMAIL_ACTION / SYSTEM_TASK / QUESTION / UNKNOWN |
| `src/lib/assistant/systemTaskParser.ts` | Parses SYSTEM_TASK input into a structured task object |
| `src/lib/msgraph/folders.ts` | `getOrCreateInboxChildFolder()` — idempotent folder creation under Inbox |
| `src/lib/msgraph/rules.ts` | `getOrCreateInboxRule()` — idempotent rule creation with dedup check |
| `src/lib/systemTaskLog.ts` | Append-only audit log writer |
| `data/system_task_log.json` | Runtime log file (auto-created on first execution) |

**Files modified:**

| File | Change |
|---|---|
| `src/routes/assistant.ts` | Added `POST /api/assistant/system-task/classify` and `POST /api/assistant/execute-system-task` endpoints |
| `public/assistant.html` | Added confirmation UI, `classifyIntentClient()`, `parseSystemTaskClient()`, `executeSystemTask()`, structured result display |

---

## 2. Current Capabilities (Delta — New or Recently Changed)

- **Intent classification** — deterministic substring matching; no LLM involved
- **System task parsing** — three regex patterns covering quoted keywords, "folder for X", and "create X folder" forms
- **Inbox-scoped folder creation** — folders created under `/me/mailFolders/inbox/childFolders`, not mailbox root
- **Idempotent folder creation** — reads existing child folders before writing; reuses on case-insensitive name match
- **Idempotent rule creation** — reads existing rules before writing; skips creation if an enabled rule already matches on `subjectContains` + `moveToFolder`
- **Structured execution response** — returns `folderCreated`, `folderAlreadyExisted`, `ruleCreated`, `ruleAlreadyExisted`, `folderId`, `ruleId`, `message`
- **Confirmation UI** — task parameters shown before execution; no API call made until user confirms
- **Audit logging** — every execution attempt (success or failure) written to `data/system_task_log.json` with id, timestamp, instruction, task, and outcome
- **Frontend outcome display** — status message reflects actual outcome (created vs already existed) per sub-operation

---

## 3. In Progress

None — system stable after system-task rollout.

---

## 4. Next Priorities

1. **Sender-based rules** — parser extension to create rules filtering by `from` address or domain
2. **Rule management UI** — read-only view of existing Inbox child folders and message rules; requires `GET /api/assistant/system-tasks/status` endpoint
3. **Parser expansion** — broader natural language coverage; handle separate folder name and subject keyword; handle multi-keyword rules
4. **Bulk inbox actions** — batch folder/rule creation from a single confirmation step
5. **Execution result refinement** — rule sequence management (`sequence: 1` conflict); rollback path for partial failures

---

## 5. Known Issues / Gaps

**Parser is pattern-based with narrow coverage.**  
Three regex patterns cover the most common phrasings. Input outside those patterns returns null and shows a guidance message. There is no fallback inference.

**No clarification loop.**  
When parsing fails, the system returns a static error message. It cannot ask a follow-up question to resolve ambiguous input. Until implemented, the system must not attempt to execute on partial parses.

**No rule visibility or management UI.**  
Users cannot see what folders and rules the system has created without opening Outlook directly. No edit or delete capability exists.

**No undo capability.**  
The audit log records folder IDs and rule IDs, but there is no rollback endpoint. Folders and rules created by the system must be removed manually in Outlook if needed.

**Rule sequencing conflict.**  
All rules are created with `sequence: 1`. Outlook's tiebreaking order for equal-sequence rules is unspecified. With multiple rules at sequence 1, evaluation order is undefined.

**Client-side parser is a manual replica.**  
`classifyIntentClient()` and `parseSystemTaskClient()` in `assistant.html` mirror the TypeScript implementations but have no automated sync mechanism. They can drift independently.

---

## 6. Stability Status

System is stable and production-safe.

All new execution paths are idempotent. Re-running the same command produces the same mailbox state. Every execution attempt is logged. Confirmation is required before any Graph write. No existing email workflows were modified.

---

## 7. Notes

- System task execution is idempotent — safe to re-run commands without creating duplicate folders or rules
- Logging via `systemTaskLog.ts` ensures full traceability for every execution attempt including failures
- The `execute-system-task` endpoint never accepts tokens from the client — all auth is server-side via `ensureValidAccessToken()`
- Parser confidence is binary (match or null) — the system never guesses; ambiguous inputs are rejected cleanly
- See `docs/system/ms365_assistant_master_context.md` for full architectural context and design rules

---

### 9. Operational Risk Notes

* System task execution modifies inbox structure (folders and rules)
* Changes are persistent and affect all future email flow
* No undo mechanism currently exists
* User confirmation is the only safeguard at this stage

Risk Level: Controlled (due to confirmation-first execution model)
