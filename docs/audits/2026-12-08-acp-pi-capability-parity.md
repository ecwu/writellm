# ACP v1 / WriteLLM Pi capability parity

Status: ACP/Pi parity implementation and full macOS arm64 acceptance verified.
Recorded: 2026-12-08.

## Protocol and adapter evidence

- ACP uses `protocolVersion: 1`. The reviewed canonical schema is
  [`schema-v1.36.1`](https://github.com/agentclientprotocol/agent-client-protocol/releases/tag/schema-v1.36.1),
  downloaded from the [latest schema release](https://github.com/agentclientprotocol/agent-client-protocol/releases/latest/download/schema.json)
  with SHA-256 `09c59ac111163d25bc2e4af34c0bfc1c755aa75a3798608ef235e69a1d22815c`.
- [Initialization](https://agentclientprotocol.com/protocol/v1/initialization),
  [session setup](https://agentclientprotocol.com/protocol/v1/session-setup), and
  [content](https://agentclientprotocol.com/protocol/v1/content) make stdio MCP and text/resource-link
  prompts baseline. Images, audio, and embedded resources require explicit prompt capabilities.
- [MCP-over-ACP](https://agentclientprotocol.com/rfds/mcp-over-acp) remains an RFD, not stable ACP
  v1. It is used only when the agent advertises `mcpCapabilities.acp`.
- The configured OpenCode is 2.4.5, commit
  [`891bb1ba`](https://github.com/anomalyco/opencode/tree/v2.4.5). Its
  [ACP implementation](https://github.com/anomalyco/opencode/blob/891bb1ba27226896e237752663fa4d9e5067ed1d/packages/cli/src/acp/service.ts)
  supports stdio MCP, image/embedded prompts, resume/close, usage, commands, compaction, and form
  elicitation. It has no system-prompt or MCP-over-ACP capability.
- The configured adapter is `codex-acp` 2.13.0, commit
  [`71ac83e8`](https://github.com/agentclientprotocol/codex-acp/tree/v2.13.0), with bundled Codex
  0.172.0. It supports stdio and RFD MCP, append-only system prompts, image/embedded prompts,
  resume/close, usage/plans/commands/compaction, and form/URL elicitation. The cached adapter is not
  on the normal desktop `PATH`; acceptance must explicitly record how it is supplied.

## Product matrix

“Shared Main” means the ACP path uses the same authoritative service as Pi, not a second agent
hierarchy. Native display events never authorize execution.

| Capability | Pi / WriteLLM entry point | ACP implementation and negotiated behavior | Remaining limit |
| --- | --- | --- | --- |
| Durable sessions, runs, history, archive, fork | [`AgentSessionService`](../../src/main/agent/session-service.ts), project SQLite | Same Main records. `session/resume` is preferred; `session/load` is fallback. Replay cannot overwrite SQLite. Forks omit native IDs. | Native history is disposable context, never authority. |
| Stop, close, late-event revocation | [`AgentRunCancellationError`](../../src/main/agent/session-run-errors.ts), [`AcpAgentSessionRuntime.close`](../../src/main/agent/acp-runtime.ts) | `session/cancel`, process-group stop, capability release. `session/close` is used for cancelled/failed/review-paused and temporary discovery sessions, never for successful turns that should resume. | External harness storage is outside WriteLLM's database boundary. |
| Message edit/restart | [`editLastMessageAndRestart`](../../src/main/agent/session-service.ts), [`commitMessageReplacement`](../../src/main/agent/message-replacement.ts) | Message replacement clears the native session and replays effective local history on the next run. | No native session fork/edit is assumed. |
| Models and native effort | [`AgentProviderCatalogService`](../../src/main/providers/agent-provider-catalog.ts), [`agentThinkingLevelSchema`](../../src/shared/contracts/providers.ts) | Prompt-free native discovery; config `category=model` then `thought_level`; model precedes effort. The run snapshots the exact selection and revalidates complete config updates. [`discovery.ts`](../../src/main/acp/discovery.ts), [`model.ts`](../../src/main/acp/model.ts) | Legacy `session/set_model` is adapter-specific and may return `{}`. Empty/unverifiable responses fail. Config is the acceptance path. |
| System and editor context | [`AgentContextBuilder`](../../src/main/agent/context.ts), [`AcpContextDelivery`](../../src/main/agent/acp-context.ts) | Append-only system prompt when advertised; OpenCode receives a trusted prompt prefix. The exact model-request writing snapshot can be a bounded `resource` block. [`content.ts`](../../src/main/acp/content.ts) | Embedded resources require `embeddedContext`; unsupported content fails rather than disappearing. |
| Image attachments | [`AgentAttachmentService`](../../src/main/agent/attachment-service.ts), [`AgentImageContent`](../../src/shared/contracts/agent-attachments.ts) | Existing image validation and bounds produce ACP image blocks for ordinary and queued prompts. | Both reviewed targets advertise image support; audio remains unsupported and is never substituted. |
| Workspace confinement | [`ProjectFilesystem`](../../src/main/project/project-filesystem.ts) | ACP uses a stable owner-only per-conversation directory under Electron temp storage. [`workdir.ts`](../../src/main/acp/workdir.ts) rejects links and non-directories. Main never reads agent-created files. | This is not an OS sandbox. Deliberate out-of-root harness access remains an upstream security limit; no additional roots are advertised. |
| Manuscript reads and search | [`AgentReadToolExecutor`](../../src/main/agent/read-tools.ts), [`agent-tools`](../../src/shared/contracts/agent-tools.ts) | Same typed Main tool handler over ordinary stdio MCP or negotiated MCP-over-ACP. | Display-only ACP tool events cannot become read authority. |
| Knowledge and citations | [`search_knowledge` and `read_citations`](../../src/main/agent/knowledge-tools.ts), [`agent-tools`](../../src/shared/contracts/agent-tools.ts) | Same snapshot-bound Main retrieval and citation expansion, including citation provenance in structured tool results. | Removed/rebuilt sources still fail closed under the existing resolver. |
| Proposals, review, undo | [`MutationProposalService`](../../src/main/agent/mutation-service.ts), [`AgentSessionService` review continuation](../../src/main/agent/session-service.ts) | Same typed tools, Main approval policy, `pause_for_review`, and durable proposal lineage. Raw ACP prose is never applied as a mutation. | Unverified native permission requests are denied; no direct agent writes. |
| Tool continuations | [`ToolContinuationRequests`](../../src/main/agent/tool-continuation-requests.ts), [`AgentModelCallAuthorization`](../../src/shared/contracts/agent.ts) | Every tool result waits for Main's next model-request authorization before the harness can continue. | Tool/system/budget changes unsupported by the active transport fail closed. Tool-group envelopes should stay stable within a run. |
| Interaction and approval modes | [`agentInteractionModeSchema`](../../src/shared/contracts/agent.ts), [`agentApprovalModeSchema`](../../src/shared/contracts/agent.ts), [`tools-approval-policy`](../../src/main/agent/tools-approval-policy.test.ts) | Main retains the same tool profile and approval decisions. Every fresh or resumed OpenCode turn selects and verifies the advertised constrained `writellm-plan` (Ask/Plan) or `writellm-write` (Write) primary profile from its run snapshot. Both deny native tools; only typed WriteLLM MCP tools and form questions remain. | Built-in native build/plan profiles are not substitutes. Native edit/write/terminal authority and permission escalation remain disabled. A native plan is not a Writing Task. |
| Ordinary stdio MCP | ACP `mcpServers` baseline | [`mcp-stdio.ts`](../../src/main/acp/mcp-stdio.ts) serves MCP 2025-11-25 and 2025-06-18. [`mcp-stdio-host.ts`](../../src/main/acp/mcp-stdio-host.ts) authenticates one bundled byte-forwarder with a per-run token over an owner-only channel. | Stateless MCP 2026-07-28 remains on the separate RFD route. No workspace MCP executable is discovered or installed. |
| MCP-over-ACP | RFD `mcp/message` | [`mcp-bridge.ts`](../../src/main/acp/mcp-bridge.ts) retains exact RFD envelopes and optional `toolCallId` correlation. | RFD behavior is not claimed as stable ACP. Permission identity that cannot name the WriteLLM server/tool fails closed. |
| Usage and cost | [`toAssistantPayload`](../../src/workers/agent-session-run.ts), [`aggregateAgentUsage`](../../src/renderer/src/features/agent/agent-view-model.ts), [`AgentContextUsageIndicator`](../../src/renderer/src/features/agent/agent-context-usage-indicator.tsx) | Native `usage_update` becomes bounded `acp_progress` with exact `used`, `size`, and optional amount/currency. [`acp-event-map.ts`](../../src/main/agent/acp-event-map.ts) Chat activity has no persistent usage row; the existing context indicator shows details only for the correct active run. | It is cumulative native session state, not fabricated per-request input/output. Non-USD cost is never converted to USD. |
| Plans and tool progress | [`WritingTaskService`](../../src/main/agent/writing-task-service.ts), [`AgentWritingTask`](../../src/renderer/src/features/agent/agent-writing-task.tsx), [`agentEventTypeSchema`](../../src/shared/contracts/agent.ts) | Native plans/tool status are read-only `acp_progress`; [`agent-acp-progress.tsx`](../../src/renderer/src/features/agent/agent-acp-progress.tsx) renders them separately. | A native plan is not a Writing Task, change set, or approval. Raw tool input/output and locations are not forwarded. |
| Native commands | [`buildSlashCommands`](../../src/renderer/src/features/agent/agent-panel-logic.ts), [`compactSession`](../../src/main/agent/session-service.ts) | `available_commands_update` supplies the latest ACP run's native command catalog. Commands execute as ordinary prompts, as specified by [Slash Commands](https://agentclientprotocol.com/protocol/v1/slash-commands). | Commands from an older run or another harness are stale and hidden. Pi `/compact` is not presented as native. |
| Compaction | [`AgentSessionCompactor`](../../src/main/agent/session-compactor.ts), [`compactSession`](../../src/main/agent/session-service.ts), [`agentCompactionCheckpointV4PayloadSchema`](../../src/shared/contracts/agent-compaction.ts) | Native compaction updates and retained summaries use `acp_progress`; Pi automatic/manual compaction is disabled for ACP. | A native summary does not truncate SQLite history or create a Pi checkpoint. |
| Form elicitation | [`AgentSessionService` clarification waiter](../../src/main/agent/session-service.ts), [`AgentQuestionnaireDock`](../../src/renderer/src/features/agent/agent-panel-controls.tsx) | Form-only negotiation converts bounded flat schemas to Main clarification questions, with typed answers and explicit optional omission. [`elicitation.ts`](../../src/main/acp/elicitation.ts) | URL elicitation, secrets, multi-select, and unsupported schemas are rejected. Decline and cancel are distinct outcomes. |
| Steer and Follow-up | [`AgentSessionRun` queue handling](../../src/workers/agent-session-run.ts), [`AgentSessionService` queue delivery](../../src/main/agent/session-service.ts) | Follow-up is Main-authorized then sent as the next native prompt. Steer uses cooperative cancellation and a new authorized prompt; reserve/delete/promote use the existing queue contract. | This is sequential delivery, not a claim of concurrent native Steer support. Quick-action draft turns remain unqueued. |
| Writing Skills | [`WritingSkillRuntime`](../../src/main/skills/skill-router.ts), [`parseLeadingSkillMentions`](../../src/shared/skill-mentions.ts), [`read_writing_skill`](../../src/shared/contracts/agent-tools.ts) | The same Main Skill preparation and read tools feed trusted prompts/results; ACP does not receive installed paths. | Executable skills, arbitrary references, and plugin authority remain prohibited. |
| Titles | [`SessionTitles`](../../src/main/agent/session-titles.ts), [`generateSessionTitle`](../../src/main/agent/session-service.ts) | First-message fallback remains. Native `session_info_update` is presentation data only and cannot trigger a Pi model call. | No implicit ACP-to-Pi title-generation fan-out. |
| Thinking / raw reasoning | [`agentThinkingLevelSchema`](../../src/shared/contracts/providers.ts), [`thinkingLevelLabel`](../../src/renderer/src/features/agent/agent-thinking-picker.tsx) | Native effort is selected independently of Pi Thinking. Raw thought chunks are not persisted as WriteLLM reasoning events. | Do not equate native effort IDs with Pi Thinking levels. |
| Subagents, fs, terminal, extra roots | Explicitly outside the product boundary | Not advertised and rejected if used. `fs` and `terminal` stay false; unverified permission requests are denied. | No product subagent/fan-out, generic filesystem, shell, or additional workspace root is introduced. |

## Acceptance boundary

OpenCode 2.4.5 completes a real stdio `initialize` and typed `tools/call` with Main continuation.
Codex ACP 2.13.0 completes MCP initialization but its permission request has empty raw-input and
metadata identity fields, so WriteLLM rejects it before tool execution. This is an adapter/security
limit, not a claim of Codex writing-tool support.

Provider-neutral fixtures cover schemas, negotiation, lifecycle, cancellation, stdio MCP, content,
continuation, queue, and elicitation behavior. Only configured OpenCode and Codex may run live, and
only with synthetic writing inputs. Claude Code and Antigravity remain integration-only: no launch,
probe, or provider-specific test. Packaged verification must use the same built helper entry and the
same App that produces the final macOS artifacts.

## Verification evidence

Source checks used the canonical Electron runner and repository gates. The full Electron suite passed
**350 files / 2,617 tests** with nine conditional skips and zero retries
([final acceptance record](../history/implementation-log.md#2026-12-08-acp-model-selection-and-packaged-acceptance)).
`check:fast` passed all five stages. ACP-focused protocol, transport, content, continuation, queue,
elicitation, migration, and Renderer suites passed with zero retries.

The verified unpacked App is
`/Users/zhenghaowu/Developer/writellm/dist/macos-arm64/mac-arm64/WriteLLM.app`, renderer
`out/renderer/assets/index-DlI8idrS.js`. Its inventory passed with 32,622 ASAR entries, including
`out/main/acp-mcp-stdio.js`, arm64 `better-sqlite3`, and arm64 `vec0.dylib`.

| Verification | Result | Evidence |
| --- | --- | --- |
| OpenCode direct stdio MCP | MCP initialize, typed `tools/call`, and Main continuation passed in 12.5s | [report](../../.cache/verification/1796744770179-84917-a16e88f3) |
| Codex direct stdio permission boundary | Expected denial before tool execution passed in 9.0s | [report](../../.cache/verification/1796745657253-91669-58946b65) |
| OpenCode packaged model and native effort | Passed in 16.4s with completed-run config model/effort and fresh catalog state | [final acceptance record](../history/implementation-log.md#2026-12-08-acp-model-selection-and-packaged-acceptance) |
| Codex packaged model and native effort | Passed in 17.5s with the same assertions | [final acceptance record](../history/implementation-log.md#2026-12-08-acp-model-selection-and-packaged-acceptance) |
| OpenCode packaged manuscript reads | `get_writing_context` and `read_section` through stdio MCP passed in 25.3s, with no proposal and durable `acp_progress` | [report](../../.cache/verification/1796748018798-12325-9b0287bd) |
| OpenCode reviewed draft and apply | Passed in 12.4s with a pending typed proposal before apply | [report](../../.cache/verification/1796748054309-12554-2ffd204c) |
| Codex reviewed draft and apply | Passed in 11.2s without claiming MCP execution | [report](../../.cache/verification/1796748074516-12693-fdb595bd) |
| Full packaged desktop suite | All 56 scenarios passed in 199.4s with zero retries, skips, or failures; the two prior zero-preset cases passed in 28.8s | [report](../../.cache/verification/1796749123649-22219-af9963a1) |

The final suite includes the corrected zero-preset Pi recovery picker and the disabled filtered-count
option that keeps empty model lists accessible. No installers were built by the authorized
`package:unpack` acceptance command. Runtime acceptance is macOS arm64 only; Windows, Linux, macOS
x64, live audio, and other providers remain outside this evidence.

## Upstream and security restrictions

- OpenCode has no ACP system-prompt capability, so trusted instructions use a bounded prompt prefix
  rather than a true system message. It also has no MCP-over-ACP capability; stable stdio is required.
- Codex advertises both stdio and RFD MCP, but its permission request supplies no verifiable server or
  tool identity. General Codex writing tools therefore remain unavailable. Its reviewed prompt-only
  quick actions are supported and are not evidence of MCP execution.
- The per-conversation working directory limits accidental project discovery but is not an OS sandbox.
  ACP's client `fs` and `terminal` capabilities stay false, and unverified permission requests are
  denied. No generic shell, filesystem, network, or workspace MCP executable is introduced.
- MCP-over-ACP and legacy `session/set_model` are adapter-specific, not stable-v1 guarantees. Empty
  legacy set-model results are unverifiable. Config model/effort is the required selection path.
- Native effort IDs are not Pi Thinking levels. Native plans are not Writing Tasks, and cumulative
  usage/cost is not per-request provider usage. Non-USD cost is never presented as USD.
- Follow-up and Steer are sequential ACP prompts, not concurrent in-loop queue operations. Raw thought
  is not persisted. Audio prompts and URL elicitation are not enabled. Subagents and additional roots
  remain outside the product boundary.

## 2026-12-08 constrained interaction and usage correction

OpenCode no longer uses one fixed native Plan mode for every WriteLLM turn. `catalog.ts` maps the
run-snapshotted interaction mode to the fixed `writellm-plan` or `writellm-write` primary agent;
`turn.ts` selects and verifies that advertised current value on every fresh/resumed turn and after
model/effort changes before `session/prompt`. The fixed inline profile in `opencode-profile.ts` uses
exact typed-tool allow rules, not native build/edit/shell/read/web/subagent authority. Hidden
maintenance and built-in coding agents are denied as well. Direct ACP `ask_user` headers are bounded
before the unchanged shared schema, preserving full question text and Main clarification.

The standalone native usage row is removed from chat progress. The existing context indicator uses
only the latest matching ACP run's native size and optional cost, hides older runs with no current
usage, and does not repeat those details in Agent Details.

Verification on macOS arm64:

- Two DeepSeek max workers owned the runtime profile and UI slices. The runtime worker's 28 focused
  tests and no-model OpenCode 2.4.5 probe passed, including hostile user-config permission checks.
- `check:fast` passed all five stages in 3.4s with two pre-existing `innerText` warnings. Eleven
  focused files passed **217 tests** in 3.3s with zero retries.
- The real source UI scenario passed in **143.3s** with zero Playwright retries. Plan preserved the
  outline with zero proposals; Write resumed the same conversation as `writellm-write`, created and
  applied a new section through typed outline/body proposals, and saved actual ACP content.
- The packaged App passed all four OpenCode scenarios in **131.5s**: the interaction/apply scenario,
  native model/effort, stdio reads, and quick-action apply, all with zero retries. Its applied section
  is `OpenCode ACP Connection`; the body proposal is `applied` and the saved revision is agent-linked.
  [Result and screenshot](../../.cache/verification/acp-interaction-mode-packaged/) are synthetic.
- The same App passed signature policy and a 32,622-entry inventory, then produced DMG and ZIP in a
  78.0s package run. Renderer entry: `out/renderer/assets/index-hHdrAEtk.js`.
  DMG SHA-256: `2de8dd674c06734a06ccc502bd32cdbd7685e0ac97a7e95e6860ca9b218df654`.
  ZIP SHA-256: `c207ccf87aad4958dbd7db6bc8401731cfd0b46aa9daacbd4897a901a70cf974`.
- Earlier manual source attempts exposed missing multi-step clarification answers, overlong direct
  `ask_user` headers, non-create initial outline updates, stale-proposal replacement, and an incorrect
  assumption that every approval-only run emits usage. Only the header issue required a product fix;
  the other corrections strengthened the scenario. Final attempts contain no test retries.

Remaining limits: no complete Vitest suite or non-macOS runtime acceptance was run for this
correction. Codex was not rerun. Claude Code and Antigravity were not launched or tested. OpenCode
plugins and user MCP processes remain trusted local code; their tools are hidden outside the exact
allowlist, but arbitrary plugin code is not an OS sandbox. WriteLLM never sets session permissions;
a plugin or second private-server client could append them. OS/MDM settings retain precedence, and
future OpenCode schema drift must fail closed. The package is unsigned and not notarized.
