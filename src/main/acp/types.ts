import type { Logger } from 'pino'
import type { AgentImageContent } from '../../shared/contracts/agent-attachments'
import type { AgentInteractionMode } from '../../shared/contracts/agent'
import type { AcpModelSelection } from '../../shared/contracts/acp-harness'
import type { AgentToolResponse } from '../../shared/contracts/agent-tools'
import type { AcpEmbeddedContextProjection } from './content'
import type { AcpElicitationFormRequest, AcpElicitationResponse } from './elicitation'

export type AcpToolResponse = AgentToolResponse

export interface AcpModelToolSpec {
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, unknown>>
}

export interface AcpToolRequest {
  toolCallId: string
  toolName: string
  args: Record<string, unknown>
  modelRequestId?: string
}

export interface AcpContinuationRequest extends AcpToolRequest {
  response: AcpToolResponse
}

export interface AcpContinuationAuthorization {
  modelRequestId: string
  systemPrompt: string
  activeToolGroups: readonly string[]
  runtimeMessageBudgetTokens?: number
  tools: readonly AcpModelToolSpec[]
}

export const ACP_HARNESS_IDS = ['opencode', 'codex', 'claude-code', 'antigravity'] as const

export type AcpHarnessId = (typeof ACP_HARNESS_IDS)[number]

export type AcpStopReason =
  | 'end_turn'
  | 'max_tokens'
  | 'max_turn_requests'
  | 'refusal'
  | 'cancelled'

export type AcpToolCallStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

export interface AcpPlanEntry {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  priority?: 'high' | 'medium' | 'low'
}

/**
 * Bounded, display-only content extracted from ACP content blocks. Agent and tool
 * content remains untrusted and never authorizes WriteLLM execution.
 */
export type AcpDisplayContent =
  | { type: 'text'; text: string }
  | { type: 'diff'; path: string; oldText?: string | null; newText: string }
  | { type: 'terminal'; terminalId: string }
  | { type: 'session'; sessionId: string }

export interface AcpToolCallLocation {
  path: string
  line?: number | null
}

export interface AcpTextEvent {
  type: 'text'
  text: string
  /** Opaque ACP message ID. Chunks with the same ID belong to one message. */
  messageId?: string
}

export interface AcpThoughtEvent {
  type: 'thought'
  text: string
  /** Opaque ACP message ID. Chunks with the same ID belong to one message. */
  messageId?: string
}

/**
 * Display-only activity. It never authorizes WriteLLM execution.
 * `content` and `locations` are replacement snapshots when present on the notification.
 */
export interface AcpToolCallEvent {
  type: 'tool_call'
  toolCallId: string
  title: string
  status: AcpToolCallStatus
  kind?: string
  name?: string
  content?: AcpDisplayContent[]
  locations?: AcpToolCallLocation[]
}

export interface AcpPlanEvent {
  type: 'plan'
  entries: AcpPlanEntry[]
}

export type AcpPlanUpdateContent =
  | { type: 'items'; planId: string; entries: AcpPlanEntry[] }
  | { type: 'markdown'; planId: string; content: string; path?: string | null }

/** Requires the client's advertised `plan` capability. */
export interface AcpPlanUpdateEvent {
  type: 'plan_update'
  plan: AcpPlanUpdateContent
}

/** Requires the client's advertised `plan` capability. */
export interface AcpPlanRemovedEvent {
  type: 'plan_removed'
  planId: string
}

export interface AcpUsageCost {
  amount: number
  currency: string
}

export interface AcpUsageEvent {
  type: 'usage'
  used: number
  size: number
  cost?: AcpUsageCost
}

export interface AcpAvailableCommandInput {
  hint: string
}

export interface AcpAvailableCommand {
  name: string
  description: string
  input?: AcpAvailableCommandInput
}

export interface AcpAvailableCommandsEvent {
  type: 'available_commands'
  commands: AcpAvailableCommand[]
}

export interface AcpSessionInfoEvent {
  type: 'session_info'
  title?: string | null
  updatedAt?: string | null
}

/** Requires the client's advertised `session.notices` capability. */
export interface AcpNoticeEvent {
  type: 'notice'
  severity: string
  title: string
  description?: string | null
}

/**
 * Requires the client's advertised `session.compaction` capability.
 * `summary` is a replacement when present; `null` clears accumulated summary content.
 */
export interface AcpCompactionEvent {
  type: 'compaction'
  compactionId: string
  status: string
  summary?: AcpDisplayContent[] | null
  error?: string | null
}

