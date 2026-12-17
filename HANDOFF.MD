# Maintenance handoff

## 2026-11-07 Code knots

The local branch is `codex/untangle-code-knots`, based on `707eb15`.
The current plan and history log record the completed work and acceptance results.

When moving an exported error, update combined imports and every `instanceof` consumer.
Keep one constructor identity across the callers.
Use the runtime contract's failure codes in test fixtures.
The first two attempts each failed static analysis and were rolled back before correction.

Writing Agent and Notebook intentionally differ in completion policy.
Writing Agent respects an explicit false retry flag and omits completion metadata on timeout.
Notebook derives retryability from HTTP status as well as the flag and retains metadata without external response IDs.
`model-call-completion.ts` preserves these differences. Eighteen database scenarios cover the policy combinations.

Environment findings:

- The sandbox denies Git metadata writes. Creating the branch required approved host access for the exact Git command.
- Installed pnpm is 11.17.0, while the project pins 11.28.3. Direct Node entry points passed without changing the pin or installing dependencies.
- Host Node is 26.13.0, outside the declared 24.x range. Electron tests used bundled Node 24.21.0 through `scripts/run-tests.mjs`.
- TypeScript 7 does not expose the old parser API at its package root. Reuse `scripts/lib/ts-source.mjs` for supported token scanning.
- Codex browser setup found no IAB backend. An isolated headless Chrome process rendered the local HTML successfully.
- Electron interaction tests required approved host process and loopback access. Use the documented silent runner with its selected filters.

The working entry points are `node scripts/run-checks.mjs fast`, `node scripts/run-tests.mjs <filters>`, and `node scripts/run-checks.mjs build`.
Use `node scripts/run-e2e.mjs <filters>` with the required host capability.
The non-fatal macOS `task_name_for_pid` diagnostic did not prevent normal test completion.

The static map covers relative imports in implementation TypeScript files, including type imports.
It does not infer dynamic IPC connections or external packages.
The larger session, mutation, and project services still need separate responsibility reviews.

## 2026-11-07 Continuation

Read session records through `AgentSessionQueries`. Get transient activity from the coordinator.
Run interrupted Agent recovery at project startup, before the runtime accepts work.
Keep mutation evidence scoped to a successful `read_section` result from the exact conversation and run.
When changing the snapshot barrier, preserve the export flush purpose and the checkpoint option that skips a flush.
These exceptions are deliberate. The initial checkpoint and template application use the skip option.

Each refactor starts from a local snapshot of its affected files.
If a gate fails, restore that snapshot to preserve earlier uncommitted repairs.
All four changes pass the local gates on their first attempt.

## 2026-11-07 Agent message queue

Keep Steer and Follow-up history writes at their respective delivery points.
After model request creation yields, recheck Follow-up capacity before adding the waiting item.
If the recheck fails, abort the request before worker delivery.
Use UTF-8 bytes for the aggregate limit. Direct Steer does not consume Follow-up capacity.

The first host approval review for `e2e/agent-concurrency.spec.ts` timed out before launch.
The exact scenario passed after one retry. Both completed scenario runs had zero test retries.

## 2026-11-07 Code ownership maintenance

Check the generated image asset before simulating the patch in the application transaction.
Use revision metadata for workspace summaries. Decode section bodies after the read callback for full assembly.
Use the shared Worker trace filter for provider response headers. Keep Main trace redaction in place.
Search for consumers before removing forwarding exports. Some shared contracts intentionally re-export public types.

## 2026-11-07 Project lifecycle ownership

Initial close continues after errors. Retry skips completed steps and stops at the first error.
Remove stale import staging only after project open holds the write lock and opens the database.
Plan creation must preserve other plan directories. The earlier test expected cleanup in the wrong owner.
Skip interrupted journal recovery only for the active restore's own reopen.

If a turn interruption leaves no terminal build report, inspect the recorded process handle before starting another build.
The resumed close build passed after the original process handle disappeared. Its static and test results remained valid.

## 2026-11-07 Queue delivery and retirement

Keep pending model request IDs until the durable abort succeeds. Settlement uses them to retry unfinished requests.
Remove worker authorization and context snapshots before saving the abort.

Select `e2e/agent-concurrency.spec.ts` directly. The scenario ID does not appear in its Playwright test title.
The ID filter selects zero tests. The spec contains one scenario.

## 2026-11-07 Knowledge artifact readers

Reuse raw manifest and content-list reads only within one Mapping request. Keep separate recovery paths for geometry and provenance.
Require a recorded manifest hash for published reads. Publication recovery alone can reconstruct a missing hash.
Keep the remote task and published file checks in the recovery path.
Use a statement for a lazy cache assignment. Biome rejected an assignment inside the conditional expression.


## 2026-11-07 Normalized Knowledge readers

Hash the raw JSONL bytes during the block scan. Hashes include line endings and the optional final newline.
Only use the verifier callback to validate or collect blocks. Wait for verification before publishing results.
Use byte offsets for page cursors. Preserve golden chunk IDs for existing normalized files.

Require a recorded normalized manifest hash for published reads. Only publication recovery can proceed without that hash.
Use the active normalization run for parsed images. For a historical revision, use its highest published normalization version.


## 2026-11-07 Index scheduling and fingerprints

Use the index service to request a rebuild. New refresh jobs carry an empty payload and a durable claim deadline.
Keep accepting legacy generation fields. Older binaries require that field on refresh jobs.
Keep the handler delay for legacy refresh jobs and leave item removal eligible immediately.

Use the worker's existing source fingerprint encoding. SQLite's binary sort can differ from the worker's sort for mixed-case IDs.
Use the same chunk ordering during build and reopen. The regression test exercises a real SQLite reopen.


## 2026-11-07 Embedding contract and index cleanup

Narrow the provider role before reading its endpoint. Some image providers have no `baseUrl`.
Keep the existing hash field order. Include the endpoint in the hash and keep it out of the worker contract.
Use the expected contract hash inside the provider credential callback for queries and build batches.
Keep the migration for legacy publish jobs. The current build handler performs activation.


