# Implementation History

This chronology records cross-phase work and maintenance that has no numbered Phase file.
Completed checkpoint details remain in the Phase files under `docs/implementation-todo/`.

Long entries recorded before 2026-10-22 are summarized here. Each summary links to its complete
original text at commit `493f02a`, which retains every command, count, digest, and
failure record. Decisions live in the ADRs, not in this log. New entries follow the format in
[ADR 092](../adrs/092-documentation-evidence-archive.md).

## 2026-07-16

- Completed Checkpoint 19.5 convergence and its audit remediation: ephemeral MinerU capabilities,
  seven durable job types, frozen Agent boundaries, three persistent worker roles, one atomic file
  writer, and 1536D sqlite-vec benchmark evidence.
- A source-level audit of Checkpoints 1–19 opened Checkpoints 19.6 and 19.7 for the remaining
  gaps. It also pruned recent-project pointers to five and removed superseded one-shot worker entry files.
- Archived the "Stable Default Window State" maintenance here from the removed `maintenance.md`.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-07-16).

## 2026-07-17

- Completed the approved Checkpoint 19.6/19.7 remediation and final gate. The
  C2 backfill covers the import progress/cancel/retry/delete/open/reveal flow,
  MinerU cancellation races, reverse and concurrent normalization completion,
  terminal parse failure, direct IndexClient stale/unmatched responses,
  parse/index activation races, and packaged provider-failure/stale-session
  scenarios. The current sidebar project assertion is shared by the writing
  workspace and project lifecycle E2E helpers.
- Added a post-build source-fingerprint recheck so a superseded index
  generation is never activated, and fixed the packaged smoke harness to
  create its project parent and wait for a real hybrid evidence hit instead of
  treating an earlier empty-index job as readiness.
- Final evidence: local Biome check (one existing shadcn cookie warning), Node
  and web TypeScript, Electron-hosted Vitest 70 files/322 tests, production
  `electron-vite build`, full Electron Playwright E2E 11/11, unpacked
  electron-builder packaging, packaged sqlite-vec/provider-fallback/stale-
  session smoke, and runtime app.sqlite inspection (application_id 1464615248,
  user_version 1, valid schema_manifest). The pnpm wrapper was unavailable
  because Corepack rejected the pnpm 11 registry signature; equivalent local
  commands passed. Checkpoint 20 remains not started.

## 2026-08-06

- Reduced `current-plan.md` to the active Checkpoint 26.9 state, its completed baseline, next
  authorized work, and deferred scope. Reduced `implementation-todo.md` to the active gate and a
  routing index for Phase evidence. Corrected stale Checkpoint 24 wording in `architecture.md`.
  No architecture decision, product boundary, or checkpoint scope changed.

## 2026-08-09

- Locally completed the authorized Checkpoint 27 Electron E2E evolution while leaving Checkpoint
  26.9 blocked. The suite now uses isolated per-test projects, stable manifest-backed scenario IDs,
  critical and packaged tiers, two workers, strict renderer error handling, keyboard/focus and
  axe-core accessibility coverage, and versioned fail-closed packaged evidence. The pull-request
  workflow includes an Ubuntu critical gate while the tagged workflow retains complete
  cross-platform coverage.
- Local verification passed `check:fast`; 115 Electron-hosted Vitest files with 583 passing tests
  and one opt-in benchmark skipped; 20/20 full Electron E2E scenarios with no flaky or skipped
  results; 6/6 critical scenarios; the no-identity macOS arm64 package gate with 12 packaged smoke
  and 15/15 packaged E2E scenarios; and 22 recovery cases from 20 sources. Hosted Ubuntu and
  four-target evidence remains pending because no commit, push, tag, or workflow dispatch was
  authorized.

## 2026-08-12

- Completed Checkpoint 29 (manuscript-wide literal Find, ADR 021), Checkpoint 30 (safe
  manuscript-wide Replace, ADR 022), and Checkpoint 31 (bounded selection actions through the
  ordinary Agent conversation, ADR 023).
- Release metadata advanced through `0.2026.8.14`–`0.2026.8.16`. Each step produced a local no-Team-ID
  macOS arm64 App. No commit, tag, hosted CI, or publication ran.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-12).

## 2026-08-13

- Completed the remaining Phase 11 sequence: Agent-native review (ADR 024), Agent tasks and
  progress (ADRs 025–026), figure identity and asset catalog (ADRs 027–029), DOCX/LaTeX/PDF
  publication and presets (ADRs 030–031), Main-owned Markdown and LaTeX import (ADRs 032–034),
  annotations (ADR 035), project clone (ADR 036), and project templates (ADR 037).
- Final Phase 11 verification passed on macOS arm64 at `0.2026.8.16`. The application icon was
  replaced and then refined.
- Started Phase 12 (Use And Fix): Checkpoint 48 composer refinement (ADRs 038–040), Checkpoint 49
  Main-owned Follow-up queue (ADR 041, commit `45cb477`), and Checkpoint 50 Agent tool contract
  hardening (ADR 042, contract v8).

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-13).

## 2026-08-14

- Accepted ADR 043 and completed the authorized approval-semantics refinement. `manual` is
  unchanged; the middle mode is presented as Write Auto and applies every section, outline, and
  image proposal without block/character limits while Brief and Writing Rules changes still pause;
  `yolo` keeps its name and applies every proposal kind including Brief/Writing Rules changes.
  Persisted mode values, CHECK constraints, run snapshots, and IPC contracts are unchanged (no
  migration). New policy matrix tests and the updated session-service matrix passed (67 focused
  tests). No commit, push, hosted CI, package, or release action was performed.
- Accepted ADR 044 and completed the approval-mode decoupling refinement. `setApprovalMode` no
  longer refuses changes during an active run or pending review, proposal decisions read the
  session's current mode at proposal time instead of the run-start snapshot (kept as audit
  history), and the Renderer approval picker stays enabled during runs and review pauses. New
  mid-run and review-time mode-change tests passed in the focused suites (69 tests). No commit,
  push, hosted CI, package, or release action was performed.

## 2026-08-17

- Accepted ADR 046 and completed Checkpoint 51 to align Pi provider-context pruning with the active
  tool loop: current user anchoring, atomic assistant/result batches, full newest-read retention,
  non-authoritative projection of completed older reads, and one smaller sequential recovery before
  a no-replay terminal failure. Focused/static/Electron gates, 40/40 full Real-Electron scenarios,
  25 recovery fixtures, 12 packaged smoke scenarios, and 28/28 packaged E2E scenarios passed. The
  authorized delivery is one feature commit fast-forwarded to `origin/main`, explicitly excluding
  `cordis-reform`; package artifacts remain ignored and unpublished.

## 2026-08-18

- Local candidate `v0.2026.8.17` was tagged and built (no push or hosted CI).
- Completed Checkpoints 52–57:
  - Checks workspace with Knowledge citation coverage (ADR 047).
  - Cross-section image copy and move (ADR 048).
  - Writing-specific v3 compaction handoff (ADR 049).
  - Context-usage indicator (ADR 050).
  - Step capsule plan popover.
  - Fixed image-generation provider catalog with Gemini, OpenAI, and xAI (ADR 051, app.sqlite v9).

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-18).

## 2026-08-19

- Completed Checkpoints 58–61:
  - Preview workspace for the whole manuscript.
  - Google Vertex AI image source using local ADC (ADR 052), plus a large inline image repair.
  - Writing Skills as visible per-run tool reads (ADR 054).
  - `$skill-name` mentions (ADR 055).
- Local candidates `v0.2026.8.18`–`v0.2026.8.20` were tagged and built.
- Reconciled the plan, tracker, and Phase records after Checkpoints 48–61. The former CP27–28
  tracker evidence moved to `implementation-todo/phase-agent-writing.md`.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-19).

## 2026-08-20

- Completed Checkpoint 62, which reorganized Settings into General, Keyboard Shortcuts, and About
  & Diagnostics.
- Completed Checkpoint 63:
  - Agent thinking orbs and a review border beam.
  - One semantic Proposal dispatcher for the timeline and the Writing Task change set.
- Built local hands-on macOS arm64 Apps for both checkpoints.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-20).

## 2026-08-23

- Completed these checkpoints:
  - Checkpoint 64: bounded dependency refresh to Electron 43 (ADR 056).
  - Checkpoint 65: native Inline Math with schema v4 and migration 0037 (ADR 057).
  - Checkpoint 66: transient Notebook workspace (ADR 058).
  - Checkpoint 67: optional first-run onboarding (ADR 059).
  - Checkpoint 68: native Block Math and the schema-v5 plain-content Diagram, with migration 0038 and Agent contract v9 (ADR 060).
- Candidate `v0.2026.8.21` was tagged and pushed. Local candidate `v0.2026.8.22` was tagged and
  built with a DMG and ZIP.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-23).

## 2026-08-25

- Completed Checkpoint 71 (ADR 063): bounded complete-run compaction scanning, finalization of
  pathological tool loops, and recovery of Pi continuations.
- Completed Checkpoint 72 (ADR 064): disposable re-readable tool bodies, exhaustive continuation
  facts, and validation of the final escaped compaction prompt budget.
- Local candidate `v0.2026.8.25` was tagged at `456e837` and built.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-25).

## 2026-08-24

- Completed Checkpoint 69 (ADR 061): Agent Harness Protocol v10 `ask_user`, Main-owned in-run
  waiting, and the shadcn Questionnaire.
- Completed Checkpoint 70 (ADR 062): Notebook on the shared Pi session runtime as a read-only
  selected-source Agent.
- Local candidates `v0.2026.8.23` (`ecfca0b`) and `v0.2026.8.24` (`bc6227a`) were tagged and built.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-24).

## 2026-08-26

- Accepted ADR 065 and completed Checkpoint 73. The Agent sidebar now presents conversation status
  in its searchable header, groups sessions by attention, collapses successful activity into
  human-readable summaries, keeps a bounded inline Writing Task row and one prioritized attention
  dock above the composer, exposes only non-default composer context, and progressively discloses
  waiting follow-ups. Forty-six focused Renderer tests, `check:fast`, 200 Electron-hosted files /
  1,140 tests with three intentional benchmark skips plus production build, and the fresh 46/46
  Real-Electron manifest passed. Runtime inspection covered the 640 px desktop Agent sidebar;
  scoped Impeccable and `git diff --check` also passed. No dependency,
  database, IPC, Agent protocol, permission, persistence, package/release, commit, tag, push,
  signing, or publication action ran.
- Built the separately authorized local Checkpoint 73 macOS arm64 App from the current dirty
  worktree. The initial gate correctly stopped because CP72 had changed a protected Agent recovery
  source; its single manifest digest was refreshed and all 27 recovery cases from 25 sources then
  passed. The unpacked-only no-identity gate verified Electron 43.4.1 / ABI 148, arm64 native
  modules, 53,287 ASAR entries, 12/12 packaged smoke scenarios, and 33/33 packaged E2E scenarios,
  and produced `dist/macos-arm64/mac-arm64/WriteLLM.app`. No DMG, ZIP, candidate, commit, tag, push,
  hosted CI, Apple Developer ID signing, notarization, release, promotion, or publication ran.

## 2026-08-28

- Completed Checkpoint 74 (ADR 066, Protocol v11): hash-bound table reads, typed table edits, and
  table projection to portable Markdown, PDF, and LaTeX.
- Completed Checkpoint 75 (ADR 067, Protocol v12): layered tool descriptions, run-local
  capability groups, exact envelope budgets, and object-root schemas. Follow-up maintenance projected root-union
  properties for LM Studio compatibility.
- Provider Base URLs may use HTTP for localhost and numeric `10.*`, `100.*`, `127.*`, and `192.*`
  IPv4 hosts. Other hosts still require HTTPS.
- Built local trial Apps. Source candidate `0.2026.8.26` was committed, tagged, and pushed for Checkpoints 73–74.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-28).

## 2026-08-30

- Published `WriteLLM 0.2026.8` from immutable `v0.2026.8.45` as the first public, explicitly
  unsigned four-platform GitHub Release, with checksums and an unsigned release manifest.
- Completed Checkpoint 26.9 with run `33299058552`, which passed the shared static and fixture gate and four
  independent native build-only jobs. Hosted CI was narrowed to build-only packaging under revised
  authorization.
- Candidates `v0.2026.8.37`–`v0.2026.8.44` were retained as failed hosted evidence. Each exposed
  platform-specific E2E races, such as Floating UI reference loops, settlement waits, and timeouts,
  and each one's fix advanced the next candidate.
- Moved `pnpm/action-setup` to the Node 24-based v6.0.10.
- The Thermo-Nuclear P0/P1 audit found no P0 issues and remediated three P1 issues: atomic Writing Skill rollback,
  fail-closed schema roots, and the tag-CI source verifier. A structural remediation then removed
  duplicated logic and split oversized modules and tests.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-30).

## 2026-08-29

- Resumed Checkpoint 26.9 after the repository became public. Unsigned cross-platform CI was
  restored and limited to pushed tags.
- Candidates `v0.2026.8.27`–`v0.2026.8.36` were retained as failed hosted evidence:
  - pnpm 12 lock metadata.
  - Multibyte filenames and SQLite handles.
  - Windows CRLF and test budgets.
  - Linux credential backend lifetimes.
  - BlockNote and Floating UI loops.
  The validation matrix became four independent per-platform pipelines.
- Accepted ADR 068 and completed Checkpoint 76:
  - Sticky Ask, Plan, and Write ceilings.
  - Migration 0039 and Protocol v13.
  Checkpoint 77 stays paused.
- Aligned the pnpm pin to the approved 11.17.0.
- Maintenance:
  - Agent model-selection recovery after Provider changes.
  - Generated-image proposal terminalization and orphan recovery.
  - Gemini/Vertex blockless `read_section` compatibility.
  - Read-section title presentation.
  - Compaction status markers.
- Built local trial Apps.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-29).

## 2026-08-31

- Completed Phase 27 Checkpoint 78 (ADR 070):
  - Project-authoritative stable References.
  - One user-selected Zotero/Better BibTeX connector.
  - Bilingual citekeys.
  - Evidence-bound Agent citations.
  - CSL formatting and bibliography-aware export.
- Completed Phase 26 Checkpoint 76.1 (ADR 069): permanent content-addressed Agent request traces,
  with persistence acknowledged before provider dispatch.
- Candidates `v0.2026.8.46` (`1f53c5c`, pnpm 11.17.0 tag CI) and `v0.2026.8.47` (`7bb8552`) were
  built, tagged, and pushed. No release was published.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-31).

## 2026-08-31 — Checkpoint 78 candidate v0.2026.8.48

- Advanced release metadata to `0.2026.8.48` for the completed stable Reference, Zotero import,
  bilingual citation, CSL formatting, and bibliography export work under ADR 070.
- Rebuilt the no-Team-ID macOS arm64 App and passed the complete package gate: 31 recovery fixtures
  from 29 sources, 53,318 ASAR entries, 12 packaged smoke scenarios, and 34/34 packaged Electron
  scenarios. The gate produced a 238,989,574-byte DMG
  (`3cb327237e2f209129a25f8bcd9ed57946927d51b4e325cefbbe866a4c15b37a`) and a
  237,195,396-byte ZIP
  (`5abfc87272f80fb860f8f8b8970e0938fab58dbc8016b1c86c5dba6b41b4ebae`).
- Committed the source snapshot, created annotated tag `v0.2026.8.48`, and atomically pushed
  `main` plus the tag to GitHub under explicit authorization. Apple Developer ID signing,
  notarization, GitHub Release creation, promotion, and publication were not performed.
- Completed Agent staged-tool preflight and citation-recovery maintenance. The Worker now snapshots
  the exact model-visible tool specifications for each provider request and preserves the concrete
  policy rejection selected before dispatch. Activated tools with malformed arguments therefore
  report schema paths instead of `unknown_tool`, policy failures retain their actual cause, and
  duplicate diagnostics from the same model response are collapsed while Pi still receives each
  individual tool result. Main tracks only the active request's monotonic citation evidence state:
  a fresh failure requests `search_knowledge` then `read_citations`, a completed search resumes at
  `read_citations`, and expanded citations direct the model to repair its existing arguments. The
  two focused suites passed 37 tests; `check:fast` passed; and the Electron gate passed 215 files /
  3 skipped benchmark files and 1,194 tests / 3 skipped benchmark tests, followed by a successful
  production build. `git diff --check` passed. No staged-loading redesign, protocol version,
  database migration, dependency, package, release, commit, tag, or push action was performed.

## 2026-08-31 — Checkpoint 79 unified Reference import

- Completed Phase 28 Checkpoint 79 (ADR 070): one Reference-first prepare/confirm flow for Zotero
  metadata and PDF attachments, with no orphan `doc-*` References.
- Maintenance:
  - The Agent Knowledge reads now inject project Reference authority, and exact encoded `doc-*` tokens resolve.
  - Citation Coverage, availability checks, and citation clicks now use exact project citekeys.
- Built a local trial App.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-08-31--checkpoint-79-unified-reference-import).

## 2026-09-01 — Candidate v0.2026.8.49 Reference citekey maintenance

- Built and locally verified the user-authorized `v0.2026.8.49` no-Team-ID macOS arm64 trial
  candidate. The focused Citation Coverage E2E and all 48 fresh Electron E2E scenarios passed.
  The complete package gate verified 31 recovery fixtures from 29 sources, 53,318 ASAR entries,
  all 12 packaged runtime smoke scenarios, and all 34 packaged Electron scenarios without flakes,
  skips, or failures. It produced a 239,026,198-byte DMG
  (`86a63b5c1c3bba4c7430843e03ee7f23e565312c57ffc9a0254a7735d23749ca`) and a
  237,205,662-byte ZIP
  (`0759070c04215d78b5ad2b2788a4cd9f4ff7b6410345b70086579b21a1ab17c7`) under
  `dist/macos-arm64`. The recovery fixture manifest was refreshed for the migrated Citation
  Coverage E2E assertions. Source commit, tag, and push remain pending; Developer ID signing,
  notarization, GitHub Release creation, promotion, and publication were not performed.
- Committed the verified source as `39e9a84`, created annotated tag `v0.2026.8.49`, and atomically
  pushed `main` plus the tag to GitHub under explicit authorization. The immutable tag points to
  the verified source commit. Apple Developer ID signing, notarization, GitHub Release creation,
  promotion, and publication were not performed.

## 2026-09-01 — Checkpoint 80 live Agent request retry

- Completed Phase 29 Checkpoint 80 (ADR 071). `Retry request` and `Continue` restore the exact live Pi
  request through a one-use Main-authorized capability, with a schema-v4 `model_retry` lineage
  event. They never duplicate user messages or replay tools.
- Non-blocking tool preflight failures render as compact expandable rows.
- Built a local `0.2026.8.49` trial App.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-01--checkpoint-80-live-agent-request-retry).

## 2026-09-01 — Checkpoint 81 token-pressure Agent context compaction

- Completed Phase 30 Checkpoint 81 under ADR 072. Ordinary automatic compaction now depends only
  on the final model-visible token budget; durable event count and payload bytes no longer trigger
  it. Provider-overflow recovery, the 2,000-event source ceiling, 180-event tool-loop finalization,
  payload-v3, recent raw turns, and rebuilt project authority remain unchanged.
- The single rolling summary now merges the prior checkpoint with newer events, carries still-active
  requirements and unfinished work, records superseded directions, and treats its `Next action` as
  background orientation. The latest real user message remains the current action source.
  `/compact` invokes the existing manual path immediately from the slash catalog without adding a
  user message; Add context remains scope-only and the header action retains its confirmation.
- Focused coverage passed 59 tests. `pnpm check:fast` passed; the complete Electron gate passed 229
  files and 1,246 tests with three benchmark skips plus the production build; and all 49 fresh
  Electron E2E scenarios passed without failures, flakes, or skips. `git diff --check` passed. No
  package, release, commit, tag, push, signing, notarization, promotion, or publication action was
  performed.
- Built and fully verified the separately authorized no-Team-ID macOS arm64 App containing the
  completed Checkpoint 80 and Checkpoint 81 changes. The package gate verified 31 recovery fixtures
  from 29 sources, 53,318 ASAR entries, all 12 packaged runtime smoke scenarios, and all 34
  packaged Electron scenarios without failures, flakes, or skips. It produced
  `WriteLLM-0.2026.8.49-arm64.dmg` (239,010,230 bytes,
  `e69917cb1e44b1125962b68b3d790bb279e24172381facc76325ecd24e7a49c4`) and
  `WriteLLM-0.2026.8.49-arm64.zip` (237,206,167 bytes,
  `6779135acae153e2d4528df991a51fb4477824d5e626e5230c9ec264f07d8bad`) under
  `dist/macos-arm64`. No Developer ID signing, notarization, tag, release, promotion, or
  publication action was performed.

## 2026-09-01 — Checkpoint 82 explicit Writing Skill injection

- Completed Phase 31 Checkpoint 82 under ADR 073. Leading `$skill-name` requests now resolve in
  Main to one atomic first-request package containing ordered roots and a stable, deduplicated
  dependency closure. Automatic candidates remain metadata-only and continue through visible
  `read_writing_skill` calls. Explicit success creates no synthetic tool activity; explicit
  ambiguity, unavailability, cycles, limits, integrity, or budget failure drops the whole package,
  records a degraded schema-v3 snapshot, and continues with the valid automatic catalog.
- Removed every incomplete-Skill preparation gate from assistant deltas, downstream tools, final
  answers, and run settlement. Automatic root-only, partial-dependency, failed-read, and no-Skill
  runs can complete normally. The one-entrypoint and no-mixed-tool protocols remain recoverable
  tool errors. New runs route from current user text and current registry state rather than replaying
  prior snapshots; historical `skill_request_unfulfilled` parsing and display remain readable.
- Two focused batches passed 96 and 84 tests. `pnpm check:fast` passed; the clean Electron gate
  passed 229 files and 1,253 tests with three benchmark skips plus the production build; and all 49
  fresh Electron E2E scenarios passed without failures, flakes, or skips. The scoped Impeccable
  detector and `git diff --check` passed. No package, release, commit, tag, push, signing,
  notarization, promotion, or publication action was performed.

## 2026-09-02 — Checkpoint 82 trial package

- Refreshed the recovery manifest for the three intentionally changed protected Agent test sources
  and replaced the obsolete fail-closed Skill test name with the CP82 non-blocking completion test.
  The complete no-Team-ID macOS arm64 package gate verified 31 recovery fixtures from 29 sources,
  53,318 ASAR entries, all 12 packaged runtime smoke scenarios, and all 34 packaged Electron
  scenarios without failures, flakes, or skips. The default parallel packaged-E2E attempt first
  exposed host-load window-startup timeouts; the complete gate passed with its supported
  interactive single-worker mode without terminating the user's existing app.
- Produced `WriteLLM-0.2026.8.49-arm64.dmg` (239,010,676 bytes,
  `cfc8551ecbc8043e0cf2f7f4ca2550d8782df950fa6006751f78055008a0b10d`) and
  `WriteLLM-0.2026.8.49-arm64.zip` (237,203,201 bytes,
  `0edfbf0b7b570f892b3c4d589afb12f88b598dfb3219f393c0acebc2dbc34624`) under
  `dist/macos-arm64`. No Developer ID signing, notarization, release, commit, tag, push, promotion,
  or publication action was performed.

## 2026-09-02 — Checkpoint 83 Agent Occam ablation and error propagation

- Completed Phase 32 Checkpoint 83 under ADR 074. Removed event-count finalization, duplicate
  project/Worker admission caps, rolling compaction budgets, one-recovery read state, Skill count
  and preload gates, trace ACKs, and live retry capabilities/UI. Context now uses one old-prefix
  summary plus recent raw turns; Skills are progressive and trace recording is best effort.
  Protocol v14, v4 context/Skill snapshots, and v2 safe failure diagnostics retain legacy readers
  without a database migration. Production runtime code is reduced by 778 lines.
- Deterministic replay and fault injection cover each removed guard and retained authority,
  privacy, approval, mutation, and no-replay invariant. Focused suites, `check:fast`, 1,275
  Electron-hosted tests with three benchmark skips, the production build, all 49 fresh silent
  E2E scenarios, the scoped Impeccable detector, and final style/diff checks passed.
- The full no-Team-ID macOS arm64 package gate passed with 31 recovery fixtures, 53,318 ASAR
  entries, 12 packaged runtime smoke scenarios, and 34/34 packaged E2E scenarios without
  failures, flakes, or skips. The verified App, DMG, and ZIP are under `dist/macos-arm64`.
  Detailed ablation evidence, artifact hashes, and the upstream Pi cause-loss limitation live in
  [`../implementation-todo/phase-32.md`](../implementation-todo/phase-32.md).
- No real provider, dependency/setting addition, migration, release, commit, tag, push, Developer
  ID signing, notarization, promotion, or publication action was performed.

## 2026-09-02 — Recent-project removal and explicit close/quit actions

- User-authorized maintenance adds an accessible remove button to each recent project. Main
  validates the opaque project ID and reuses `RecentProjectsRepository.remove`; only the
  `app.sqlite` pointer is removed. Manual reopening uses the existing upsert to restore it.
- Removed the Switch project menu entry. Close project and return to chooser preserves the
  existing final-flush/session-revocation path. Quit WriteLLM validates sender authority, closes
  any open project, requires the closed lifecycle state, and then enters the existing shutdown
  coordinator. A failed close keeps the app running for recovery. No migration or dependency change.
- Verification: `pnpm check:fast`; 45 tests across project IPC, application IPC, recent-project
  persistence, and shutdown coordination; `pnpm build`; and the focused `project.lifecycle-restart`
  Electron E2E scenario passed. Runtime: Electron 43.4.1, embedded Node 24.18.1, ABI 148, macOS
  arm64. Host pnpm 11.17.0 matched the manifest; host Node 26.8.1 produced an engine-range warning,
  with no toolchain or manifest changes. The scoped Impeccable detector reported no findings.
- Real E2E evidence covers pointer removal without manifest mutation, persistence across restart,
  manual reopening restoring the row, chooser-based project changes, stale-session rejection,
  exit from the chooser and an active editor, and final-edit persistence after quit/restart.
  Initial runtime verification caught a missing TooltipProvider, which was corrected; a subsequent
  test-cleanup failure after successful quit was corrected by retaining the process handle before
  shutdown. The final run passed without renderer errors, retries, skips, or flakes. Chooser and
  menu screenshots were inspected. Existing E2E close locators were updated to the explicit label.
- No package, release, signing, commit, tag, or push action was performed.

## 2026-09-02 — Desktop-only test and documentation boundary

- The user explicitly authorized removing narrow-window/mobile adaptation and verification
  requirements, including targeted cleanup of historical ADR and Phase text. Product guidance
  retains normal desktop Agent sidebar usability, control non-overlap, keyboard access, and
  panel resizing. Existing UI implementations and window defaults are unchanged.
- Removed dedicated window shrinking, breakpoint waits, mobile navigation, geometry assertions,
  and screenshots from six Electron E2E files. Independent editing, Find/Replace, persistence,
  preview, math, citation, accessibility, and Agent checks remain at desktop sizes. All 28 scenario
  IDs and suite tags are preserved; the test files have 226 fewer lines than the starting worktree.
- Verification: `pnpm check:fast`, `pnpm build`, and the six-file focused `pnpm test:e2e` run passed
  all 28 scenarios in 1.1 minutes without failures, retries, flakes, or skips. The run enabled
  `WRITELLM_CP73_SCREENSHOT_DIR` and exercised the retained desktop Agent panel resize and
  screenshot branch. E2E ran outside the sandbox through the normal silent runner.
