# ADR 096: Optional ACP Harnesses Beside Pi

Status: accepted for an optional parallel integration path. Pi remains the default writing harness.
Recorded: 2026-12-07.

## Context

WriteLLM already has a durable Pi writing runtime with Main-owned editor snapshots, typed tools,
reviewed mutation proposals, and project-local conversation history. Users also have local coding
harnesses that may support Agent Client Protocol (ACP). The goal is to evaluate those existing
harnesses without replacing Pi, changing old conversations, or creating a second product agent
hierarchy.

ACP capabilities differ by local agent and adapter. OpenCode currently supports text prompts but
does not advertise ACP system prompts or MCP-over-ACP. Codex requires the separate `codex-acp`
executable; its MCP permission request does not currently provide enough verifiable server/tool
identity for WriteLLM tool execution. ACP display notifications are not tool authority.

## Decision

- A conversation has one next-run harness selection: Pi or one ACP agent. Every run snapshots that
  selection immutably. Pi is the default for new and migrated conversations. Switching is idle-only,
  and there is no silent fallback between harnesses.
- OpenCode, Codex, Claude Code, and Antigravity are selectable integration paths. Claude Code and
  Antigravity are integration-only in the current acceptance scope; they are not launched, probed,
  or given provider-specific test cases.
- `AgentSessionService` remains the admission, durable run/event, snapshot, tool authorization, and
  review boundary. `AgentModelClient.beginSessionRun` retains the shared three-run Agent/Notebook
  admission limit and delegates an ACP run to a project-scoped Main runtime. ACP does not create a
  product lead/child agent, runtime subagents, or additional model fan-out.
- `AcpContextDelivery` binds each authorized model request to its `WritingSnapshot`, editor context,
  exact quick-action selection rules, and release/revocation lifecycle. `startAcpTurn` is the only
  transport entry point. Filesystem, terminal, and unverified permission requests are denied.
- ACP never uses the project root as its working directory. Main derives a stable per-conversation
  working directory beneath Electron-managed temporary storage, verifies its ownership and type,
  and delivers manuscript and Knowledge context only through authorized prompt content and typed
  tools. Main never reads agent-created files there. The isolated directory prevents accidental
  project discovery; it is not an OS sandbox, so enforcement against a harness that deliberately
  accesses paths outside its advertised root remains an upstream security limit.
- Structured WriteLLM tool calls require either the ordinary stdio MCP server accepted by the ACP
  session setup contract or the separate MCP-over-ACP bridge. Both routes expose exact schemas and
  arguments, and both require a Main continuation authorization before returning a tool result that
  can trigger a later model call. Display-only `tool_call` notifications never execute tools.
  Unsupported prompt/tool/budget changes fail closed.
- The stdio route uses only the current application executable and a bundled, request-scoped helper
  entry point. The helper is a byte forwarder, not a project service: it authenticates to Main over
  an owner-only local IPC channel with a high-entropy per-run capability, then Main performs every
  typed tool and continuation callback. The capability is never persisted or logged, the channel
  accepts no filesystem, shell, database, or generic IPC operation, and teardown revokes the
  capability and closes the helper channel. The ACP agent launches the declared helper without a
  shell; WriteLLM never installs or discovers a workspace MCP executable.
- Rewrite, shorten, expand, and tone-adjust quick actions may use a prompt-only draft path. Main
  validates the captured selection and revision, converts the returned draft into hash-bound typed
  section operations, and routes a synthetic `submit_section_change` through the existing durable
  tool and proposal-review pipeline. It never inserts arbitrary agent output directly into the
  manuscript. Other quick actions remain textual answers.
- Pi-only title generation, Thinking, and rolling checkpoint compaction are not invoked implicitly
  for ACP. Native ACP model and reasoning-effort discovery and selection are supported through the
  adapter's advertised session config options, with the legacy `session/set_model` route only when
  no valid model config option exists. A run snapshots that selection and transport applies and
  verifies it before prompting; there is no current-model or first-model substitution. Native
  effort remains distinct from Pi Thinking. Forks preserve harness identity and model selection but
  do not inherit native ACP session IDs.
- Main-owned Writing Skill catalog preparation, explicit mentions, and progressive typed reads are
  shared with ACP. Skill bodies enter only the trusted system prompt or typed tool results; ACP
  never receives installed skill paths or executable skill authority.
- Native ACP plans, tool activity, usage, commands, notices, session metadata, and compaction use a
  bounded `acp_progress` presentation event. They never become Pi tool calls, provider token usage,
  Writing Tasks, or authorization evidence. Native slash commands run as ordinary prompts. Native
  compaction replaces Pi automatic compaction for ACP, and message replacement clears the native
  session so edited SQLite history remains authoritative.