## 2026-11-07 Embedding refresh admission and activation

Check active embedding jobs by type inside the enqueue transaction. The job list returns a limited page.
Handle a deduplicated enqueue as a busy result. Only log a new refresh if the job store creates one.
Compare the current source generation after the last wait before enqueue. Compare it again before activation.

Use the durable job schema to distinguish automatic, whole-project, and item embedding jobs.

## 2026-11-07 Embedding refresh recovery

Create the vector generation and clear the selected cache in one worker transaction.
A legacy generation can exist before its first cache clear. A saved vector proves that the refresh passed that boundary.
Keep older jobs without a saved target readable. Older binaries reject the new target field.
Compare both the text generation and provider contract before resuming a saved refresh.

Use an isolated package output directory when release artifacts already occupy the default target.
Run the package inventory and runtime checks against that same app. Use its executable for the targeted Electron scenarios.


## 2026-11-07 Vector write and activation integrity

Validate every incoming chunk ID and hash inside the vector write transaction.
sqlite-vec rejects an existing primary key even with `INSERT OR REPLACE`. Delete the same chunk's mapped vector before inserting the replacement.
Use a conflict target on the chunk map. A row ID collision must fail without replacing another chunk's map.
Require matching chunk IDs and hashes before switching active generations. Reject obsolete candidates before changing the active row.


## 2026-11-07 Vector retention and reads

Use the worker's internal retention path to delete vector generations. The former deletion command had no caller.
Prune obsolete vectors inside the activation transaction. A failed prune must leave the previous generation active.
Check the active text generation before serving vector queries or previews. The vector state can still be active after a text switch.

## 2026-11-07 Search candidate snapshots

Rank and load each candidate list in the worker using the same active text generation.
Recheck the generation after provider work. Keep the retry bounded.
Audit the SQL heading filter before changing search ranking. Its wildcard and case rules can differ from the literal match in the worker.

## 2026-11-07 Agent queue persistence and Steer dispatch

Share the queued message payload and request settings. Keep each history write at its delivery boundary.
Keep the promotion reservation until Main commits Steer. Reuse the reserved message and the new request ID when the worker dispatches Steer.

Stop can finish while a Steer call waits for history publication. The guard draft can try to abort a request that settlement already aborted.
The repository accepts abort only for a running request. Define which path owns the abort before retrying this guard.

## 2026-11-07 Agent queue lifetime

Share each pending request abort between queue cleanup and settlement.
Keep the request pending until its abort write succeeds. If a concurrent queue abort fails, let settlement retry it.
Check the original run handle again after history publication. Stop can cancel delivery after Main saves the Steer message.
Reject queue commands before posting them if the client handle has ended.
In a test publication callback, use an async function if only one branch waits. The first guard attempt fails the return-path type check.

## 2026-11-07 Agent queue cleanup and cancellation

Release image references where Main clears the queue. Review and overflow also use that path.
Enter compaction before waiting for old model requests to abort. This prevents admission into a queue that recovery will clear.
Use the worker's cancellation signal to reject both authorization waits. Pi can absorb their errors, so check cancellation before returning a result.
After Stop, let settlement clean up the queue. Main skips the late Follow-up authorization.

## 2026-11-07 Tool continuation lifetime

Wait for pending continuation saves before settlement reads its list of requests. Keep Notebook metadata-only retention.
Use a new continuation scope for overflow recovery. The old scope is closed before recovery starts.
Check worker identity before dispatching replies. Check request identity again after a handler waits.
Use the supervisor's pending request table before posting commands. Reject duplicate queue action IDs while their first replies are pending.

## 2026-11-07 Notebook startup and cancellation

Register the real completion before publishing the first snapshot. Signal Stop before publishing the stopping phase.
Track the first request before checking cancellation after its save. Settlement then aborts the row if the worker never starts.
Share one promise for default-model initialization. Ignore catalog results after Close.
Reserve preparation before waiting on sources and the catalog. Cancel the reservation from Stop, Clear, and Close.
The catalog resolver has no signal. Check the reservation again before committing its result.
One Electron host approval times out before launch. The same command passes on its one allowed retry.

## 2026-11-07 Notebook source reconciliation and turn history

Ignore source results older than the latest applied read. Compare against the live context after the lookup.
Keep the last confirmed effective source set while the index is preparing or unavailable. New turns still require a ready index.
Recheck the source set after model resolution, even when chat is empty. Capture bounded history before saving the model request.

## 2026-11-07 Notebook capacity and Stop cleanup

Advance source context even when chat has no space for another marker. Preserve the existing messages.
Measure each message as UTF-8 text. Compare the old and new assistant content before accepting a delta.
Keep the capacity error as the abort reason. This lets the turn report the limit after the worker stops.
Treat stopping and final snapshots as notifications. Clear the Stop timer when cleanup finishes.

## 2026-11-07 Search heading filters

Match decoded heading text before the full-text or vector limit. Normalize both the heading path and the filter.
Register the SQLite function on each index connection. Existing index files need no migration.
Generate each SQL clause with its bound values. Use the same builder for direct candidate loads.
Load ranked results within the same worker call. Their filters already ran against that generation.
If a MinerU fixture adds a heading, update the expected normalized block count.

Audit provenance loading next. Ranked candidates decode source detail fields that only citation expansion returns.

## 2026-11-07 Agent queue authorization and delivery cleanup

Save the Follow-up model request when Main queues the message. Authorize model events only after Main writes the consumed message to history.
Keep the context snapshot with the waiting message until consumption or promotion. Both paths authorize the request with that snapshot.
When cleanup stops a run, compare the worker handle from the failed delivery with the current handle.
The queue scenario now waits for the provider calls for Steer and Follow-up in order.

## 2026-11-07 Index source provenance