/** Requires the client's advertised `session.compaction` capability. */
export interface AcpCompactionSummaryEvent {
  type: 'compaction_summary'
  compactionId: string
  content: AcpDisplayContent
}

export interface AcpSubagentState {
  state: string
  stopReason?: string | null
}

/** Requires the client's advertised `subagents` capability. */
export interface AcpSubagentEvent {
  type: 'subagent'
  sessionId: string
  title?: string | null
  description?: string | null
  cwd?: string | null
  state?: AcpSubagentState | null
}

/** Requires the client's advertised `subagents` capability. */
export interface AcpSessionMessageEvent {
  type: 'session_message'
  messageId: string
  senderSessionId?: string | null
  recipientSessionId?: string | null
  senderMessageId?: string | null
  recipientMessageId?: string | null
  content?: AcpDisplayContent[] | null
}

/** Requires the client's advertised `subagents` capability. */
export interface AcpSessionMessageChunkEvent {
  type: 'session_message_chunk'
  messageId: string
  content: AcpDisplayContent
}

export type AcpTurnEvent =
  | AcpTextEvent
  | AcpThoughtEvent
  | AcpToolCallEvent
  | AcpPlanEvent
  | AcpPlanUpdateEvent
  | AcpPlanRemovedEvent
  | AcpUsageEvent
  | AcpAvailableCommandsEvent
  | AcpSessionInfoEvent
  | AcpNoticeEvent
  | AcpCompactionEvent
  | AcpCompactionSummaryEvent
  | AcpSubagentEvent
  | AcpSessionMessageEvent
  | AcpSessionMessageChunkEvent

/**
 * Client capabilities that gate optional `session/update` variants. The values
 * must match what the client advertised during `initialize`. Omitted values are
 * treated as unsupported.
 */
export interface AcpClientUpdateCapabilities {
  plan?: boolean
  notices?: boolean
  compaction?: boolean
  subagents?: boolean
}

export interface AcpPromptCapabilities {
  image: boolean
  audio: boolean
  embeddedContext: boolean
}

/**
 * Standard-input MCP servers are the protocol baseline and always supported.
 * `acp` advertises the MCP-over-ACP transport proposed by the ACP RFD.
 */
export interface AcpMcpCapabilities {
  stdio: true
  http: boolean
  sse: boolean
  acp: boolean
}

export interface AcpAgentInfo {
  name: string
  title?: string
  version?: string
}

export interface AcpSessionModelInfo {
  modelId: string
  name: string
  description?: string | null
}

export interface AcpSessionModels {
  currentModelId: string
  availableModels: AcpSessionModelInfo[]
}

export type AcpTurnLogger = Pick<Logger, 'error' | 'info' | 'warn'>

export interface AcpTurnOptions {
  harnessId: AcpHarnessId
  cwd: string
  prompt: string
  images?: readonly AgentImageContent[]
  embeddedContext?: AcpEmbeddedContextProjection
  model?: AcpModelSelection
  /** Immutable WriteLLM interaction mode snapshotted for this run by Main. */
  interactionMode?: AgentInteractionMode
  sessionId?: string
  systemPrompt?: string
  /** Main-only continuation policy, including when systemPrompt is folded into user text. */
  continuationSystemPrompt?: string
  modelRequestId?: string
  runtimeMessageBudgetTokens?: number
  activeToolGroups?: readonly string[]
  tools?: readonly AcpModelToolSpec[]
  requireTools?: boolean
  /** Transport preference for integration coverage; auto prefers stable stdio MCP. */
  toolTransport?: 'auto' | 'stdio' | 'mcp-over-acp' | 'prompt-only'
  /** Preserve the native session only for an explicit cooperative steer cancellation. */
  cancelPreservesSession?: (reason: unknown) => boolean
  signal?: AbortSignal
  logger: AcpTurnLogger
  onEvent?: (event: AcpTurnEvent) => void | Promise<void>
  onToolRequest?: (request: AcpToolRequest, signal: AbortSignal) => Promise<AcpToolResponse>
  onElicitation?: (
    request: AcpElicitationFormRequest,
    signal: AbortSignal
  ) => Promise<AcpElicitationResponse>
  authorizeContinuation?: (
    request: AcpContinuationRequest,
    signal: AbortSignal
  ) => Promise<AcpContinuationAuthorization>
}

export type AcpTransportMode = 'prompt-only' | 'mcp-over-acp' | 'mcp-stdio'

export interface AcpTurnResult {
  sessionId: string
  stopReason: AcpStopReason
  transportMode: AcpTransportMode
}