- Runtime: Electron 43.4.1 / ABI 148, macOS arm64; host pnpm 11.17.0 matches the manifest. Host
  Node 26.8.1 emits the existing warning against the declared Node 24.x engine range. The gates
  passed without changing the host toolchain, dependencies, or version pins.
- Final tracked-document and test audits found no remaining narrow-window acceptance requirement
  or dedicated test path. Desktop policy exclusions, ordinary sidebar checks, narrow authority
  boundaries, and performance responsiveness terminology remain intentional. `git diff --check`
  passed.
- No product implementation, API, schema, package/release, signing, commit, tag, or push change
  was made by this maintenance; unrelated starting worktree changes were preserved.

## 2026-09-02 — Layered verification and single-assembly packaging

- Separated build from verification:
  - Plain builds compile without checks.
  - Composite gates own static checks and one compile.
  - `check:full` and `check:package:smoke` were added.
  - Ordinary changes default to focused tests.
- The package gate now assembles one App, tests it, and reuses it through `--prepackaged` for installers.
- Excluded dependency source maps, declarations, and SQLite compiler sources. ASAR shrank about
  48%, and the DMG and ZIP shrank about 19%. Removed custom ASAR, native, and recovery test-source hashes.
- Added shared stage timing reports under `.cache/verification/`.
- The first complete `check:package` run passed on macOS arm64 in 187.9 s.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-02--layered-verification-and-single-assembly-packaging).

## 2026-09-02 Agent Panel presentation maintenance

- Unified Agent Panel content under ADR 075:
  - `projectAgentPresentation` owns message, activity, change, question, compaction, and notice
    projection for both the timeline and Details.
  - A static exhaustive tool table replaced scattered name switches.
  - Live and durable prose share one renderer, and settlement is atomic.
- Renderer-only change, verified by focused Renderer tests, six Electron scenarios, and desktop screenshots.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-02-agent-panel-presentation-maintenance).

## 2026-09-02 Agent model configuration and output completion

- Under ADR 076, which supersedes ADR 014's manual and custom reasoning exclusion:
  - Main derives runtime identity, reasoning, context, and output limits from one current catalog resolution.
  - Interactive output defaults to the model's declared allowance.
  - Manual reasoning metadata reaches Pi unchanged.
- A `length` stop now fails the run as `output_limit_reached`. Interrupted text is preserved and
  excluded from later context.
- Settings broadcasts the credential-free catalog snapshot directly to the Agent and Notebook selectors.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-02-agent-model-configuration-and-output-completion).

## 2026-09-03 Local build 0.2026.9.1

- Authorization: an App build was approved, followed by a commit of the current code and
  a `0.2026.9.1` tag. The tag uses the existing `v0.2026.9.1` canonical spelling required by
  `verify-release-source.mjs`. Package SemVer is `0.2026.9`; release metadata and artifact names
  carry `0.2026.9.1`; the macOS bundle build is `2026.9.1`.
- `pnpm install --frozen-lockfile --offline` passed in 4 seconds, preserving the lockfile and
  exact pnpm 11.17.0 toolchain. Native preparation verified Electron 43.4.1 / ABI 148 with
  better-sqlite3 12.11.1 and sqlite-vec 0.1.9. Existing Agent repair source coverage (115 focused
  tests and five Electron scenarios) was reused because only version metadata changed afterward.
- One `pnpm check:package` invocation passed in 188.0 seconds, using one production build and
  one assembled App. Static checks took 10.4 seconds, build/native preparation 11.4 seconds,
  App assembly 20.1 seconds, runtime smoke 39.5 seconds, packaged E2E 84.3 seconds, and installers
  from that same App 21.7 seconds. All 31 recovery fixtures from 29 sources, native/resource
  inventory, 12 runtime smoke scenarios, and all 34 packaged E2E scenarios passed. There were
  zero failures, retries, flakes, or skipped scenarios. Signature inspection verified the accepted
  no-Team-ID ad-hoc/linker signature.
- Output: `dist/macos-arm64/mac-arm64/WriteLLM.app`, `WriteLLM-0.2026.9.1-arm64.dmg`
  (194,631,862 bytes), and `WriteLLM-0.2026.9.1-arm64.zip` (192,544,089 bytes).
  DMG SHA-256: `3cfa5182040c619733ad1d9911aca12b55fb582db7feee6bbe0ecb8872c090fe`.
  ZIP SHA-256: `ae54eba6ccd2c9c2515d3885f75abeeb3c822177df032c8ced44d5c91efc6a68`.
  Evidence: `dist/macos-arm64/package-evidence.json` and
  `.cache/verification/1788389930863-8969-23a73ef3/`.
- The package was built from the working tree before the requested commit; its original evidence
  retains that provenance rather than claiming a clean tagged build. Final documentation changes
  do not change the built application. `pnpm check` and `git diff --check` passed before the local
  commit and annotated tag. Other-platform builds, remote push, Developer ID signing,
  notarization, GitHub Release creation, and publication are outside this request. Host Node
  26.8.1 retains the pre-existing engine-range warning; tests run in the canonical Electron runtime.

## 2026-09-03 Pi runtime upgrade

- Upgraded Pi Agent Core and Pi AI to exact `0.84.4`. Conversation usability now follows
  WriteLLM's event schema rather than the recorded Pi version, which remains creation provenance only.
- Adapted to the new lifecycle hooks (`shouldStopAfterTurn`, `prepareNextTurnWithContext`) and disabled
  Anthropic's automatic model fallback.
- Catalog and credential stores became cancellable, and the scoped model-store wrapper was removed.
- The complete package gate passed. The local `0.2026.9.1` artifacts were rebuilt from the dirty tree.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-03-pi-runtime-upgrade).

## 2026-09-03 Pi App rebuild

- `pnpm build:unpack` rebuilt the current Pi 0.84.4 working tree with
  task-local Node 24.15.0 and pnpm 11.17.0. The macOS arm64 build passed all four build stages
  in 33.3 seconds without retries: production build/native preparation (11.8 seconds), App
  assembly (21.3 seconds), no-Team-ID signature policy, and inventory of 33,383 ASAR entries.
- Output: `dist/macos-arm64/mac-arm64/WriteLLM.app`, with unchanged `0.2026.9.1` release
  metadata and dirty-source provenance. The build command refreshed its output directory and
  removed the preceding DMG/ZIP files. Evidence: `dist/macos-arm64/package-evidence.json` and
  `.cache/verification/1788421662296-10029-d3a0b461/`.
- This build-only invocation ran no functional tests; the Pi upgrade's final-source unit,
  packaged smoke, and E2E results above remain applicable. Other platforms were not built.
  No commit, tag, push, or publication was performed.

## 2026-09-03 Dependency security and maintenance refresh

- Applied the approved patch and minor updates for provider, Renderer, formatting, data, PDF, Mermaid,
  TypeBox, and test packages.
- Overrides repaired the vulnerable transitive packages Tiptap, browserslist, xmldom, and fast-uri. The audit reported zero
  advisories.
- Major migrations remained deferred: Vite 8, Vitest 4, TypeScript 7, Electron 44,
  better-sqlite3 13, Kysely 0.29, and KaTeX 0.18.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-03-dependency-security-and-maintenance-refresh).

## 2026-09-03 Release 0.2026.9.2

- Authorization: a build, the `9.2` tag, and publication of the GitHub Actions-built release as
  `0.2026.9.2` were approved.
- Release source is commit `975d88b0f4e5497770ee4ea79b7320bc51a852fe`, whose release metadata
  resolves to package version `0.2026.9`, release version `0.2026.9.2`, build number `2`, and
  macOS build version `2026.9.2`. The annotated tag `v0.2026.9.2` was created and pushed.
- Local `pnpm check:package` passed in 187.7 seconds across 10 stages for macOS arm64. It
  covered static checks, 31 recovery fixtures, production build, native/resource inventory,
  12 packaged runtime smoke scenarios, all 34 packaged E2E scenarios, and DMG/ZIP installer
  creation with artifact checksums. The local package gate had no failures, retries, flakes, or
  skips.
- GitHub Actions run
  [33761788245](https://github.com/ecwu/writellm/actions/runs/33761788245) passed the shared
  static/fixture gate and all four native build jobs: macOS arm64 (5m26s), Windows x64 (5m26s),
  Linux x64 (5m12s), and macOS x64 (8m05s). The run produced seven installers and one evidence
  file per platform; the evidence records the source revision and package SHA-256 values.
- GitHub Release
  [`WriteLLM 0.2026.9.2`](https://github.com/ecwu/writellm/releases/tag/v0.2026.9.2) was
  published with the Actions-built macOS arm64 DMG/ZIP, macOS x64 DMG/ZIP, Windows x64 NSIS
  installer, Linux x64 AppImage/DEB, and four renamed platform evidence JSON files. The
  packages are explicitly unsigned and not notarized. The enabled tag workflow is a build/upload
  workflow; the local macOS arm64 package gate supplies the full packaged runtime and E2E result.
- The tag push was intentionally limited to `v0.2026.9.2`; the release source commit is included
  in that immutable tag. This documentation synchronization is a post-release local commit and
  does not retag or alter the published release.

## 2026-09-03 `/cite` Reference search maintenance

- Added caret-local `/cite`: one read-only, session-authorized Reference search IPC returning at
  most three ranked candidates (citekey, title, authors, year). Selection inserts the
  authoritative `[@key]` as an independently undoable edit.
- A macOS arm64 App was built, and committing and pushing the source was approved.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-03-cite-reference-search-maintenance).

## 2026-09-03 Review fixture and annotation removal

- Under ADR 077, which supersedes parts of ADRs 024 and 035, removed:
  - Review Center and manuscript Annotations.
  - Deterministic draft checking and the Review Issue tools and state.
  - Proposal reconciliation.
  Protocol v15 drops the four tools.
- Writing Rules moved to `features/writing-rules`. Proposal review is unchanged.
- Forward-only migration 0043 strips the deleted state behind the verified backup and then runs integrity checks.
- `check:full` passed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-03-review-fixture-and-annotation-removal).

## 2026-09-03 Candidate 0.2026.9.3 build and tag

- Authorization: after the Review fixture and annotation removal, an App build was approved
  and, on success, a new `9.3` tag pushed to GitHub. The repository's existing version convention
  resolved this to release version `0.2026.9.3` and annotated tag `v0.2026.9.3`.
- Release metadata was advanced from `0.2026.9.2` to `0.2026.9.3`. Release commit
  `f53feb462b2140460ecf9fadc9ee6cf8b92046aa` resolves to package version `0.2026.9`, build number
  `3`, and macOS build version `2026.9.3`.
- The final clean-source `pnpm build:unpack` passed all four macOS arm64 build-only stages in 29.9
  seconds: production build/native validation in 10.8 seconds, App assembly in 18.9 seconds,
  no-Team-ID ad-hoc/linker signature-policy verification, and inventory of 33,569 ASAR entries plus
  arm64 `better-sqlite3` and `sqlite-vec`. Output:
  `dist/macos-arm64/mac-arm64/WriteLLM.app`; evidence:
  `.cache/verification/1788469791340-33015-9c1d03e9/` and
  `dist/macos-arm64/package-evidence.json`.
- One earlier sandboxed package attempt reached production compilation but could not resolve
  `github.com` while electron-builder fetched its runtime. It was interrupted and the exact gate
  was rerun once in the authorized host environment; the final host run passed with a clean source
  revision.
- `main` advanced through the Review removal commit and release metadata commit, and both `main`
  and annotated tag `v0.2026.9.3` were pushed to `github.com:ecwu/writellm.git`. This candidate does
  not claim installer creation, a complete package/release gate, signing identity, notarization,
  GitHub Actions completion, or GitHub Release publication.

## 2026-09-03 PDF Reference import limit maintenance

- Removed the PDF-only 50-Reference prepare and confirmation restrictions from the shared
  contracts, Main connector service, and Renderer preflight. PDF and metadata-only review now use
  the same existing bounded 500-candidate request capability, and result projection accepts all
  outcomes from that request.
- Raised the private/public PDF preview capacity from 100 to 500 attachments so a 500-Reference
  batch with one PDF per Reference does not silently lose later attachments. Existing per-Reference
  attachment, file-size, candidate, expiring-preview, one-use, sender, and project-session bounds
  remain unchanged; no filesystem, database, RAG, worker, or dependency boundary changed.
- Focused shared-contract and connector verification passed 2 files / 10 tests in 1.7 seconds.
  Final-source `pnpm check:fast` passed all three stages in 10.4 seconds after one earlier
  format-only retry. The host
  Node 26.8.1 versus repository Node 24 engine warning remains an environment limitation; tests
  used the canonical Electron runtime. No build, package, release, commit, tag, push, signing, or
  publication action was performed.
- At the user's subsequent request, `pnpm build:unpack` produced a fresh macOS arm64 App from the
  dirty working tree. The host-environment rerun passed all four build-only stages in 32.1 seconds:
  production build/native validation in 12.1 seconds, App assembly in 19.9 seconds, no-Team-ID
  signature policy, and inventory of 33,569 ASAR entries plus the arm64 native modules. The first
  sandboxed attempt compiled successfully but could not resolve `github.com` while electron-builder
  fetched its runtime and was interrupted; it supplied no successful build evidence. Output:
  `dist/macos-arm64/mac-arm64/WriteLLM.app`; evidence:
  `.cache/verification/1788471207203-35691-84f9770d/` and
  `dist/macos-arm64/package-evidence.json`. No functional test, installer, release, commit, tag,
  push, signing identity, notarization, promotion, or publication action was performed.

## 2026-09-03 Silent count-limit removal

- Removed three silent user-visible count limits:
  - Knowledge batch selection (51+ files).
  - Reference attachment counts, replaced by 20-item session-bound continuation pages.
  - The 20-occurrence readable-citation preview.
- Byte and capacity limits remain, as do authorization, expiry, and bounded concurrency and page controls.
- Built a macOS arm64 App.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-03-silent-count-limit-removal).

## 2026-09-04 Reference import review distillation

- Reworked Reference and PDF import confirmation into exception-first `Needs attention` and compact
  `Ready to import` sections, with per-item progressive disclosure and a wider adaptive dialog.
  Renderer only. Built a replacement App.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-04-reference-import-review-distillation).

## 2026-09-04 Project sidebar resizing

- Added one shared, pointer- and keyboard-resizable shadcn Sidebar boundary (240–480 px) to the
  expanded desktop project shell. The icon rail and collapse behavior are unchanged.
- Built a replacement App.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-04-project-sidebar-resizing).

## 2026-09-04 Redundant-defense cleanup

Removed redundant validation while preserving behavior:
- Editor save disposition now comes from the revision ID.
- Worker runs use schema defaults.
- Agent section flattening keeps validated types.
- Run records no longer parse Skill snapshots twice.
- Theme resolution uses Electron's matchMedia directly.

No contract, migration, or dependency changed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-04-redundant-defense-cleanup).

## 2026-09-04 pnpm command consolidation

- Reduced package scripts from 51 to 30:
  - Removed `check:electron`.
  - Replaced platform and `build:*` aliases with `package` and `package:unpack --target=<target>`.
  - Replaced mode aliases with flags such as `--visible`, `--suite=critical`, `--force`, and `--write`.
- Synchronized the README command catalog and migration table, plus the agent rules. Historical
  ADR examples keep their original names.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-04-pnpm-command-consolidation).

## 2026-09-04 Manual feature trial App

A current App build was made for manual feature trials after pnpm command consolidation.
`pnpm package:unpack` used the existing Node 24.15.0 and pnpm 11.17.0 toolchain to build the
macOS arm64 App from revision `809621e39bb11f10efd0b2894682b5444fad7e8d` with a documentation-only
tracker change. Release metadata remains `0.2026.9.3`.

- The first attempt passed native preparation and compilation but package assembly encountered
  sandbox DNS failure (`ENOTFOUND github.com`), exiting after 54.6s. The same command was retried
  once outside the sandbox with approved network access.
- The successful retry passed all four build-only stages in 31.2s: production build (including
  Electron 43.4.1 / ABI 148 native preparation), App assembly, no-Team-ID ad-hoc/linker signature
  policy, and resource inventory. Inventory includes 33,569 ASAR entries and arm64 better-sqlite3
  and sqlite-vec binaries.
- App: `dist/macos-arm64/mac-arm64/WriteLLM.app`. Evidence:
  `dist/macos-arm64/package-evidence.json` and
  `.cache/verification/1788556216531-11728-28f727e4`. Failed sandbox attempt:
  `.cache/verification/1788556150194-11056-a7e05aea`.
- This was a build for user-driven trials, not functional acceptance. No functional tests,
  installers, signing identity, notarization, release, commit, or push were requested or run.
  Final documentation changes are checked with Biome and `git diff --check`; coverage is
  macOS arm64 only.

## 2026-09-04 Pi 0.85.0 dependency update

- Updated Pi AI and Agent Core from 0.84.4 to exact 0.85.0. `loadSourcedSkills` now receives Pi's
  `BACKGROUND_CONTEXT`, adding no new authority. Event schema v4 is unchanged.
- `check:package:smoke --unpacked-only` passed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-04-pi-0850-dependency-update).

## 2026-09-04 Pi 0.85.0 App build

A fresh App was built after the Pi dependency update. `pnpm package:unpack` used the
existing Node 24.15.0 and pnpm 11.17.0 toolchain and passed four build-only stages in 32.3s,
without retries: production build with Electron 43.4.1 / ABI 148 native preparation, App assembly,
no-Team-ID ad-hoc/linker signature policy, and a 33,981-entry resource inventory.

The macOS arm64 App is `dist/macos-arm64/mac-arm64/WriteLLM.app`, containing Pi AI and Agent Core
0.85.0 under unchanged release metadata `0.2026.9.3`. The preceding 189-test and 12-scenario
packaged smoke results still cover the application source; this invocation runs no functional
tests or installers. No commit, push, signing identity, notarization, or publication occurred.
Final documentation checks use `pnpm check` and `git diff --check`.

Evidence: `dist/macos-arm64/package-evidence.json` and
`.cache/verification/1788556777954-17830-984fea1e`. Runtime/build coverage is macOS arm64 only.

## 2026-09-04 Manuscript comments and Agent resolution

Checkpoint 84 implemented ADR 078 project-local manuscript comment threads:
- Migration 0044, with range invalidation triggered by section revisions.
- Exact or unique-block reattachment, otherwise orphaning.
- Agent tool contract v16 with comment list, read, reply, and resolve.
- Comments are excluded from exports.

### 2026-09-04 Comment acceptance correction

Independent acceptance review invalidated the first completion claim. Four acceptance probes
failed: replacement anchors, duplicate occurrences, orphaned resolution, and zero-block reads.
Phase 33 records the details.

### 2026-09-05 Comment acceptance remediation

Fixed anchors with transactional canonical mapping and forward migration 0045. Also enforced fixed session
delegation and complete fresh-read verification, made undo reopen only the dependent resolution,
and repaired the comment UI. Phase 33 records the evidence.

### 2026-09-05 Gemini stream truncation

A Gemini run failed after 470 ms with the Google SDK diagnostic `Incomplete JSON segment at the
end`. That exact diagnostic now joins the existing pre-content retry classification as
`stream_ended`. The five-attempt limit and other JSON errors are unchanged.

### 2026-09-05 Ponytail UTF8 cleanup

Agent title context, image iteration, and proposal previews now reuse the single complete-code-point
UTF-8 prefix helper in `session-history.ts`.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-04-manuscript-comments-and-agent-resolution).

## 2026-09-05 Notebook repeated citations

- Rendering every valid Notebook citation occurrence was approved after repeated references
  were shown as raw `[[cite:n]]` text. The architecture amendment supersedes only ADR 058's
  duplicate-marker rejection; the completed ADR remains historical evidence.
- Removed Renderer occurrence deduplication and Main's duplicate-marker security warnings.
  Every registered occurrence uses the existing citation button and preview callback. Unknown
  ordinals, malformed markers, and forged citation URLs retain their existing protections.
- Updated the conversion regression and added a service regression for repeated registered
  citations without rejection warnings. `pnpm test src/renderer/src/features/agent/agent-markdown.test.ts
  src/renderer/src/features/agent/agent-markdown.test.tsx src/main/knowledge/knowledge-chat-service.test.ts`
  passed 3 files / 15 tests in 3.4 seconds with no retries. `pnpm check:fast` passed all three
  stages in 11.2 seconds. Tests used Electron Node 24.18.1, ABI 148; the host wrapper used Node
  26.8.1 and emitted the existing engine-range warning. pnpm 11.17.0 matches the project pin.
- No IPC, persistence, dependency, or preview interaction implementation changed. Real Electron
  UI and packaged App verification were not run for this marker-conversion/logging correction;
  the existing packaged App was not rebuilt. No other platform runtime was verified.

## 2026-09-05 Reference Knowledge sidebar redesign

- Redesigned the Reference Knowledge sidebar:
  - Reference rows own expandable attachments and status.
  - Filters and sorting were added.
  - Explicit selection ownership survives search and deletion.
  - An overlay import replaced the permanent drop zone.
- Job DTOs project only safe subjects. Activity groups current work, and history moved into a
  paginated dialog.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-05-reference-knowledge-sidebar-redesign).

## 2026-09-05 Sidebar App build

- Built a runnable App containing the latest sidebar changes. Ran
  `pnpm package:unpack` for macOS arm64 from clean source revision
  `47f82687802b9a0575e673c9b84a7641ffed0587`.
- The first sandbox run compiled successfully but electron-builder failed to resolve github.com
  (`ENOTFOUND`); that attempt ended after 54.5 seconds. Retried the same command with elevated
  network access. All four build-only stages passed in 31.7 seconds: production build (11.1s),
  App packaging (20.4s), no-Team-ID ad-hoc/linker signature policy, and package inventory.
- Output: `dist/macos-arm64/mac-arm64/WriteLLM.app`. Inventory verified Electron 43.4.1 / ABI 148,
  arm64 better-sqlite3 12.11.1 and sqlite-vec 0.1.9, and renderer asset
  `out/renderer/assets/index-B3XZgyKu.js`. Report:
  `.cache/verification/1788628754659-57916-333c84b9`.
- This build reuses the previously recorded functional evidence; no new functional tests,
  packaged runtime smoke, installers, Developer ID signing or notarization were requested or run.
  Host Node 26.8.1 emitted the existing engine-range warning; pnpm 11.17.0 matches the pin.

## 2026-09-06 Pi 0.85.1 Astra update

- Updated Pi to its latest release for Astra. Registry metadata and the
  [0.85.1 release changelog](https://github.com/earendil-works/pi/blob/v0.85.1/packages/ai/CHANGELOG.md)
  confirm its September 5 release adds GPT-6 Astra for OpenAI API keys and Codex subscriptions,
  plus a Responses prompt-cache TTL fix. Context7's unreleased label was stale; the official
  release tag resolved that discrepancy.
- Exact AI/Core pins and runtime metadata advance from 0.85.0 to 0.85.1. The lockfile changes
  only AI, Core, Chord and Telemetry. Frozen installation passed with existing Node 24.15.0 and
  pnpm 11.17.0; no adapter implementation, migration, or supply-chain policy change was needed.
  Added one catalog regression test proving both Astra presets survive WriteLLM's projection
  with the correct transport, reasoning support, image input, and verified metadata.
- Eight focused Electron-hosted test files / 93 tests passed in 4.0s (3.51s Vitest), including
  catalog, stream/retry, session, historical conversation, Skill loader, and runtime contracts.
  `pnpm check:package:smoke` passed six stages in 84.6s: static checks, one production build,
  App assembly, signature policy, resource inventory, and all 12 runtime smoke scenarios.
  No failures, retries, or skips. Electron 43.4.1 / ABI 148 and native arm64 modules were verified.
- App: `dist/macos-arm64/mac-arm64/WriteLLM.app`, retaining release metadata `0.2026.9.3`.
  Coverage is macOS arm64 with fixture providers; live Astra generation and other platforms
  were not exercised. No installer, commit, push, or publication was performed. Existing user
  documentation changes were preserved; final documentation receives diff/link review.

Reports: `.cache/verification/1788710229462-62028-b9373a90` (focused tests) and
`.cache/verification/1788710244835-62192-84668b93` (package smoke).

## 2026-09-06 Curated Writing Skill refresh

- Advanced two curated catalog pins: Nature to `28150f3` and CCFA to `217f687`.
- Updated blob hashes and allowlisted seven additional in-directory text references, bringing the total to 61 files.
- The ADR 013 rules are unchanged: immutable pins, text-only allowlists, and no bundled third-party bodies.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-06-curated-writing-skill-refresh).

## 2026-09-06 Writing Skill App build

- Packaged the App after the curated Writing Skill refresh. Ran
  `pnpm package:unpack` for macOS arm64, preserving the existing working-tree Pi 0.85.1 changes
  and release metadata `0.2026.9.3`.
- The first invocation passed compilation and native loading but failed at electron-builder's
  GitHub lookup with sandbox `ENOTFOUND` after 54.9s. The same command with elevated network
  access passed all four build-only stages in 34.1s: production build (12.4s), App assembly
  (21.5s), no-Team-ID ad-hoc/linker signature policy, and package inventory.
- Output: `dist/macos-arm64/mac-arm64/WriteLLM.app`. Inventory verified 33,981 ASAR entries,
  Electron 43.4.1 / ABI 148, arm64 better-sqlite3 12.11.1 and sqlite-vec 0.1.9. A read-only ASAR
  inspection confirmed Nature `28150f30f8b4017991fca8c7b2839f02c6586d2f` and CCFA
  `217f68774a6703ba8b8fad602fdb47641ff77c6d` in the packaged Main bundle.
- Reused the catalog's prior static and focused functional verification. No new functional suite,
  packaged runtime smoke, installer, Developer ID signing, notarization, commit, push or publication
  was performed. Host Node 26.8.1 emitted the existing engine-range warning; pnpm 11.17.0 matches
  the project pin. Installed user Skills were not automatically replaced. Other platforms remain
  unverified. Documentation passed diff and local evidence-link review.
- Reports: `.cache/verification/1788722387777-13543-38d33f48` (sandbox failure) and
  `.cache/verification/1788722460223-14250-cde85d1a` (successful App build).

## 2026-09-08 — Agent message copy and edit/restart (ADR 080)

- Implemented ADR 080:
  - Copy the original Markdown of user and assistant messages.
  - Edit and restart a user message inline.
- Main owns eligibility and commit-time revalidation. Migration 0046 records replacements and
  pending-proposal invalidation. Raw events, traces, and usage remain, while the timeline, titles,
  and compaction read the effective history.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-08--agent-message-copy-and-editrestart-adr-080).

## 2026-09-08 Conversation fork

- Implemented conversation fork under ADR 081:
  - Migration 0047 adds provenance and flattened immutable event references without copying payloads.
  - Creation is idempotent and does no model work.
  - Inherited tool records appear only as historical Details.

### 2026-09-08 — Release 0.2026.9.4 preparation

- Complete tests, a local build, and publication of `0.2026.9.4` after the hosted build were
  approved. Fork and message-edit scenarios joined packaged acceptance. Stale fixtures and races found by
  the package gate were corrected without weakening product assertions.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-08-conversation-fork).

## 2026-09-08 Release 0.2026.9.4 publication