Load block IDs, pages, and asset references for ranked search. Decode bounding boxes only for callers that need source locations.
Use the shared location decoder for both citation expansion and Mapping. A bounding box must be null or four finite numbers.
The first projection attempt rolls back after Biome rejects a long line in the regression test.
Format both changed files before starting the verification gates.

Audit Mapping row limits next. Its SQL reads every matching source row before Main receives the too-complex result.

## 2026-11-07 Mapping row limits and block lookups

Read one row above each worker limit. This lets the worker reject overflow without truncating a valid page.
Count all source rows of the selected chunks. Some rows can refer to other pages.
Merge ranges for block selection. Use the original chunk range for coverage because its offsets start at that range.

Audit the chunker next. It builds the text of the current group again for each block. The chunker and Mapping also define the block separator separately.

## 2026-11-07 Chunk grouping and Mapping rules

Track rendered text length and the active image while building a group. Finish the group when the next block breaks its rules.
Keep the existing UTF-16 length rule for grouping. Use Unicode code points for chunk segments and Mapping offsets.
Read the separator from one definition. Share caption identity checks and keep each caller's own rule for finding the candidate image.

Audit large caption groups next. Each segment receives all group sources, but the index response accepts at most 1,000 sources per chunk.

## 2026-11-07 Segment provenance and asset limits

Store only the source blocks that overlap each segment. Rebase coverage offsets to the first contributing block.
Keep the original group coordinates in the chunk ID. Use the generation format to rebuild old source rows from normalized artifacts.
Use one distinct asset limit for the chunker and both response schemas. A group that exceeds the limit now splits.
Use the shared generation ID builder in Main test fixtures. The first attempt rolls back after ten tests use the old format.

Audit the startup fingerprint next. It copies the source ID array for each row, so larger chunks cause repeated allocation.

## 2026-11-07 Startup fingerprint allocation

Keep the SQL order of each chunk's source IDs. Append each row directly to the list for its chunk.
Sort fingerprint entries in JavaScript. Hash the same JSON array encoding one entry at a time.
The fixed fixture digest covers encoding compatibility. The clean-reopen test rejects reordered source IDs.

Audit Main readiness reads next. Three calls use the diagnostic snapshot only for the active generation ID.

## 2026-11-07 Index readiness probes and recovery

Use the ID response for startup and live readiness. Keep activation counts for diagnostic logs.
Read the current source generation after the worker replies. Confirm it before reporting readiness or queuing an embedding refresh.
Set readiness to available when a queued build activates successfully after startup fails.

Audit runtime recovery next. A worker restart can return no active generation while Main only reports that the index is preparing.

## 2026-11-07 Index worker runtime recovery

Share the worker startup and its retry through one promise. Wait for the replacement to report readiness before posting requests.
Notify Main once for each successful replacement. Main compares the active ID with the current sources and uses the existing durable build key.
Keep the first startup on the project open path. Do not run restart scheduling again for each request that waited for the same worker.

Audit project close during index recovery next. The worker can stop while Main still removes the derived SQLite files.

## 2026-11-07 Index shutdown and recovery cleanup

Wait for recovery file removal before normal close or forced termination completes. Startup still receives any file removal error.
Block new requests when close starts. Send the close command directly to the running worker.
Share concurrent close calls and clear their promise when shutdown settles. A later retry can finish a project close after an error.

Audit the index header check in ProjectManager next. It opens the derived database before the worker starts and records a separate readiness flag.

## 2026-11-07 Derived index ownership

Use worker readiness for live project state. Keep `indexRebuildRequired` in snapshot manifests and archive fixtures.
The first removal attempt rolls back after five history tests lose the archive field. Limit the removal to live project data.
Create the derived database in the Index worker. The worker can also initialize a header-only file from an older version.
Snapshot creation always excludes the derived index. Use the shared index path to reject the file and its SQLite sidecars in inventories.

Audit failed project open after runtime startup next. That cleanup stops the scheduler and releases the lock through a separate path.

## 2026-11-07 Agent queue delivery and admission

Keep the worker check after the history write. A Stop during publication blocks dispatch for direct Steer, promotion, and consumption.
Register saved queue requests before the second admission check. If its abort write fails, run cleanup can retry it.
The first admission test expects a shortened error and triggers a rollback. Use the full capacity error in the assertion.
Audit saves that return after run cleanup ends. Those requests still depend on the caller to abort them.

## 2026-11-07 Agent queue settlement

Close queue admission before waiting for request saves. Wait for database writes only, because Renderer publication can overlap Stop.
Use the existing shared abort operation. Retry it once even if run cleanup starts the first attempt.
An unused save does not fail an otherwise successful run. Keep interrupted output tied to an authorized request.

Audit failed project open after worker startup next. Compare its cleanup with the verified close steps in ProjectManager.

## 2026-11-07 Project open and close cleanup

Keep the database and lock until claims stop and workers drain and stop. Revoke subscriptions independently of those steps.
On failed open, clean up only the resources that open acquired. Return the original failure and retain unfinished cleanup for retry.
Transfer the lock before calling canonical open. Its cleanup owns the lock even if reading the manifest fails.

Audit ProjectWriteLock.release next. It marks the handle released before the filesystem operations finish.
Audit checkpoint restore journal recovery before lock acquisition. The journal recovery can rename the project root before Main tests for contention.

## 2026-11-07 Project lock release and owner validation

Keep the lock handle available until release finishes. Save the directory identity before moving the owner file.
Concurrent release calls share one attempt. A failed attempt leaves the handle available for retry.
Stale-lock recovery uses the observed metadata path. Reject a file if its name and owner token differ.
Release retry state lives in the current process. An interrupted process can leave a release marker or empty lock directory.

Audit checkpoint restore journal recovery before lock acquisition next. It can rename project directories before Main tests for contention.

## 2026-11-07 Checkpoint restore recovery

