# MS365 Assistant Roadmap

## 1. Current Stage

Stage 2 — Approval

- User confirmation is required before execution.
- No autonomous execution is enabled.
- Execution paths use deterministic logic.

## 2. Roadmap Philosophy

- Build execution depth before automation.
- Prioritize control before autonomy.
- Avoid AI-driven unpredictability in execution paths.
- Every roadmap step must reduce user effort without reducing safety.

## 3. Phase 1 — Inbox Control Expansion (Immediate)

Goal: Expand system task capabilities.

- Sender-based rules (from address filtering)
- Multi-condition rules (subject + sender)
- Folder hierarchy support
- Improved parser coverage

Constraint:

- Execution remains confirmation-based.

## 4. Phase 2 — Visibility & Management Layer

Goal: User can see and manage what the system created.

- Rule viewer (list rules)
- Edit rules
- Delete rules
- Folder visibility improvements

## 5. Phase 3 — Bulk & Efficiency Actions

Goal: Reduce repetitive actions.

- Bulk apply rules
- Multi-email actions
- Batch follow-ups
- One-click cleanup actions

## 6. Phase 4 — Assisted Execution

Goal: Reduce confirmation friction.

- One-click approvals
- Grouped approvals
- Apply to similar emails

Still requires:

- User awareness and control.

## 7. Phase 5 — Controlled Automation

Goal: Allow safe autonomous actions.

- User-approved auto-rules
- Auto-follow-ups (low risk)
- Auto-sorting

Requirements:

- Logging
- Reversibility or full audit trace
- Explicit user opt-in

## 8. Phase 6 — Full Assistant Mode (Long Term)

Goal: AI manages inbox under supervision.

- Automatic organization
- Automatic follow-ups
- Priority-driven execution

Constraint:

- CLAW remains the decision layer.

## 9. Dependency Rules

- Phase 2 must be complete before Phase 4.
- Visibility must exist before automation.
- Logging must exist before autonomy.
- Parser improvements must precede automation.

## 10. What NOT to Build

- No free-form AI automation.
- No autonomous sending (yet).
- No CLAW duplication.
- No over-complex rule engines.

## 11. Immediate Next Actions

1. Sender-based rules
2. Rule visibility UI
3. Parser expansion

### 12. Execution Guardrails

All future development of the ms365 assistant must follow these rules:

* Do not introduce autonomous execution before visibility and control layers are complete
* Do not expand parser capability without maintaining deterministic behavior
* Do not add features that duplicate CLAW responsibilities
* Do not introduce AI-driven behavior that cannot be explained or predicted
* All new execution paths must:

	* be idempotent
	* return structured outputs
	* be logged
* All user-impacting actions must remain:

	* visible
	* reversible or traceable
* System complexity must increase only when it reduces user effort

These guardrails are non-negotiable and must be enforced across all phases.