- Published [WriteLLM 0.2026.9.4](https://github.com/ecwu/writellm/releases/tag/v0.2026.9.4) from
  immutable tag `v0.2026.9.4` (`7bc4ff6`).
- The local package gate passed, along with Actions run `34171296372` on four platforms. Eleven assets were verified.
- Windows and Intel Mac evidence records `dirty` because native preparation creates untracked sqlite-vec
  resource directories there. The original evidence was preserved, not rewritten.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-08-release-0202694-publication).

## 2026-09-09 Editor save continuity and composition

- Repaired editor lifecycle and IME composition:
  - A stable editor is scoped to project session and section.
  - Saves update the persistence base without remounting or resetting undo history.
  - External content loads only into a clean, idle, non-composing editor; otherwise it becomes a conflict.
  - Composition defers autosave and rejects explicit flushes.
- Real macOS input-method switching remained manually unverified.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-09-editor-save-continuity-and-composition).

## 2026-09-09 Release 0.2026.9.5 preparation

- Approved scope: an App rebuild and publication of the next September sequence. Remote
  releases/tags confirm `0.2026.9.4` as latest and `v0.2026.9.5` as unused. Advanced
  `release.version` to `0.2026.9.5`, retaining SemVer base `0.2026.9`, and promoted the three
  editor continuity/composition/race scenarios to packaged acceptance.
- Follow the currently enabled tag-only four-platform build workflow and the preceding release
  procedure: full local Electron tests, local macOS arm64 package acceptance, immutable source
  tag, successful hosted builds, verified artifacts, then explicit unsigned GitHub Release.
  No signing/notarization or disabled promotion workflow is enabled by this maintenance.
- Frozen install passed without dependency changes. Full Electron-hosted tests passed
  **249 files / 1,440 tests**, with three benchmark files/tests intentionally skipped, in
  **25.23s** Vitest time. Evidence: `.cache/releases/0.2026.9.5/full-tests.log`.

## 2026-09-09 Release 0.2026.9.5 publication

- Published [WriteLLM 0.2026.9.5](https://github.com/ecwu/writellm/releases/tag/v0.2026.9.5)
  from immutable tag `v0.2026.9.5` (`65a663f`), with the editor continuity repair.
- The local package gate and Actions run `34413270209` on four platforms both passed. Seven installers and four evidence
  files were verified before publication.
- Actual macOS IME switching remained manually unverified.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-09-release-0202695-publication).

## 2026-09-10 DeepSeek editor autocomplete

- Implemented the [ADR 082](../adrs/082-deepseek-autocomplete.md) DeepSeek editor autocomplete PoC:
  - One independent FIM/Autocomplete model selection reuses the built-in DeepSeek credential.
  - A session-scoped toolbar toggle.
  - Chat Prefix at block end and FIM inline.
  - A fixed beta origin, 128-token non-streaming requests, and no retries.
  - Decoration-only suggestions; Tab acceptance is one undoable insertion.
- `prosemirror-history` became an exact direct dependency.
- A live synthetic probe of `deepseek-v4-pro` and `deepseek-flash` succeeded 8/8. No private content was used.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-10-deepseek-editor-autocomplete).

## 2026-09-10 Autocomplete style dropdown

- ADR 082 amendment: one shadcn DropdownMenu combines the session toggle, the Words, Sentence, and Paragraph
  styles (persisted as `editor.autocomplete.style.v1`), and model settings.
  - Token budgets are style-specific, and ICU segmentation enforces display caps.
  - A style change invalidates pending suggestions.
- A live synthetic probe of `deepseek-flash` succeeded 12/12.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-10-autocomplete-style-dropdown).

## 2026-09-10 Autocomplete style App packaging

At the user's explicit request, rebuilt the macOS arm64 App with the completion style
menu. `pnpm check:package:smoke` passed in 83.5 seconds: static checks 11.2s, one build
11.6s, App packaging 20.7s, inventory/signature checks, and all 12 packaged runtime smoke
scenarios in 39.7s. Zero retries/skips. SQLite user_version 10 and integrity check passed;
all four process roles loaded, native modules were arm64, and credential/body/root leak
checks passed. Evidence: `.cache/verification/1789052845483-20238-2110b8c3/`.

Artifact: `dist/macos-arm64/mac-arm64/WriteLLM.app`, matching the current source and `out/`.
Source E2E coverage from the style implementation remains applicable; no full E2E rerun,
installers, release signing/notarization or publication. macOS arm64 only; existing host
Node 26 / declared Node 24 limitation remains, with Electron ABI 148 for native runtime.

## 2026-09-10 Continuous autocomplete and composition

- ADR 082 amendment for continuous autocomplete:
  - Tab accepts one suggestion and re-requests after 200 ms.
  - Matching typing consumes the suggestion locally.
  - Esc, undo, and empty results keep a quiet snapshot.
  - Composition hides and retains the candidate until verified committed insertion.
- Native candidate selection remained unverified after an attempted native IME probe.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-10-continuous-autocomplete-and-composition).

## 2026-09-10 Candidate 0.2026.9.6 source tag

Scope: the next 9.x version tag. The existing highest local tag was
`v0.2026.9.5`; the next candidate is `v0.2026.9.6`, with `package.json` release.version
updated to `0.2026.9.6` and the three-component package version retained as `0.2026.9`.
The candidate commit includes the previously verified DeepSeek autocomplete PoC,
style selection, continuous completion and composition handling documented above.
An annotated local tag records that source; remote push and publication are outside
this operation.

Verification reuses the unchanged implementation's 65 focused tests, four affected
Electron scenarios, 12 packaged smoke checks and final packaged autocomplete scenario.
The metadata-only update passed the release metadata resolver (macOS build `2026.9.6`),
Biome across 811 files in 342ms and `git diff --check`, with no retries. No application
build or functional tests were repeated. The existing App retains the earlier build
number and is not a newly packaged 0.2026.9.6 artifact. Existing macOS-only runtime,
real system-IME and Node 26 versus declared Node 24 limitations remain unchanged.

## 2026-09-13 Brief and Outline preview

- The Preview workspace gained Brief and Outline destinations next to Markdown. Each has a complete plain-text copy
  projection, and internal IDs are excluded. Renderer only.
- `min-w-0` fixes stopped long content from widening the workspace.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-13-brief-and-outline-preview).

## 2026-09-13 Brief and Outline preview App build

A local App was built to use the new previews. `pnpm package:unpack` built
`dist/macos-arm64/mac-arm64/WriteLLM.app` with release metadata `0.2026.9.6`, including
the current uncommitted preview changes. The first sandbox invocation failed after 55.5s
when electron-builder could not resolve GitHub. The same command outside the sandbox
passed all four build-only stages in 33.5s: production build, App packaging, signature
policy and ASAR/resource/native inventory. The no-Team-ID ad-hoc/linker signature and
arm64 native modules passed inventory checks. Report:
`.cache/verification/1789330018726-29484-aad157ca`.

The App was opened for use. Existing source functional evidence remains applicable;
this request did not repeat functional suites or packaged runtime verification and did
not create installers or publish a release. Host Node 26.8.2 versus declared Node 24
remains unchanged; pnpm 11.17.0 and Electron 43.4.1 / ABI 148 were used.

## 2026-09-14 Autocomplete application defaults and temporary overrides

- ADR 082 amendment:
  - Saved application defaults: auto-enable (`editor.autocomplete.enabled.v1`) and length.
  - Main-owned temporary enabled and style overrides for the application lifetime, with Restore defaults.
- No schema migration.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-14-autocomplete-application-defaults-and-temporary-overrides).

## 2026-09-14 Release 0.2026.9.7 preparation

Building the App, tagging the next September version and publishing a release were
approved. Version 0.2026.9.7 follows local candidate .6 and published .5; it includes
DeepSeek autocomplete, application defaults/temporary overrides and Brief/Outline previews.
The existing unsigned four-platform tag build and explicit GitHub Release publication
remain the distribution path. Signing and notarization are not introduced.

Frozen install passed with pnpm 11.17.0. The complete Electron invocation covered 1,533
tests: 1,529 passed, three benchmark skips and one test-reporting subprocess timeout at
5 seconds (31.1s runner). The affected scripts/test-reporting.test.ts passed both tests
on focused rerun in 1.9s without code changes. Thus 1,530 distinct tests are covered by
passing results, with the initial harness timeout retained as evidence. Reports:
.cache/verification/1789393546638-53832-5c2c980a/ and
.cache/verification/1789393594976-54562-8c21f72e/. Recovery inventory passed 32 cases.
Local full package acceptance and hosted build/publication results will be recorded
after they complete, without altering the immutable release tag.

## 2026-09-14 Release 0.2026.9.7 publication

- Published [WriteLLM 0.2026.9.7](https://github.com/ecwu/writellm/releases/tag/v0.2026.9.7)
  from immutable tag `v0.2026.9.7` (`5535110`), with autocomplete defaults, overrides, and Brief/Outline
  preview.
- The local package gate passed, along with Actions run `34851835641` on four platforms. Eleven assets were verified.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-14-release-0202697-publication).

## 2026-09-17 Model-service HTTP endpoints

- User-authorized maintenance allows Agent, Embedding, and Rerank Base URLs to use HTTP or
  HTTPS with domains, IPv4, or IPv6. MinerU retains its existing HTTP host restrictions and
  artifact URL policy. URL length, normalization, embedded-credential/query/fragment rejection,
  encrypted credential origin binding, and existing structured configuration lifecycle logs remain.
  The Agent form now says `Use HTTP or HTTPS.` No migration, dependency, packaging, or release change.
- Final-source focused coverage is 66 passing tests across provider contracts, provider service,
  Agent catalog, and provider IPC. The first invocation took 3.9s and exposed one obsolete IPC
  HTTP-rejection expectation; its corrected eight-test IPC rerun passed in 0.8s. The other 58
  passing tests remain applicable. Coverage includes HTTP save/reload, all three model roles,
  MinerU policy preservation, and credential invalidation on protocol or host changes.
- The targeted `check:e2e` invocation passed formatting/lint, both typechecks, native loading,
  and one production build. Two E2E attempts exposed mistakes in the added test flow (a check
  before preset creation, then an unnecessary Back action after reopening Settings). After test-only
  corrections, the same built App passed `app.provider-settings-persist-without-secret` in 10.7s
  (11.3s wrapper), zero retries/skips. It saves a reserved `.test` HTTP domain in the UI and verifies
  it after app restart without contacting that domain. The user-supplied endpoint is only a schema
  fixture and was not contacted. Updated test formatting and Main typechecking also passed.
- Reports: `.cache/verification/1789681428027-42972-6b138c16/` (initial focused tests),
  `.cache/verification/1789681457046-43244-3a8c7f4b/` (IPC rerun),
  `.cache/verification/1789681443143-43189-ce0d7d8a/` (static/build and initial E2E),
  `.cache/verification/1789681515034-43544-75735ba2/` (second E2E), and
  `.cache/verification/1789681568512-43666-bcc9c5b7/` (passing E2E).
  Runtime evidence is macOS arm64, Electron 43.4.1 ABI 148; pnpm 11.17.0 matches the manifest.
  Host Node 26.8.2 remains outside the declared Node 24 range. Other platforms and packaged
  artifacts were not tested; the existing packaged App has not been updated.

## 2026-09-17 HTTP endpoint App build

- Built an App after the endpoint change. `pnpm package:unpack` produced
  `dist/macos-arm64/mac-arm64/WriteLLM.app` with the HTTP endpoint implementation, retaining
  release metadata `0.2026.9.7`. No installers, publication, or version change were in scope.
- The first sandboxed packaging attempt encountered `github.com` DNS denial and was stopped.
  The same command outside the sandbox passed in 30.0s: production build, App packaging,
  no-Team-ID ad-hoc/linker signature policy, and ASAR/resource/native inventory (arm64
  better-sqlite3 and sqlite-vec). Report:
  `.cache/verification/1789681661580-44238-15946026/`.
- This was a build-only invocation; prior focused source tests remain the functional evidence.
  No packaged runtime tests or installers were run, and the App remains unnotarized.

## 2026-09-17 Model-service HTTP request policy correction

- Real App logs showed `agent.model_catalog.refresh_failed` with `configured_url_invalid`:
  configuration validation allowed HTTP, but `fetchConfiguredEndpoint` still rejected remote HTTP
  before sending a request. The earlier save/restart E2E did not cover this network boundary.
- Added an explicit model-service request policy for custom Agent catalog refresh and
  Agent/Embedding/Rerank probes. The default remains loopback-only HTTP for existing MinerU
  callers. Redirect rejection, URL credential/fragment checks, bounded bodies, and existing
  structured error logging remain intact. No credential, migration, or artifact policy changes.
- Focused Electron tests pass 48 cases across outbound policy, catalog discovery/cache,
  provider probes, and MinerU requests. These assert fetch invocation and model parsing for
  remote HTTP rather than configuration acceptance alone. Initial tests took 4.1s and caught
  an invalid MinerU model in the new fixture; after correcting that fixture, all 14 probe
  tests passed in 0.8s, reusing the other 34 passing cases. No real user endpoint was contacted.
- `check:fast` passed in 11.1s; final fixture formatting passed separately. `package:unpack`
  rebuilt the macOS arm64 App in 31.7s with native inventory and signature-policy checks,
  preserving release metadata `0.2026.9.7`. Reports:
  `.cache/verification/1789682702208-45713-91c9e34f/`,
  `.cache/verification/1789682726256-45959-4af0adb2/`,
  `.cache/verification/1789682714946-45923-04ddc6f6/`, and
  `.cache/verification/1789682730494-46018-a9121848/`.
- The same App passed all 12 packaged runtime smoke categories in 39.5s without retries,
  including native modules, all worker roles, credential storage, HTTP provider fallback,
  security boundaries, logging redaction, and database integrity. Report:
  `.cache/verification/1789682774866-46444-2218e3c4/`.
  Artifact: `dist/macos-arm64/mac-arm64/WriteLLM.app`. Runtime coverage is macOS arm64 with
  Electron 43.4.1 ABI 148; host Node 26.8.2 remains outside the declared Node 24 range.
  No installers, release publication, other-platform tests, or real endpoint validation.

## 2026-09-19 Keyboard shortcut separation

- Removed the shared Mod+B sidebar and Mod+J workspace bindings.
- One Renderer-local command definition now supplies matching and labels to listeners, Settings, menus,
  and hints. Matching is strict on modifiers, composition- and repeat-aware, and handles macOS Option symbols.
- No IPC or persistence change.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-19-keyboard-shortcut-separation).

## 2026-09-19 Tabbed docking workbench

- Implemented ADR 083's tabbed docking workbench on Dockview React 8.3.1:
  - Unique content tabs keep their editor state.
  - Dockable tool groups.
  - Independent Notebook instances, at most ten per project.
  - Shared Main admission of three Agent/Notebook runs, superseding ADR 074's removal.
- Versioned per-project layout settings live in app.sqlite under sender and session authorization.
  Navigation flushes retained editors.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-19-tabbed-docking-workbench).

## 2026-09-19 Layout menu

- Moved Reset layout and tool and content visibility checkboxes into the global Menubar, in the order
  `Project / Edit / Layout / Tools`, and removed the reset toolbar.
- A Renderer-only bridge publishes the actual Dockview membership.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-19-layout-menu).

## 2026-09-19 Workbench scrollbar theme

- Corrected the black native scrollbar on the light workbench. Dockview's internal
  `dv-shell dockview-theme-abyss` owns a dark color-scheme and renders content in sibling
  portals; setting the external React wrapper alone did not reach the scrolling editor.
  A workbench-scoped shell rule now selects light native controls, with the existing `.dark`
  application theme selecting dark controls. No scroll geometry or persistence changes.
- Static checks passed in 11.7s (`1789811471239-72434-78ac12b3`); final formatting/diff checks
  passed. Initial visual verification showed the wrapper-only correction was insufficient;
  a diagnostic run inspected computed ancestor styles, then the final selector was verified
  with an actual scroll-container color-scheme assertion and desktop screenshot. The existing
  workbench E2E passed in 11.9s with zero retries/skips
  (`.cache/verification/1789811622906-74548-7eb333d8/`). No new test scenario was added.
- Rebuilt `dist/macos-arm64/mac-arm64/WriteLLM.app`; final build, signature policy and package
  inventory passed in 32.9s (`.cache/verification/1789811603014-74079-9a3f20e1/`). One earlier
  package preceded discovery of the nested shell. Final E2E reused the final package build's
  source output. macOS arm64 only; no packaged functional suite or dark-mode visual acceptance.

## 2026-09-19 Workbench status bar

- Added a fixed 28 px project status bar:
  - Index readiness.
  - An AI menu for live Agent work and Notebooks.
  - Autocomplete controls.
  - Saved word counts.
- The shell now owns Knowledge job observation. No IPC or migration change.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-19-workbench-status-bar).

## 2026-09-19 Status-bar App rebuild

- Built a runnable App containing the status bar. `pnpm package:unpack` produced
  `dist/macos-arm64/mac-arm64/WriteLLM.app` with release metadata 0.2026.9.7 from the current
  dirty working tree. The no-Team-ID signature policy and ASAR/resource/native inventory passed
  (34,023 ASAR entries, arm64 better-sqlite3/sqlite-vec, Electron 43.4.1 / ABI 148).
- The initial build reached packaging but sandbox DNS blocked github.com; it was interrupted
  after 57.2s. The identical command outside the sandbox passed all four build stages in 33.2s.
  Successful report: `.cache/verification/1789813222772-87547-4e2554ec/`.
- Additional packaged runtime smoke verified native hybrid FTS/vector loading. The first attempt
  then hit sandbox loopback EPERM; the same smoke outside the sandbox also passed the credential
  backend check but failed during comment creation with
  `Manuscript mutation editor flush revision was not acknowledged` (3.4s).
  Report: `.cache/verification/1789813277935-88308-10e3476a/`.
  This is a build-only App with partial runtime evidence, not a passed complete package gate.
  No installer, release publication, commit or push was performed.

## 2026-09-19 Notebook source capacity

- Removed Notebook's fifty-source selection cap, amending ADR 058. Selectable capacity is now distinct
  from bounded retrieval, citations, and context.
- SQL source membership uses one JSON-array binding with `json_each`, shared by FTS and vector filters.
- Index availability is shown independently of selection.
- A 301-PDF real-chain E2E scenario was added.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-19-notebook-source-capacity).

## 2026-09-19 Release 0.2026.9.8 preparation

- Candidate `0.2026.9.8` includes:
  - ADR 083's Dockview shell and Notebooks.
  - The Layout menu and status bar.
  - Scrollbar theming.
  - The Notebook source capacity change.
- Three package-gate attempts exposed two product defects, which were fixed:
  - Retained-editor flush routing.
  - Duplicate Agent activity deliveries, now isolated by subscription ID.
  The attempts also exposed stale pre-Dockview test assumptions. No failed candidate was pushed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-19-release-0202698-preparation).

## 2026-09-19 Release 0.2026.9.8 publication

- Published [WriteLLM 0.2026.9.8](https://github.com/ecwu/writellm/releases/tag/v0.2026.9.8)
  from immutable tag `v0.2026.9.8` (`65a380b`).
- The final clean-source package gate passed, along with Actions run `35440017115` on four platforms. Eleven
  assets were verified before and after publication.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-19-release-0202698-publication).

## 2026-09-19 Empty-workbench navigation

- Navigating to the manuscript from an empty content group now opens Outline instead of failing.
- Citation insertion creates pending state only after successful section activation.
- Asset navigation selects its section directly.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-19-empty-workbench-navigation).

## 2026-09-19 Tool sidebar layout

- Tool close controls moved into the tab headers.
- Removed repeated project headers, the Active badge, and tool completion footers. The status bar shows one
  saved completed/total section count.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-19-tool-sidebar-layout).

## 2026-09-19 Sidebar layout App build

- Built the current working tree, including tool sidebar layout and empty-workbench navigation,
  with the user-requested `pnpm package:unpack`. Output:
  `dist/macos-arm64/mac-arm64/WriteLLM.app`, version 0.2026.9.8 / build 2026.9.8.
- The sandbox attempt compiled successfully but packaging failed on `ENOTFOUND github.com`
  after 55.2s. Retrying the same command outside the sandbox passed all four build-only stages
  in 32.5s: production build, App packaging, signature policy and package inventory. Electron
  43.4.1 ABI 148 and both native libraries were confirmed arm64; the App has the permitted
  no-Team-ID ad-hoc/linker signature and is not notarized. No installers or publication requested.
- Report: `.cache/verification/1789822544928-56798-fe66f983/`; failed sandbox report:
  `1789822477951-56146-a610fe6f/`. This was build-only, with no repeated application tests or
  packaged runtime smoke. Prior source runtime evidence remains recorded above.

## 2026-09-19 Tag-only 0.2026.9.9

- Scope: a new version tag without a Release. Recorded current sidebar-layout and
  empty-workbench navigation changes in source, advanced only `package.json#release.version`
  to 0.2026.9.9 (package base stays 0.2026.9), and created local annotated tag `v0.2026.9.9`.
  No remote push, hosted build, installer publication or GitHub Release is included.
- Reused the source static/Electron evidence and macOS arm64 App-build evidence above. The existing
  App includes these functional changes under 0.2026.9.8 metadata; this source-only tag does not
  claim a 0.2026.9.9 binary or new packaged runtime acceptance.
- Tag preparation checks: frozen install passed without lockfile changes; package metadata
  resolution, Biome and diff checks passed. Existing functional verification was reused because
  this step changes only release metadata and documentation.

## 2026-09-19 Section title typography

- Corrected the section title Textarea's desktop font override: shared `md:text-sm` had
  overridden its existing `text-3xl`. The title now uses `md:text-3xl` too, retaining 30px
  semibold typography, content-driven wrapping, and the existing editing/save behavior.
- `pnpm check:fast` passed all three stages in 12.0s (833 files checked; both typechecks),
  with zero retries. The typography detector returned no findings; a direct tailwind-merge
  check confirmed that the title classes remove the shared 14px desktop default.
  Report: `.cache/verification/1789826932529-84765-83201381/`.
- pnpm 11.17.0 matches the project pin; host Node 26.8.2 emitted the existing engine-range
  warning. This style-only change required no interaction tests, build, or packaged gate;
  rendered runtime appearance was not inspected. Existing `out/` and the local App predate it.

## 2026-09-21 macOS native menu

- ADR 084 consolidated the macOS-only native menu:
  - Main owns fixed native menus, validated state and command contracts, and current-window and session authorization.
  - Renderer callbacks keep the existing workflows.
  - Native shortcuts share the Main dispatcher and are not dispatched twice.
- Other platforms keep the in-window shadcn Menubar.
- Local App built at `0.2026.9.9`.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-21-macos-native-menu).

## 2026-09-25 Anti-Defensive Writing catalog

- Added the Chinese `anti-defensive-writing` and English `anti-defensive-writing-en` entrypoints
  from [Adkid-Zephyr/anti-defensive-writing-Skill](https://github.com/Adkid-Zephyr/anti-defensive-writing-Skill)
  to the curated metadata catalog. Both use reviewed commit
  [`102c8b2`](https://github.com/Adkid-Zephyr/anti-defensive-writing-Skill/commit/102c8b21acf5eda3a0aef3d9779a65db646c8980),
  MIT attribution, exact byte sizes and Git blob hashes. The upstream skill directories contain
  only their `SKILL.md` entrypoints; no third-party bodies were bundled. Users install either
  language on demand through the existing Main-owned downloader.
- Reviewed both entrypoints. They focus on claim and evidence alignment but also advise against
  highlighting unfavorable results. Application safety, truthfulness, citation, and evidence
  rules remain higher priority; the catalog descriptions reflect evidence-backed use. The
  upstream folded YAML descriptions exposed a trailing-newline difference between the local YAML
  parser and Pi. The comparison now trims Pi's description at that boundary; a permanent
  folded-description installation test covers it.
- Verification: `pnpm check:fast` passed Biome and both typechecks in 11.7s, after correcting
  one catalog formatting issue (report `.cache/verification/1790349520027-26346-1f437f5a`).
  Four focused Electron test files passed 14 tests in 1.4s with zero retries (report
  `.cache/verification/1790349505414-26269-26b594a2`). A temporary test checked both exact
  upstream byte counts and blob hashes and compared local/Pi parsing. Its first run identified
  the folded-description mismatch; after the comparison was normalized, it passed for both
  entrypoints in 0.9s. The temporary test was removed. Host Node 26.10.0 remains outside the
  declared Node 24 range; pnpm 11.17.0 matches the pin. No E2E, package build, live GitHub
  install, or other-platform verification was run for this catalog and parser change.

## 2026-09-25 Anti-Defensive Writing App build

- Rebuilt the macOS arm64 unpacked App at
  `dist/macos-arm64/mac-arm64/WriteLLM.app` using `pnpm check:package:smoke`. The completed gate
  passed static checks, native preparation, production compilation, unpacked packaging,
  permitted no-Team-ID ad-hoc/linker signature verification, resource/native inventory and all
  12 packaged runtime smoke scenarios. It took 86.2s across six stages; report:
  `.cache/verification/1790349868040-27054-f93fa0d9`.
- Directly inspected `out/main/index.js` inside the resulting ASAR and confirmed both
  Anti-Defensive Writing catalog IDs and the exact upstream commit pin. The App uses release
  metadata `0.2026.9.9`, Electron 43.4.1 / ABI 148, arm64 `better-sqlite3` and `sqlite-vec`.
  No installer, signed release or publication was requested. The installed Writing Skills in a
  user's app data remain separate from this bundled catalog.
- The first sandbox invocation passed static checks and compiled but hit `ENOTFOUND github.com`
  while electron-builder fetched packaging resources. That attempt was stopped after the clear
  DNS failure; the same gate passed once with host network and GUI authority. No test scenario
  retries occurred in the completed gate. Host Node 26.10.0 is outside the project's declared
  Node 24 range; pnpm 11.17.0 matches the pin. Windows/Linux were not run.

## 2026-09-26 Tool-close sizing

- Closing a tool no longer enlarges the surviving side tools. This fixed a 276 px regression from
  Dockview's sibling-order relayout. One shared removal path temporarily caps the surviving groups'
  widths beside the content, then restores them.
- Added the `workbench.close-sizing` scenario.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-26-tool-close-sizing).

## 2026-09-26 Tool-close sizing build and local integration

- The user subsequently authorized a final build, commit and merge into the local main branch,
  superseding the earlier no-commit scope; remote publication remains outside scope.
- `pnpm build` passed native load preparation and production compilation in 11.8s against the
  final implementation. Report: `.cache/verification/1790409834516-41051-2feb4c31/`.
  The renderer output hash matches the previously tested build (`index-wdGvyRhV.js`);
  static checks and the three passing Electron scenarios above still cover the final source.
- Main checkout inspection found a clean `main` at `a5a20ab`, the fix's exact base, permitting
  a fast-forward integration without reconciling or replacing other work. Delivery uses the
  scoped `codex/preserve-sidebar-widths` branch. No packaged App, installer or remote push is
  part of this source-build and local-integration request. Host/runtime limits remain as above.

## 2026-09-26 Release 0.2026.9.10 local acceptance

- Release `0.2026.9.10` local acceptance. The release policy now records the unsigned tag-only
  four-platform build with manual publication.
- The first package gate exposed one native-menu defect: Layout checkboxes now keep the
  last confirmed state until the Renderer succeeds. It also exposed three stale fixtures. The final
  `check:package` passed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-09-26-release-02026910-local-acceptance).

## 2026-09-26 Server-side four-package publication