Use one journal replay for startup and failed restore. If rollback moves the candidate aside, the next replay must find its history there.
Return both history.git and its ignore file before moving the original project back. Keep the journal if replay fails.
Match project manifests before moving project directories. Keep the missing-root recovery path for a crash between directory moves.

Design cross-process exclusion next. The project lock lives inside the directory that restore moves.
Protect the gap between close and candidate open. Preserve old journals, missing-root recovery, and normal open without parent write access.

## 2026-11-07 Checkpoint journal replay locks

Acquire the write locks before replay moves project directories. Move each lock with its directory.
Recheck the journal after acquiring locks. Use the directory that blocked replay for explicit stale-lock recovery.
The checkpoint restore lock handoff below now covers the normal swap.

## 2026-11-07 Editor save requests and session cleanup

Share the request and acknowledgment. Keep each caller's timeout and missing-subscriber policy.
Match the reply's sender, session, and purpose. A close request can omit its purpose.
Keep worker shutdown hooks out of editor IPC. Clear the active section through the same callback that revokes its requests.

## 2026-11-07 Manuscript revision writes and request lifetime

Keep revision validation and transaction scope with each caller. Share the write, current pointer update, and comment anchor mapping.
Register cancellable IPC work through the shared project request helper. Check the session again before returning the result.

## 2026-11-07 Publication citation capture

Derive publication references from the captured manuscript. Do not read the current revisions again to build the reference index.
Pass the same manuscript and reference items to the formatter. Keep citation clusters in manuscript order.

## 2026-11-07 Section Markdown export

Check the requested revision ID and hash against the manuscript capture that supplies the Markdown text and citation numbers.
Use the capture to test stale revision rejection in editor IPC. A separate editor read cannot exercise this path.

## 2026-11-07 Import metadata and image references

Read the active revision ID and hash from the same workspace metadata as the brief and outline versions.
Use the asset service scan for the image IDs in a revision. Keep the export registration and file integrity checks at the export boundary.

## 2026-11-07 Editor refresh and Agent notification delivery

Route Agent and replacement notifications through the shared editor refresh. Keep the fallback section policy with the Agent path.
Send each Agent mutation event once per window. Every Preload listener sees the window message and keeps its own subscription lifetime.

## 2026-11-07 Agent refresh ownership

Use the Main mutation event to refresh the manuscript. Keep the Agent panel focused on the proposal result and revision transitions.
Use `subscribeMutations` for Citation coverage. Refresh coverage only when the event includes `sectionChanged`.

## 2026-11-07 Agent session reads and proposal approval

Use the normal user-message refresh to show completed writing guidance. Clear the pending marker so the next text delta does not start another refresh.
Reuse the proposal preview for the editor flush before ordinary approval. Revalidate the proposal in the write transaction.
Keep the image-specific editor flush at its existing point in the generation sequence.

## 2026-11-07 Editor section selection and save requests

Use the revision from the selected section when creating a save request. Read the current revision again after the acknowledgment.
Use the workbench's selected section and `editor.loadSection` for editor navigation.

## 2026-11-07 Editor save result and file repair

Report the result from the revision transaction. An identical retry can use an older base revision and still succeed.
Verify the derived file during an identical retry. If the file is missing or invalid, rebuild it from SQLite in the section's publication queue.

## 2026-11-07 Section loading and navigation

Use `editor.setActiveSection` to select the final-save target. A section read must leave that target alone.
Let the workbench update the tab after editor activation. The editor activation callback updates only the editor selection and metadata.

## 2026-11-07 Section creation and outline recovery

Use the new section's revision ID to write its initial file.
Keep the refresh after a failed write inside the outline queue. The next action needs the current outline version.

## 2026-11-07 Writing workspace save coordination

Read the latest title-save callback after layout persistence completes. Use the shared subscription for the lifetime of the project session.
Clear title errors in the title hook when the user edits the draft. Remove the view's direct error setter when moving this state.

## 2026-11-07 Writing workspace navigation

Keep section switches in the workbench queue. Wait for the matching revision before revealing a Find result.
Clear the pending Find reveal and visible highlight through the same action.

## 2026-11-07 Checkpoint restore lock handoff

Keep the original lock through close. Lock the candidate before moving either directory.
Pass the installed directory's lock into reopen. If reopen fails, give journal replay the locks already held.
If shutdown fails, let close recovery retain the lock until it finishes stopping the project.

## 2026-11-07 Launcher project diagnostics

Wait for the application to close before moving a project directory in a test.
The project close command can return before all cleanup finishes.
Keep the original error as a cause when adding a safe diagnostic reason.
Use a locked SQLite backup when reconstructing a missing manifest. Keep checkpoint history and backups at the source.

## 2026-11-07 OpenAI sign-in diagnosis

Pi 1.5 requires a stable installation UUID for ChatGPT sign-in on `builtin:openai`.
The catalog calls `models.login` without the fourth argument that supplies `getDeviceId`.
The app log and a local Pi probe both report "Sign in with ChatGPT requires a device ID (UUID) for this installation".
Pi rejects the call before it provides a browser URL. Settings closes the dialog and shows a generic error.
Exercise `builtin:openai` when testing a repair. The existing project lifecycle scenario exercises `builtin:openai-codex`.

The repair reads or creates the UUID in one application database transaction. Pi calls it when the provider needs the ID.
The provider settings scenario now exercises both presets. It intercepts the browser launch and uses the real local callback on port 1455.
Use the isolated Electron fixture and a simulated token response for this test.

## 2026-11-08 Local macOS app rebuild

The package gate clears the whole target directory, including earlier installers.
For an app-only rebuild, use electron-builder with the package gate's arguments and a staging directory.
Make sure that the inventory and focused runtime test pass before replacing the app bundle.
The earlier DMG, ZIP, and package evidence stay together in the target directory.

## 2026-11-08 Vendor patch whitespace

Keep the space prefix on context lines in unified diff files.
If Git flags these lines during staging, check added lines inside the patch separately.


## 2026-11-09 Editor status controls