- Form elicitation can reuse the Main-owned clarification waiter and its durable user decisions.
  URL elicitation, subagents, additional workspace roots, and native write/terminal modes are not
  advertised. Follow-up messages are consumed sequentially with Main authorization. Steering uses
  ACP cancellation followed by an authorized prompt, never concurrent prompts on one native session.
- Stop and project close abort local processes and revoke context. Late events are rejected.
  Interrupted native sessions are not auto-resumed. Only a successfully settled turn may persist its
  opaque native session ID for a later user-initiated turn.

### 2026-12-08 constrained OpenCode interaction-mode amendment

The earlier rule that every ACP turn remains in one fixed safe/read-only native mode is replaced for
OpenCode. Each turn now carries the interaction mode snapshotted by `AgentSessionService`. Ask and
Plan select a constrained `writellm-plan` primary agent; Write selects a constrained
`writellm-write` primary agent. Fresh and resumed sessions must advertise the required ID, select it
through the native mode config option, and verify the returned current value after every resume and
model/effort change before `session/prompt`. Plan-to-Write changes therefore reuse the same native
session without retaining Plan's tool profile. A harness that cannot advertise or confirm the
required profile fails closed.

The fixed OpenCode launch configuration defines both primary agents without a model override. Their
ordered permissions deny every native action, including filesystem reads/edits, shell/terminal,
external directories, subagents, Skills, web access, and Code Mode, then allow only the WriteLLM MCP
server's typed tools and the form-question capability. The built-in `build` and `plan` agents are not
accepted as substitutes. In particular, Write does not enable native edit/write/patch authority, and
Plan receives no manuscript mutation tools. Main continues to own tool approval, continuation
authorization, typed proposal review, and manuscript application. This is a protocol/profile
correction, not a prompt-only claim or a grant of broad native tool access. Existing conversations
need no schema migration; their next run selects the required profile using its own run snapshot.

Direct ACP `ask_user` calls bound display-only headers to the existing twelve-character shared
contract before request validation. Full question bodies and options are unchanged, and Main still
owns clarification authorization. Native usage and optional cost appear only in the existing
current-run context indicator, not a persistent chat-progress row or duplicate ACP details block.

The fixed permissions do not sandbox user-installed OpenCode plugins or user-configured MCP process
code. Those remain trusted local harness code, and their tools are hidden unless an exact WriteLLM
allow rule matches. WriteLLM never sets ACP `session.permissions`; a plugin or second client on the
private server could append them, which remains outside this integration's containment boundary.
OS/MDM-managed configuration also retains administrator precedence. These limits do not broaden the
authority granted by WriteLLM itself.

## Persistence and migration

Project migration 0051 adds harness identity to `agent_sessions` and immutable harness snapshots to
`agent_runs`, plus a nullable opaque native session ID on the conversation. Existing rows default to
Pi. The migration validates partially upgraded rows and retains the standard verified backup and
recovery guarantees. Native session IDs are Main-only and are cleared on harness changes,
cancellation, failure, and review pauses.

## Local executables and discovery

WriteLLM never installs an ACP adapter implicitly and never hardcodes a developer cache path.
OpenCode uses `opencode acp`; Codex uses `codex-acp`. A missing executable must produce actionable
installation/PATH feedback rather than a later transport error. Live acceptance with an explicitly
configured executable is distinct from default desktop discovery acceptance.

OpenCode 2.4.5 can execute the typed stdio MCP writing tools through Main. Codex ACP 2.13.0 can
initialize stdio MCP, but its permission request contains no raw-input or metadata fields that
verifiably identify the WriteLLM server and tool, so the run is denied before `tools/call`. Codex MCP
execution is therefore not claimed; configured Codex prompt-only quick-action scenarios can create
and apply a reviewed draft without MCP execution.

## Alternatives and consequences

- Replacing Pi or adopting a coding harness's JSONL/session authority was rejected. Project SQLite
  remains authoritative for WriteLLM conversation and proposal state.
- Treating ACP display events as tools was rejected because it bypasses arguments, capabilities, and
  durable tool authorization.
- The ACP runtime uses the existing Main tool handler for proposal execution and review.
- Prompt-only support cannot provide general read/tool access. Those limitations remain explicit;
  they are not hidden by Pi fallback or claims of live MCP execution.

## Verification boundary

Provider-neutral tests cover contracts, migration/recovery, routing, cancellation, continuation,
forks, exact quick-action operations, and pending proposal review. Configured live desktop scenarios
separately cover OpenCode and Codex selection, exact-selection rewrite, pending proposal creation,
and applying the draft. Claude Code and Antigravity have no runtime acceptance in this scope.