- The user explicitly replaced the local download/re-upload release step with GitHub-hosted
  publication, so delivery no longer requires a local computer to remain online. This supersedes
  the manual-publication policy recorded earlier today. No existing tag is moved or rebuilt.
- Added `publish-release.yml`: successful tag-build completion triggers publication; manual
  dispatch accepts a successful build run ID plus its existing tag for continuation. `ci.yml`
  remains tag-only and read-only. The separate publisher alone receives `contents: write`.
- Publishing executes trusted default-branch code, validates same-repository fixed-workflow
  provenance, tag SHA/version/default-branch ancestry, successful four-platform jobs and selected
  artifact metadata/hashes. Artifact data is isolated under runner temporary storage and never
  executed. A draft gets exactly four packages (Windows EXE, both macOS DMGs, Linux AppImage),
  is checked against uploaded digests, then becomes a normal non-prerelease release. Existing
  mismatched assets fail closed; matching drafts can resume without clobbering files.
- Release 0.2026.9.10 notes retain actual local test results, the native-menu fix, initial failure
  history and platform/signing limits. JSON evidence and alternative archives remain in CI.
  Implementation validation is limited to script syntax/style, workflow YAML/trigger/permission
  checks and read-only source-run validation; no application tests or platform builds are rerun.
  Deployment and remote publication are recorded separately after they occur.

## 2026-09-26 Publisher source-check correction