The Agent toggle now lives in the status bar. Use the shared `agentToggle` test helper instead of the removed rail trigger.
The left status control toggles Outline through the existing layout controls. Other docked tools retain their own close controls.
Keep section actions and save failures available when removing the editor toolbar.
Direct Node verification entry points passed with the existing toolchain.

## 2026-11-14 Speech planning issue publication

The GitHub connector rejected the detailed speech planning issue twice through automatic approval review.
The first rejection required repository ownership evidence. The authenticated login and repository owner both resolve to `ecwu`.
The second rejection requires explicit consent to publish the detailed plan because `ecwu/writellm` is public.
Do not retry publication through another tool. Obtain consent for the reviewed issue body before another attempt.
No issue was created during these attempts. No speech implementation or live API test ran.

The user then explicitly approved public publication of the complete reviewed plan.
The same connector created [issue 20](https://github.com/ecwu/writellm/issues/20), and its returned body matches the approved draft.
The publication blocker is resolved. Implementation remains deferred.

The user reviewed the plan, and issue 20 now records the revised design.
Keep speech traffic in a dedicated instance of the existing background-worker entrypoint.
The shared instance runs synchronous parsing, image processing, and citation work that can block audio forwarding.
Treat a 120-second single turn and the finalization timeout as untested assumptions until a real API probe passes.
Use the configured endpoint loopback policy for local file transcription services.
This revision changed planning artifacts only. No speech implementation or real audio API test ran.

## 2026-11-15 Speech composer planning

Issue 20 now includes the voice interaction states and the shadcn component review.
The current composer switches Stop to Follow-up when the prompt contains text.
During dictation, keep Stop Agent available independently of transcript previews and speech controls.
The existing InputGroup and chat primitives already match the official composition approach.
The legacy AI SDK Elements SpeechInput selects its own recognition path. Do not connect it unchanged to the planned provider pipeline.
Reuse one microphone stream for transcription and the waveform. Keep finish-recording and task submission separate.
This task updated planning artifacts only. No component installation, product change, microphone recording, or real audio API test ran.

## 2026-11-15 Speech interaction prototype

The Sol subagent built an isolated prototype in `.cache/speech-ui-prototype/` with the existing shadcn controls.
Run `node .cache/speech-ui-prototype/build.mjs` to rebuild its standalone HTML artifact.
The prototype uses simulated audio and agent state. It requests no microphone permission and calls no speech service.
Browser checks covered both modes, cancel restoration, independent Agent stop, finalization without submission, explicit send, and keyboard guards.
The browser tool blocks file URLs. A static server bound to loopback provides the preview.
The screenshot tool writes inside the repository, not the visualization directory. Use `.playwright-mcp/` for its captures.
Product source and delivery state remain unchanged by this prototype task.

The user rejected explanatory copy such as “only stop Agent, without affecting recording.”
Keep visible action names concise. Remove redundant tooltips and secondary descriptions when the layout already communicates the action.
The prototype now keeps brief lifecycle announcements available to screen readers without a visible explanatory footer.

Recognition mode belongs in global speech settings, not the Agent composer.
The prototype uses the existing Command dialog for this setting. Issue 20 records the same rule for provider configuration.

The user accepted the final interaction on 2026-11-15. Issue 20 marks the prototype review complete and records it as the UI baseline.
Production integration and real audio validation remain pending.


## 2026-11-15 Speech API preflight

The official transcription connection accepted `gpt-live-transcribe` with manual commit and `languages: ['zh', 'en']`.
A synthetic 120-second sample completed with one commit and all 12 numbered passages in order.
First text arrived after 1,244 ms. Final text arrived 745 ms after recording stopped.
A 10-second control completed with first text at 1,216 ms and final text 593 ms after stop.
The 100 ms and 1 second silence samples returned empty final text successfully. These are tested durations, not documented provider limits.
Probe scripts, synthetic references, and machine-readable results are under `.cache/speech-api-probe/`.
The probes use the existing environment credential without printing or persisting it. They send no microphone recording or project content.
The production waveform must read the same microphone stream as transcription through an AnalyserNode.
The accepted prototype still uses simulated audio. Do not treat it as microphone or packaged-runtime evidence.

## 2026-11-15 Speech implementation integration

Speech implementation is in progress. Focused tests do not establish packaged or real microphone acceptance.
Serve the Worklet from the Renderer public directory. Existing CSP rejects blob loading.
Flush the tail PCM before its MessagePort acknowledgement and before finish. Bound both acknowledgement and IPC drain waits.
Scope stale-start cleanup to its own recording so that it cannot clear a newer recording's timers.
Use `--composite false` for the direct Renderer TypeScript command, as the package script does.

The dependency installer rejected the child command to add `ws@8.21.3`.
Automatic review reported that approval was required while AskForApproval was Never.
The parent requested explicit approval for a frozen install after preparing package.json and the lockfile.
Do not bypass this rejection with manual node_modules links. Protocol and package gates remain pending installation.

The independent DeepSeek acceptance review found two test registration omissions.
Register speech scenario IDs in e2e/scenario-manifest.json and include speech in the accessibility settings order.
Both records now match the speech spec and settings menu.
Disable dictation for archived sessions and unavailable Agent models.
Do not grant asynchronous clipboard-read through the microphone permission handler. Existing clipboard IPC owns that access.
The affected permission suite passes five tests in 0.7 seconds with zero retries.
Broader permission E2E, official HTTPS adapter coverage, and worker isolation evidence remain pending.

The user completed dependency installation. Runtime ws is 8.21.3 and its types are 8.18.1.
Main type analysis excludes worker source. Use an isolated speech TypeScript configuration to cover the adapters.
SDK WebSocket options reject undefined header values. Use direct ws for unauthenticated connections and loopback HTTP.
Authenticated HTTPS retains the SDK adapter. Four mocked transport tests cover both choices without external requests.
The first package interaction run exposed two remaining old Agent button locators in agent-writing.spec.ts.
Use the existing agentToggle helper for those assertions and interactions.

Final speech integration passes the macOS arm64 package gate: twelve runtime scenarios and 49 interactions, including both speech modes.
The second complete attempt takes 297.6 seconds and uses zero interaction retries.
The first attempt fails only at the old Agent locator. Keep real microphone and native permission prompts marked untested.
The separate speech type analysis passes. Broad worker analysis also reports existing errors outside this feature and is not a passing gate.

## 2026-11-16 Missing speech configuration

The user reported an immediate dictation failure. Local read-only inspection found no speech provider row.
Main failed in getConfiguredProvider before microphone capture. Renderer replaced the setup error with a generic microphone/network message.
Use SpeechFailure with the fixed SPEECH_SETUP_REQUIRED message for this case. Renderer accepts only that known message across IPC.
The new recovery scenario must respect the existing 400 ms cancellation guard before starting again.
Source static/build and 17 focused tests pass. Both speech interactions pass across the initial run and one focused rerun.
The realtime rerun takes 8.0 seconds with zero retries. The first attempt starts before the cancellation guard expires.
The corrected source is not included in the earlier DMG. Real microphone acceptance remains pending.

## 2026-11-16 Realtime language-hint compatibility

The user saved gpt-4o-transcribe with realtime mode, then reported a failed connection test.
A no-audio official probe returns invalid_parameter for session.audio.input.transcription.languages.
The same model accepts the request without languages. The default gpt-live-transcribe accepts languages.
Keep optional language hints model-specific. Never replace the saved model or silently retry the request.
The SDK emits protocol errors before the adapter's raw-message listener. Preserve safe error metadata through that SDK callback.
Do not replace safe speech failures with the generic Settings connection-test toast.
No microphone audio or project content was sent in these probes.

Electron serializes the custom error prefix as SpeechFailure, not always Error. Accept only these known prefixes before matching fixed messages.
The first focused packaged run exposed that prefix mismatch in both error UI paths. The corrected run passes both scenarios in 15.2 seconds.
Final compatibility evidence includes 42 focused tests, twelve error tests after the prefix repair, and isolated worker/Main types.
The refreshed macOS arm64 DMG and ZIP pass inventory and artifact checks after an 86.0-second build.
These are focused repair gates; the full package acceptance remains the November 15 baseline.

## 2026-11-16 Speech preparation stall

The user reports a successful connection test followed by indefinite Preparing during dictation.
Main logs show provider readiness. Controlled Renderer probes stop at unresolved getUserMedia before AudioContext or Worklet creation.
Removing autoplay overrides, direct-click acquisition, and a disposable synthetic permission allowance do not resolve the stall.
Do not identify autoplay or permission policy as the cause without new evidence. Production permission policy remains unchanged.
Each capture preparation stage now has a ten-second deadline. Cancellation settles immediately and stops late streams.
Diagnostics retain the stage, duration, context state, and original cause without audio or device names.
Fifteen capture tests pass in 0.6 seconds. The packaged timeout recovery scenario passes in 17.8 seconds with zero retries.
Static analysis passes in 3.8 seconds. The refreshed App, DMG, and ZIP build takes 86.4 seconds.
One earlier E2E selection matches no tests because its grep uses the wrong title. The corrected selection uses bounds pending.
Current native synthetic happy paths remain blocked at getUserMedia. These recovery tests do not establish successful microphone capture.
The user authorized one visible local microphone diagnostic. It returned granted OS permission but no getUserMedia result within 20 seconds.
The isolated packaged App closed after the deadline. The diagnostic saved no audio and made no transcription request.
Do not reset OS permissions or kill audio services.
Controlled probe evidence lives in .cache/speech-preparing-diagnosis/.

## 2026-11-16 Authorized local microphone diagnostic

The visible macOS arm64 probe uses the packaged App, isolated userData, and unchanged production permission handlers.
It uses no synthetic microphone flags. OS microphone permission is granted before and after the probe.
The getUserMedia request remains unresolved for 20,001 ms. The whole diagnostic takes 21,666 ms, with one attempt and no retries.
The diagnostic closes its App and saves only status, permission, and timing. It saves or uploads no audio.
Selected system logs show no matching CoreAudio error or microphone denial. Absence of a log does not establish correct system behavior.
The bundle uses the existing ad-hoc/linker signature. These observations do not establish a signing or permission-handler cause.
The script and safe result are in .cache/speech-preparing-diagnosis/local-microphone.mjs and local-microphone-result.json.

## 2026-11-16 User resolves microphone authorization

The user found a microphone authorization prompt on another display. Speech works after the user grants that prompt.
The earlier granted status from Electron systemPreferences did not establish that all capture authorization was complete.
For multi-display stalls, ask the user to inspect every display for a pending permission prompt before changing capture or permission policy.
Keep the preparation deadline and cancellation cleanup. Do not reset OS permissions or weaken the trusted-frame rules.
This is user-reported real-device success, not an automated recording-quality or transcription-accuracy result.

## 2026-11-16 Speech sources and current model catalogs

Speech now stores independent source configurations and one active source ID in Settings. The composer has no source selector.
Migration 0012 preserves the legacy speech row ID, encrypted credential, and binding fingerprint. It also creates source_model_catalogs.
Do not rename the legacy row when migrating credentials. Runtime speech resolves and snapshots a source before capture.
A connection test targets its saved source without activating it. Tests are optional and never gate save, activation, or model use.

models.dev v1 omits some current models marked v2_only. Use the filtered experimental v2 directory for this feature.
The published URL is https://models.dev/experimental/v2.0/api.json?type=image,transcription.
The v2 api keys distinguish images, transcriptions, realtime, and generate-content. MIME modality strings alone do not establish a transcription interface.
The speech type means text-to-speech, and realtime can mean voice conversation. Do not treat either as transcription without explicit metadata.
Image dimension bounds do not establish discrete 2K output support. Keep the existing explicit size declaration.
Public metadata never receives credentials and cannot replace configured endpoints or load SDK code.
Unknown source-advertised IDs remain selectable. Public fallback is provider-matched and does not conceal authentication errors.

A refresh must bind the source input and credential fingerprint before network access. Recheck after credential resolution.
Fence both successful and failed cache writes in a transaction. Endpoint/key edits also advance the generation so A-to-B-to-A changes reject old results.
E2E metadata fixtures intercept the fixed public URL in Electron Main, not Renderer request routing. Keep these tests independent of the public service.

The source-catalog build passes static analysis, 242 integrated tests, and the final changed-file regression tests.
The refreshed macOS arm64 App passes twelve runtime checks and all 52 packaged interactions with zero retries.
Runtime checks confirm app.sqlite version 12 and integrity. Independent DeepSeek acceptance follows these gates.

DeepSeek final acceptance finds no blocking defects and independently passes 145 tests plus static analysis.
The parent accepts null Gemini pagination and improves Speech key-clearing and per-operation error guidance.
A six-entry sample from the live public models.dev v2 response is stored under src/main/providers/fixtures with source metadata.
The offline sample test confirms actual v2 parsing. Final corrections pass 57 focused tests and five packaged scenarios without retries.
Snapshot payload size remains a bounded performance follow-up. Do not repeat the reviewer's illustrative latency estimates as measured benchmarks.
Pi 1.5.2 is available in npm, but dependency upgrades are not part of this completed feature. Installed Pi remains 1.5.0.

## 2026-11-16 Pi 1.5.2 upgrade preparation

The user authorizes the Pi patch upgrade. The package-manager lockfile update command is rejected before execution.
Automatic review requires approval while AskForApproval is Never. Do not bypass this rejection by installing packages through another tool or editing node_modules.
The two direct package pins and four Pi lock entries are prepared for 1.5.2 from live npm integrity metadata.
Registry comparison confirms that external dependencies, engines, binaries, and peer declarations remain unchanged.
Installed dependencies and the packaged App still use 1.5.0. Run pnpm install --frozen-lockfile through the authorized host workflow before verification.
After installation, preserve Provider.refreshModelsAuth through the Agent provider wrapper and inspect session cleanup for the new Anthropic continuation state.
Check the OpenAI-compatible empty-tools change, authentication, cancellation, and packaged OAuth loading. Reuse the canonical Electron runners.
No new-version test, build, or runtime claim is valid until frozen installation completes.

## 2026-11-16 Pi 1.5.2 upgrade completion

Installed package inspection now confirms Pi 1.5.2 for both direct packages and their schema/telemetry dependencies.
The earlier installation blocker no longer describes the installed workspace. No installation bypass was used.
Preserve refreshModelsAuth when wrapping a Provider for manual models. Otherwise public catalogs can trigger an unnecessary OAuth refresh.
Current Agent calls omit sessionId, so the new Anthropic continuation cache does not require session cleanup here.
Both streaming paths retain maxRetries: 0 so application retry policy remains authoritative.
The canonical Electron runner passes 69 focused tests in 4.3 seconds without retries.
The complete package gate passes in 319.1 seconds with twelve runtime scenarios and 52 interactions, without retries.
DMG and ZIP contain Pi 1.5.2. macOS arm64 only. Live providers and other platforms remain untested.

## 2026-11-16 branch integration

Merge the existing untangle commit into main before the current feature branch.
The feature branch is codex/speech-model-discovery. Preserve both merge commits and do not squash the prior maintenance history.
Browser snapshots under .playwright-mcp remain local diagnostics and are excluded from this delivery.
The Pi completion package gate covers the unchanged product source for this integration.

## 2026-11-16 release tag version repair

A tag alone does not set the release version. Set package.json release.version before creating its matching tag.
The first v0.2026.11.2 build stopped before dependency installation because release.version still specified 0.2026.11.1.
The user authorizes updating this failed tag to the correction commit and publishing through the existing four-platform workflow.
Run verify-release-source.mjs in a clean checkout at the tagged revision before pushing. Keep local browser diagnostics outside that checkout.

Release notes must exist at docs/releases/<release.version>.md before publication. Otherwise the publisher uses a generic source-changes sentence.
The 0.2026.11.2 notes now describe concrete user changes and final evidence, following 0.2026.11.1. The public Release body is updated without changing assets or the tag.

## Settings prototype preview

The inline preview iframe permits scripts but blocks native form submission.
Use a local button handler and handle Enter for sample forms. Keep native field validation with `reportValidity()`.
The Chrome preview passed source selection, default clearing, model entry, Speech mode, and the Autocomplete link after this correction.

## Settings model selector keyboard navigation

Set the searchable model list's accessible name on the nested Command component. cmdk supplies the input's aria-labelledby.
Stop Enter propagation on the selector trigger and clear button. Otherwise the outer Settings command can consume their native activation.

## Agent discovery in desktop test fixtures

After fetching a new model, enable its switch before selecting it in an Agent session or as a default.
Assert the switch state in shared setup. A catalog status label cannot prove that the model is usable.
The focused Settings scenarios use their own setup. Run the consumers of the shared fixture after discovery policy changes.

A model selector can become enabled before its opacity transition ends. Wait for full opacity before running the contrast scan.

After a Pi upgrade, keep AGENT_RUNTIME_VERSION equal to both direct package pins.
New Agent conversations record this value, so a stale constant gives the wrong runtime provenance.

## Settings Overview freshness

The Renderer normally reuses a query result for 30 seconds. Overview reads Autocomplete again on mount.
Its change subscription alone cannot catch edits that occur while another Settings section is open.

## Provider catalog snapshots

Pass the current Kysely transaction to nested catalog reads. Opening a second read on the same connection can stall Settings after model discovery.

## 2026-11-18 speech issue closure

The owner closes issue 20 after delivery and real-device use. Remaining real-sample and undocumented-protocol tests no longer block closure.
Do not reopen the issue or create follow-up issues solely for these former gates. Record actual defects separately when observed.
Keep untested behavior distinct from passing evidence.

## Local Codex ACP verification

The Codex transport test used codex-acp 2.13.0 from a temporary package prefix under the repository cache.
The test command added that prefix to PATH for one invocation. The desktop app does not inherit that change.
Record how the desktop app resolves the adapter when testing a normal launch. The adapter used its bundled Codex dependency.

## 2026-12-08 ACP/Pi parity implementation

- The reviewed ACP schema is `schema-v1.36.1`; MCP-over-ACP remains an RFD. OpenCode is 2.4.5 and
  the configured Codex adapter is codex-acp 2.13.0 with bundled Codex 0.172.0.
- Source-based live stdio tests require a development build first. `bundledAcpMcpHelperPath` uses the
  colocated `out/main/acp-mcp-stdio.js` in production and the same output under the repository in
  source tests. Package inventory explicitly requires this helper.
- OpenCode completes stdio MCP initialize, typed `tools/call`, and Main continuation. Codex completes
  MCP initialize but its permission request has empty raw-input and metadata identity fields, so
  WriteLLM denies it before tool execution. Do not add a blanket permission grant.
- ACP working directories are stable per conversation under Electron temp storage, never the project
  root. They prevent accidental project discovery but are not an OS sandbox; deliberate out-of-root
  harness access remains an upstream security limit.
- Embedded context uses only the exact projection fields. Strip `AcpContextDelivery.deliver().bytes`
  before calling `buildAcpPromptContent`; its strict projection parser rejects that metadata.
- Model-dependent effort options are selected after the model. Buffered setup config/mode updates are
  not replayed as live drift, while later `config_option_update` changes still fail closed.
- Native progress uses `acp_progress`, not typed tool evidence or provider usage. Migration 0053 must
  preserve all original views, triggers, indexes, and dependent tables during the event-table rebuild.
- Follow-up is consumed through Main before the next native prompt. Steer uses cooperative ACP cancel
  and resume; only that flow preserves the native session. Stop, project close, failure, and review
  still clear it.
- ACP elicitation is form-only. URL elicitation and secret collection are not advertised. A declined
  form completes the pending clarification before translating the outcome; it is not a tool failure.

## 2026-12-08 OpenCode interaction and usage correction

- OpenCode Write must never fall back to the built-in `plan` mode. `catalog.ts` maps each run's
  snapshotted interaction mode to `writellm-plan` or `writellm-write`; `index.ts` injects the matching
  fixed profile and `turn.ts` verifies its advertised current value before every prompt, including
  resumed sessions and after model changes. `acp.turn.mode_verified` is safe evidence with no prompt
  or native session ID.
- `opencode-profile.ts` uses exact typed-tool allow rules and explicit native deny rules. Built-in
  Plan permits native shell/read/web actions, so it is not a containment substitute. User plugins
  and MCP processes remain trusted code, not an OS sandbox. WriteLLM does not set session permissions.
- Direct `writellm_ask_user` arguments must bound display headers before `agentToolRequestSchema`
  runs. Keep full question bodies/options and the shared twelve-character validation contract.
- The live scenario uses the visible multi-step questionnaire input, then Next/Answer. An initial
  `updateSection` is not a new section; use Request changes and require `createSection`. Approval may
  return `refresh_required`; review and apply the matching pending replacement rather than expecting
  the superseded ID to apply. Only runs with native usage show the context indicator; later runs with
  no usage must not inherit an older run's cost.
- Final evidence: 217 focused tests, `check:fast`, a 143.3s source scenario, four packaged scenarios
  in 131.5s, and a 78.0s macOS arm64 package with DMG/ZIP. Reports and synthetic result/screenshot are
  under `.cache/verification/`. No complete suite, non-macOS runtime, commits, Claude Code, or
  Antigravity invocation was performed.

## 2026-12-12 Editor V2 rendering research

- Tectonic 0.17.0 failed with an empty offline cache and no explicit bundle. A local ZIP with SHA256SUM worked offline.
- The publication fixture requires a fallback for unsupported listings languages. PDF.js 6.5.438 needed local packed CMaps for Chinese text extraction.
- Keep raw SyncTeX private because it contains absolute paths. Network denial alone does not isolate files.
- See [the standalone study](docs/audits/2026-12-12-editor-v2-latex.md). ADR 030 still applies to product code.

## 2026-12-12 Editor V2 desktop research

- Unset ELECTRON_RUN_AS_NODE only for the standalone GUI experiment. Use the Electron 45 console event object to capture results.
- Read final TeX diagnostics. Undefined references returned success and only appeared in the retained log.
- Use fresh output directories. A size limit left a partial SyncTeX file. Resolve multiple page candidates against the text layer.
- The strict read policy stopped the macOS loader. The working test profile does not meet production isolation requirements.
- See [desktop evidence](docs/audits/2026-12-12-editor-v2-desktop.md).

## 2026-12-13 Knowledge and reference maintenance

- Use the result of `importPathWithIdentity` for the stored file ID.
  Deduplication removes the temporary row. Another batch can own the newest row.
- A connector keeps its ID when the selected file changes.
  Bind previews to the source instance, fingerprint, and project session.
  Keep partial imports available for retry in the same session.
- The first bibliography read can update stored titles. Wait for that read before caching the reference list.
  If the export is missing, keep local references available.
- Call `dispose()` on the registrar that installed each IPC handler.
  Knowledge and Search share a contract table. A separate list missed six template and clone handlers.
- The Zotero desktop test passed against the final source build on macOS arm64. The earlier packaged App predates the title fix.
  For a source rerun, use matching `out/` and leave `WRITELLM_E2E_EXECUTABLE_PATH` unset.
  With host approval for Electron and loopback access, run `node scripts/run-e2e.mjs e2e/writing-workspace.spec.ts --grep 'separates ambiguous and ready Zotero'`.
