# ADR 099: Agent review and occasional source edits in Editor V2

Status: Proposed, 2026-12-12. The current approval policy remains in force.

Scope: [PRD](../prds/editor-v2.md), [revision authority](097-editor-v2-manuscript.md) and [compilation](098-editor-v2-rendering.md).

## Decision under review

An Agent proposal changes the manuscript only after review. A user can submit a source correction in one action.
Saving text, selecting a PDF passage and finishing a compile grant no independent permission to change the manuscript.

## Context

The primary writing Agent prepares changes. Readers work on a PDF and occasionally correct source themselves.
A displayed page can represent an old revision, a proposal or a draft. Coordinates cannot authorize edits.
Saving incomplete source must survive a restart without publishing it or asking the model to repair it.

## Proposed decision

### Workspace and navigation

For V2 only, replace the retained section editors and separate manuscript Preview in [ADR 083](083-tabbed-docking-workbench.md) with one manuscript tab.
Keep one content group, dockable tools, shared admission limits, Notebook isolation and [ADR 084](084-macos-native-menu.md) menus.
Open CodeMirror 6 on demand inside that tab. Use the stex mode for highlighting. Keep accessible commands, visible focus and keyboard review.
V2 does not use [ADR 082](082-deepseek-autocomplete.md) block completions. Preserve V1 preferences. Opening source never starts a model request.

During assembly, map file lines to section IDs, revision IDs, fragment IDs and source ranges.
Translate page coordinates through the PDF viewport. Consider all SyncTeX candidates, especially across page breaks.
Require a unique match against the visible text and surrounding context in the same snapshot.
Store exact source offsets in UTF-16 units. Never treat a PDF text offset as a source offset.
If ambiguous, request an explicit paragraph or section. Generated entries navigate to their managed source.
Keep candidate selection read-only for review. A new accepted edit requires a current, independently verified target.

Adapt [ADR 023](023-selection-based-quick-ai-actions.md) to freeze verified selections as data. Main revalidates the range before submission.
For [ADR 078](078-manuscript-comment-threads-and-agent-resolution.md) and [079](079-comment-acceptance-boundaries.md), use stable fragments instead of BlockNote IDs.
Keep delegated thread membership, verified reads, later model decisions and unique remapping. Preserve ambiguous threads for explicit relinking.
Page coordinates are temporary. Map comments inside every revision transaction, including Undo.

### Agent authority

Keep [ADR 068](068-agent-interaction-mode-ceilings.md) interaction ceilings separate from [ADR 044](044-live-approval-mode-reads-at-proposal-time.md) live approval preferences.
Ask and Plan cannot submit changes. Write can submit typed proposals. Preserve tool group restrictions and ACP capability negotiation (ADR 096).
Pi and capable ACP sessions share Main authorization. A provider without confirmed tools cannot edit or silently switch harnesses.
Expose bounded reads, fragment insertion, replacement, deletion and sanitized diagnostics. Use object-shaped schemas under [ADR 067](067-agent-tool-description-layering-and-demand-profiles.md).
Main requires the target ID, exact base revision and expected hashes for existing fragments.
The same conversation and run must read each affected fragment completely. An empty page or PDF selection alone grants no write permission. Keep [ADR 070](070-stable-bibliographic-reference-workflow.md) evidence checks.

Main reads the live preference at proposal creation. For V2 body, outline and image insertion proposals, require review even under Write Auto or YOLO.
This limits [ADR 043](043-write-auto-and-yolo-approval-semantics.md) only for those operations. Show the effective policy before submission.
Keep the stored preference, live controls and other proposal types, including Brief and Writing Rules. Never retroactively approve a paused proposal.

### Review and hand edits

| Event | Required behavior |
| --- | --- |
| Agent completes a proposal | Persist the immutable proposal. Show structure alone for an outline without body text. Render the first body and later changes. Compilation does not change the accepted head. Show semantic differences and layout together. |
| Candidate fails | Keep the prior page and show a safe diagnostic. A user request to repair starts a replacement through the normal Write path. Never silently start another model turn. |
| User requests changes or rejects | Retain lineage. A replacement needs new review. Rejection leaves accepted content unchanged. |
| User types or saves | Persist the latest draft in order. Never compile on each keystroke. Keep it private from default Agent context. |
| User chooses Re-render | Bind consent to this draft generation and base. Commit once after compilation and preflight, only if both still match. No separate approval or model call. Retain the draft on failure. |
| User accepts a candidate | Revalidate approval, proposal identity, required render inputs and all affected dependencies. A same-section draft blocks acceptance. |
| User cancels or closes | Cancel transient work. Keep durable drafts and undecided proposals. Reopening never resumes model calls automatically. |

Honor [ADR 003](003-section-proposal-refresh.md). Never apply an old base. Compare the retained base, current source and intended operations.
A provably independent change can produce a new pending proposal. Preserve the original lineage and require fresh preview and approval.
Mark an already satisfied edit without a revision. Mark ambiguous conflicts and require a new read. Keep outline version rules separate.
If only external render inputs change, render again before review. A stale manual submission keeps its draft and requires a new explicit submission.
Use [ADR 026](026-agent-change-set-batch-sequencing.md) for ordered decisions. Do not promise atomic cross-section changes. Defer inseparable edits.

Main rechecks the active session, draft or proposal generation, base revision and dependencies at commit time.
In one short transaction, record the revision, update assets and comments, then finish the proposal or clear only the submitted draft.
Preserve repeated-request safety. No-op edits create no revision. Perform compilation, indexing and materialization outside the transaction.
Undo restores an eligible parent as a new revision. Validate the resulting dependencies and preserve the current head if restoration conflicts.
Before navigation, close, snapshot, export or mutation, flush outstanding draft text with the existing purpose and session checks.
A flush never implies manual submission. A failed save blocks navigation and exposes retry. A snapshot includes the draft. Publication excludes it.

## Alternatives and migration

A separate candidate editor duplicates review state. Applying every keystroke makes invalid intermediate TeX authoritative.
Removing manual source edits forces a model round trip for trivial corrections. The chosen design keeps one explicit manual action.
Keep V1 tabs and approval preferences intact. Validate saved layouts by format. Ignore incompatible tabs without deleting the original layout.
Reject legacy BlockNote mutation endpoints in V2. Keep draft and approval endpoints inaccessible to model tools.

## Verification

Run [PRD scenarios V2-01 through V2-05 and V2-08](../prds/editor-v2.md#首版端到端验收清单).

| Exercise | Required result |
| --- | --- |
| Submit the first body under each approval mode with Pi and capable ACP sessions | Show a candidate before any body write. A repeated acceptance creates at most one revision. V1 keeps its existing policy. |
| Save a draft, submit it, then type again before compilation finishes | The late result changes neither the accepted revision nor the newer draft. Reopen restores the newer text. |
| Select repeated text across pages with the keyboard | Ambiguity requests a target. Missing read evidence blocks the write. Comments survive rejection, acceptance and Undo. |
| Resize tools and compose Chinese text during review | Focus and controls remain usable. Composition alone triggers no compilation or model request. |