- Source CI [36231039256](https://github.com/ecwu/writellm/actions/runs/36231039256) completed
  successfully on all four native platforms. Deployed publisher run
  [36231883009](https://github.com/ecwu/writellm/actions/runs/36231883009) then failed before
  artifact download or Release writes: the repository-root API helper emitted a trailing slash,
  and GitHub returned HTTP 404. The original log is retained locally.
- Removed the extra slash for empty API paths. Node syntax and Biome checks pass; the complete
  read-only `--plan` now verifies the actual successful run, tag SHA/version/default-branch
  ancestry, platform jobs and artifact identities. Server-side continuation reuses that same
  successful run and immutable tag; no application test or platform build is repeated.

## 2026-09-26 Publisher AppImage filename correction

- Continuation [36231968251](https://github.com/ecwu/writellm/actions/runs/36231968251) passed
  the full source check and the first three package checks, then stopped before Release writes
  because the Linux selection expected `x64.AppImage`. The established package inventory and
  original Linux evidence use `x86_64.AppImage` (while the native target remains `linux-x64`).
- Corrected only that filename suffix. All four selected naming conventions were compared with
  retained native build evidence; Node syntax, Biome and diff checks pass. No artifact was newly
  downloaded locally and no application test or platform build was repeated. The continuation
  still reuses source run 36231039256 and immutable tag v0.2026.9.10.

## 2026-09-28 Publisher draft recovery correction

- Continuation [36232094160](https://github.com/ecwu/writellm/actions/runs/36232094160)
  passed source provenance and all four package checks. It created the `WriteLLM 0.2026.9.10`
  draft, then failed before uploading any package: GitHub exposed the draft under an
  `untagged-…` API name, while the publisher searched only for `v0.2026.9.10`.
- The publisher now finds a single matching draft by exact title and notes, refuses modified or
  ambiguous drafts, uploads by the draft's current API name, and explicitly sets the verified
  release tag when publishing. Three focused state tests, script syntax, Biome, and diff checks
  validate the local correction. The immutable source build and tag remain unchanged. Deployment,
  continuation and publication are recorded when they occur.

## 2026-09-28 Release 0.2026.9.10 publication

- Deployed publisher repair commit `634b0ebf504dc30d156d5e90d0337ecbf585a2f0` to `main`.
  Manual continuation [36407814763](https://github.com/ecwu/writellm/actions/runs/36407814763)
  succeeded in 1m 13s using successful source run 36231039256 and immutable
  `v0.2026.9.10` at `7bd202bcef9193180a83edf65cdcb7eb282361d0`. No source rebuild or
  tag movement occurred.
- [WriteLLM 0.2026.9.10](https://github.com/ecwu/writellm/releases/tag/v0.2026.9.10)
  was published at 2026-09-28 10:09:03 UTC as a normal Latest Release. GitHub reports exactly
  four uploaded packages: Windows x64 EXE, macOS arm64 DMG, macOS x64 DMG, and Linux x64
  AppImage. The publisher compared all four uploaded sizes and SHA-256 digests with the original
  package evidence before making the draft public; a read-only public API check independently
  confirmed those four uploaded assets, non-draft/non-prerelease state, and Latest status.
  Distribution remains unsigned and macOS packages are not notarized.

## 2026-10-02 Pi 1.0.0 upgrade

- [Issue 1](https://github.com/ecwu/writellm/issues/1) upgraded Pi to exact `1.0.0`:
  - WriteLLM now owns the Skill shape and its parsing through the existing verified YAML parser.
  - Worker `prepareRequest` applies steering and follow-ups.
  - `finishTurn` ends output-limit responses.
  - Catalog adapters accept chat models only.
- Architecture and ADRs 008, 013, 053, 074, and 076 were amended.
- `check:full` and `check:package` passed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-02-pi-100-upgrade).

## 2026-10-02 Pi 1.0 integration authorization

- Approved scope: commit and push the accepted Pi 1.0 change to remote `main`, then close Issue 1.
  Local `main` and fetched `origin/main` share the same starting commit, `a7450ac`.
  The final source retains the full and package acceptance results recorded above.
  Only documentation changed after those gates, and final Biome, diff, and local evidence-link checks passed.
  This integration does not publish a release or change CP77.

## 2026-10-02 dependency security and maintenance refresh

- ADR 056 amendment: updated 30 direct dependencies, including Electron 43.7.7, Playwright 1.63.0,
  and Vitest 4.1.11. Security overrides repaired fast-uri, brace-expansion, undici, js-yaml, DOMPurify, and tar.
- Pinned Node 24.21.0 and pnpm 11.28.3.
- Unified ProseMirror View and Model versions after the package gate exposed duplicate Model classes.
- Both audits went to zero advisories, and `check:package` passed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-02-dependency-security-and-maintenance-refresh).

## 2026-10-02 Issue 2 first-stage dependency update

- First stage of [Issue 2](https://github.com/ecwu/writellm/issues/2) (ADR 056 amendment): Citation.js core and
  plugins went to 0.9.0, thinking-orbs to 0.3.2, and `@types/better-sqlite3` to ^9.6.0.
- Citation.js 0.9 switched to global `fetch`. A Main build plugin now replaces its fetch utility
  with the existing network-denied module, preserving ADR 034's no-network parsing.
- A runtime probe found the CSL plugin missing from the bundle, and it was added. The final `check:package` passed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-02-issue-2-first-stage-dependency-update).

## 2026-10-02 Issue 2 first-stage acceptance rerun

- The acceptance rerun of the final first-stage source passed the complete Electron suite and `check:package`.
- Issue 2 was updated to mark the first-stage groups complete.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-02-issue-2-first-stage-acceptance-rerun).

## 2026-10-02 Issue 2 second-stage dependency migration

- Second stage of Issue 2: Kysely 0.29.6, BlockNote 0.55.0 (with its popup patch kept), and Vitest 5.0.3.
- BlockNote's floating UI move exposed an unreleased comment-creation mutation barrier. The comments
  panel now releases it in `finally`.
- Package acceptance passed. The first-stage commit is `de3f758`. Issue 2 was updated.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-02-issue-2-second-stage-dependency-migration).

## 2026-10-02 Issue 2 independent TypeScript migration

TypeScript advances from 5.9.3 to 7.0.2 under the independent migrations amendment.
Renderer paths use explicit relative targets without baseUrl.
The package retains a Node CLI wrapper, so canonical verification commands need no replacement.
Frozen installation passes with pnpm 11.28.3.
The three-stage static gate passes in 3.0s, including Main and Renderer typechecks.
Report: `.cache/verification/1790950813624-16536-6fab317b`.
Final build evidence will follow the shared matching package build.

## 2026-10-02 Issue 2 independent Mermaid migration

Mermaid advances from 11.17.2 to 12.1.0.
The renderer selects Dagre and classic appearance explicitly in both themes.
Strict SVG-only rendering, cleanup, and source-based exports retain their boundaries.
Frozen installation passes. Two focused files pass 15 tests in 0.35s with zero retries.
Report: `.cache/verification/1790950842950-17039-d3b333e0`.
Packaged diagram, theme, source recovery, and export evidence will follow the final matching build.

## 2026-10-02 Issue 2 independent native database migration

better-sqlite3 advances from 12.11.1 to 13.0.3 with Node-API binaries.
Native preparation and package inventory follow the package loader order: target prebuild, Debug, then Release.
The obsolete V8 warning workaround is removed. Source rebuild requests force compilation.
Nine focused files pass 47 tests in 3.22s with zero retries under Electron 43.7.7.
Report: `.cache/verification/1790950904428-17991-37937264`.
Native loading and sqlite-vec integration pass with the bundled darwin-arm64 binary.
The final Electron 44 suite and package gate will cover backup, recovery, integrity, and worker execution.

## 2026-10-02 Issue 2 independent Electron migration

Electron advances from 43.7.7 to 44.5.1.
Package metadata and README declare macOS 13 as the minimum for arm64 and x64.
The official 44 changes remove external ANGLE libraries; WriteLLM does not reference them.
The configured CI targets remain supported 64-bit platforms.
Clipboard test probes already await results, and product code uses navigator.clipboard.
No application use of removed Unity or login-item APIs requires changes.
The host Node 26.10.0 remains outside the declared Node 24 range and is preserved.
Electron embeds Node 24.21.0, ABI 149, and Node-API 10.
Native preparation passes in 0.3s with the same bundled Node-API binary and sqlite-vec.
Report: `.cache/verification/1790951000104-19610-e0cc3a45`.
Frozen installation passes with pnpm 11.28.3.
Production audit covers 747 packages, and the complete audit covers 1,181 packages. Both report zero known vulnerabilities.
The complete Electron suite passes 1,644 tests across 267 files in 20.92s, with three optional benchmark skips and zero retries.
Report: `.cache/verification/1790951001168-19697-35743db1`.
The suite includes the new binary resolver tests, backup, project snapshots, migrations, workers, exports, and editor contracts.
The package gate is running on macOS arm64. Other platform acceptance remains pending.

Official sources: [TypeScript 7](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/),
[Mermaid 12 defaults](https://github.com/mermaid-js/mermaid/blob/develop/docs/syntax/flowchart.md),
[better-sqlite3 13](https://github.com/WiseLibs/better-sqlite3/releases/tag/v13.0.0),
and [Electron 44 changes](https://github.com/electron/electron/blob/v44.5.1/docs/breaking-changes.md).
The reviewed Mermaid parser and release are explicit minimum-age exceptions added by pnpm.

## 2026-10-02 Issue 2 independent migrations final acceptance

- Final acceptance of the independent Issue 2 migrations passed `check:package` on macOS arm64:
  - TypeScript 7.
  - Mermaid 12.
  - better-sqlite3 13 on Node-API.
  - Electron 44 with macOS 13 as the minimum.
- The developer guide now describes Node-API loading. Issue 2 stayed open pending the other platforms.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-02-issue-2-independent-migrations-final-acceptance).

## 2026-10-02 Release 0.2026.10.1 preparation

- Package base `0.2026.10`, release `0.2026.10.1`. The tag-only build and the successful-workflow server-side
  publisher are active and publish four assets: Windows EXE, two macOS DMGs, and Linux AppImage.
- Tag `v0.2026.10.1` points to `1eb808e`. Build `37022616070` passed.
- The publisher failed once because an immediate list read missed the new draft. Correction `8b273fa`
  consumes the creation response. Attempt 2 then published
  [WriteLLM 0.2026.10.1](https://github.com/ecwu/writellm/releases/tag/v0.2026.10.1).

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-02-release-02026101-preparation).

## 2026-10-03 Issue 3 Agent image input

- Implemented [Issue 3](https://github.com/ecwu/writellm/issues/3) under [ADR 085](../adrs/085-agent-image-input.md),
  covering persistent Agent image input:
  - Up to four PNG, JPEG, or static WebP attachments per message.
  - Photon 0.3.4 decoding in the background worker.
  - Originals and sending copies under `.writellm/agent-attachments/`, with migration 0048.
  - A separate 32 MiB history image budget.
  - Hash-only trace projection.
- `pnpm test` and `check:package` passed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-03-issue-3-agent-image-input).

## 2026-10-03 Agent image presentation refinement

- Refined image presentation under ADR 085:
  - 80 px composer thumbnails.
  - Proportional history images up to 160 px, shown above the text bubble.
  - 64 px queued thumbnails.
  - Metadata in tooltips.
- Renderer only. The unpacked App was rebuilt.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-03-agent-image-presentation-refinement).

## 2026-10-05 Conversation search timestamps

Conversation search rows show elapsed time since `updatedAt` instead of repeated workflow status.
The labels use `now`, `m`, `h`, `d`, `w`, `mo`, and `y` with whole elapsed units.
Each row exposes its full local timestamp through the native hover title and semantic `time` element.
Existing attention groups, status icons, search matching, and conversation actions remain unchanged.

Verification selects `pnpm check:fast` because this maintenance changes only Renderer text presentation.
All three static stages pass in 2.8s across 864 Biome files and both TypeScript targets.
One earlier attempt fails the accessibility lint rule for an unsupported `aria-label` on `time`.
The final source uses screen-reader text and passes the repeated gate.
Report: `.cache/verification/1791196067321-89871-10cf1588`.
`git diff --check` passes. No application build or runtime tests run for this text change.
The sandbox pnpm wrapper stays silent during version selection, so the gate uses approved host access.
The host uses pnpm 11.28.3 and Node 26.10.0. The project declares Node 24.x.
Runtime behavior on other platforms remains untested for this maintenance.

## 2026-10-05 Default tool tabs

- Left tools now open as tabs in the closest existing eligible left group. Agent keeps its right group.
  Saved layouts and manual splits are preserved.
- ADR 083 records the rule. No schema or IPC change.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-05-default-tool-tabs).

## 2026-10-05 Tool tabs App rebuild

Scope: a code push followed by a new local App build.
Commit `715f687563a3ce128983c845344a4f8168c91c64` includes default tool tabs and the existing conversation timestamp presentation.
The push to `origin/main` succeeds before the build. The source tree is clean at build time.

`pnpm package:unpack` passes four build and inventory stages in 40.1s on macOS arm64.
Production compilation takes 17.0s. App packaging takes 23.0s.
Signature policy and package inventory both pass. The App retains its permitted no-Team-ID ad-hoc/linker signature.
The inventory contains 34,434 ASAR entries and arm64 binaries for better-sqlite3 and sqlite-vec.
The runtime is Electron 44.5.1, ABI 149, with better-sqlite3 13.0.3 and sqlite-vec 0.1.9.
The host uses pnpm 11.28.3 and Node 26.10.0. The declared Node range remains 24.x.
Report: `.cache/verification/1791197292618-2395-ece64d0c`.

The App is `dist/macos-arm64/mac-arm64/WriteLLM.app`.
Its Info.plist declares package version 0.2026.10 and build number 2026.10.1. Release metadata remains 0.2026.10.1.
This build runs no functional tests. The preceding static and three-scenario source acceptance remains applicable.
No version increment, installer, tag, hosted build, or release publication runs.

## 2026-10-14 Issue 16 legacy citation conversion

- Implemented [Issue 16](https://github.com/ecwu/writellm/issues/16), legacy citation conversion, under ADR 070:
  - Main commits revisions synchronously, then materializes each through `EditorPersistenceService`.
  - Partial failures report the committed count and pending mirrors (`reference.legacy_conversion.materialization_pending`).
  - Session authorization is rechecked during publication.
  - Retention cleanup is shared through `pruneRevisionBodies`.
- Renderer messages distinguish partial conversion from expiry.
- Review accepted the change. It was committed and pushed, and Issue 16 was closed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-14-issue-16-legacy-citation-conversion).

## 2026-10-14 Issue 5 Agent tool definition cleanup

- Issue 16 was pushed as `e477e9a`.
- [Issue 5](https://github.com/ecwu/writellm/issues/5) removed 15 unused Worker TypeBox parameter exports,
  the commented registry, and the `AgentReadToolBridge` alias. `agent-tools.ts` went from 1,066 to 215 lines,
  and the active bridge is byte-for-byte unchanged.
- Tests now inspect the authoritative shared Zod schemas, including minimum argument fixtures for all 22 tools.
- Review accepted the change. It was committed and pushed, and Issue 5 was closed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-14-issue-5-agent-tool-definition-cleanup).

## 2026-10-14 First-batch simplification

Issue 5 was pushed as `1fe7e7a`. Issues 8, 10, and 11 were implemented and reviewed as one batch:

- [Issue 8](https://github.com/ecwu/writellm/issues/8): the ten catalog write methods return `void`, and
  ProviderService builds one snapshot per settings response.
- [Issue 10](https://github.com/ecwu/writellm/issues/10) shares only behaviorally identical algorithms,
  with pre-extraction hash snapshots and probes proving equality:
  - Worker provider errors (`agent-provider-errors.ts`).
  - Trace JSON.
  - Four fingerprint serializers (`shared/canonical-json.ts`).
  - Manuscript search scope.
  - PDF and LaTeX table layout.
- [Issue 11](https://github.com/ecwu/writellm/issues/11):
  - Removed the unused finish and lease-expiry close policies, so every job aborts and requeues.
  - Added `ProjectRuntime.cancel()` as the IPC entrypoint.
  - JobStore is unchanged.

`check:package:smoke` and six packaged E2E scenarios passed. Review accepted the batch. Each
issue was committed separately, pushed, and closed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-14-first-batch-simplification).

## 2026-10-14 Second-Batch Simplification

Issues [6](https://github.com/ecwu/writellm/issues/6) and [9](https://github.com/ecwu/writellm/issues/9)
were implemented and reviewed as one batch.

- **Issue 6, save normalization**:
  - Validated callers use the typed `ManuscriptService.appendValidatedRevision()`, while `appendRevision()` keeps validating direct callers.
  - One recursive traversal normalizes Math, Diagram, and figure metadata.
  - Fresh revisions reuse the prepared document.
  - A no-comment save drops from eleven whole-document parses to five.
  - Five pre-change snapshots of JSON, hash, and counts pass unchanged.
- **Issue 9, ordinary reads**:
  - `OpenedDatabase.read(callback)` runs synchronous related reads on the Main-owned connection with no write
    reservation. This relies on Main being the sole writer of `project.sqlite`.
  - The manuscript repository, assembly, workspace, and Agent session projections use it. Advisory guards stay advisory.

Review accepted the batch. Each issue was committed separately, pushed, and closed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-14-second-batch-simplification).

## 2026-10-14 Third-Batch Simplification

- [Issue 7](https://github.com/ecwu/writellm/issues/7), production service ownership:
  - ProjectManager requires the complete Knowledge runtime factory and all feature services.
  - AgentSessionService requires all its dependencies.
  - IPC dropped repeated service-presence guards.
  - Every run, title, and compaction resolves the selected catalog model, and the singleton
    `withConfiguredProvider('agent')` branch and `legacyModelLimits()` were removed.
- [Issue 11](https://github.com/ecwu/writellm/issues/11)'s lifecycle boundary was already complete in
  `df3d1f89`, and its tests were repeated.
- Review found a regression, and the correction was approved: sessions with a NULL selection adopt
  and persist the catalog default (`agent.session.model_selection_defaulted`). ADR 008 records the rule.
- The quick-action floating-menu E2E failure also reproduced on the baseline App and was left open.
  It was later resolved by the 2026-10-15 test-suite audit.
- Issue 7 was committed, pushed, and closed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-14-third-batch-simplification).

## 2026-10-14 Fourth-Batch Simplification

Issues [12](https://github.com/ecwu/writellm/issues/12), [13](https://github.com/ecwu/writellm/issues/13), and
[14](https://github.com/ecwu/writellm/issues/14) were implemented and reviewed as one batch, starting from `46290a2`.

- **Issue 12**: `NotebookRegistry` owns the project collection, its limit of ten, and the close promise. `KnowledgeChatService` owns one
  transient conversation.
- **Issue 13**: the `useManuscriptFind`, `useManuscriptImport`, and `useManuscriptReferences` hooks own their state.
  Features receive business commands rather than QueryClient or editor references.
- **Issue 14**: `AgentSessionQueries`, `AgentSessionTitles`, `AgentSessionCompactor`, and
  `AgentRunCoordinator` were extracted. The full record contains the Map-entry and ActiveRun field writer tables.

Review accepted the batch. Each issue was committed separately, pushed, and closed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-14-fourth-batch-simplification).

## 2026-10-14 Document Consolidation

- Issue 15 (documentation only, from `a04dc35`):
  - Architecture sections now state current rules by subject, with no dated amendment headings. It shrank from 2,084 to 1,884 lines.
  - Current-plan was reduced to active state, from 1,461 to 71 lines.
  - ADRs keep decision history.
- The full record holds:
  - A source map for every removed architecture block and all 131 removed current-plan blocks.
  - The retained unique result text.
  - Additional checks, such as the 22-tool list, the Notebook retrieval wording, and job-close alternatives.
  The existing history was left byte-for-byte intact.
- Review accepted the change. It was committed, pushed, and closed together with Issue 17.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-14-document-consolidation).

## 2026-10-14 Error Handling Ownership

- Issue 17 classified error handling from the `e565309` audit (A=3, B=7, C=6), starting from `a04dc35`:
  - The full record tables every Main and Worker site and its owner.
  - Shared contract catches keep expected Zod rejection, and diagnostic catches stay defensive.
  - `withIpcLogging` reports otherwise-unowned original errors before rethrowing.
  - 84 Renderer operational catches now use `reportRendererOperationError`.
  - `ProjectManager.isSessionActive` replaces exception-based capability lookups.
- Review accepted it. Two non-blocking follow-ups, IPC rejection log levels and private-text
  treatment of short strings, were later resolved on 2026-10-15.
- Issues 15 and 17 were committed, pushed, and closed. Issue 4 was closed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-14-error-handling-ownership).

## 2026-10-15 Test-Suite Audit

- Test-suite audit. The baseline was 64 of 67 source E2E scenarios.
- Fixed four product defects found by the suite:
  - The quick-action menu now renders into BlockNote's toolbar portal.
  - Outline drafts save against the version they were edited from, which fixes a lost update.
  - A streamed answer no longer duplicates the persisted copy.
  - Conversation status has accessible labels.
- Test changes:
  - Updated outdated tests.
  - Deleted no duplicates.
  - Added 96 missing cases, mostly IPC authorization, rejection, and cleanup.
  - Replaced zero-delay sleeps with observable conditions.
- The final `check:full` passed with all 67 source E2E scenarios.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-15-test-suite-audit).

## 2026-10-15 IPC Logging Follow-Ups

- Resolved both follow-ups from the Issue 17 error ownership review, in `ipc-context.ts`:
  - `withIpcLogging` accepts `isExpectedRejection`. A `ProjectSessionError`, direct or in the cause chain, now logs at warn.
  - `reportIpcFailure` no longer redacts UUID-shaped strings or strings shorter than four characters.
- The complete Vitest suite passed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-15-ipc-logging-follow-ups).

## 2026-10-15 Release 0.2026.10.2 Preparation

- Release `0.2026.10.2` was prepared from `8b4a653`. It changed only release metadata.
- `check:package` passed with 45 packaged scenarios.
- Release commit `d985a6a` and tag `v0.2026.10.2` were pushed, and tag build `38716401683` started.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-15-release-02026102-preparation).

## 2026-10-15 compatible dependency maintenance

- Under the ADR 056 amendment, from `6570126`:
  - Updated 24 direct dependencies, including Electron 44.7.2, Playwright 1.64.1, DOCX 9.11.0, and Dockview 8.5.1.
  - Overrides repaired three transitive advisories: http-cache-semantics, source-map-js, and fast-copy.
- Two advisories remain: a moderate sprintf-js advisory with no published repair, and a low KaTeX advisory because rehype-katex requires the 0.16 series.
- Mermaid was held at 12.1 to keep one KaTeX version.
- DOCX 9.11's generated bookmarks now receive stable names, keeping exports byte-identical.
- `check:package` passed, and all 67 scenarios passed.
- Release `0.2026.10.2` (`d985a6a`) was published separately.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-15-compatible-dependency-maintenance).

## 2026-10-21 Issue 18 engineering quality

Implemented [Issue 18](https://github.com/ecwu/writellm/issues/18), starting from `6570126`:

- Error handling and source guard (ADR 086):
  - Renderer recovery reports the original errors.
  - The source guard rejects unmarked empty and parameterless catches.
  - Session generations and action tokens reject stale project operations.
- Persistence and IPC:
  - Prepared SQL is the primary project database implementation, and a schema contract test covers the database through migration 0048 (ADR 087).
  - Typed IPC endpoint tables cover 169 operations (ADR 088).
  - Manuscript and Agent writes share one section repository (ADR 089).
- Shared code:
  - New shared helpers for canonical JSON, SHA-256, cancellation, durable writes, backups, and utility errors.
  - The index worker uses the persistent utility lifecycle.
  - Ownership-based module extraction.
- Tests:
  - E2E typechecking joined the static gate.
  - Shared E2E helpers.
- Repository and dependencies:
  - Repository cleanup.
  - Provider logo deduplication.
  - The provider and archive library boundaries are recorded (ADR 090).
- The final package gate passed, and all 67 scenarios passed. A provider-logo resolver regression found during acceptance was fixed.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-21-issue-18-engineering-quality).

## 2026-10-21 Issue 18 delivery

Approved scope: commit and push the verified combined changes, then update and close Issue 18.
[Implementation commit 7da0fc8](https://github.com/ecwu/writellm/commit/7da0fc8a4417932553c49233ea9f72a8caf01d19) is pushed to `origin/main`.
It includes the Issue 18 maintenance and the earlier verified dependency and DOCX changes.

[Issue 18](https://github.com/ecwu/writellm/issues/18) closes as completed at 17:22:16 UTC.
Its body preserves the original audit and adds the implementation commit, item dispositions, acceptance results, and platform limits.
The update names the retained architecture boundaries and the deferred, non-blocking decomposition and test fixture opportunities.
It does not claim that every large module or specialized adapter requires replacement.

Delivery reuses the recorded application acceptance because runtime source does not change.
Staging exposes extra trailing blank lines in four new documents, which are removed before the implementation commit.
The follow-up documentation records the actual push and closure and corrects stale tracker status.
Document links, guidance consistency, and staged whitespace checks pass.
No application build or tests repeat for these document changes.

The local App and installers retain version 0.2026.10.2 and the accepted runtime contents.
This delivery creates no tag or release and does not change the published release artifacts.
Earlier history entries retain their original local-only state as past evidence.

## 2026-10-21 Issue 19 follow-up repairs

- Repaired [Issue 19](https://github.com/ecwu/writellm/issues/19), the audit of the Issue 18 delivery in commit `7da0fc8`, under
  [ADR 091](../adrs/091-issue-19-endpoint-authority-and-compatibility.md):
  - `registerIpcEndpoint` is the only Main-side IPC authority, and handlers receive the checked `ProjectContext`.
  - `createEndpointRegistrar` accepts only endpoint definitions, which removes the unauthorized fallback.
  - Domain lifecycle logging runs through `around`.
  - An allowlist test covers the fifteen project-scoped `session: 'none'` endpoints.
- Canonical JSON gained legacy compatibility profiles.
- The error-handling guard also rejects unbound and unused catch bindings, using the shared tokenizer in
  `scripts/lib/ts-source.mjs`. TypeScript is pinned to 7.0.2.
- Added `cachedStatement`, frozen migration helpers, and `createAbortError`.
- The static gate, 1,911 tests, and 67/67 source E2E passed. The pnpm wrapper could not run, so commands ran directly.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-21-issue-19-follow-up-repairs).

## 2026-10-21 Pi 1.3 and compatible dependency maintenance

- Pi Agent Core and Pi AI were updated from 1.0.0 to 1.3.0 (ADR 056 amendment).
- Pi 1.0.3 renamed the built-in Azure provider. The catalog keeps the stable `builtin:azure-openai-responses`
  key, so selections and bound credentials survive. Azure models now stream through Pi's Azure provider.
  While confirming the old routing bug, one request with the fake key `azure-test-key` reached
  `api.openai.com` and received a 401.
- Applied compatible updates at least one day old, including Vite 7.3.7, which repairs five advisories. The audits are back at
  baseline.
- The package gate passed with 45/45 packaged scenarios and 67/67 source scenarios.
- A HEAD bisect showed that the `workbench.tabs-docking-restore` native-menu Knowledge toggle failure is
  pre-existing and intermittent: it fails 2 of 25 runs on unmodified `7b5e287`.

Full record: [original entry](https://github.com/ecwu/writellm/blob/493f02a26ccb18172de7390f5b3c5df9f2026905/docs/history/implementation-log.md#2026-10-21-pi-13-and-compatible-dependency-maintenance).

## 2026-10-22 Release 0.2026.10.3 preparation

Approved scope: commit and push the verified changes to `main`, build the App locally, and tag and release the next 0.2026.10.x version after a successful build.

The Issue 19 repairs and the dependency update are committed separately, so each can be reviewed and reverted on its own:

- [`ad0786e`](https://github.com/ecwu/writellm/commit/ad0786e) contains the Issue 19 repairs.
- [`0f8d964`](https://github.com/ecwu/writellm/commit/0f8d964) contains the Pi 1.3 and compatible dependency update.

Before the first commit, its staged tree passes alone: the static gate and 1,911 Electron tests pass with the dependency changes set aside.
Both commits are pushed to `origin/main` as `7b5e287..0f8d964`.

`package.json#release.version` advances to 0.2026.10.3. The SemVer base remains 0.2026.10.
The complete package gate passes all ten stages in 270.0 seconds with one App build.
It covers the packaged runtime smoke, all 45 packaged interaction scenarios with zero retries or skips, the installers, and artifact checksums.
The App reports `CFBundleVersion` 2026.10.3 and short version 0.2026.10.

| Artifact | SHA-256 |
| --- | --- |
| `WriteLLM-0.2026.10.3-arm64.dmg` | `ea1be599def4779e7197747d61ad8b45dc52b3a1504613257a3815aacc8e4104` |
| `WriteLLM-0.2026.10.3-arm64.zip` | `feb466de2a8a553caf1c28a356405f0777bbe6d8ae3dedaca94bf19be8921613` |

Application source is unchanged from the accepted dependency maintenance, whose 1,913 Electron tests and 67 source scenarios remain valid.
Local runtime acceptance covers macOS arm64 only. Distribution remains unsigned and unnotarized.

Evidence: [package gate](../../.cache/verification/1792658329924-20383-5ce61f67) and [package evidence](../../dist/macos-arm64/package-evidence.json).

## 2026-10-22 Release 0.2026.10.3 publication

Release commit `167026d` is pushed to `origin/main`. The annotated tag `v0.2026.10.3` points to it.
The [cross-platform tag build](https://github.com/ecwu/writellm/actions/runs/39757488096) passes the static and fixture gate and all four platform builds on its first attempt:

- Windows x64
- macOS arm64
- macOS x64
- Linux x64

The [automatic publication run](https://github.com/ecwu/writellm/actions/runs/39758438799) succeeds and publishes the non-prerelease [WriteLLM 0.2026.10.3](https://github.com/ecwu/writellm/releases/tag/v0.2026.10.3) at 09:51:11 UTC.
The release attaches exactly four assets:

- the Windows x64 setup EXE
- the macOS arm64 and macOS x64 DMGs
- the Linux x64 AppImage

Hosted rows build and inspect packages without runtime tests. Runtime acceptance remains macOS arm64 only.
This record changes no application source, and the tag does not move.

## 2026-10-22 Documentation evidence archive

The user asks to simplify the 1.9 MB `docs/` tree while keeping the decision history.
[ADR 092](../adrs/092-documentation-evidence-archive.md) records the decision. It also amends the
append-only rule for this one summary pass. Commit `493f02a` is the evidence archive.

- History log: entries longer than 30 lines become summaries with a `Full record` link, and
  shorter entries stay verbatim. Size: 533 KB → 132 KB.
- Phase files: evidence sections and paragraphs become `archived record` links, and plans,
  decisions, and acceptance criteria stay. The Checkpoint 26.9 CI attempt narrative becomes an
  outcome summary. Size: 509 KB → 380 KB.
- `architecture.md`: feature detail already stated in the cited ADRs is condensed. Size: 1,907 →
  1,720 lines, 112 KB → 99 KB.
- `current-plan.md` keeps only current state, gaps, authorized work, and deferred scope. It also
  fixes the stale "Issue 19 remains uncommitted" line. Size: 12 KB → 4 KB.
- ADRs are unchanged. AGENTS.md gains the concise-evidence rule, and the docs and ADR indexes link
  ADR 092.

Markdown in `docs/` falls from 1.67 MB to 1.12 MB. ADRs (442 KB) are now the largest part.

Verification is documentation-only, with no build or tests:

- A repository link check resolves every relative Markdown link and heading anchor.
- Every pinned `Full record` (79) and `archived record` (86) anchor resolves in the files at
  `493f02a`.
- `git diff --check` passes.

The ADR index also gains a one-line-per-ADR decision table, with 91 rows, a one-sentence decision for each, and a status of current, partly replaced, or replaced. No ADR body changes.
Approved scope: commit and push the change to `main`.

## 2026-10-24 Interface label simplification

All nine interface-audit simplifications are approved. The changes remain uncommitted.
The editor keeps one sticky save indicator and one compact toolbar.
The launcher, settings, Knowledge, Notebook, Agent, Outline, References, and Assets remove repeated labels and descriptions.
Checks removes its single-item navigation and puts matching rules behind an explicit disclosure.
Knowledge keeps algorithm details behind its developer control and reports reranking failure separately.
Notebook shows the extra source count only while its source panel is closed.
Risk notices, permission choices, privacy disclosures, and error recovery remain available.

Formatting, the error-handling guard, and all three typechecks pass across 946 files.
Seven focused component tests pass in 0.7 seconds.
Eleven existing Electron scenarios pass through focused reruns and retained results that still cover the final source.
The final combined gate takes 32.6 seconds and passes three affected scenarios in 11.9 seconds.
Two earlier runs stop at outdated selectors in one Knowledge scenario. The updated scenario passes without automatic retries.
Three builds cover the initial changes, the sticky toolbar correction, and the final desktop layout correction.
Desktop screenshot review covers the changed surfaces. The design detector reports zero findings.

Runtime evidence covers macOS arm64 with Electron 44.7.2, ABI 149, and the bundled Node-API 10 database prebuild.
The gate uses the declared pnpm 11.28.3 outside the sandbox.
Host Node 26.12.1 exceeds the declared Node 24 range and emits an engine warning. The toolchain pins remain unchanged.
Windows, Linux, macOS x64, and packaged runtime acceptance remain outside this maintenance gate.

The user subsequently authorizes committing and pushing this interface maintenance to `main`.
The delivery updates the current-plan status and retains the application source covered by the recorded acceptance results.

## 2026-10-26 Release 0.2026.10.4 preparation

The user reports that a new Agent conversation restores the previous new conversation's prompt, and authorizes the fix, a local App build, pushing to `main`, and tag `v0.2026.10.4`.

Root cause: sending from a new conversation creates the session and switches to it.
The draft-swap effect then saved the outgoing prompt into the new-conversation slot, so the next new conversation restored it.
The created session now takes over that draft, and the slot is removed.
The concurrency scenario asserts an empty composer after another new conversation. It fails on the previous source and passes with the fix.

The first package gate run fails two packaged scenarios that depend on text removed by `d050d23`.
`agent-writing` asserted the removed empty-state hint. `workbench` scrolled the shorter section editor past its 171-pixel overflow.
Both scenarios are updated in the test files only. They pass four scenarios with zero retries.

- [`802a8b9`](https://github.com/ecwu/writellm/commit/802a8b9) contains the Agent draft fix.
- [`d5ea6d0`](https://github.com/ecwu/writellm/commit/d5ea6d0) aligns the two packaged scenarios.

`package.json#release.version` advances to 0.2026.10.4. The SemVer base remains 0.2026.10.
The complete package gate passes all ten stages in 250.4 seconds with one App build.
It covers twelve packaged runtime smoke scenarios, all 45 packaged interaction scenarios with zero retries or skips, the installers, and artifact checksums.

| Artifact | SHA-256 |
| --- | --- |
| `WriteLLM-0.2026.10.4-arm64.dmg` | `ff18756fcfe5f6a063ba8e68047bb5e71ba837deff7b48e273be5f8067a45bc1` |
| `WriteLLM-0.2026.10.4-arm64.zip` | `bf1cf13cbb73c9bb95c0173e3d039500222ab06f7f5b19f87ab399fe3d8324ba` |

Local runtime acceptance covers macOS arm64 only. Distribution remains unsigned and unnotarized.

Evidence: [package gate](../../.cache/verification/1792973884486-21043-bb732c20).

## 2026-10-30 Configurable image source instances

Cherry Studio-style image sources are approved under ADR 093.
Image sources become instances over the four reviewed transports. OpenAI and xAI instances accept an optional endpoint
bound into the credential identity, and configured endpoints reject redirects. Each source offers built-in models plus
manual model IDs with declared 1K/2K support, and any model can be disabled. A global default source and model replaces
the active source. Agent details gains a per-conversation override that forks inherit. Generation binds the selection
when it starts and fails closed without fallback.

App migration 0011 rewrites the four legacy rows in place, keeps their credentials, and moves the active source's model
into the default. Project migration 0049 adds two nullable override columns to `agent_sessions` with a verified backup
and failure-recovery coverage.

`check:fast` passes across 950 files in 3.8 seconds. Complete Vitest passes 1,918 tests in 303 files in 22 seconds,
with 3 skipped. One fresh build runs `project-lifecycle`: six of seven scenarios pass after the provider scenario update,
and the rerun of `app.provider-settings-persist-without-secret` passes in 11.1 seconds without retries.
`project.create-conflict-preserves-data` fails on the launcher `Closed` label removed in `d050d23`; it is unrelated.

Runtime evidence covers macOS arm64 source E2E only. Packaged runtime, Windows, Linux, and macOS x64 acceptance remain
outstanding. Live provider generation through a real custom endpoint is not exercised.

The user subsequently authorizes testing, a build, a commit, and tag `v0.2026.10.5`.
The source E2E `project.create-conflict-preserves-data` now asserts the launcher heading instead of the `Closed` label,
and all seven `project-lifecycle` scenarios pass without retries.
A runtime check rewinds an isolated `app.sqlite` to v10 with a legacy Gemini row and active setting.
The built App migrates it to v11 with the expected source row and default selection, integrity `ok`, and no foreign-key errors.
[`b085618`](https://github.com/ecwu/writellm/commit/b085618) contains the feature, migrations, tests, and records.

## 2026-10-30 Release 0.2026.10.5 preparation

`package.json#release.version` advances to 0.2026.10.5. The SemVer base remains 0.2026.10.
The first package gate run fails one packaged scenario, `workbench.tabs-docking-restore`, at the known intermittent
native-menu Knowledge toggle; 44 scenarios pass. It stops before installers.
The second complete run passes all ten stages in 261.3 seconds with one App build.
It covers twelve packaged runtime smoke scenarios, all 45 packaged interaction scenarios with zero retries or skips, the installers, and artifact checksums.

| Artifact | SHA-256 |
| --- | --- |
| `WriteLLM-0.2026.10.5-arm64.dmg` | `488d08e252bfcd1978de051058a31d9fa5f979af7f4c5ced72bf49ce669c0a27` |
| `WriteLLM-0.2026.10.5-arm64.zip` | `dd485bfca34d403ce57d69335ef314cc6965dc63128e620295482dfef98ee9e0` |

Local runtime acceptance covers macOS arm64 only with Electron 44.7.2, ABI 149, and the bundled Node-API 10 database prebuild.
Distribution remains unsigned and unnotarized.

Evidence: [package gate](../../.cache/verification/1793373331533-21919-ad09889a).

## 2026-10-30 Release 0.2026.10.5 publication

Release commit `7cdfcfc` is pushed to `origin/main`. The annotated tag `v0.2026.10.5` points to it.
The [cross-platform tag build](https://github.com/ecwu/writellm/actions/runs/41139328676) passes the static and fixture gate and all four platform builds on its first attempt:

- Windows x64
- macOS arm64
- macOS x64
- Linux x64

The [automatic publication run](https://github.com/ecwu/writellm/actions/runs/41140703627) succeeds in 3 minutes 36 seconds and publishes the non-prerelease [WriteLLM 0.2026.10.5](https://github.com/ecwu/writellm/releases/tag/v0.2026.10.5) at 22:53:44 UTC.
The release attaches exactly four assets:

- the Windows x64 setup EXE
- the macOS arm64 and macOS x64 DMGs
- the Linux x64 AppImage

Hosted rows build and inspect packages without runtime tests. Runtime acceptance remains macOS arm64 only.
This record changes no application source, and the tag does not move.


## 2026-11-05 Guarded MinerU parse task transitions

Every `parse_tasks.state` write in `MineruWorkflowService` now goes through one `#advance` step.
It re-reads the task inside the immediate transaction, checks a declared transition table, writes with a
compare-and-set on the read state, and audits the event only when the write happens.
The shared table type and checks live in `src/main/db/state-transitions.ts`.
Previously most stage writes checked only for cancellation, so a stale or duplicate delivery could reopen a terminal task:

- a late `done` poll moved a permanently failed task to `downloading` and enqueued a download;
- a finished upload moved a failed task to `polling` and enqueued a poll;
- an expired download capability moved a cancelled task back to `polling`;
- the allocation write audited `remote.id.persisted` even when its `remote_task_id IS NULL` guard matched no row.

A skipped transition is logged as `mineru.parse.transition_skipped`. A publish that loses to a finished task keeps that task's revision.
`artifact_cleanup_requests` and `normalization_runs` transitions are unchanged.

Gates: three new regression tests fail on the previous source and pass after the change.
Focused Vitest passes 22 of 22 tests across the MinerU workflow and knowledge import suites.
`check:fast` passes in 3.5 seconds. `check:e2e e2e/parsed-knowledge.spec.ts` passes 5 of 5 scenarios in 64 seconds with no retries.
Runtime coverage is macOS arm64 only.

## 2026-11-05 Checked project lifecycle transitions

`ProjectManager` now changes its lifecycle state only through `#setState`. It rejects any transition missing from a
declared `PROJECT_LIFECYCLE_TRANSITIONS` table, which uses the shared `StateTransitions` type.
The table records every existing path, including stale-lock recovery from `closed` and
`open -> recovery-required` when open fails after the context becomes active. Behavior is unchanged.
A comment now explains why `close()` enters `closing` before it queues: new session checks are rejected at once.

Gates: focused Vitest passes 37 of 37 tests across the project manager, clone, and snapshot suites.
`check:e2e e2e/project-lifecycle.spec.ts` passes static checks, one build, and 7 of 7 scenarios in 42 seconds with no retries.
Runtime coverage is macOS arm64 only.

## 2026-11-05 Shared Agent workflow state derivation

Agent session `workflowState` is derived, never stored. Main and the Agent panel now derive it with one pure
`deriveAgentWorkflowState` function in `src/shared/agent-workflow-state.ts`. Its precedence is
`awaiting_input`, `compacting`, `running`, `generating`, `awaiting_review`, then `idle`.
Main's session query now returns existence signals instead of a SQL `CASE`.
Previously the panel reported `running` while a live run compacted its history, which left the composer
open to queued messages that Main refuses during compaction. The session switcher already showed `compacting`.
The panel now reads the live run's compacting phase and matches Main.

Gates: a new table-driven unit test; focused Vitest passes 183 of 183 tests across 10 Agent session, IPC, and panel files.
`check:e2e e2e/agent-writing.spec.ts` passes static checks, one build, and 2 of 2 scenarios in 47 seconds with no retries.
No E2E drives a provider-overflow compaction inside a run, so that renderer path is covered by unit precedence only.
Runtime coverage is macOS arm64 only.

## 2026-11-05 Replacement review and apply race

The find panel left Review enabled while a replacement was applying. A review created during an apply was then
cleared when the apply result arrived. Review is now disabled while applying. `applyReplacements` records its
review sequence and clears only the review it applied. Applied results still record their undo capabilities.
The find hook already guarded find and review results with request sequences, so it keeps its existing state shape.

Gates: a new panel test fails on the previous panel and passes after the change; the panel suite passes 6 of 6 tests.
`check:e2e e2e/writing-workspace.spec.ts --grep "atomically applies a safe manuscript replacement"` passes static
checks, one build, and 1 of 1 scenario in 24 seconds with no retries. Runtime coverage is macOS arm64 only.

## 2026-11-05 Remaining persisted transition guards

The remaining persisted state writes that did not check their source state now do. Three were real defects,
and each has a regression test that fails on the previous source:

- A knowledge import whose post-store follow-up threw was marked `failed` after its original was committed.
  Follow-up failures are now logged as `knowledge.import.stored_follow_up_failed` and the item stays `stored`.
- A normalization run cancelled while the worker was past its last abort check was still published and
  activated. Activation now requires `staging` or `published`, removes the unreachable output, and does not revive a cancelled run.
- Agent attachment cleanup could delete a released draft image that was re-sent while earlier candidates were
  being removed. The marking write now re-checks release age and references in its transaction.

Change-set commands no longer move `stopped` to `completed` when only the final item stops. All their status writes require
`prepared` or `running`, and the loop ends if another execution finished the command. Receipts are unchanged.
Artifact cleanup request writes now require their source state.

Gates: focused Vitest passes 69 of 69 tests across 8 files. `check:e2e` for `parsed-knowledge`, `agent-images`, and
`agent-writing-task` passes static checks, one build, and 7 of 7 scenarios in 72 seconds with no retries.
Runtime coverage is macOS arm64 only.

## 2026-11-06 Release 0.2026.11.1 preparation

`package.json#release.version` advances to 0.2026.11.1, and the SemVer base advances to 0.2026.11 for the new calendar month.
The release contains the 2026-11-05 state-transition maintenance in `c934f26` through `9fae0cd`.
The complete Vitest suite passes 1,932 tests in 304 files with 3 skipped, in 23.2 seconds.
The first complete package gate run passes all ten stages in 254.2 seconds with one App build.
It covers twelve packaged runtime smoke scenarios, all 45 packaged interaction scenarios with zero retries or skips, the installers, and artifact checksums.
The intermittent `workbench.tabs-docking-restore` scenario passes in this run.

| Artifact | SHA-256 |
| --- | --- |
| `WriteLLM-0.2026.11.1-arm64.dmg` | `ee7a2a6e7e9d7df3e6fa832093212def79a919c2bef275b943d44c3e94cdb1e1` |
| `WriteLLM-0.2026.11.1-arm64.zip` | `357d450021e533c9e3e77007204efb0dc803fe75cfb5a91f57de1ed343d665a6` |

Local runtime acceptance covers macOS arm64 only with Electron 44.7.2, ABI 149, and the bundled Node-API 10 database prebuild.
Distribution remains unsigned and unnotarized.

Evidence: [package gate](../../.cache/verification/1793959281529-54789-473b69b0).

## 2026-11-07 Code knot maintenance

Local branch `codex/untangle-code-knots` starts at `707eb15`. The changes remain uncommitted, with no push or merge.
The static inventory covers 547 implementation files before refactoring and 548 afterward, with no detected import cycles.
Six consumers now import the tool error contract independently of the read-tool implementation.
Agent and Notebook share one completion dispatcher with explicit retry, timeout, and retention policies.
The context forwarding method and an unused math re-export are removed. Eighteen database scenarios cover completion policy differences.

Each item passes static analysis and a production build through the documented direct Node entry points.
The first item passes 281 tests in 35 files, in 9.0 seconds, with a 16.5-second build.
The second passes 321 tests in 37 files, in 9.9 seconds, with an 18.5-second build.
The third passes 307 tests in 41 files, in 9.5 seconds, with a 17.9-second build.
Static stages take 4.6, 5.0, and 4.6 seconds, respectively.
The first two items each require one rollback and correction after a static failure in a test import or fixture.
Three interaction scenarios pass in 24.3 seconds. The final grounded Agent workflow rerun passes in 22.4 seconds.
Both interaction runs use zero retries. Chrome confirms that the HTML overview fits a 1600 by 900 viewport.

Runtime evidence covers macOS arm64 with Electron 44.7.2, Node 24.21.0, module ABI 149, and Node-API 10.
Installed pnpm 11.17.0 differs from the 11.28.3 pin. Host Node 26.13.0 runs the script wrappers, outside the declared 24.x range.
No dependency, schema, renderer authority, or package resource changes occur. Package and other-platform acceptance remain outside this maintenance gate.
The static map excludes dynamic IPC and external packages. Broader decomposition of the large services remains open.

## 2026-11-07 Code knot continuation

Local branch `codex/untangle-code-knots` remains at `707eb15` with uncommitted changes.
`AgentSessionQueries` now owns session records, and the coordinator provides the live activity flags.
Project startup calls interrupted Agent recovery directly. Recovery still closes persisted runs and compactions without replay.
Three mutation guards share the current-run section evidence lookup. Four project capture operations share pause and flush configuration.
`session-service.ts` drops from 3,997 to 3,769 lines.

Session queries pass 299 tests in 36 files in 10.2 seconds. Static analysis takes 5.4 seconds, and the build takes 19.3 seconds.
Startup recovery passes 57 tests in 3 files in 6.9 seconds. Static analysis takes 4.1 seconds, and the build takes 16.6 seconds.
Mutation evidence passes 88 tests in 8 files in 4.9 seconds. Static analysis takes 4.1 seconds, and the build takes 16.6 seconds.
Project capture passes 52 tests in 5 files in 7.0 seconds. Static analysis takes 3.8 seconds, and the build takes 16.3 seconds.

The four interaction runs pass 2, 1, 1, and 4 scenarios in 6.6, 6.9, 9.1, and 7.5 seconds, respectively.
All gates pass on the first attempt. There are no retries or rollbacks.
Runtime coverage uses the direct Node runners and Electron 44.7.2 on macOS arm64.
Package acceptance and runtime coverage on other platforms remain outside this maintenance gate.

## 2026-11-07 Agent message queue

`session-service.ts` shares Steer and Follow-up validation, model request creation, and worker command setup.
Steer still enters history before delivery. Follow-up still enters history when the worker consumes it.
Follow-up checks count and UTF-8 capacity again after model request creation yields.
When two submissions compete for the remaining capacity, the rejected request is aborted before worker delivery.
Two regression cases cover the count and byte limits and make sure direct Steer still works.

The setup change passes 331 tests in 37 files in 11.1 seconds. Static analysis takes 4.5 seconds, and the build takes 19.6 seconds.
The capacity change passes 333 tests in 37 files in 9.3 seconds. Static analysis takes 5.4 seconds, and the build takes 18.8 seconds.
The Electron queue scenario passes after both changes in 6.0 and 5.7 seconds, with zero scenario retries.
The first host approval review times out before launch. Its retry succeeds. No code rollback is needed.
Runtime evidence covers Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Code ownership maintenance

Approved section patches and generated image inserts use one revision write and decision path.
Image proposals still require a published asset. Both kinds check the current retained base before simulation.
The workspace selects revision metadata. Full manuscript assembly loads section bodies through the same snapshot rules.
Five unused forwarding exports are removed. The two Agent worker paths share one trace header filter.
Existing trace tests cover allowed request IDs, excluded cookies, and the header value limit.

Proposal application passes 38 tests in five files in 5.6 seconds. Static analysis takes 3.9 seconds. The build takes 18.9 seconds.
Workspace reads pass 36 tests in four files in 3.2 seconds. Static analysis takes 3.8 seconds. The build takes 16.0 seconds.
Export cleanup passes 48 tests in five files in 7.5 seconds. Static analysis takes 3.8 seconds. The build takes 16.1 seconds.
Trace filtering passes 59 tests in four files in 4.5 seconds. Static analysis takes 3.7 seconds. The build takes 15.8 seconds.

Two interaction scenarios pass for each of proposal application, workspace reads, and trace filtering.
Those runs take 24.3, 8.3, and 22.5 seconds, respectively. The unused export cleanup uses source and focused test gates.
All gates pass on the first attempt. No rollback is needed.
Runtime evidence covers Electron 44.7.2 on macOS arm64. Package and other-platform acceptance remain outside this pass.

## 2026-11-07 Project lifecycle ownership

Initial close and retry share ordered resource steps. Initial close continues after a failure. Retry skips completed steps and stops on failure.
Project open cleans import staging after it holds the write lock and opens the database. Creating an import plan preserves other staging.
Open and switch share a transition. Only an active restore's reopen skips recovery of its own journal.
File and tree removal share path validation. File removal still requires a regular file.

Close passes 36 tests in three files in 7.1 seconds. Static analysis takes 4.0 seconds. The resumed build takes 17.5 seconds.
Import staging passes 55 tests in four files in 7.2 seconds. Static analysis takes 4.0 seconds. The build takes 17.0 seconds.
Project open passes 67 tests in four files in 6.9 seconds. Static analysis takes 3.8 seconds. The build takes 16.4 seconds.
Managed deletion passes 69 tests in five files in 7.5 seconds. Static analysis takes 3.9 seconds. The build takes 16.4 seconds.

The four interaction runs pass 1, 2, 3, and 1 scenarios in 7.3, 4.3, 6.9, and 8.5 seconds, respectively.
The first staging attempt fails a test that expects cleanup during plan creation. Rollback precedes the corrected test and source.
The close build is interrupted before its final report. A new build passes. The interaction runs use zero scenario retries.
Runtime evidence covers Electron 44.7.2 on macOS arm64. Package and other-platform acceptance remain outside this pass.

## 2026-11-07 Agent queue delivery and retirement

Direct Steer and Follow-up share cleanup if context preparation or worker delivery fails.
Main aborts the queued model request and stops the run if delivery fails.
Direct Steer enters history before delivery. Follow-up enters history when the worker consumes it.

Delete and Promote share the worker removal and model request retirement steps.
If the abort write fails after worker removal, Main stops the run and settlement retries the unfinished request.
Four regression cases cover context preparation failures and failed abort writes.

The delivery change passes 317 tests in 36 files in 9.8 seconds. Static analysis takes 5.6 seconds, and the build takes 19.2 seconds.
The retirement change passes 334 tests in 37 files in 10.4 seconds. Static analysis takes 6.0 seconds, and the build takes 20.1 seconds.
The Electron queue scenario passes in 5.9 and 6.5 seconds, with zero scenario retries.
The first Playwright filter selects zero tests. The delivery change is rolled back, then reapplied byte for byte before the spec passes.
Runtime evidence uses the direct Node runners and Electron 44.7.2 on macOS arm64. Changes remain uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Knowledge artifact readers

Mapping shares one manifest lookup and one selected content-list read per request.
Pipeline layout geometry remains available when provenance fails. All geometry files now require a matching size and hash.
The first draft fails the Biome assignment rule and is rolled back before correction.

Mapping, normalization, and publication recovery share a bounded manifest reader.
It checks revision, Knowledge item, and source identities. Only publication recovery accepts a missing recorded hash.
Publication recovery still checks the remote task ID and all published files.

The index worker uses the shared file reader. The reader rejects size changes with at most one byte beyond the observed size.
The exact limit and optional empty file still work. A regression test changes a file after the size check.

Mapping passes 103 tests in 15 files in 5.9 seconds. Static analysis takes 4.4 seconds and the build takes 17.3 seconds.
The manifest reader passes 104 tests in 15 files in 6.1 seconds. Static analysis takes 4.6 seconds and the build takes 17.3 seconds.
The file reader passes 159 tests in 23 files in 5.9 seconds. Static analysis takes 4.5 seconds and the build takes 17.3 seconds.
One, two, and two Electron scenarios pass in 9.5, 9.7, and 9.8 seconds, with zero scenario retries.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Normalized Knowledge readers

Main and the index worker share one bounded scan for normalized blocks. It parses and hashes the same bytes in one pass.
The worker now rejects blank lines and lines over 2 MiB. Tests preserve Main pagination and golden chunk IDs, including CRLF input without a final newline.
Main still checks image references during publication. The worker retains parsed blocks for chunk grouping.

Active reads, image reads, publication recovery, and the worker share normalized manifest identity checks.
Published reads require a recorded hash. Recovery can compute a missing hash and still checks the original source and normalized output.

Asset lookup uses the active normalization run when the requested revision is active.
A historical revision uses its highest published normalizer version. The regression test exercises both paths with two published runs.

Block streaming passes 154 tests in 22 files in 5.8 seconds. Static analysis takes 4.6 seconds and the build takes 17.5 seconds.
The manifest reader passes 156 tests in 22 files in 6.3 seconds. Static analysis takes 4.9 seconds and the build takes 18.0 seconds.
Asset selection passes 106 tests in 15 files in 5.9 seconds. Static analysis takes 4.6 seconds and the build takes 17.1 seconds.
Two, two, and one Electron scenarios pass in 9.9, 9.7, and 8.5 seconds. There are no retries or rollbacks.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Index scheduling and fingerprints

The index service owns rebuild enqueueing. Normalization requests a refresh without constructing a job.
New refresh jobs omit the placeholder generation ID. Older saved payloads still parse and recover after reopen.
Earlier binaries require the generation field. Build jobs still require the real ID.

New refresh jobs wait in the queue for 1,500 ms before they become eligible for a claim.
Item removal stays eligible immediately. Legacy jobs retain the delay in their handler.

Main and the worker use the existing worker encoding for source fingerprints and generation IDs.
The worker orders chunk fingerprints the same way during build and reopen. Mixed-case source IDs exercise both changes.

Job ownership passes 149 tests in 21 files in 5.6 seconds. Static analysis takes 4.3 seconds and the build takes 17.2 seconds.
Scheduling passes 149 tests in 21 files in 5.6 seconds. Static analysis takes 4.4 seconds and the build takes 17.0 seconds.
Fingerprints pass 161 tests in 21 files in 6.2 seconds. Static analysis takes 4.7 seconds and the build takes 17.6 seconds.
Two, three, and two Electron scenarios pass in 9.3, 15.6, and 8.6 seconds. There are no retries or rollbacks.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Embedding contract and index cleanup

The embedding contract module owns identity fields for both the worker contract and the endpoint-sensitive hash.
A golden test preserves the existing hash and generation ID. The first type check fails on an endpoint read and the draft is rolled back before correction.

Query and build embedding calls share the provider guard at execution. A changed endpoint rejects before the gateway call or model request insert.
The regression test holds the model and dimension constant. The index tests make sure both build modes pass their expected contract hash.

The index service removes the unused standalone publish handler and inspection method.
The build handler remains responsible for activation. The migration still converts legacy publish jobs.

Contract ownership passes 56 tests in 7 files in 1.7 seconds. Static analysis takes 3.7 seconds and the build takes 15.8 seconds.
The provider guard passes 56 tests in 7 files in 1.9 seconds. Static analysis takes 4.1 seconds and the build takes 17.5 seconds.
Index cleanup passes 83 tests in 10 files in 3.3 seconds. Static analysis takes 4.0 seconds and the build takes 16.3 seconds.
Two Electron scenarios pass after each change in 9.6, 9.6, and 9.3 seconds. No Electron scenario retries.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Embedding refresh admission and activation

The job store checks for an active job of the same type inside the enqueue transaction.
Manual embedding refresh rejects a duplicate and checks the current source generation after index inspection.
Regression tests cover a running job outside the first 100 rows, overlapping requests, and source changes during inspection.

Text and vector builds share the current-source check before activation.
If sources change during vector writes, Main queues the current text generation instead of activating the stale vectors.

Both build handlers use the persisted job schemas. One embedding schema covers automatic, whole-project, and item refresh jobs.

Admission passes 107 tests in 12 files in 4.6 seconds. Static analysis takes 4.9 seconds and the build takes 18.1 seconds.
Activation passes 82 tests in 9 files in 3.7 seconds. Static analysis takes 4.4 seconds and the build takes 17.9 seconds.
Payload validation passes 91 tests in 11 files in 3.8 seconds. Static analysis takes 4.4 seconds and the build takes 18.0 seconds.
Two Electron scenarios pass after each change in 9.7, 9.5, and 9.8 seconds. There are no retries or rollbacks.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Embedding refresh recovery

The worker creates a vector generation and clears its selected cache in one transaction.
A retry with saved vectors keeps its cached progress. An older generation without progress can still clear the cache.
Tests cover close and reopen, legacy partial setup, and a cache clear failure that rolls back creation.

The worker compares the stored source and provider identities before reopening a vector generation.
It rejects reactivation against a different active text generation.
New manual refresh jobs save the selected text generation and provider hash. A superseded request queues current work without forcing a refresh on the new target.
Older payloads remain readable. Earlier binaries reject the new target field.

Atomic setup passes 103 tests in 11 files in 4.3 seconds. Static analysis takes 4.3 seconds and the build takes 17.4 seconds.
A second static pass takes 3.8 seconds after the item refresh test is added.
Source binding passes 83 tests in 9 files in 3.6 seconds. Static analysis takes 4.1 seconds and the build takes 17.1 seconds.
Saved targets pass 111 tests in 12 files in 4.3 seconds. Static analysis takes 4.5 seconds and the build takes 18.1 seconds.
Two source Electron scenarios pass after each change in 10.4, 10.3, and 10.8 seconds. There are no retries or rollbacks.

An isolated macOS arm64 app passes package inventory and uses an ad-hoc signature without a Team ID.
All 12 packaged runtime scenarios pass in 40.8 seconds. The same app passes the two targeted Electron scenarios in 10.4 seconds.
The item refresh uses a local embedding fixture and reaches the worker through the application.
Runtime evidence uses Electron 44.7.2. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Vector write and activation integrity

Vector writes check each chunk ID and hash against the generation's source. Invalid entries roll back the whole batch.
The activation regression exposes a sqlite-vec primary key error during repeated writes. The activation draft is rolled back.

Repeated writes delete only the vector mapped to the same chunk before inserting its replacement.
The map uses a chunk-specific conflict target. A close-and-reopen test sends the same input again.

Activation checks source coverage and state in the same transaction that switches generations.
A replacement with a wrong hash leaves the active vectors available. An obsolete generation cannot replace the current one.

Write correlation passes 57 tests in 7 files in 1.7 seconds. Static analysis takes 4.1 seconds and the build takes 17.7 seconds.
Repeated writes pass 57 tests in 7 files in 1.4 seconds. Static analysis takes 3.9 seconds and the build takes 17.4 seconds.
The activation retry passes 58 tests in 7 files in 1.4 seconds. Static analysis takes 4.0 seconds and the build takes 17.1 seconds.
Two Electron scenarios pass after each change in 10.2, 10.3, and 10.1 seconds. No Electron scenario retries.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Vector retention and reads

The index client and worker remove the unused vector deletion command. The retention test exercises real vector tables through production cleanup.
Vector activation prunes obsolete generations in the same transaction. A failed prune leaves the earlier generation active.
Vector queries and previews check the active text generation before reading. A query with a superseded source fails.

Command removal passes 58 tests in 7 files in 1.4 seconds. Static analysis takes 4.4 seconds and the build takes 17.9 seconds.
Retention passes 1,980 tests in 305 files in 25.5 seconds. Three opt-in benchmarks are skipped.
Its static analysis takes 5.5 seconds and the build takes 22.4 seconds.
The read guard passes 59 tests in 7 files in 1.4 seconds. Static analysis takes 3.9 seconds and the build takes 17.2 seconds.
Two source Electron scenarios pass after each change in 10.3, 9.3, and 9.4 seconds. There are no retries or rollbacks.

The isolated macOS arm64 app passes inventory and uses an ad-hoc signature without a Team ID.
All 12 packaged runtime scenarios pass in 40.6 seconds. The same app passes the two targeted Electron scenarios in 10.0 seconds.
Runtime evidence uses Electron 44.7.2. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Search candidate snapshots

Search and Mapping read the active generation without calculating diagnostic counts.
The index worker ranks and loads candidates from the same generation within each call.
Main checks the generation after reranking or vector fallback. Main retries once after a change and returns no hits after a second change.

The lookup change passes 62 tests in 8 files in 1.4 seconds. Static analysis takes 4.0 seconds and the build takes 17.2 seconds.
The candidate change passes 162 tests in 21 files in 6.0 seconds. Static analysis takes 4.6 seconds and the build takes 17.7 seconds.
The final generation check passes 164 tests in 21 files in 6.2 seconds. Static analysis takes 4.7 seconds and the build takes 18.2 seconds.
Two source Electron scenarios pass after each change in 10.2, 10.3, and 10.0 seconds. No scenario retries or rollbacks occur.

The isolated macOS arm64 app passes package inventory and uses an ad-hoc signature without a Team ID.
The same app passes 12 packaged runtime scenarios in 39.0 seconds and two packaged interaction scenarios in 9.4 seconds.
Runtime evidence uses Electron 44.7.2.

## 2026-11-07 Agent queue persistence and Steer dispatch

Main shares model request setup across submission and promotion. Direct Steer, promotion, and consumption share the user history write.
Main writes Steer history before worker delivery. Main writes Follow-up history when the worker consumes the message.
The worker shares request registration and Pi dispatch for direct Steer and committed promotion.

Each change passes 186 tests in 11 files in 7.4 seconds. Static analysis takes 4.7 seconds for each change.
The Main and worker builds take 16.8 and 16.4 seconds. The Electron queue scenario passes in 6.5 and 6.6 seconds.
No scenario retries occur. Neither verified change needs a rollback.
A separate Stop guard draft is removed before verification because it can compete with run settlement to abort the same request.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Agent queue lifetime

Queue cleanup and run settlement share one abort write for each pending request.
Settlement retries a concurrent queue abort if its write fails.
Direct Steer and promotion check the original worker handle after history publication.
The Agent client rejects queue commands and actions after Stop or worker completion.

The abort change passes 203 tests in 12 files in 7.4 seconds. Static analysis takes 4.8 seconds, and the build takes 16.8 seconds.
The delivery guard passes 205 tests in 12 files in 8.1 seconds. Static analysis takes 5.4 seconds, and the build takes 16.6 seconds.
The client change passes 207 tests in 12 files in 7.2 seconds. Static analysis takes 4.4 seconds, and the build takes 16.5 seconds.
The Electron queue scenario passes after each change in 6.5, 6.2, and 6.1 seconds. No scenario retries occur.
The first guard attempt rolls back after a test callback fails type checking. The corrected attempt passes all gates.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Agent queue cleanup and cancellation

Main releases queued images when it clears the queue. Review and overflow recovery now start the cleanup grace period for unconsumed images.
Overflow recovery closes queue admission before it waits for the old model requests to abort.
Stop ends Follow-up and tool continuation authorization waits through the same worker cancellation signal.
Main skips a late Follow-up reply if the run stops during publication.

Image cleanup passes 209 tests in 12 files in 7.4 seconds. Static analysis takes 4.5 seconds and the build takes 16.6 seconds.
Overflow admission passes 209 tests in 12 files in 7.5 seconds. Static analysis takes 4.6 seconds and the build takes 16.7 seconds.
Cancellation passes 230 tests in 13 files in 7.6 seconds. Static analysis takes 4.5 seconds and the build takes 16.6 seconds.
The first two changes pass two Electron scenarios in 6.3 and 6.6 seconds. Cancellation passes four scenarios in 12.3 seconds.
The first cancellation attempt rolls back after two worker tests report an incorrect success result. The corrected attempt passes all gates.

The isolated macOS arm64 app passes inventory and uses an ad-hoc signature without a Team ID.
The app passes 12 packaged runtime scenarios in 40.4 seconds and four packaged Electron scenarios in 12.3 seconds.
No Electron scenarios retry. Runtime evidence uses Electron 44.7.2.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Tool continuation lifetime

Writing Agent and Notebook share model request creation for tool continuations.
Settlement waits for pending saves and aborts any saved request that Stop prevented from reaching the worker.
Notebook keeps metadata-only retention.
The supervisor ignores replies from replaced processes and decisions from handlers whose requests ended.
Queue commands and authorizations share a capability check. The supervisor requires a live request before posting either.

Continuation setup passes 232 tests in 13 files in 7.8 seconds. Static analysis takes 4.4 seconds and the build takes 18.1 seconds.
The late reply and outgoing command changes each pass 1,998 tests in 305 files. The runs take 24.0 and 24.4 seconds.
Three opt-in benchmarks are skipped in each full run. Static analysis takes 5.2 and 5.0 seconds. Both builds take 16.8 seconds.
Electron passes four, four, and three scenarios in 30.9, 14.1, and 24.4 seconds. No scenario retries or rollbacks occur.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Notebook startup and cancellation

Notebook registers real turn completion before its first snapshot. Stop signals cancellation before it publishes the stopping phase.
Concurrent callers share one default-model load. Close prevents a late catalog result from applying.
Stop, Clear, and Close cancel preparation. Configuration changes recheck turn ownership after their lookups.

Startup passes 129 tests in 7 files in 5.1 seconds. Static analysis takes 3.9 seconds and the build takes 16.8 seconds.
Default-model loading passes 131 tests in 7 files in 5.5 seconds. Static analysis takes 3.9 seconds and the build takes 17.2 seconds.
Preparation passes 135 tests in 7 files in 6.0 seconds. Static analysis takes 3.9 seconds and the build takes 16.8 seconds.
Two Electron scenarios pass after each change in 6.6, 6.6, and 6.7 seconds. No scenario retries or code rollbacks occur.
The first host approval for default-model verification times out before launch. The approval retry succeeds.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Notebook source reconciliation and turn history

Notebook ignores late index results after a newer read applies. It adds one boundary for each confirmed source change.
Source selection and refresh share the same update. Temporary index unavailability preserves the last confirmed chat context.
Each turn rechecks source authority after model resolution and captures its bounded history before it saves the first model request.

Read ordering passes 76 tests in five files in 6.3 seconds. Static analysis takes 3.8 seconds and the build takes 16.7 seconds.
Index readiness passes 79 tests in five files in 7.0 seconds. Static analysis takes 3.7 seconds and the build takes 17.6 seconds.
Turn history passes 81 tests in five files in 7.2 seconds. Static analysis takes 3.8 seconds and the build takes 17.1 seconds.
Two Electron scenarios pass after each change in 45.4, 45.9, and 45.8 seconds. The large source fixture covers 301 sources.
No scenario retries or code rollbacks occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Notebook capacity and Stop cleanup

Notebook applies source changes at the message and text limits. It advances model context and adds a visible marker only when it fits.
Streaming and snapshot validation share a UTF-8 text budget. An overflowing delta leaves the last valid text and reports the capacity error.
Stop settles the request independently of notification delivery. It clears the cleanup timer when settlement finishes.

Source boundaries pass 69 tests in four files in 7.5 seconds. Static analysis takes 3.8 seconds and the build takes 16.9 seconds.
UTF-8 accounting passes 70 tests in four files in 8.7 seconds. Static analysis takes 4.3 seconds and the build takes 16.7 seconds.
Stop cleanup passes 72 tests in four files in 8.2 seconds. Static analysis takes 3.8 seconds and the build takes 16.5 seconds.
The Notebook Electron scenario passes after each change in 3.9, 3.8, and 3.8 seconds. No scenario retries or code rollbacks occur.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Search heading filters

Full-text and vector ranking match literal decoded heading text before limiting candidates.
The worker applies the existing normalization policy through a SQLite function registered on its connection.
One builder emits SQL clauses and bound values. Direct candidate loads use that builder, and ranked candidates reuse their selection.

Heading matching passes 101 tests in seven files in 9.4 seconds and two SQL tests in 0.4 seconds.
Static analysis takes 4.5 seconds and the build takes 17.7 seconds.
The shared builder passes 2,020 tests in 305 files in 25.2 seconds. The full run skips three opt-in benchmarks.
Its static analysis takes 5.3 seconds and the build takes 17.2 seconds.
Two source Electron scenarios pass after each change in 10.8 and 10.5 seconds.
The first heading attempt rolls back after a fixture expects three normalized blocks. The corrected fixture expects four and passes.

The isolated macOS arm64 app passes inventory and uses an ad-hoc signature without a Team ID.
The app passes 12 runtime scenarios in 40.3 seconds and two packaged Electron scenarios in 10.0 seconds.
No scenario retries occur. Runtime evidence uses Electron 44.7.2.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Agent queue authorization and delivery cleanup

Main grants model event access after it saves the user message. Queued Follow-ups get access at consumption.
Direct submission and promotion share failed delivery cleanup. The cleanup retires the request and stops the run if its worker handle is current.
The Electron scenario covers a queued Follow-up that reaches its provider after Steer.

Both changes pass 194 tests in 11 files in 8.1 and 8.2 seconds. Static analysis takes 4.7 and 5.2 seconds.
The builds take 18.0 and 17.8 seconds. The Electron queue scenario passes in 6.7 and 7.2 seconds.
No scenario retries or code rollbacks occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Index source provenance

Ranked search loads block IDs, pages, and asset references. Citation expansion adds source locations when a caller requests them.
Citation expansion and Mapping validate bounding boxes through one decoder. Existing indexes need no migration.

Both changes pass 107 tests in nine files in 8.5 and 8.4 seconds. Static analysis takes 4.0 and 3.9 seconds.
The builds take 16.7 and 16.5 seconds. Two source Electron scenarios pass after each change in 10.1 and 10.0 seconds.
The first projection attempt rolls back after a test line fails formatting. The corrected attempt passes all gates.
No scenario retries occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Mapping row limits and block lookups

The worker limits both Mapping queries to one row above their caps. It rejects overflow before it loads chunk text or vector previews.
Main searches sorted block ranges to select normalized content and find the first block for each chunk's coverage.
The tests cover the exact row limit, both overflow paths, and character offsets across overlapping ranges.

The SQL change passes 108 tests in nine files in 8.4 seconds. The range change passes 109 tests in nine files in 8.5 seconds.
Static analysis takes 4.0 seconds for each change. The builds take 16.4 and 17.1 seconds.
Two source Electron scenarios pass after each change in 9.8 and 10.0 seconds. No scenario retries or rollbacks occur.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Chunk grouping and Mapping rules

The chunker renders each searchable block once and tracks the active image as it groups captions. The splitter receives the finished text.
Chunking and Mapping share the block separator and the caption match rule. Golden fixtures retain their chunk IDs and source ranges.

Each change passes 114 tests in ten files in 8.5, 8.5, and 8.6 seconds. Static analysis takes 4.1, 4.0, and 3.9 seconds.
The builds take 17.0, 16.9, and 16.9 seconds. Two source Electron scenarios pass after each change in 10.1, 9.9, and 9.9 seconds.
No scenario retries or rollbacks occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Segment provenance and asset limits

Each index segment records only overlapping source blocks. A new derived generation format triggers the existing background rebuild.
The chunk ID keeps the original group coordinates. The chunker splits groups that exceed the shared limit of 2,000 distinct asset references.

Segment provenance passes 2,027 tests in 305 files in 25.9 seconds. Three opt-in benchmark files are skipped.
The asset limit passes 117 tests in ten files in 9.4 seconds. Static analysis takes 5.5 and 4.3 seconds.
The builds take 20.8 and 17.5 seconds. Two source Electron scenarios pass after each change in 9.3 and 10.0 seconds.
The first segment attempt rolls back after ten Main tests use the old generation ID format. The revised fixtures use the shared builder.
No scenario retries occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Startup fingerprint allocation

Startup reads ordered source rows one at a time and appends their IDs. Build and reopen hash chunk entries one at a time.
The fixed digest confirms encoding compatibility. Clean reopen rejects reordered source IDs.

Both changes pass 118 tests in ten files in 8.4 seconds each. Static analysis takes 4.0 and 3.9 seconds.
The builds take 16.6 and 16.9 seconds. Two source Electron scenarios pass after each change in 9.9 and 10.0 seconds.
No scenario retries or rollbacks occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Index readiness probes and recovery

Startup and readiness probes request only the active generation ID. Main rechecks current sources after the worker replies.
Startup queues the latest source generation. Successful activation restores readiness after a failed startup.

The protocol change passes 2,030 tests in 305 files in 26.9 seconds. Three opt-in benchmarks are skipped.
The source recheck passes 119 focused tests in 8.5 seconds. Readiness recovery passes 120 in 8.6 seconds.
Static analysis takes 5.7, 4.0, and 4.0 seconds. The builds take 21.7, 17.3, and 17.0 seconds.
Two source Electron scenarios pass after each change in 9.9, 10.0, and 10.2 seconds.

The isolated macOS arm64 app passes inventory and uses an ad-hoc signature without a Team ID.
It passes 12 runtime scenarios in 40.3 seconds and two packaged Electron scenarios in 9.6 seconds.
No scenario retries or rollbacks occur. Runtime evidence uses Electron 44.7.2.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Index worker runtime recovery

Concurrent index requests share worker startup and the recovery retry. They wait for the replacement to report readiness before posting requests.
Main receives one notification per replacement and queues a durable rebuild if the active generation differs from the current sources.

Shared startup passes 121 tests in nine files in 8.9 seconds. The rebuild notification passes 2,034 tests in 305 files in 26.7 seconds.
The full suite skips three opt-in benchmarks. Static analysis takes 4.1 and 5.6 seconds. The builds take 17.2 and 21.7 seconds.
Two source Electron scenarios pass after each change in 10.2 and 9.4 seconds.
No scenario retries or rollbacks occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Index shutdown and recovery cleanup

Normal close and forced termination wait for recovery file removal before project shutdown completes.
The client shares concurrent close calls and blocks requests that have yet to reach the worker.
The tests pause file removal and exercise both stop paths. A separate test covers a request that waits while graceful close starts.

File cleanup passes 113 tests in nine files in 7.4 seconds. Close admission passes 114 tests in nine files in 7.2 seconds.
Static analysis takes 4.1 seconds after each change. The builds take 16.8 and 17.1 seconds.
Three source Electron scenarios pass after each change in 13.7 seconds. No scenario retries or rollbacks occur.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Derived index ownership

Main removes its index header check and the unused flag from live project responses.
The Index worker creates and validates the derived database. It can initialize a header-only file from an older version.
Snapshot creation removes its false-only index option. Archive metadata stays compatible, and inventories exclude the shared index path and its sidecars.

The live flag change passes 2,037 tests in 305 files in 27.3 seconds. Three opt-in benchmarks are skipped.
Worker-owned creation passes 212 tests in 43 files in 8.5 seconds. Archive cleanup passes 136 tests in 37 files in 9.3 seconds.
The two focused suites each skip one opt-in benchmark. Static analysis takes 5.5, 4.8, and 4.8 seconds.
The builds take 23.5, 17.7, and 18.4 seconds. Three source Electron scenarios pass after the first two changes in 13.5 and 13.8 seconds.
Two snapshot and clone scenarios pass after archive cleanup in 3.7 seconds.
The first attempt rolls back after five history tests lose an archive field. The revised change limits removal to live project data.
No Electron scenario retries occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Agent queue delivery and admission

Main uses one sequence to save history, check the worker handle, and authorize model events.
The shared sequence covers direct Steer, promotion, and Follow-up consumption.
Run cleanup tracks rejected queue requests and retries if the first abort write fails.

Delivery passes 188 tests in 10 files in 8.4 seconds. Admission passes 189 tests in 10 files in 7.5 seconds.
Static analysis takes 4.5 and 4.3 seconds. The builds take 17.3 and 16.3 seconds.
The source Electron queue scenario passes after each change in 6.8 and 6.5 seconds.
The first admission attempt rolls back because its regression test expects a shortened error message.
No Electron scenario retries occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Agent queue settlement

Run cleanup retries an abort once whether it starts the first attempt or shares another queue action's attempt.
Main closes queue admission when the worker exits and waits for saves that already started.
A late unused request can finish its abort without changing a successful run's outcome.
Interrupted output links only to a pending request that Main authorized.

Abort retry passes 190 tests in 10 files in 8.5 seconds. Save tracking passes 194 tests in 10 files in 8.0 seconds.
Static analysis takes 4.9 and 4.1 seconds. Both builds take 16.1 seconds.
The first change passes one source Electron scenario in 6.5 seconds. The second passes two in 7.0 seconds.
No scenario retries or rollbacks occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Project open and close cleanup

ProjectManager retains the database and lock after a failed worker stop, claim stop, or drain.
Failed open uses the same cleanup for the resources it acquired. Create and restore transfer lock ownership to open.
Main preserves the original open error and offers close retry when cleanup fails.

Worker shutdown ordering passes 156 tests in 8.9 seconds. Drain retry passes 158 in 8.2 seconds.
Failed open cleanup passes 191 tests in 42 files in 8.8 seconds. Each pass skips one opt-in benchmark.
Static analysis takes 5.1, 4.5, and 4.7 seconds. The builds take 18.3, 17.4, and 16.5 seconds.
Source Electron scenarios pass 3, 3, and 5 in 10.9, 10.7, and 14.2 seconds.
No scenario retries or rollbacks occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Project lock release and owner validation

A lock handle resumes a failed release on the same directory. Concurrent callers wait for the active attempt.
Stale-lock recovery checks the owner token against the observed filename and uses the observed path.

Release passes 176 tests in 39 files in 9.0 seconds. Owner validation passes 177 in 39 files in 8.9 seconds.
Each pass skips one opt-in benchmark. Static analysis takes 4.6 and 4.7 seconds.
The builds take 16.9 and 17.2 seconds. Two source Electron scenarios pass after each change in 8.0 and 7.5 seconds.
No scenario retries or rollbacks occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Checkpoint restore recovery

Failed restore uses the same journal replay as restart recovery. Replay preserves history and its ignore rules after an interrupted rollback.
Main checks the project manifest and directory type before moving a project directory. A journal for another project leaves the directories in place.

Replay passes 178 tests in 39 files in 9.2 seconds. Directory validation passes 180 in 39 files in 9.5 seconds.
Each suite skips one opt-in benchmark. Static analysis takes 4.6 and 4.7 seconds.
The builds take 16.6 and 16.7 seconds. Four source Electron scenarios pass after each change in 10.8 seconds.
No scenario retries or rollbacks occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Cross-process exclusion during checkpoint swap and journal replay remains open.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Checkpoint journal replay locks

Journal replay acquires write locks before moving project directories. A lock follows its directory.
The explicit stale-lock action can recover a blocked rollback directory when the selected root is missing.
The normal checkpoint swap still releases the original lock before it installs the candidate.

The change passes 182 tests in 39 files in 10.6 seconds and skips one opt-in benchmark.
Static analysis takes 4.9 seconds. The build takes 17.6 seconds.
Four source Electron scenarios pass in 11.7 seconds without retries. No rollback occurs.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Editor save requests and session cleanup

Main shares the editor save request and acknowledgment across close, export, snapshot, and manuscript mutations.
Replies must match the sender, session, and purpose. The editor exposes only its own close hooks.
Main's editor session cleanup clears the active section and cancels pending requests.

The shared exchange passes 73 tests in 10.4 seconds. Session cleanup passes 74 tests in 10.0 seconds.
Both suites cover four files. Static analysis takes 3.9 and 3.8 seconds. The builds take 16.8 and 16.7 seconds.
Four source Electron scenarios pass after the first change in 12.6 seconds. Two close and reopen scenarios pass after the second in 8.5 seconds.
No scenario retries or rollbacks occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Manuscript revision writes and request lifetime

Editor saves, replacement, and Undo share revision insertion, current pointer updates, and comment anchor mapping.
Find, replacement preview, Knowledge search, and citation coverage share cancellation, a final session check, and request cleanup.

Revision writes pass 55 tests in five files in 6.1 seconds. Request lifetime passes 35 tests in six files in 0.7 seconds.
Static analysis takes 3.8 and 3.7 seconds. The builds take 16.5 and 18.0 seconds.
Three source Electron scenarios pass after the first change in 9.2 seconds. Four pass after the second in 12.8 seconds.
No scenario retries or rollbacks occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Publication citation capture

Publication preview and export derive the reference index from the captured manuscript. Markdown and citation coverage use the same projection.
Formatted preview passes the captured manuscript and reference items to the formatter. The formatter uses the shared citation traversal.

Reference indexing passes 49 tests in seven files in 3.2 seconds. Formatter capture passes 39 tests in six files in 2.4 seconds.
Static analysis takes 3.9 and 3.8 seconds. The builds take 16.2 and 16.9 seconds.
Three source Electron scenarios pass after the first change in 8.1 seconds. Two pass after the second in 13.8 seconds.
No scenario retries or rollbacks occur. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Section Markdown export

Section Markdown export checks the requested revision against the same manuscript capture that supplies the text and citation numbers.
The focused suite passes 35 tests in three files in 2.9 seconds. Static analysis takes 3.7 seconds, and the production build takes 16.6 seconds.
Two export scenarios pass in 4.4 seconds on Electron 44.7.2 and macOS arm64. No tests need a retry or rollback.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Import metadata and image references

Import planning and applying read the active revision ID and hash from the workspace metadata. This removes a separate read and decode of the section body.
Revision saves and whole-manuscript exports share the same image reference scan and URL parser.

The two changes pass 39 and 27 focused tests in 5.9 and 6.1 seconds. Each static gate takes 3.8 seconds.
The production builds take 16.9 and 16.7 seconds. Three import and two export scenarios pass in 6.5 and 6.9 seconds on Electron 44.7.2 and macOS arm64.
No gate needs a retry or rollback. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Editor refresh and Agent notification delivery

Agent mutations and Find and Replace share a refresh of the workspace and active editor. They also share the release of the editor lock.
Main sends each Agent mutation once per window. Preload delivers it to each registered listener.

The two changes pass 24 and 26 focused tests in 0.7 and 3.9 seconds. The static gates take 3.7 and 3.9 seconds.
The production builds take 17.1 and 16.7 seconds. Replacement and Agent approval pass together in 24.5 seconds.
After the delivery change, approval and Agent table authoring pass in 24.3 and 8.8 seconds on Electron 44.7.2 and macOS arm64.
The table scenario needs a separate exact filter. No test retries or rollbacks occur.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Agent refresh ownership

The workspace refreshes the manuscript when Main sends an Agent change notification. Approval, Undo, and batch apply no longer request a second refresh.
Citation coverage uses the common Preload subscription. Its listener refreshes coverage for section revision changes.

The two changes pass 30 and 15 focused tests in 0.9 and 0.6 seconds. The static gates take 3.7 and 3.8 seconds.
The production builds take 16.8 and 16.7 seconds. Agent approval and Undo, plus Brief and outline approval, pass in 24.4 seconds.
The Citation coverage scenario passes in 7.9 seconds. Runtime evidence uses Electron 44.7.2 on macOS arm64.
No test retries or rollbacks occur. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Agent session reads and proposal approval

Agent panel refreshes share the active and archived session list reader. The first user message starts one refresh after writing guidance is ready.
Main reads the proposal once before dispatch. Both approval paths share the result notification.

The two changes pass 55 and 27 focused tests in 6.4 and 4.7 seconds. The static gates take 3.8 and 4.5 seconds.
The production builds take 16.8 and 17.6 seconds. Writing Skills and writing-task archive scenarios pass in 7.3 seconds.
Proposal approval and Undo, plus Brief and outline approval, pass in 25.8 seconds on Electron 44.7.2 and macOS arm64.
No test retries or rollbacks occur. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Editor section selection and save requests

Main uses the selected section's current revision to prepare close, snapshot, export, and mutation saves. It reads the revision again after the editor replies.
The unused `editor:open` IPC route is removed. The workbench loads the section that it selects.

The two changes pass 68 and 32 focused tests in 8.7 and 5.6 seconds. The static gates take 3.9 and 3.8 seconds.
Both production builds take 17.1 seconds. Four save scenarios pass in 11.6 seconds. Two editor scenarios pass in 9.2 seconds.
Runtime evidence uses Electron 44.7.2 on macOS arm64. No test retries or rollbacks occur.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Editor save result and file repair

The revision writer reports whether it created a revision. The save service uses that result and removes its separate section read.
Identical retries use the project-open file validation and repair path. An intact regular file stays in place, and a missing file is rebuilt from SQLite.

The changes pass 56 and 68 focused tests in 6.0 and 10.6 seconds. The final static gates take 4.0 and 3.8 seconds.
The production builds take 17.0 and 17.1 seconds. Two save and import scenarios pass in 4.0 seconds, and three save, reopen, and export scenarios pass in 11.2 seconds.
The static gate and focused tests run again after the regular-file guard. No Electron scenario retries or rollbacks occur.
Runtime evidence uses Electron 44.7.2 on macOS arm64. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Section loading and navigation

Section loads leave the active section alone. The explicit activation endpoint sets the target for final saves.
The workbench updates the tab once after it activates the editor. Other navigation paths use the same tab update.

The changes pass 62 and 20 focused tests in 8.4 and 0.7 seconds. Both static gates take 3.8 seconds.
The production builds take 16.8 and 17.4 seconds. Each change passes three source Electron scenarios in 9.0 and 11.6 seconds respectively.
Runtime evidence uses Electron 44.7.2 on macOS arm64. No scenario retries or rollbacks occur.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Section creation and outline recovery

The creation handler uses the returned revision ID to build the section file. Manuscript IPC calls the workspace reader directly.
Create, move, update, and delete share the outline refresh after a failed write.

The changes pass 42 and 30 focused tests in 5.7 and 2.9 seconds. The static gates take 3.8 and 3.7 seconds.
The production builds take 16.4 and 16.7 seconds. Each change passes two source Electron scenarios in 8.3 and 8.5 seconds respectively.
Runtime evidence uses Electron 44.7.2 on macOS arm64. No scenario retries or rollbacks occur.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Writing workspace save coordination

The final-save hook uses the shared subscription and one acknowledgment path when it handles the reply directly.
The section title hook owns the draft, canonical title, and pending save. Section activation and canonical updates share one reset.

The changes pass 62 and 30 focused tests in 8.6 and 2.9 seconds. The final static gates take 3.8 and 3.6 seconds.
The production builds take 16.9 and 16.7 seconds. Four final-save scenarios and three title and outline scenarios pass in 14.1 and 9.3 seconds.
The first title extraction rolls back after the Renderer type check finds a stale error setter. The corrected extraction passes all gates.
No Electron scenarios need a retry. Runtime evidence uses Electron 44.7.2 on macOS arm64.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Writing workspace navigation

The navigation hook owns queued section switches, Agent scrolling, and Find reveals. One action clears both a pending reveal and the editor highlight.
The focused suite passes 24 tests in four files in 0.7 seconds. Static analysis takes 3.6 seconds, and the production build takes 16.2 seconds.
Find navigation, Agent follow, and workspace reopen pass in 25.3 seconds on Electron 44.7.2 and macOS arm64.
No scenario retries or rollbacks occur. Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Checkpoint restore lock handoff

Main retains the original lock through close and locks the candidate before the swap. Reopen takes ownership of the installed directory's lock.
If the candidate cannot reopen, journal replay uses the held locks. A competing open during the missing-root interval receives lock contention.

The final focused suite passes 65 tests in four files in 9.0 seconds. Static analysis takes 4.0 seconds, and the production build takes 18.0 seconds.
Checkpoint restore and two-process lock contention pass in 4.9 seconds on Electron 44.7.2 and macOS arm64.
The first attempt rolls back after type checking finds an unused import. The corrected attempt passes all gates with zero Electron scenario retries.
Changes remain local and uncommitted on `codex/untangle-code-knots`.

## 2026-11-07 Launcher project diagnostics

The launcher shows a reason and the available recovery actions. Main rebuilds a missing manifest in a verified recovery copy.
The copy preserves the project identity and opens through the normal lifecycle. Checkpoint history and backups stay with the original.

Static checks take 3.6 seconds. The focused suite passes 102 tests in five files in 8.6 seconds after one error-chain assertion correction.
The production build takes 16.9 seconds. The local unpacked app and inventory pass in 40.2 seconds on macOS arm64.
Four selected scenarios pass on the packaged executable. The first run takes 20.8 seconds and passes two scenarios.
The two corrected scenarios pass in 4.7 seconds on the same app. Playwright uses zero automatic retries.
The tests use temporary projects on Electron 44.7.2. The change remains local and uncommitted.

## 2026-11-07 In-place manifest repair

Main verifies the database with a read-only connection under the project write lock.
It publishes a missing manifest without replacing an existing file, then opens the project under the same lock.
The copy option remains available. The in-place test checks that the existing checkpoint ref stays intact.

Static checks pass in 3.9 seconds. The focused suite passes 102 tests in five files in 9.1 seconds.
The production build takes 16.3 seconds. The unpacked app and inventory pass in 39.4 seconds on macOS arm64.
Four packaged recovery scenarios pass in 11.0 seconds on Electron 44.7.2 with zero retries.
Tests use temporary projects. The change remains local and uncommitted.

## 2026-11-07 Interface polish

Panel headers, sidebar headers, and content toolbars now share one 56-pixel header row from `components/panel-header.tsx`.
Header dividers align across the Outline, Comments, Find, References, Writing rules, Preview, Images, Knowledge, Notebook, Checks, Agent, and Settings columns.
The Outline editor tree and inspector headers share one 64-pixel height.
Embedded workspace sidebars now fill their column, so nested Knowledge and Notebook header controls no longer clip.
The Agent provider list no longer clips its status badges.
The Outline header uses icon actions with the existing `Brief` and `Edit outline` accessible names.
Knowledge statistics move to a strip below the toolbar. Checks gains a toolbar that holds Refresh.
Settings pages share `components/settings-page-header.tsx`, and settings sections have distinct Lucide icons.
Theme, citation display, approval, completion length, filters, metrics, section headings, and provider actions gain Lucide icons.
Publication presets use the same selectable `Button` row as the provider list.
Onboarding step icons match the Settings sections. Project diagnostics actions gain icons.
The Create project, Brief, Import, Export, template, and checkpoint dialog titles gain icons, as do their primary actions.
Arbitrary 10- and 11-pixel text becomes `text-xs`. The 8-pixel page number in the print thumbnail is intentionally scaled.

Static checks pass in 3.4 seconds. Renderer Vitest passes 261 tests in 44 files after one General description correction.
The production build takes 15.2 seconds. Eight selected E2E files pass 40 scenarios in 105.6 seconds on Electron 44.7.2 and macOS arm64 with zero retries.
After the provider action icons, the knowledge and Agent writing files pass 7 scenarios in 67.2 seconds with zero retries.
After the dialog, onboarding, and diagnostics icons, six E2E files pass 43 scenarios in 103.7 seconds with zero retries.
Renderer Vitest again passes 261 tests in 44 files.
Before and after screenshots are under `.cache/verification/ui-polish/`. The change remains local and uncommitted.

## 2026-11-07 Pi 1.5, Electron 45, and dependency migrations

The user authorizes updating Pi to 1.5 and the low-risk dependencies, then the coupled migrations ADR 056 had deferred, and repairs for the failing tests.
[ADR 056](../adrs/056-dependency-security-and-compatibility-refresh.md#2026-11-07-pi-15-electron-45-vite-8-and-katex-018-amendment) records the decisions.

Changes:

- Pi Agent Core and Pi AI advance from 1.3.0 to 1.5.0, and `AGENT_RUNTIME_VERSION` follows them. TypeBox advances to 1.4.
- Electron advances from 44.7.2 to 45.2.3 (Node 24.22.2, ABI 150, Node-API 10). better-sqlite3 and sqlite-vec load unchanged.
- `CredentialService` uses the asynchronous `safeStorage` methods, encrypts before the provider save transaction, and re-encrypts values Electron reports under a rotated key. Four new tests cover the round trip, rotation, failed re-encryption, and the concurrent-save guard.
- electron-vite 6, Vite 8, and plugin-react 6 replace the Rollup build with Rolldown. The entry points and CommonJS main bundle are unchanged.
- KaTeX 0.18.10 is shared by every consumer through an exact override; 0.18.11 is deprecated upstream. BlockNote advances to 0.57 with the popover patch ported, and Mermaid to 12.3.
- Biome 2.6, Playwright 1.65 with the patch moved, p-queue 10, `@google/genai` 3 on its default `v1` API, and patch or minor updates of 19 other packages.
- The undici, DOMPurify, and fast-uri overrides move to repaired releases.

Diagnosed failures:

- `workbench.tabs-docking-restore` failed at the native-menu Knowledge toggle before and after the update: 2 of 12 with the previous dependencies, 7 of 12 with Dockview 8.6.1, and 7 of 24 with all updates.
  The cause was a product race: a layout change republished controls and marked the old object dead, so a menu command reaching it was dropped.
  Controls now stay valid while their Dockview instance is mounted, and menu toggles read the live layout. The scenario then passed 24 of 24.
- `manuscript.rich-media-reopen-export` failed only on Electron 45 (3 of 3, against 0 of 3 on 44.10.2).
  Chromium 156 reports a CSP violation when an inline handler is parsed, even in an inert `DOMParser` or template document. A minimal window reproduced it.
  The scenario injects `onerror` on purpose, so it opts in to accept exactly that blocked report and still asserts no event attribute reaches the live document.
- Outdated tests: the PDF export hash snapshots change only by KaTeX 0.18 class renames, confirmed structurally identical against 0.16.47. Gemini URL assertions follow the `v1` default.
  The Citation.js network test now asserts that no module code loads `sync-fetch-undici` and that the denial stub is bundled, because Rolldown inlines Citation.js's `package.json`. Removing the boundary still fails the test.

Verification on macOS arm64 with pnpm 11.28.3 and local Node 26.13.0 (outside the Node 24 engine range; tests run on Electron's Node):

- A frozen installation passes. The production audit reports no advisories; the full audit reports one moderate minimatch advisory in electron-builder tooling.
- The static gate passes. The complete Electron-hosted suite passes 2,070 tests in 306 files, with three optional benchmarks skipped, in 24.5 seconds.
- The final package gate passes all ten stages in 268.1 seconds: 47 of 47 packaged scenarios with zero retries, the installers, and artifact checksums.
- The same build then passes all 69 source E2E scenarios in 198 seconds, with zero retries.
- Earlier package gate runs did not count as acceptance: the first failed on the docking race, and the second on the Electron 45 CSP report.

This task creates no commit or push.

## 2026-11-07 OpenAI ChatGPT sign-in

The provider catalog passes Pi a callback that creates or reads a random installation ID from `app.sqlite`.
One transaction keeps the ID stable when sign-in attempts overlap. The change remains uncommitted.

On macOS arm64, the static gate passes five stages in 3.6 seconds. Electron passes 37 tests in three files in 4.2 seconds.
The build passes in 2.4 seconds. The provider settings scenario passes in 11.9 seconds with zero retries.
The scenario exercises the local authorization callback, token storage, and status after restart with a simulated OpenAI token response.
Live ChatGPT account authorization remains untested.

## 2026-11-08 Local macOS app rebuild

The Apple Silicon app in `dist/macos-arm64/mac-arm64` includes the OpenAI sign-in repair.
The build passes in 2.2 seconds. The package inventory and signature policy checks pass.
The packaged provider settings scenario passes in 14.3 seconds with zero retries.
It uses a simulated OpenAI token response. The existing DMG and ZIP contain the earlier app.

## 2026-11-08 Maintenance branch verification

The user authorizes pushing the maintenance branch for review. It includes the dependency update and OpenAI sign-in fix.
The static gate passes five stages in 5.0 seconds.
On macOS arm64, Electron passes 2,071 tests in 24.9 seconds with three optional benchmarks skipped.
The packaged OpenAI scenario uses the same source and passes with a simulated token response.

## 2026-11-09 Agent model selector refresh

The Agent and Notebook model selectors share one panel modeled on T3 Code's picker.
A provider rail filters a searchable model list. The composer and Notebook pickers add a reasoning column.
Choosing a model keeps the picker open; choosing a reasoning level closes it.
The Agent details and model recovery pickers drop the provider drill-down. Twelve E2E files follow the new interaction.
Favorites, model shortcuts, and speed modes are not added because WriteLLM has no matching features. The change remains uncommitted.

On macOS arm64, the static gate passes five stages in 3.3 seconds. Electron passes 9 focused tests in two files in 0.8 seconds.
One build serves 13 E2E files. The first run passes 25 of 26 scenarios in 125.6 seconds with zero retries.
The failure is a stale old-picker step in the large Notebook scenario.
After that fix, `parsed-knowledge.spec.ts` passes 5 of 5 scenarios in 43.2 seconds with zero retries.


## 2026-11-09 Editor status controls

Removed the section editor toolbar. Save status and section actions now appear in the bottom status bar.
Three icon controls toggle Outline, select a manuscript section, and toggle Agent.
The activity rail no longer contains the Agent toggle. Existing docking and content tabs remain available.

Static analysis passes five stages in 3.4 seconds. One build passes in 2.3 seconds.
Three focused Electron workbench scenarios pass in 17.6 seconds with zero retries on macOS arm64.
Coverage includes the section menu, Outline visibility, tool resizing, retained editors, and layout restoration.
Windows and Linux were not exercised. Changes remain uncommitted.


## 2026-11-09 Interface app rebuild

The local macOS arm64 app includes the status controls and editor toolbar removal.
The build passes in 2.1 seconds. Package inventory and the ad-hoc signature policy pass.
Three packaged workbench scenarios pass in 21.0 seconds with zero retries.
The app replaces `dist/macos-arm64/mac-arm64/WriteLLM.app`. Existing installers remain unchanged.
The previous app remains in `dist/ui-rebuild/previous-WriteLLM.app`.


## 2026-11-09 Centered status controls

The three panel controls now occupy the center of a three-column status bar. Equal side columns preserve the center position.
Static analysis passes five stages in 3.5 seconds. The build passes in 2.3 seconds, and package inventory passes.
One packaged sizing scenario passes in 5.2 seconds with zero retries on macOS arm64.
The local app bundle in `dist/macos-arm64/mac-arm64` includes this change. Existing installers remain unchanged.

## 2026-11-15 Speech input implementation

Implemented Issue 20 under ADR 094 with two GPT-6.1 Sol workers and independent DeepSeek V4.1 Flash acceptance analysis.
The uncommitted change adds the speech singleton, typed binary IPC, dedicated worker, realtime/file adapters, permissions, Worklet, and draft-only controls.
The Renderer retains manual submission, selection restoration, cancellation, and independent Agent Stop.

Final focused protocol/service/permission/error tests pass 26 cases in 0.9 seconds. Four transport cases pass in 0.9 seconds.
The corrected adapter passes its eleven-case suite in 1.2 seconds and isolated speech type analysis.
Earlier unchanged Renderer coverage passes 44 cases across six files in two final runs of 0.7 and 1.0 seconds.
All final focused runs use zero test retries.
The full macOS arm64 package gate passes ten stages in 297.6 seconds, including twelve runtime scenarios and 49 interaction scenarios.
Packaged interaction takes 168.2 seconds with zero retries. Worklet and ws inventory, native loading, DMG, and ZIP inspection pass.
The first package attempt takes 237.7 seconds and passes 48 of 49 interactions. Its failure uses an obsolete Agent button locator.
The second attempt includes the corrected locator and the adapter fix for unauthenticated HTTPS.

The user completed the frozen dependency install after automatic policy rejected tool installation.
No commit, push, release, or external transcription request occurred during implementation acceptance.
Real microphone quality and native permission prompts remain untested. Synthetic capture mocks OS permission status.
Other operating systems and real local services remain untested. Incremental preview and final replacement are supported, but undocumented live revisions remain unresolved.
The package gate uses unsigned, non-notarized local artifacts under the existing release policy.

## 2026-11-16 Speech configuration error guidance

Local diagnosis found no saved speech configuration when the user tried dictation.
Main now returns a fixed setup message, and Renderer preserves that message without exposing arbitrary IPC errors.
The source build and static gates pass. Provider/error coverage passes 17 tests in 0.9 seconds.
File-mode E2E passes in 12.5 seconds. The corrected realtime recovery scenario passes in 8.0 seconds with zero retries.
One earlier realtime attempt hit the existing cancellation guard; the test now waits for that guard.
The change remains uncommitted. The earlier installer excludes this message fix. Real microphone testing remains pending.

## 2026-11-16 Speech model compatibility and error propagation

Official no-audio probes reproduce invalid_parameter for gpt-4o-transcribe with languages and accept the same model without that field.
The gpt-live-transcribe control accepts languages. No microphone audio or project content is sent.
Adapters now send optional language hints only for supported default models without changing saved models or retrying.
Allowlisted provider codes and parameter names survive SDK, worker, Main, and Renderer error boundaries.
The settings test and dictation UI retain fixed safe messages. Raw provider text remains private.

Forty-two focused tests pass in 0.9 seconds. Final client coverage passes two tests in 0.8 seconds.
After the Electron prefix repair, twelve error cases pass in 0.6 seconds. Static analysis passes in 3.7 seconds.
The initial packaged interaction run fails both error-message assertions because Electron preserves the custom SpeechFailure prefix.
The corrected macOS arm64 App passes both speech scenarios in 15.2 seconds with zero retries.
The refreshed App, DMG, and ZIP pass inventory and artifact inspection in an 86.0-second build.
The previous build takes 87.6 seconds. No full acceptance rerun occurs for this focused repair.
Changes remain uncommitted and unpublished. Real microphone and other-platform acceptance remain pending.

## 2026-11-16 Bounded speech preparation

The connection test succeeds, but the user reports indefinite Preparing during dictation.
Controlled probes stall at getUserMedia before audio context creation. The native capture cause remains unresolved.
Capture initialization now bounds each stage to ten seconds, settles cancellation, and closes late streams.
Safe errors identify the failed stage. Logs retain the original cause and timing without captured content.

Fifteen capture tests pass in 0.6 seconds with zero retries. Static analysis passes in 3.8 seconds.
The macOS arm64 App passes one packaged timeout recovery scenario in 17.8 seconds with zero retries.
An earlier grep selection matches no tests. Four controlled native capture probes each fail at unresolved getUserMedia.
The App, DMG, and ZIP build passes inventory and artifact inspection in 86.4 seconds.
No full acceptance rerun occurs. Real microphone recording and other platforms remain unverified.
The changes remain uncommitted and unpublished.

## 2026-11-16 Visible microphone diagnostic

The user authorized one local microphone probe with no audio storage or upload.
The packaged macOS arm64 App uses isolated userData and its production permission handlers.
OS permission reports granted. The capture request remains unresolved for 20,001 ms.
The diagnostic closes its App after 21,666 ms, with one attempt and zero retries.
No transcription request or audio persistence occurs. The native capture cause remains unresolved.

## 2026-11-16 User confirms microphone recovery

The user finds the microphone authorization prompt on another display and grants it. The user reports that speech now works.
The earlier granted OS status did not establish complete capture authorization. No permission policy change is needed.
Preparation deadlines and cancellation cleanup remain in place. Automated quality and other-platform acceptance remain open.

## 2026-11-16 Speech sources and public model discovery

Speech gains independent sources and a Settings-only active source. Each source keeps its model, mode, endpoint, and encrypted credential.
Migration 0012 retains the legacy speech row and credential binding. It adds a durable cache for source model candidates.
Image and Speech fetch source model IDs and enrich them with filtered models.dev v2 metadata. No dependency is added.
Public requests carry no provider credentials. Unknown source IDs remain available, and connection tests remain optional.
Refresh writes reject stale source identities, overlapping requests, and endpoint edits that later revert. Active recording retains its initial source snapshot.

The integrated static gate passes in 4.3 seconds after three metadata type errors are fixed. Two existing performance warnings remain unrelated.
Related Electron coverage passes 242 tests across 26 files in 3.56 seconds with zero retries.
Final changed metadata coverage passes 25 tests in 0.3 seconds. Final catalog coverage passes 14 tests in 1.3 seconds.
Final IPC and speech-service coverage each pass nine tests. Final Renderer coverage passes nine tests in 0.9 seconds.
One macOS arm64 App, DMG, and ZIP build takes 87.8 seconds and passes native and resource inventory.
Twelve packaged runtime scenarios pass in 40.0 seconds, including database version 12 and integrity checks.
All 52 packaged interaction scenarios pass in 184.6 seconds with zero retries, failures, or skips.
Tests use synthetic audio, loopback services, and fixed public metadata fixtures. Real provider requests and other platforms are outside this acceptance.
The models.dev v2 endpoint remains experimental. Cache retention and bounded schema parsing cover service or schema failure.
Changes remain uncommitted and unpublished. Independent DeepSeek review follows these local gates.

## 2026-11-16 Independent source-catalog acceptance

DeepSeek v4.1 Flash through glm-relay reports no blocking defects after read-only code review.
Its independent runs pass 145 tests across 19 files, with zero retries. Its static gate passes in 3.9 seconds.
The parent corrects three minor findings: null Gemini pagination, credential-clearing guidance, and operation-specific Settings errors.
The parent also records six original public models.dev entries and tests the real response shape offline.
The recorded source includes its capture time, byte count, and response digest. No provider credentials or generated content are involved.

The final correction passes 57 focused tests in 0.423 seconds and static analysis in 3.6 seconds.
The final App passes five affected packaged scenarios in 28.6 seconds with zero retries. The other 47 prior scenarios remain covered.
The refreshed App, DMG, and ZIP pass inventory and artifact checks in an 85.4-second build.
The twelve runtime checks remain valid because native resources, migration, credentials, and process boundaries are unchanged by these corrections.
The process-local refresh generation assumes the existing single-instance lock; ADR 094 now states that assumption.
Large catalog snapshot optimization, the unused legacy removal API, and existing cancellation messaging remain non-blocking follow-up items.
DeepSeek does not rerun the build or packaged scenarios, and the small parent corrections receive focused local verification.
Pi package research finds version 1.5.2 available. This task retains the installed 1.5.0 dependencies.
Changes remain uncommitted and unpublished.

## 2026-11-16 Pi 1.5.2 patch upgrade

Pi AI and Agent Core move from 1.5.0 to 1.5.2 with matching schema and telemetry packages.
The provider wrapper retains the new catalog authentication policy when users add manual models.
Agent streams retain application-owned retries. The current calls do not activate Pi session continuation state.
Changes remain uncommitted. Existing Speech and source-catalog changes remain intact.

The canonical Electron runner passes 69 tests across eight files in 4.3 seconds with zero retries.
The full macOS arm64 package gate passes in 319.1 seconds with one build.
Static analysis passes in 4.3 seconds with two existing performance warnings.
Twelve runtime scenarios pass in 40.2 seconds. All 52 packaged interactions pass in 188.2 seconds with zero retries.
The tested App produces DMG and ZIP artifacts. Database version 12 passes integrity checks.
Reports reside in `.cache/verification/1794832599713-88242-c6ec7678` and `.cache/verification/1794832604253-88372-03e4ba9d`.
Windows, Linux, x64, live provider calls, and signed distribution remain outside this evidence.

## 2026-11-16 release 0.2026.11.2 publication

Commit `98427bd` corrects package.json release.version. The user authorizes moving the failed v0.2026.11.2 tag to this commit.
The first run fails before dependency installation because the tag and release version differ.
The canonical release-source check passes in a clean checkout before the corrected tag push. Formatting and diff checks pass.
[Build 43882871189](https://github.com/ecwu/writellm/actions/runs/43882871189) passes static checks and all four platform builds in 15 minutes 19 seconds.
[Publication 43885518647](https://github.com/ecwu/writellm/actions/runs/43885518647) passes in 82 seconds. Neither corrected workflow needs a retry.
[Release v0.2026.11.2](https://github.com/ecwu/writellm/releases/tag/v0.2026.11.2) becomes public at 14:26:33 UTC.
Its four uploaded assets are macOS arm64 DMG, macOS x64 DMG, Windows x64 EXE, and Linux x64 AppImage.
CI proves package structure and artifact integrity, not cross-platform runtime behavior. Packages are unsigned distribution artifacts.
The earlier macOS arm64 runtime acceptance remains the functional evidence. This record does not change the release tag.

## 2026-11-17 Issue 21 Settings and existing model catalogs

The local changes unify Settings navigation and default selection for Agent, Autocomplete, and Image Generation.
Agent discovery requires explicit model adoption. The connection test runs through the selected model's worker transport.
An expired OAuth fixture confirms that browsing and saving the default use zero network requests.
ADR 095 records the later storage migrations. This batch does not change the database schema.

The macOS arm64 package smoke gate passed twelve runtime scenarios in 63 seconds with zero retries.
The packaged provider lifecycle scenario passed in 18 seconds, including a connection test against a controlled streaming service.
The first desktop run exposed two stale locators. The corrected tests use the revised source heading and model menu.
All seven selected desktop scenarios passed against the same packaged App in two runs of 18.0 and 20.7 seconds without automatic retries.
Windows, Linux, and live services remain untested for this batch.

## 2026-11-17 Issue 21 review repairs and test package

The Agent probe preserves observed HTTP status codes and reports a connection failure when no status is available.
Settings identifies the tested model, warns about credential invalidation, and marks saved models absent from the latest successful fetch.
Disabling DeepSeek clears its Autocomplete default. Missing credentials preserve the selection. Onboarding protects source drafts during navigation.
Desktop fixtures now adopt discovered models explicitly. The tests cover duplicate model names, unavailable defaults, and keyboard access.
The complete unit suite exposed stale Pi version metadata. New conversations now record the pinned version, 1.5.2.
An earlier desktop run exposed an obsolete shortcut locator. The corrected test operates the Outline toggle.

The final canonical unit run passed 2,218 tests in 30.2 seconds. Three optional benchmarks were skipped.
All 22 source-only desktop scenarios passed in 53.6 seconds without retries.
The final macOS arm64 package gate passed in 298.1 seconds. Twelve runtime scenarios and 52 packaged desktop scenarios passed.
The tested App produced local DMG and ZIP artifacts with version 0.2026.11.2. Other platforms and live providers remain untested.

## 2026-11-17 Settings Overview

Settings opens on a read-only list of enabled models, grouped by purpose with source names and default markers.
Overview refreshes Autocomplete on entry. A desktop regression covers returning immediately after clearing the selection.
Five Settings tests passed in 0.8 seconds. All 22 source-only desktop scenarios passed in 55.6 seconds.
The final macOS arm64 package gate passed in 298.5 seconds with twelve runtime and 52 desktop scenarios.
The initial packaged run found stale Autocomplete data. The corrected App passed without automatic retries and produced DMG and ZIP artifacts.

## 2026-11-17 Settings Overview grid

Seven purpose summaries replace the enabled-model list. The Agent summary spans two columns and counts configured sources and enabled models.
Each remaining summary shows configuration status and the selected model or parsing mode.
Static checks passed in 3.7 seconds. The macOS arm64 package build produced the App, DMG, and ZIP in 79.9 seconds.
Three focused desktop scenarios passed against the packaged App in 26.3 seconds without retries.

## 2026-11-17 Overview provider icons

Configured purposes show local provider logos. Multiple logos form a compact stack with the default source first.
The grid shows up to four distinct icons and a count for the rest. Unknown providers use their initials.
Static checks passed in 3.5 seconds. Three packaged macOS arm64 desktop scenarios passed in 26.4 seconds without retries.

## 2026-11-17 Issue 21 purpose catalogs and upgrade

Speech Input, Embedding, Reranking, and Document Parsing now support multiple sources and explicit model defaults.
Speech stores the input mode per model. Existing indexes and submitted parsing jobs retain their original provider configuration.
The previous macOS arm64 App saved four configurations in a temporary profile. The new App migrated the profile from schema 12 to 13.
All four defaults survived two launches. All four encrypted credentials retained their original bytes.
All four connection tests authenticated with the saved credentials against a local test server. SQLite integrity and foreign key checks passed.
The Electron suite passed 2,240 tests in 27.1 seconds with three optional benchmark skips and no retries.
All 22 source-only desktop scenarios passed in 54.8 seconds without retries.
All twelve packaged runtime scenarios passed. The first desktop run passed 55 of 56 scenarios in 197.5 seconds.
After a Speech test locator correction, the remaining scenario passed on the same App in 7.5 seconds.
The tested App produced the DMG and ZIP in 59.0 seconds, including checksum verification. Final static checks passed in 3.8 seconds.
Windows, Linux, and live provider endpoints remain untested.

## 2026-12-07 Optional ACP harnesses

ADR 096 adds optional per-conversation ACP selection beside Pi. Project migration 0051 preserves existing conversations as Pi and snapshots one harness per run. Main retains shared admission, editor snapshots, structured tool authorization, proposal review, cancellation, and stale-session rejection. Prompt-only rewrite actions produce hash-bound reviewed section proposals. Forks preserve harness identity without native session reuse.
Three DeepSeek max workers implemented the shared contract, desktop picker, and migration; parallel transport/context teams owned their assigned modules. Integration uses `AcpContextDelivery` and `startAcpTurn` directly. `AcpWritingService.createProposal` remains an unused duplicate execution path and is a removal candidate, not a second executor.

Verification on macOS arm64:
- `check:fast` passed in 5.5 seconds with two pre-existing `innerText` warnings.
- Complete Electron-hosted Vitest passed 334 files and 2,417 tests in 27.8 seconds with seven conditional skips and no retries. Context/writing, transport, migration/recovery, and all Pi regressions passed.
- Production build passed in 2.0 seconds.
- Existing desktop quick-action acceptance passed. The final OpenCode live scenario selected ACP, rewrote an exact selection, created a pending proposal, and applied it in 11.4 seconds. Configured Codex 2.13.0 completed the same flow in 9.7 seconds using the existing repository-cache adapter on PATH. No adapter was installed or downloaded.
- An intentional empty-PATH discovery check returned `ACP_LAUNCH_FAILED` with installation/PATH guidance and original `ENOENT` in 0.4 seconds.

Limits: OpenCode has no separate ACP system prompt or MCP-over-ACP. Codex MCP permission identity fails before execution, so no live MCP execution is claimed. Default Codex discovery requires an existing adapter on PATH. Claude Code and Antigravity were not launched, probed, or given provider-specific tests. Other platforms and packaged-artifact ACP scenarios remain unverified. No commits were created.

Final integration removed the unused ACP writing adapter and its isolated tests. The existing Main tool handler owns proposal execution.

## 2026-12-08 ACP model selection and packaged acceptance

ACP conversations now persist model and independent effort selections per harness, snapshot them on each run,
and verify native config options before prompting. Discovery applies the saved model before reading dependent
effort choices. Missing or stale capabilities block execution without a Pi or harness-default fallback.
Migration 0053 adds bounded ACP progress while preserving every affected table, trigger, view, and row.

The final UI repair keeps the zero-preset Pi recovery picker and setup action available. A cmdk filtered-count
empty option gives Settings, Pi, and ACP model lists a valid disabled option only when no results exist; the
packaged axe and grounded-proposal regressions both pass.

Verification on macOS arm64:
- `check:fast` passed all five stages in 3.9 seconds. Complete Electron-hosted Vitest passed 350 files and
  2,617 tests in 32.4 seconds with nine conditional skips and no retries.
- The unpacked package gate passed in 21.4 seconds with native arm64, signature-policy, and 32,622-entry
  ASAR/resource inventory checks. The renderer entry is `index-DlI8idrS.js`.
- The two previously failing packaged accessibility and grounded-proposal scenarios passed together in
  28.8 seconds. The same App then passed all 56 packaged scenarios in 199.4 seconds with no retries or skips.
- Live packaged OpenCode and Codex model/effort scenarios passed in 16.4 and 17.5 seconds without retries.
  Packaged stdio reads and reviewed quick actions also passed. Codex provider usage metadata identifies
  `gpt-6.2-sol`; native resume metadata alone is not treated as proof of the model that ran.

Limits: verification is macOS arm64 only. No installers, Developer ID signature, notarization, commits, or
publication were produced. Codex MCP identity still fails closed, and default discovery requires an existing
adapter on PATH. Claude Code and Antigravity were not launched, probed, or provider-tested.

## 2026-12-08 ACP/Pi parity implementation

ADR 096 expands the optional ACP path with negotiated model and model-dependent effort selection, ordinary stdio MCP through a bundled authenticated byte-forwarder, images and embedded editor context, native usage/plans/tool activity/commands/compaction, form-only elicitation, sequential Follow-up/Steer, shared Writing Skills, and native resume/close lifecycle controls. The [ACP/Pi capability matrix](../audits/2026-12-08-acp-pi-capability-parity.md) links actual Pi entry points, ACP schema and adapter sources, implementation files, and upstream restrictions. Migration 0053 adds non-authoritative `acp_progress` events while preserving original views, triggers, indexes, and dependent tables.

Source acceptance on macOS arm64:
- `check:fast` passed all five stages with two pre-existing `innerText` warnings.
- Complete Electron-hosted Vitest passed 350 files and 2,617 tests in 32.4 seconds with nine conditional skips and no retries. ACP protocol, stdio host/server, model, content, queue, elicitation, migration/recovery, and Renderer checks passed.
- Package inventory requires `out/main/acp-mcp-stdio.js` and passed with 32,622 ASAR entries plus arm64 native modules.

Live synthetic acceptance:
- OpenCode 2.4.5 completed direct stdio MCP initialize, typed `tools/call`, and Main continuation in 12.5 seconds. Codex ACP 2.13.0 completed MCP initialization but was correctly denied before execution in 9.0 seconds because its permission request has no verifiable server/tool identity.
- The unpacked App at `dist/macos-arm64/mac-arm64/WriteLLM.app` uses renderer `index-DlI8idrS.js`. Packaged OpenCode model/effort passed in 16.4 seconds and Codex in 17.5 seconds, with completed-run model/effort snapshots and fresh catalogs.
- Packaged OpenCode manuscript reads used `get_writing_context` and `read_section` through stdio MCP in 25.3 seconds with no proposal and durable `acp_progress`. OpenCode reviewed draft/apply passed in 12.4 seconds; Codex passed in 11.2 seconds without claiming MCP execution.

The first full packaged run passed 76 scenarios with five skipped and exposed two zero-preset model recovery/accessibility defects. After the model owner's repair, both cases passed together in 28.8 seconds. The same App then passed all 56 packaged scenarios in 199.4 seconds with zero retries, skips, or failures. No installers were built by the authorized `package:unpack` command. Windows, Linux, macOS x64, live audio, and other providers remain untested. Claude Code and Antigravity were not launched, probed, or tested. No commits were created.

## 2026-12-08 OpenCode interaction-mode and usage correction

Amended ADR 096 replaces OpenCode's fixed native Plan selection with per-turn constrained profiles.
Every fresh or resumed turn uses its Main-snapshotted interaction mode, verifies the advertised
`writellm-plan` or `writellm-write` config value after model/effort selection, and only then prompts.
The fixed inline profile denies native tools and permits only exact WriteLLM MCP actions plus form
questions. Two DeepSeek max workers owned the runtime profile and Renderer usage correction; the lead
integrated mapping, tests, records, live scenarios, and packaging without commits.

Direct ACP `ask_user` display headers are now bounded before shared validation after a live run
showed an overlong second header aborting clarification. Full question bodies/options and Main
approval remain unchanged. Chat progress no longer shows a persistent token/cost row; the existing
context indicator uses only the latest matching run's native size and optional cost, hides stale or
missing usage, and does not duplicate ACP details in Agent Details.

Verification on macOS arm64:
- `check:fast` passed all five stages in 3.4s. Eleven focused files passed 217 tests in 3.3s with no
  retries. The runtime worker separately passed 28 tests and a no-model OpenCode 2.4.5 profile probe.
- The real source UI scenario passed in 143.3s with zero Playwright retries. Plan retained outline
  version 1 with zero proposals. Plan-to-Write resumed one conversation as `writellm-write`, then
  created and applied a typed new-section/body proposal with actual ACP content.
- All four packaged OpenCode scenarios passed in 131.5s with zero retries: interaction/review/apply,
  model/effort, stdio reads, and quick-action apply. The packaged synthetic section `OpenCode ACP
  Connection` has an applied body proposal and agent-linked saved revision.
- The same App passed signature policy and 32,622-entry inventory and produced installers in 78.0s.
  Renderer entry: `out/renderer/assets/index-hHdrAEtk.js`. DMG:
  `dist/macos-arm64/WriteLLM-0.2026.11.2-arm64.dmg`, SHA-256
  `2de8dd674c06734a06ccc502bd32cdbd7685e0ac97a7e95e6860ca9b218df654`.
  ZIP: `dist/macos-arm64/WriteLLM-0.2026.11.2-arm64.zip`, SHA-256
  `c207ccf87aad4958dbd7db6bc8401731cfd0b46aa9daacbd4897a901a70cf974`.
  Packaged result and screenshot are under `.cache/verification/acp-interaction-mode-packaged/`.

Earlier manual source attempts exposed missing multi-step clarification answers, an overlong direct
`ask_user` header, an initial update rather than section creation, stale-proposal replacement, and
an incorrect assumption that approval-only runs always emit usage. The header issue received a
product fix; the other attempts improved the test's normal-UI handling and assertions. Final runs
have no Playwright retries. No complete Vitest suite or non-macOS acceptance was run for this
correction. Codex was not rerun. Claude Code and Antigravity were not launched or tested. OpenCode
plugins and user MCP processes remain trusted local code outside an OS sandbox; exact tool rules
hide their other tools. WriteLLM does not set session permissions, and OS/MDM config retains
precedence. The App/installers are unsigned and not notarized. No commits were created.

## 2026-12-10 ACP presentation and continuation correction

The reported OpenCode screenshot had two independent defects. An unbounded `AcpProgressList` sat above a full-height timeline inside a block wrapper, so the timeline extended into the transparent composer. It also bypassed the accepted per-run presentation and duplicated durable tool activity with non-authoritative native status rows. Native ACP progress now joins the existing timeline projection with stable per-run identity, collapsed successful groups, keyboard disclosure, and bounded Details. Exact-ID then outcome-compatible sequence-window matching removes duplicate native rows, including in-flight submits whose durable proposal settles later, without hiding early or unmatched failures. Proposal lookup is run-scoped because stdio MCP IDs restart at `mcp-call-1` on each turn; pending review and applied state continue to come only from proposal records.

Privacy-safe application logs showed four `read_section` failures and one `read_writing_skill` failure in the reported batch after the corresponding reads had already succeeded and persisted results. The failures were duplicate model-request continuations, not schema or Skill discovery errors. `AcpAgentSessionRuntime` now coalesces each model request's continuation once, reuses the settled authorization for late parallel results, and admits authorized IDs on continuation, Follow-up, and Steer. Queued delivery also updates Main's system prompt for every kind, preventing the new turn's first continuation from reverting to the run-start prompt. Authorized budget and active tool groups advance before each continuation resolves, so the real continuation gate sees the new turn's authorized values. Schemas, Skill discovery, and recovery behavior were not changed. DeepSeek Flash max workers investigated independent slices and reviewed the integration; their final findings added the prompt, same-name failure-ordering, and run-scoped proposal regressions.

Verification on macOS arm64:
- `check:fast` passed all five stages in 5.2s with the two pre-existing `innerText` warnings. Complete Electron-hosted Vitest passed 351 files and 2,665 tests in 29.7s with nine conditional skips and zero retries.
- The final unpacked App passed signature policy and 32,622-entry inventory in 20.4s. Renderer entry: `out/renderer/assets/index-xgHegWDV.js`. App: `dist/macos-arm64/mac-arm64/WriteLLM.app`. An earlier 1s wrapper timeout interrupted one build attempt before packaging; the rerun and final build passed.
- All 57 packaged desktop scenarios passed in 195.6s with zero retries, skips, or failures. The deterministic fake OpenCode scenario uses the real bundled stdio MCP helper with 22 durable calls and 20 native completions. Its final geometry is a 724px viewport with 5,746px of content, `overflow-y: auto`, zero reply/composer overlap, and the composer beginning exactly at the viewport boundary. Four early/orphan failures remain visible and keyboard disclosure passes.
- Real OpenCode Plan-to-Write/review/apply passed in 134.2s with zero Playwright retries. Eight durable tool calls have no failures and no continuation-authorization failures. The final UI shows only authoritative `Applied` outcomes. A separate earlier attempt stopped on native `question` before Main clarification after five successful reads; its evidence is preserved under `opencode-interaction-failed-question` and was not hidden by product changes.

Evidence is under `.cache/verification/acp-presentation-packaged/`, including package, static, unit, packaged-suite, geometry, final desktop screenshots, and the OpenCode safe summary. Prior installers were preserved under `.cache/verification/acp-presentation-previous-package/`. No installers, commits, tags, pushes, or releases were created. The App is ad-hoc/linker signed with no Team ID and is not notarized. Windows, Linux, macOS x64, other providers, and OpenCode plugin/user-MCP sandboxing remain outside this acceptance. Claude Code and Antigravity were not launched or tested.

## 2026-12-11 ACP conversation narrative and outcome correction

ACP buffered `agent_message_chunk` text until continuation authorization, so prose streamed before a tool became durable after that tool. Both MCP transports skip continuation authorization for review pauses, which also lost the buffered proposal-stage message on reopen. `AcpAgentSessionRuntime` now flushes authentic text once before native display and actual typed-tool boundaries, including parallel calls without display rows, and on review/cancel/finish paths. Thought chunks and replayed native text remain excluded; tool-only turns still emit no assistant message. The shared Renderer derives one WriteLLM-owned outcome from the latest durable proposal run, never tool success. It names resolved section/scope, pending versus actually saved state, no-change/rejected/failed/conflict/undone/superseded outcomes, and remaining action, while coalescing duplicate outline/body scope labels. No Main outcome event, schema, migration, or provider fallback was added.

Old-app red checks proved each defect: early text landed at sequence 20 after the first tool at 14, the proposal-stage message was absent, and a genuine tool-only pending proposal had no application outcome. Final focused coverage passes 17 files and 194 tests, including an explicit Pi/ACP deterministic phase projection. Final static `check:fast` passes all five stages in 3.7s with the two pre-existing `innerText` warnings. Complete Electron-hosted Vitest passes 351 files and 2,687 tests in 28.9s with nine conditional skips and zero retries.

One macOS arm64 unpacked App passed signature policy and the 32,622-entry inventory in 20.7s: `dist/macos-arm64/mac-arm64/WriteLLM.app`, renderer `out/renderer/assets/index-Z25J1Zj9.js`, Electron 45.2.3/ABI 150, arm64 better-sqlite3 and sqlite-vec. All 59 packaged desktop scenarios pass in 192.8s with zero retries, skips, or failures. The deterministic scenarios verify normal scrolled text visibility, collapsed tools, tool-only pending/applied outcomes, required proposal refresh, actual saved revisions, and identical reopen projections. An initial review-driver attempt incorrectly expected direct apply on an outdated reopened proposal; the final driver follows the required refresh and waits for the replacement ID. Only E2E code changed, so the same App remained valid.

Real OpenCode 2.5.1 with `hmsy-relay/kimi-k3.1-pro` completed Plan-to-Write/review/apply in 128.4s with zero Playwright retries. Its visible stage text precedes the corresponding tools, the final section is `OpenCode ACP Connection in WriteLLM`, and the body proposal is `applied` at revision `29fd75ca-0efa-4be3-b54f-d22185ae3324`; collapsed tools and reopen retain the saved outcome. One earlier attempt found durable stage text but failed the test's offscreen visibility probe. Event-ID scrolling corrected that locator, and the failed evidence is preserved under `opencode-interaction-failed-visibility-locator`. Configured Codex ACP 2.13.0 completed its prompt-only reviewed quick action in 12.2s with pending and saved WriteLLM outcomes; no Codex MCP execution is claimed. Claude Code and Antigravity were not launched or tested.

Evidence is under `.cache/verification/acp-conversation-packaged/`, with `narrative-evidence.json`, `tool-only-evidence.json`, reopened screenshots, and `opencode-interaction/interaction-mode-result.json` plus its final screenshot. Gate reports are `.cache/verification/1797016801006-49045-b10e1d32` (final static), `1797009618938-38400-37d4caae` (complete tests), `1797009682418-38890-34eee5e9` (App), `1797011017064-40536-a25635f0` (59 packaged scenarios), `1797016581682-47973-43a07fb8` (real OpenCode), and `1797016736756-48417-e7c17d7a` (Codex). The pnpm wrapper remains 11.17.0 while the project pins 11.28.3, so canonical direct Node entry points were used without changing the pin. No installers, commits, tags, pushes, releases, signing identity, notarization, or non-macOS runtime acceptance were produced.

## 2026-12-13 Knowledge and reference maintenance

[Issue 18](https://github.com/ecwu/writellm/issues/18) and [ADR 086](../adrs/086-issue-18-engineering-quality.md) guide the Knowledge split and shared setup for six service suites.
Imports now await their own files and reuse the stored ID for duplicate content.
[ADR 070](../adrs/070-stable-bibliographic-reference-workflow.md) governs the export watcher, session ownership, and PDF review.
Each [IPC registrar](../adrs/091-issue-19-endpoint-authority-and-compatibility.md) now tracks its own handlers. This fixed six omissions for templates and project copies.

On macOS arm64, the initial Electron suite passed 2,715 tests in 28.7s with nine optional skips.
The unpacked App passed signature policy, inventory, 12 runtime scenarios in 40.0s, and 20 selected desktop scenarios in 77.6s.
An extended desktop test then reproduced stale titles after reopening a project.
The Renderer now waits for the initial bibliography read before it caches titles, even when the export is unavailable.
The final source passed five static stages in 3.6s, 46 focused tests in 5.8s, and two build stages in 1.9s.
All runs used zero retries. The direct Node scripts kept the project pnpm pin intact.

The desktop rerun needs host approval. The packaged App predates the final Renderer fix.
Partial attachment retries last for the current session. Other platforms remain untested.
This work produced no migration, installer, commit, tag, or release.

The user authorized the pending desktop rerun on December 13.
The final source build passed the Zotero scenario on macOS arm64 in 6.9s with zero retries.
After reopen, the sidebar showed the revised title and the import list excluded both existing references.

## 2026-12-17 Editor V2 trial

ADRs 097–099 govern the opt-in LaTeX manuscript, draft recovery, reviewed Agent changes,
copy conversion and isolated PDF workflow. V1 remains the default. Changes are uncommitted.
Windows x64 passed five static checks in 7.7s after line-ending and integration fixes,
401 focused tests in 9.8s on rerun with two link cases excluded after Windows denied symlink creation,
a production build in 6.7s and three Electron scenarios in 30.0s with zero retries.
Successful compilation paths used an injected fixture in integration tests. A separate offline
Linux container produced a bilingual PDF under WSL. Native Windows compilation, production
Podman and packaged distribution remain unqualified.

## 2026-12-18 Editor V2 adoption checks

Corrected migration replay, scoped the review grant to the transaction, and added semantic
change counts, explicit passage selection, IME handling, PDF.js inventory checks and compiler
cleanup. Windows x64 passed five static stages in 5.7s, 193 tests in 4.7s after correcting
a menu fixture, a build in 5.1s and three Electron scenarios in 30.0s without retries.
Native IME and process termination used simulated events or calls. Compiler availability
is unchanged. No commit was made.

## 2026-12-18 Unified export, section copy, and reading surface

Implemented [ADR 100](../adrs/100-unified-output-and-reading.md) on the Astra worktree (`t3/implement-editor-v2-adr097-099`, uncommitted):
collapsed six flat export menu actions into one `Export…` (`Cmd/Ctrl+Shift+E`) dialog, retired
the standalone `Preview` tab and global Publication Presets UI (preserving legacy layout and
`app.sqlite` compatibility), added migration `0055-manuscript-layout` (`project_meta`), added
one-click section/Brief/Outline copy across V1 and V2, added a non-authoritative V2 lightweight
reading view (`ReadingView.tsx` with KaTeX, registered assets, passage selection, and per-section
copy) plus continuous multi-page PDF scrolling, and upgraded V2 LaTeX export with readable
filenames, ZIP/folder delivery, verified `references.bib`, submission `\cite{key}` mode, and
single-file merging.

Primary verification on Windows x64 passed five static checks (`check:fast`) in 5.5s (1,361 files),
57 focused Electron Vitest files (234/234 tests, including migrations 0019–0055, BibTeX, source
export, menu, workbench, unified export dialog, and V2 reading view) in 5.6s, and 4/4 real
Windows Electron scenarios in `e2e/editor-v2.spec.ts` in 61.2s, all with zero retries. Astra L1
also reported 69/69 migration/database tests, 287/287 focused tests, a 3.6s production build, and
33/41 broader E2E scenarios (seven Windows host timeouts and one intercepted inline-math click; a
Settings accessible-name regression caught during that run was fixed before the final build).
Live TeX compilation, Overleaf import, POSIX exclusive folder rename without system Python,
packaged execution, and macOS/Linux verification remain unverified. No commit or push was made.
