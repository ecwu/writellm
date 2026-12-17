import {
  citationDisplaysForToolResult,
  presentAgentTool,
  summarizeAgentActivity,
  toolWasStopped,
  type AgentToolActivity,
  type AgentToolPresentation,
  type AgentCitationDisplay,
  type AgentThinkingVisualState
} from './agent-tool-presentation'
export {
  agentToolActivityLabel,
  citationDisplaysForToolResult,
  toolWasStopped
} from './agent-tool-presentation'
export type {
  AgentToolActivity,
  AgentToolPresentation,
  AgentCitationDisplay,
  AgentThinkingVisualState
} from './agent-tool-presentation'
import {
  agentApprovalDecisionPayloadSchema,
  agentAssistantMessagePayloadSchema,
  agentCompactionFailedPayloadSchema,
  agentCompactionStartedPayloadSchema,
  agentCompactionSummaryPayloadSchema,
  agentToolPreflightDiagnosticSchema,
  agentUserMessagePayloadSchema
} from '../../../../shared/contracts/agent'
import type {
  AgentEventRecord,
  AgentRunRecord,
  AgentSessionRecord
} from '../../../../shared/contracts/agent-ipc'
import type {
  AcpHarnessSelection,
  AcpModelSelection
} from '../../../../shared/contracts/acp-harness'
import {
  acpProgressPayloadSchema,
  type AcpProgressPayload
} from '../../../../shared/contracts/acp-progress'
import {
  agentDiagnosticErrorSchema,
  type AgentDiagnosticError
} from '../../../../shared/agent-diagnostic-error'
import type { MutationProposalRecord } from '../../../../shared/contracts/agent-mutations'
import type { AgentModelSelection } from '../../../../shared/contracts/providers'
import {
  agentToolCallPayloadSchema,
  agentToolResultPayloadSchema,
  persistedAgentToolNameSchema,
  askUserArgsSchema,
  askUserResultSchema
} from '../../../../shared/contracts/agent-tools'

type AgentToolResultPayload = ReturnType<typeof agentToolResultPayloadSchema.parse>
type AgentUserMessagePayload = ReturnType<typeof agentUserMessagePayloadSchema.parse>
type AgentAssistantMessagePayload = ReturnType<typeof agentAssistantMessagePayloadSchema.parse>
type AgentCompactionSummaryPayload = ReturnType<typeof agentCompactionSummaryPayloadSchema.parse>
type AgentCompactionStartedPayload = ReturnType<typeof agentCompactionStartedPayloadSchema.parse>
type AgentCompactionFailedPayload = ReturnType<typeof agentCompactionFailedPayloadSchema.parse>
type AgentApprovalDecisionPayload = ReturnType<typeof agentApprovalDecisionPayloadSchema.parse>
type AgentTerminalEvent = AgentEventRecord & {
  type: 'run_interrupted' | 'run_completed'
}

export interface AgentPreflightFailure {
  toolName: string
  code: 'invalid_arguments' | 'unknown_tool' | 'preparation_failed'
  message: string
  details?: AgentDiagnosticError
  paths: string[]
  durationMs: number
}

export interface WritingTaskChangeSetEntry {
  proposal: MutationProposalRecord
  stale: boolean
  reviewProposalId: string
  stepTitle: string | null
}

export interface WritingTaskChangeSetGroup {
  key: string
  label: string
  entries: WritingTaskChangeSetEntry[]
}

export interface WritingTaskChangeSet {
  proposalCount: number
  staleCount: number
  statusCounts: Partial<Record<MutationProposalRecord['status'], number>>
  groups: WritingTaskChangeSetGroup[]
}

export type AgentActivityStatus = 'running' | 'partial' | 'error' | 'complete' | 'stopped'

export type AgentRunTerminal = {
  runId: string | null
  status: 'completed' | 'interrupted' | 'failed'
  outcome: 'finished' | 'awaiting_review'
  code: string
  durationMs: number
  diagnostic?: AgentDiagnosticError
}

export type AgentReviewState =
  | 'waiting'
  | 'approved'
  | 'rejected'
  | 'failed'
  | 'undone'
  | 'resolved'

export function agentHeaderStatusLabel(input: {
  archived: boolean
  workflowState: AgentSessionRecord['workflowState']
  choosingSkill: boolean
  currentActivity: string | null
  hasStreamingRun: boolean
  elapsedMs: number
}): string {
  if (input.archived) return 'Archived · read only'
  if (input.workflowState === 'running') {
    const activity = input.choosingSkill
      ? 'Loading writing guidance'
      : (input.currentActivity ??
        (input.hasStreamingRun ? 'Writing an update' : 'Preparing the next step'))
    return `${activity} · ${formatAgentDuration(input.elapsedMs)}`
  }
  if (input.workflowState === 'awaiting_input') return 'Waiting for your answer'
  if (input.workflowState === 'compacting') return 'Summarizing earlier conversation…'
  if (input.workflowState === 'generating') return 'Generating an image'
  if (input.workflowState === 'awaiting_review') return 'Ready for review'
  return 'Ready'
}

export function groupAgentConversations(sessions: readonly AgentSessionRecord[]): {
  needsInput: AgentSessionRecord[]
  needsReview: AgentSessionRecord[]
  working: AgentSessionRecord[]
  recent: AgentSessionRecord[]
  archived: AgentSessionRecord[]
} {
  const sorted = [...sessions].sort((left, right) =>
    right.updatedAt === left.updatedAt
      ? right.agentSessionId.localeCompare(left.agentSessionId)
      : right.updatedAt.localeCompare(left.updatedAt)
  )
  return {
    needsInput: sorted.filter(
      (session) => session.status === 'active' && session.workflowState === 'awaiting_input'
    ),
    needsReview: sorted.filter(
      (session) => session.status === 'active' && session.workflowState === 'awaiting_review'
    ),
    working: sorted.filter(
      (session) =>
        session.status === 'active' &&
        (session.workflowState === 'running' ||
          session.workflowState === 'generating' ||
          session.workflowState === 'compacting')
    ),
    recent: sorted.filter(
      (session) => session.status === 'active' && session.workflowState === 'idle'
    ),
    archived: sorted.filter((session) => session.status === 'archived')
  }
}

export interface AgentNativeToolPresentation {
  eventId: string
  latestEventId: string
  runId: string | null
  toolCallId: string
  label: string
  toolKind?: string
  typedToolName: string | null
  status: Extract<AcpProgressPayload, { kind: 'tool' }>['status']
  statusLabel: string
  startTimestamp: number
  durationMs: number
}

type AgentHarnessNotice = Extract<AcpProgressPayload, { kind: 'plan' | 'thought' | 'notice' }>
type AgentHarnessCompaction = Extract<AcpProgressPayload, { kind: 'compaction' }>

type AgentContent =
  | {
      type: 'message'
      role: 'user'
      id: string
      runId: string | null
      payload: AgentUserMessagePayload
    }
  | {
      type: 'message'
      role: 'assistant'
      id: string
      runId: string | null
      payload: Pick<AgentAssistantMessagePayload, 'content' | 'interrupted'>
      streaming: boolean
      eventId?: string
      sequence?: number
      forkable?: boolean
    }
  | {
      type: 'activity'
      id: string
      runId: string | null
      tools: AgentToolPresentation[]
      nativeTools: AgentNativeToolPresentation[]
      status: AgentActivityStatus
      summary: string
      failedCount: number
      citations: AgentCitationDisplay[]
      durationMs: number
    }
  | {
      type: 'change'
      id: string
      tool: AgentToolPresentation
      proposal: MutationProposalRecord | null
      pending: boolean
      outdated: boolean
      canUndo: boolean
      failureMessage: string | null
      summary: string
      citations: AgentCitationDisplay[]
    }
  | {
      type: 'question'
      id: string
      tool: AgentToolPresentation
      questions: {
        id: string
        question: string
        answer?: { kind: 'option' | 'custom'; value: string }
      }[]
    }
  | { type: 'notice'; kind: 'preflight'; id: string; failure: AgentPreflightFailure }
  | { type: 'notice'; kind: 'tool'; id: string; tool: AgentToolPresentation }
  | { type: 'notice'; kind: 'approval'; id: string; payload: AgentApprovalDecisionPayload }
  | { type: 'notice'; kind: 'terminal'; id: string; terminal: AgentRunTerminal }
  | {
      type: 'notice'
      kind: 'harness'
      id: string
      runId: string | null
      event: AgentEventRecord
      payload: AgentHarnessNotice
    }
  | { type: 'compaction'; state: 'running'; id: string; payload: AgentCompactionStartedPayload }
  | { type: 'compaction'; state: 'complete'; id: string; payload: AgentCompactionSummaryPayload }
  | { type: 'compaction'; state: 'error'; id: string; payload: AgentCompactionFailedPayload }
  | {
      type: 'compaction'
      state: 'harness'
      id: string
      runId: string | null
      event: AgentEventRecord
      payload: AgentHarnessCompaction
    }

export type AgentTimelineItem = AgentContent & {
  runId: string | null
  defaultOpen: boolean
  runDurationMs?: number
}

export type AgentApplicationOutcomeKind =
  | 'awaiting_review'
  | 'generating'
  | 'applied'
  | 'mixed'
  | 'no_change'
  | 'rejected'
  | 'failed'
  | 'conflict'
  | 'undone'
  | 'superseded'

/**
 * The application-owned result of the latest writing turn that produced a durable
 * proposal. Scope titles resolve against the active outline at render time, so a
 * proposal that creates a section keeps the title from its own durable preview.
 */
export type AgentApplicationOutcomeScope =
  | { kind: 'section'; sectionId: string; title: string | null }
  | { kind: 'outline'; title: string | null; created: boolean }
  | { kind: 'brief' }
  | { kind: 'writing_rules' }

export interface AgentApplicationOutcome {
  kind: AgentApplicationOutcomeKind
  scopes: AgentApplicationOutcomeScope[]
  proposalIds: string[]
  savedCount: number
  unappliedCount: number
}

export interface AgentApplicationOutcomeText {
  message: string
  remainingAction: string | null
}

export interface AgentPresentation {
  timeline: AgentTimelineItem[]
  tools: AgentToolPresentation[]
  citationsById: ReadonlyMap<string, AgentCitationDisplay>
  currentActivity: string | null
  currentVisual: AgentThinkingVisualState
  providerMetadata: AgentAssistantMessagePayload['metadata'] | null
  historicalDiagnostics: AgentEventRecord[]
  applicationOutcome: AgentApplicationOutcome | null
}

export function mergeAgentEvents(
  current: AgentEventRecord[],
  incoming: AgentEventRecord
): AgentEventRecord[] {
  if (current.some((event) => event.sequence === incoming.sequence)) return current
  return [...current, incoming].sort((left, right) => left.sequence - right.sequence)
}

export function protectTerminalAgentRuns(
  current: AgentRunRecord[],
  incoming: AgentRunRecord[],
  terminalRunIds: ReadonlySet<string>
): AgentRunRecord[] {
  const currentById = new Map(current.map((run) => [run.agentRunId, run] as const))
  const incomingIds = new Set(incoming.map((run) => run.agentRunId))
  const merged = incoming.flatMap((run) => {
    if (run.status !== 'running') return [run]
    const previous = currentById.get(run.agentRunId)
    if (previous !== undefined && previous.status !== 'running') return [previous]
    return terminalRunIds.has(run.agentRunId) ? [] : [run]
  })
  for (const run of current) {
    if (
      run.status === 'running' &&
      !incomingIds.has(run.agentRunId) &&
      !terminalRunIds.has(run.agentRunId)
    ) {
      merged.push(run)
    }
  }
  let keptRunning = false
  return merged
    .sort((left, right) =>
      right.startedAt === left.startedAt
        ? right.agentRunId.localeCompare(left.agentRunId)
        : right.startedAt.localeCompare(left.startedAt)
    )
    .filter((run) => {
      if (run.status !== 'running') return true
      if (keptRunning) return false
      keptRunning = true
      return true
    })
}

export function applyAgentTerminalEvent(
  runs: AgentRunRecord[],
  event: AgentEventRecord
): AgentRunRecord[] {
  if (
    event.agentRunId === null ||
    (event.type !== 'run_completed' && event.type !== 'run_interrupted')
  ) {
    return runs
  }
  const status = event.type === 'run_completed' ? 'completed' : terminalStatus(event.payload.status)
  const errorCode =
    status === 'completed'
      ? null
      : typeof event.payload.code === 'string'
        ? event.payload.code
        : status
  return runs.map((run) =>
    run.agentRunId === event.agentRunId
      ? {
          ...run,
          status,
          errorCode,
          completedAt: run.completedAt ?? event.createdAt,
          updatedAt: event.createdAt
        }
      : run
  )
}

export function findToolResult(
  events: AgentEventRecord[],
  toolCallId: string
): AgentToolResultPayload | null {
  for (const event of events) {
    if (event.type !== 'tool_result') continue
    const parsed = agentToolResultPayloadSchema.safeParse(event.payload)
    if (parsed.success && parsed.data.toolCallId === toolCallId) return parsed.data
  }
  return null
}

export function projectAgentPresentation(input: {
  events: AgentEventRecord[]
  proposals?: MutationProposalRecord[]
  runs?: AgentRunRecord[]
  streaming?: Readonly<Record<string, string>>
  activeRunId?: string | null
  currentRevisionIds?: Readonly<Record<string, string>>
  now?: number
}): AgentPresentation {
  const {
    events,
    proposals = [],
    runs = [],
    streaming = {},
    activeRunId = null,
    currentRevisionIds = {},
    now = Date.now()
  } = input
  const inheritedDiagnostics = events.filter(
    (event) => event.inheritedFrom && !['user_message', 'assistant_message'].includes(event.type)
  )
  const historicalDiagnostics: AgentEventRecord[] = [...inheritedDiagnostics]
  const visibleEvents = events.filter(
    (event) => !event.inheritedFrom || ['user_message', 'assistant_message'].includes(event.type)
  )
  const orderedEvents = [
    ...new Map(visibleEvents.map((event) => [event.sequence, event])).values()
  ].sort((left, right) => left.sequence - right.sequence)
  const latestSuccessfulCompactionSequence = orderedEvents.reduce((latest, event) => {
    if (event.type !== 'compaction_summary') return latest
    return agentCompactionSummaryPayloadSchema.safeParse(event.payload).success
      ? Math.max(latest, event.sequence)
      : latest
  }, 0)
  const settledCompactionSequences = new Map<string, number>()
  for (const event of orderedEvents) {
    if (event.type === 'compaction_summary') {
      const parsed = agentCompactionSummaryPayloadSchema.safeParse(event.payload)
      if (
        !parsed.success ||
        !('compactionId' in parsed.data) ||
        !('finalStep' in parsed.data) ||
        !parsed.data.finalStep
      )
        continue
      settledCompactionSequences.set(parsed.data.compactionId, event.sequence)
      continue
    }
    if (event.type === 'compaction_failed') {
      const parsed = agentCompactionFailedPayloadSchema.safeParse(event.payload)
      if (!parsed.success) continue
      settledCompactionSequences.set(parsed.data.compactionId, event.sequence)
    }
  }
  const runsById = new Map(runs.map((run) => [run.agentRunId, run] as const))
  const terminalsByRunId = new Map<string, AgentRunTerminal>()
  for (const event of orderedEvents) {
    if (event.type !== 'run_interrupted' && event.type !== 'run_completed') continue
    const run = event.agentRunId === null ? undefined : runsById.get(event.agentRunId)
    terminalsByRunId.set(
      event.agentRunId ?? '',
      terminalFromEvent(event as AgentTerminalEvent, run, orderedEvents, now)
    )
  }
  const results = new Map<string, AgentToolResultPayload>()
  for (const event of orderedEvents) {
    if (event.type !== 'tool_result') continue
    const parsed = agentToolResultPayloadSchema.safeParse(event.payload)
    if (parsed.success) results.set(`${event.agentRunId}:${parsed.data.toolCallId}`, parsed.data)
  }
  const replacedProposalIds = new Set(
    proposals.flatMap((proposal) =>
      proposal.replacesProposalId === null ? [] : [proposal.replacesProposalId]
    )
  )
  const visibleProposals = proposals.filter(
    (proposal) => !replacedProposalIds.has(proposal.proposalId)
  )
  const proposalsByToolCall = new Map(
    visibleProposals.map(
      (proposal) => [`${proposal.agentRunId}:${proposal.agentToolCallId}`, proposal] as const
    )
  )
  const acpProgress = indexAcpProgress(orderedEvents)

  const items: AgentContent[] = []
  const toolsById = new Map<string, AgentToolPresentation>()
  const messageCounts = new Map<string, number>()
  const lastAssistantContentByRun = new Map<string, string>()
  let providerMetadata: AgentAssistantMessagePayload['metadata'] | null = null
  let pendingTools: AgentToolPresentation[] = []
  let pendingNativeTools: AgentNativeToolPresentation[] = []
  let pendingActivityEventId: string | null = null
  const nativeTools: AgentNativeToolPresentation[] = []
  const flushTools = (): void => {
    if (pendingTools.length === 0 && pendingNativeTools.length === 0) return
    const tools = pendingTools
    const acpTools = pendingNativeTools
    const activityEventId = pendingActivityEventId
    pendingTools = []
    pendingNativeTools = []
    pendingActivityEventId = null
    const runId = tools[0]?.runId ?? acpTools[0]?.runId ?? null
    const terminal = terminalsByRunId.get(runId ?? '')
    const typedSummary = tools.length > 0 ? summarizeAgentActivity(tools) : null
    const nativeSummary =
      acpTools.length === 0
        ? null
        : acpTools.length === 1
          ? `Harness · ${acpTools[0]?.label ?? 'activity'}`
          : 'Harness activity'
    const startTimestamps = [
      ...tools.map((tool) => tool.call.timestamp),
      ...acpTools.map((tool) => tool.startTimestamp)
    ]
    const endTimestamps = [
      ...tools.map((tool) => tool.call.timestamp + tool.durationMs),
      ...acpTools.map((tool) => tool.startTimestamp + tool.durationMs)
    ]
    items.push({
      type: 'activity',
      id: `activity-${activityEventId ?? items.length}`,
      runId,
      tools,
      nativeTools: acpTools,
      status: combinedActivityStatus(tools, acpTools, terminal?.status),
      summary: [typedSummary, nativeSummary].filter(Boolean).join(', '),
      durationMs: Math.max(0, Math.max(...endTimestamps) - Math.min(...startTimestamps)),
      failedCount:
        failedAgentToolCount(tools) + acpTools.filter((tool) => tool.status === 'failed').length,
      citations: dedupeCitationDisplays(
        tools.flatMap((tool) =>
          tool.result === null ? [] : citationDisplaysForToolResult(tool.result)
        )
      )
    })
  }
  const queueNativeTool = (tool: AgentNativeToolPresentation): void => {
    const pendingRunId = pendingTools[0]?.runId ?? pendingNativeTools[0]?.runId ?? null
    if (pendingRunId !== tool.runId) flushTools()
    if (pendingActivityEventId === null) pendingActivityEventId = tool.eventId
    pendingNativeTools.push(tool)
    nativeTools.push(tool)
  }

  for (const event of orderedEvents) {
    if (event.type === 'user_message') {
      const parsed = agentUserMessagePayloadSchema.safeParse(event.payload)
      if (!parsed.success) {
        historicalDiagnostics.push(event)
        continue
      }
      flushTools()
      if (
        parsed.data.presentation?.kind === 'approval_continuation' ||
        parsed.data.presentation?.kind === 'clarification_answer'
      )
        continue
      items.push({
        type: 'message',
        role: 'user',
        id: event.agentEventId,
        runId: event.agentRunId,
        payload:
          parsed.data.presentation?.kind === 'review_feedback'
            ? { ...parsed.data, content: parsed.data.presentation.displayContent }
            : parsed.data
      })
      continue
    }
    if (event.type === 'assistant_message') {
      const parsed = agentAssistantMessagePayloadSchema.safeParse(event.payload)
      if (!parsed.success) {
        historicalDiagnostics.push(event)
        continue
      }
      if (!event.inheritedFrom) providerMetadata = parsed.data.metadata
      if (parsed.data.content.trim().length === 0) continue
      flushTools()
      const count = (messageCounts.get(event.agentRunId ?? '') ?? 0) + 1
      messageCounts.set(event.agentRunId ?? '', count)
      lastAssistantContentByRun.set(event.agentRunId ?? '', parsed.data.content)
      items.push({
        type: 'message',
        role: 'assistant',
        streaming: false,
        eventId: event.agentEventId,
        sequence: event.sequence,
        forkable:
          event.forkable ||
          (parsed.data.stopReason === 'stop' &&
            !parsed.data.interrupted &&
            runsById.get(event.agentRunId ?? '')?.status === 'completed'),
        id:
          event.agentRunId === null ? event.agentEventId : `assistant-${event.agentRunId}-${count}`,
        runId: event.agentRunId,
        payload: parsed.data
      })
      continue
    }
    if (event.type === 'tool_call') {
      const parsed = agentToolCallPayloadSchema.safeParse(event.payload)
      if (!parsed.success) {
        historicalDiagnostics.push(event)
        continue
      }
      const toolKey = `${event.agentRunId}:${parsed.data.toolCallId}`
      if (toolsById.has(toolKey)) continue
      const tool = presentAgentTool({
        eventId: event.agentEventId,
        runId: event.agentRunId,
        call: parsed.data,
        result: results.get(`${event.agentRunId}:${parsed.data.toolCallId}`) ?? null,
        durationMs: toolDurationMs(
          parsed.data.timestamp,
          toolEndTimestamp(event, parsed.data.toolCallId, results, orderedEvents, runsById, now)
        ),
        stopped:
          results.get(`${event.agentRunId}:${parsed.data.toolCallId}`) === undefined &&
          event.agentRunId !== null &&
          (terminalsByRunId.has(event.agentRunId) ||
            (runsById.has(event.agentRunId) &&
              runsById.get(event.agentRunId)?.status !== 'running'))
      })
      toolsById.set(toolKey, tool)
      const pendingRunId = pendingTools[0]?.runId ?? pendingNativeTools[0]?.runId ?? null
      if (pendingRunId !== tool.runId) flushTools()
      if (tool.kind === 'question') {
        flushTools()
        if (tool.status !== 'running') {
          const args = askUserArgsSchema.safeParse(tool.call.args)
          const result = askUserResultSchema.safeParse(tool.result?.result)
          const answers = new Map(
            result.success ? result.data.answers.map((answer) => [answer.questionId, answer]) : []
          )
          items.push({
            type: 'question',
            id: event.agentEventId,
            tool,
            questions: args.success
              ? args.data.questions.map((question) => ({
                  id: question.id,
                  question: question.question,
                  answer: answers.get(question.id)
                }))
              : []
          })
        }
        continue
      }
      if (tool.kind === 'change') {
        flushTools()
        const proposal =
          proposalsByToolCall.get(`${event.agentRunId}:${parsed.data.toolCallId}`) ?? null
        items.push({
          type: 'change',
          id: event.agentEventId,
          tool,
          proposal,
          pending: proposal?.status === 'pending',
          failureMessage:
            proposal?.status === 'conflicted'
              ? `This proposal conflicts with the latest section. ${proposal.rejectedReason ?? ''}`.trim()
              : proposal?.status === 'failed'
                ? (proposal.rejectedReason ?? 'The proposed change failed.')
                : null,
          outdated: proposal !== null && isSectionProposalOutdated(proposal, currentRevisionIds),
          canUndo:
            proposal?.status === 'applied' &&
            (proposal.kind === 'section_patch' || proposal.kind === 'generated_image_insert'),
          summary:
            proposal?.payload.preview.summary ??
            tool.result?.error?.message ??
            (tool.status === 'running'
              ? 'Preparing a reviewable proposal…'
              : tool.status === 'stopped'
                ? 'Proposal preparation stopped'
                : 'No reviewable proposal is available'),
          citations: []
        })
      } else if (tool.internal) {
        if (tool.status === 'error' || tool.status === 'stopped') {
          flushTools()
          items.push({ type: 'notice', kind: 'tool', id: event.agentEventId, tool })
        }
      } else {
        if (pendingActivityEventId === null) pendingActivityEventId = event.agentEventId
        pendingTools.push(tool)
      }
      continue
    }
    if (event.type === 'acp_progress') {
      const parsed = acpProgressPayloadSchema.safeParse(event.payload)
      if (!parsed.success) {
        historicalDiagnostics.push(event)
        continue
      }
      if (parsed.data.kind === 'tool') {
        const progress = acpProgress.tools.get(event.agentEventId)
        if (progress === undefined) continue
        historicalDiagnostics.push(event)
        if (acpProgress.confirmedToolKeys.has(progress.key)) continue
        queueNativeTool(presentNativeTool(progress))
        continue
      }
      const harness = acpProgress.harness.get(event.agentEventId)
      if (harness === undefined) continue
      flushTools()
      const payload = harness.latest.payload
      const runId = harness.latest.event.agentRunId
      if (payload.kind === 'compaction') {
        items.push({
          type: 'compaction',
          state: 'harness',
          id: `acp-compaction-${runId ?? ''}-${payload.compactionId}`,
          runId,
          event: harness.first.event,
          payload
        })
      } else if (
        payload.kind === 'plan' ||
        payload.kind === 'thought' ||
        payload.kind === 'notice'
      ) {
        const id =
          payload.kind === 'plan'
            ? `acp-plan-${runId ?? ''}-${payload.planId ?? 'default'}`
            : payload.kind === 'thought'
              ? `acp-thought-${runId ?? ''}-${payload.messageId ?? harness.first.event.agentEventId}`
              : harness.first.event.agentEventId
        items.push({
          type: 'notice',
          kind: 'harness',
          id,
          runId,
          event: harness.first.event,
          payload
        })
      }
      continue
    }
    if (event.type === 'tool_preflight_failed') {
      flushTools()
      const diagnostic = agentToolPreflightDiagnosticSchema.safeParse(event.payload.diagnostic)
      items.push({
        type: 'notice',
        kind: 'preflight',
        id: event.agentEventId,
        failure: {
          toolName:
            typeof event.payload.requestedToolName === 'string'
              ? event.payload.requestedToolName.slice(0, 256)
              : 'unknown tool',
          code: diagnostic.success ? diagnostic.data.code : 'preparation_failed',
          message: diagnostic.success
            ? diagnostic.data.message
            : 'Tool preparation failed before Main dispatch. Open Details for the historical diagnostic.',
          ...(diagnostic.success && diagnostic.data.details !== undefined
            ? { details: diagnostic.data.details }
            : {}),
          paths: diagnostic.success ? diagnostic.data.paths : [],
          durationMs:
            typeof event.payload.durationMs === 'number' && event.payload.durationMs >= 0
              ? event.payload.durationMs
              : 0
        }
      })
      continue
    }
    if (event.type === 'approval_decision') {
      const parsed = agentApprovalDecisionPayloadSchema.safeParse(event.payload)
      if (!parsed.success) {
        historicalDiagnostics.push(event)
        continue
      }
      flushTools()
      if (
        parsed.data.decision === 'rejected' &&
        parsed.data.continueRequested &&
        orderedEvents.some((candidate) => {
          if (candidate.sequence <= event.sequence || candidate.type !== 'user_message')
            return false
          const message = agentUserMessagePayloadSchema.safeParse(candidate.payload)
          return message.success && message.data.presentation?.kind === 'review_feedback'
        })
      ) {
        continue
      }
      const previous = items.at(-1)
      if (
        previous?.type === 'notice' &&
        previous.kind === 'approval' &&
        previous.payload.proposalId === parsed.data.proposalId &&
        previous.payload.decision === parsed.data.decision
      ) {
        items[items.length - 1] = {
          type: 'notice',
          kind: 'approval',
          id: event.agentEventId,
          payload: {
            ...parsed.data,
            continueRequested: previous.payload.continueRequested || parsed.data.continueRequested
          }
        }
      } else {
        items.push({
          type: 'notice',
          kind: 'approval',
          id: event.agentEventId,
          payload: parsed.data
        })
      }
      continue
    }
    if (event.type === 'run_interrupted' || event.type === 'run_completed') {
      flushTools()
      const run = event.agentRunId === null ? undefined : runsById.get(event.agentRunId)
      items.push({
        type: 'notice',
        kind: 'terminal',
        id: event.agentEventId,
        terminal: terminalFromEvent(event as AgentTerminalEvent, run, orderedEvents, now)
      })
      continue
    }
    if (event.type === 'compaction_summary') {
      const parsed = agentCompactionSummaryPayloadSchema.safeParse(event.payload)
      if (!parsed.success) {
        historicalDiagnostics.push(event)
        continue
      }
      const checkpoint = parsed.data
      if (
        'finalStep' in checkpoint &&
        !checkpoint.finalStep &&
        items.some(
          (item) =>
            item.type === 'compaction' &&
            item.state === 'running' &&
            item.payload.compactionId === checkpoint.compactionId
        )
      ) {
        historicalDiagnostics.push(event)
        continue
      }
      flushTools()
      items.push({
        type: 'compaction',
        state: 'complete',
        id:
          'compactionId' in parsed.data
            ? `compaction-${parsed.data.compactionId}`
            : event.agentEventId,
        payload: parsed.data
      })
      continue
    }
    if (event.type === 'compaction_started') {
      const parsed = agentCompactionStartedPayloadSchema.safeParse(event.payload)
      if (!parsed.success) {
        historicalDiagnostics.push(event)
        continue
      }
      flushTools()
      if ((settledCompactionSequences.get(parsed.data.compactionId) ?? 0) > event.sequence) continue
      items.push({
        type: 'compaction',
        state: 'running',
        id: `compaction-${parsed.data.compactionId}`,
        payload: parsed.data
      })
      continue
    }
    if (event.type === 'compaction_failed') {
      if (event.sequence < latestSuccessfulCompactionSequence) continue
      const parsed = agentCompactionFailedPayloadSchema.safeParse(event.payload)
      if (!parsed.success) {
        historicalDiagnostics.push(event)
        continue
      }
      flushTools()
      items.push({
        type: 'compaction',
        state: 'error',
        id: `compaction-${parsed.data.compactionId}`,
        payload: parsed.data
      })
      continue
    }
    if (event.type === 'tool_attempted' || event.type === 'model_retry')
      historicalDiagnostics.push(event)
  }
  flushTools()
  for (const [runId, content] of Object.entries(streaming)) {
    if (
      !content.trim() ||
      terminalsByRunId.has(runId) ||
      (runsById.has(runId) && runsById.get(runId)?.status !== 'running') ||
      // A history reload can deliver the durable message before its live settle event.
      lastAssistantContentByRun.get(runId) === content
    )
      continue
    items.push({
      type: 'message',
      role: 'assistant',
      id: `assistant-${runId}-${(messageCounts.get(runId) ?? 0) + 1}`,
      runId,
      payload: { content, interrupted: false },
      streaming: true
    })
  }
  const tools = [...toolsById.values()]
  const citationsById = new Map(
    dedupeCitationDisplays(tools.flatMap((tool) => tool.citations)).map((citation) => [
      citation.citationId,
      citation
    ])
  )
  const eventById = new Map(orderedEvents.map((event) => [event.agentEventId, event]))
  const timeline: AgentTimelineItem[] = items
    .filter((item, index) => {
      if (item.type === 'notice' && item.kind === 'terminal')
        return item.terminal.status !== 'completed' && item.terminal.outcome !== 'awaiting_review'
      if (item.type === 'compaction') {
        // Keep one lifecycle row. Historical rolling checkpoints do not settle a live start.
        return !items
          .slice(index + 1)
          .some((next) => next.type === 'compaction' && next.id === item.id)
      }
      return true
    })
    .map((item) => {
      const runId =
        'runId' in item
          ? item.runId
          : 'tool' in item
            ? item.tool.runId
            : (eventById.get(item.id)?.agentRunId ?? null)
      if (item.type === 'change' && item.proposal !== null) {
        item.citations = item.proposal.payload.preview.citedSources.map(
          (source) =>
            citationsById.get(source.citationId) ?? {
              citationId: source.citationId,
              title: source.citationId
            }
        )
      }
      return {
        ...item,
        runId,
        defaultOpen:
          item.type === 'activity'
            ? agentActivityDefaultOpen(item.status)
            : item.type === 'change' && item.pending
      }
    })
  for (const terminal of terminalsByRunId.values()) {
    if (terminal.runId === null) continue
    const item =
      timeline.findLast(
        (candidate) =>
          candidate.runId === terminal.runId &&
          candidate.type === 'message' &&
          candidate.role === 'assistant'
      ) ?? timeline.findLast((candidate) => candidate.runId === terminal.runId)
    if (item !== undefined && terminal.status === 'completed')
      item.runDurationMs = terminal.durationMs
  }
  const current = tools.findLast((tool) => tool.runId === activeRunId && tool.status === 'running')
  const currentNative = nativeTools.findLast(
    (tool) =>
      tool.runId === activeRunId && (tool.status === 'pending' || tool.status === 'in_progress')
  )
  return {
    timeline,
    tools,
    citationsById,
    currentActivity: current?.label ?? currentNative?.label ?? null,
    currentVisual: current?.visual ?? 'working',
    providerMetadata,
    historicalDiagnostics,
    applicationOutcome: projectApplicationOutcome(visibleProposals)
  }
}

function proposalOrder(left: MutationProposalRecord, right: MutationProposalRecord): number {
  return left.createdAt === right.createdAt
    ? left.proposalId.localeCompare(right.proposalId)
    : left.createdAt.localeCompare(right.createdAt)
}

function projectApplicationOutcome(
  proposals: readonly MutationProposalRecord[]
): AgentApplicationOutcome | null {
  const latest = [...proposals].sort(proposalOrder).at(-1)
  if (latest === undefined) return null
  const runProposals = proposals.filter((proposal) => proposal.agentRunId === latest.agentRunId)
  const pending = runProposals.filter((proposal) => proposal.status === 'pending')
  const generating = runProposals.filter((proposal) => proposal.status === 'generating')
  const saved = runProposals.filter(
    (proposal) => proposal.status === 'applied' || proposal.status === 'approved'
  )
  const noChange = runProposals.filter((proposal) => proposal.status === 'satisfied')
  const rejected = runProposals.filter((proposal) => proposal.status === 'rejected')
  const failed = runProposals.filter((proposal) => proposal.status === 'failed')
  const conflict = runProposals.filter((proposal) => proposal.status === 'conflicted')
  const undone = runProposals.filter((proposal) => proposal.status === 'undone')
  const superseded = runProposals.filter((proposal) => proposal.status === 'superseded')
  const unappliedCount = failed.length + conflict.length + rejected.length

  let kind: AgentApplicationOutcomeKind
  let relevant: MutationProposalRecord[]
  if (pending.length > 0) {
    kind = 'awaiting_review'
    relevant = pending
  } else if (generating.length > 0) {
    kind = 'generating'
    relevant = generating
  } else if (saved.length > 0) {
    kind = unappliedCount > 0 ? 'mixed' : 'applied'
    relevant = saved
  } else if (noChange.length > 0) {
    kind = 'no_change'
    relevant = noChange
  } else if (undone.length > 0) {
    kind = 'undone'
    relevant = undone
  } else if (conflict.length > 0) {
    kind = 'conflict'
    relevant = conflict
  } else if (failed.length > 0) {
    kind = 'failed'
    relevant = failed
  } else if (rejected.length > 0) {
    kind = 'rejected'
    relevant = rejected
  } else if (superseded.length > 0) {
    kind = 'superseded'
    relevant = superseded
  } else {
    return null
  }

  const scopes = new Map<string, AgentApplicationOutcomeScope>()
  for (const proposal of relevant) {
    for (const scope of applicationScopesForProposal(proposal)) {
      scopes.set(applicationScopeKey(scope), scope)
    }
  }
  return {
    kind,
    scopes: [...scopes.values()],
    proposalIds: relevant.map((proposal) => proposal.proposalId),
    savedCount: saved.length,
    unappliedCount
  }
}

function applicationScopesForProposal(
  proposal: MutationProposalRecord
): AgentApplicationOutcomeScope[] {
  const preview = proposal.payload.preview
  const presentation = preview.presentation
  if (proposal.payload.kind === 'brief_update') {
    return [presentation?.kind === 'writing_rules' ? { kind: 'writing_rules' } : { kind: 'brief' }]
  }
  if (proposal.payload.kind === 'outline_patch') {
    if (presentation?.kind === 'outline_operations') {
      const scopes: AgentApplicationOutcomeScope[] = presentation.operations.map((operation) => {
        if (operation.type === 'create') {
          return { kind: 'outline', title: operation.section.title, created: true }
        }
        if (operation.type === 'update' || operation.type === 'move') {
          return { kind: 'outline', title: operation.title, created: false }
        }
        return { kind: 'outline', title: operation.section.title, created: false }
      })
      if (scopes.length > 0) return scopes
    }
    const sectionId = preview.affectedSectionIds[0]
    return [
      sectionId === undefined
        ? { kind: 'outline', title: null, created: false }
        : { kind: 'section', sectionId, title: null }
    ]
  }
  return [{ kind: 'section', sectionId: proposal.payload.mutation.sectionId, title: null }]
}

function applicationScopeKey(scope: AgentApplicationOutcomeScope): string {
  if (scope.kind === 'section') return `section:${scope.sectionId}`
  if (scope.kind === 'outline')
    return `outline:${scope.created ? 'create' : 'entry'}:${scope.title ?? ''}`
  return scope.kind
}

function clipApplicationScopeTitle(title: string): string | null {
  const trimmed = title.trim()
  if (trimmed.length === 0) return null
  return trimmed.length <= 160 ? trimmed : `${trimmed.slice(0, 159)}…`
}

function formatApplicationOutcomeScope(
  scope: AgentApplicationOutcomeScope,
  sectionTitles: Readonly<Record<string, string>>
): string {
  if (scope.kind === 'brief') return 'the project brief'
  if (scope.kind === 'writing_rules') return 'the Writing Rules'
  if (scope.kind === 'outline') {
    const title = scope.title === null ? null : clipApplicationScopeTitle(scope.title)
    if (title === null) return 'the outline'
    return scope.created ? `the new section “${title}”` : `the outline entry “${title}”`
  }
  const title =
    scope.title === null
      ? (sectionTitles[scope.sectionId] ?? null)
      : clipApplicationScopeTitle(scope.title)
  return title === null ? 'a manuscript section' : `section “${title}”`
}

function formatApplicationOutcomeScopes(
  scopes: readonly AgentApplicationOutcomeScope[],
  sectionTitles: Readonly<Record<string, string>>
): string {
  const resolvedSectionTitles = new Set(
    scopes.flatMap((scope) => {
      if (scope.kind !== 'section') return []
      const title = scope.title ?? sectionTitles[scope.sectionId]
      return title === undefined || title === null ? [] : [title.trim()]
    })
  )
  const distinctScopes = scopes.filter((scope) => {
    if (scope.kind !== 'outline' || scope.title === null) return true
    return !resolvedSectionTitles.has(scope.title.trim())
  })
  const labels = [
    ...new Set(distinctScopes.map((scope) => formatApplicationOutcomeScope(scope, sectionTitles)))
  ]
  if (labels.length === 0) return 'the manuscript'
  if (labels.length === 1) return labels[0] ?? 'the manuscript'
  if (labels.length <= 3) {
    return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`
  }
  return `${labels[0]}, ${labels[1]}, and ${labels.length - 2} more`
}

/**
 * Application-owned copy for a durable proposal outcome. It never claims that a
 * tool succeeded; only proposal status and the resolved manuscript scope decide
 * whether anything was saved or still needs review.
 */
export function agentApplicationOutcomeText(
  outcome: AgentApplicationOutcome,
  sectionTitles: Readonly<Record<string, string>>
): AgentApplicationOutcomeText {
  const scope = formatApplicationOutcomeScopes(outcome.scopes, sectionTitles)
  switch (outcome.kind) {
    case 'awaiting_review':
      return {
        message:
          outcome.savedCount > 0
            ? `WriteLLM saved an earlier reviewed change, and a further change to ${scope} is waiting for your review.`
            : `WriteLLM prepared a reviewable change to ${scope}. It is waiting for your review; nothing has been saved yet.`,
        remainingAction: 'Review the proposal to apply it, request changes, or reject it.'
      }
    case 'generating':
      return {
        message: `WriteLLM is generating an image for ${scope}. Review will follow when it is ready.`,
        remainingAction: 'Wait for image generation to finish.'
      }
    case 'applied':
      return {
        message: `WriteLLM saved the reviewed change to ${scope}.`,
        remainingAction: 'No further action is needed.'
      }
    case 'mixed':
      return {
        message: `WriteLLM saved the reviewed change to ${scope}; ${outcome.unappliedCount} other ${outcome.unappliedCount === 1 ? 'proposal' : 'proposals'} could not be applied.`,
        remainingAction: 'Review the conversation or send a new instruction.'
      }
    case 'no_change':
      return {
        message: `WriteLLM found that ${scope} already contains the proposed change, so nothing new was saved.`,
        remainingAction: 'No further action is needed.'
      }
    case 'rejected':
      return {
        message: `WriteLLM's proposed change to ${scope} was rejected, so nothing was saved.`,
        remainingAction: 'Request changes or send a new instruction.'
      }
    case 'failed':
      return {
        message: `WriteLLM could not complete the proposed change to ${scope}; nothing was saved.`,
        remainingAction: 'Check Details or try again.'
      }
    case 'conflict':
      return {
        message: `WriteLLM could not save the proposed change to ${scope} because it no longer matches the latest section; nothing was saved.`,
        remainingAction: 'Review the latest section and try again.'
      }
    case 'undone':
      return {
        message: `WriteLLM reverted the saved change to ${scope}, restoring the previous revision.`,
        remainingAction: 'No further action is needed.'
      }
    case 'superseded':
      return {
        message: `WriteLLM's earlier proposal for ${scope} was replaced by a newer proposal.`,
        remainingAction: 'Review the latest proposal.'
      }
  }
}

export function agentReviewState(
  runId: string | null,
  proposals: MutationProposalRecord[]
): AgentReviewState {
  const statuses = proposals
    .filter((proposal) => proposal.agentRunId === runId)
    .map((proposal) => proposal.status)
  if (statuses.some((status) => status === 'pending' || status === 'generating')) return 'waiting'

  const resolved = new Set<AgentReviewState>()
  for (const status of statuses) {
    if (status === 'applied' || status === 'approved' || status === 'satisfied') {
      resolved.add('approved')
    } else if (status === 'rejected') {
      resolved.add('rejected')
    } else if (status === 'failed' || status === 'conflicted') {
      resolved.add('failed')
    } else if (status === 'undone') {
      resolved.add('undone')
    }
  }
  if (resolved.size === 0) return 'waiting'
  if (resolved.size > 1) return 'resolved'
  return [...resolved][0] ?? 'resolved'
}

export function agentTimelineScrollAnchorIndex(timeline: AgentTimelineItem[]): number {
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const item = timeline[index]
    if (item?.type === 'question' && item.tool.result === null) return index
    if (
      item?.type === 'change' &&
      (item.proposal?.status === 'pending' || item.proposal?.status === 'generating')
    ) {
      return index
    }
  }
  return timeline.length - 1
}

export function isSectionProposalOutdated(
  proposal: MutationProposalRecord,
  currentRevisionIds: Readonly<Record<string, string>>
): boolean {
  if (
    proposal.status !== 'pending' ||
    (proposal.payload.kind !== 'section_patch' &&
      proposal.payload.kind !== 'generated_image_insert')
  )
    return false
  const mutation = proposal.payload.mutation
  return currentRevisionIds[mutation.sectionId] !== mutation.baseRevisionId
}

export function buildWritingTaskChangeSet(input: {
  taskId: string
  proposals: MutationProposalRecord[]
  currentRevisionIds: Readonly<Record<string, string>>
  sectionTitles: Readonly<Record<string, string>>
  stepTitles?: Readonly<Record<string, string>>
}): WritingTaskChangeSet {
  const proposals = input.proposals
    .filter((proposal) => proposal.writingTaskId === input.taskId)
    .sort((left, right) =>
      left.createdAt === right.createdAt
        ? left.proposalId.localeCompare(right.proposalId)
        : left.createdAt.localeCompare(right.createdAt)
    )
  const replacements = new Map<string, MutationProposalRecord>()
  for (const proposal of proposals) {
    if (proposal.replacesProposalId !== null)
      replacements.set(proposal.replacesProposalId, proposal)
  }
  const reviewTarget = (proposal: MutationProposalRecord): string => {
    const seen = new Set<string>()
    let current = proposal
    while (!seen.has(current.proposalId)) {
      seen.add(current.proposalId)
      const replacement = replacements.get(current.proposalId)
      if (replacement === undefined) break
      current = replacement
    }
    return current.proposalId
  }
  const statusCounts: WritingTaskChangeSet['statusCounts'] = {}
  const groups = new Map<string, WritingTaskChangeSetGroup>()
  let staleCount = 0
  for (const proposal of proposals) {
    statusCounts[proposal.status] = (statusCounts[proposal.status] ?? 0) + 1
    const stale = isSectionProposalOutdated(proposal, input.currentRevisionIds)
    if (stale) staleCount += 1
    const group = changeSetGroup(proposal, input.sectionTitles)
    const current = groups.get(group.key) ?? { ...group, entries: [] }
    current.entries.push({
      proposal,
      stale,
      reviewProposalId: reviewTarget(proposal),
      stepTitle:
        proposal.writingTaskStepId === null
          ? null
          : (input.stepTitles?.[proposal.writingTaskStepId] ?? null)
    })
    groups.set(group.key, current)
  }
  return {
    proposalCount: proposals.length,
    staleCount,
    statusCounts,
    groups: [...groups.values()].sort((left, right) => left.key.localeCompare(right.key))
  }
}

function changeSetGroup(
  proposal: MutationProposalRecord,
  sectionTitles: Readonly<Record<string, string>>
): Pick<WritingTaskChangeSetGroup, 'key' | 'label'> {
  if (proposal.kind === 'brief_update') return { key: '0:brief', label: 'Project brief' }
  if (proposal.kind === 'outline_patch') return { key: '1:outline', label: 'Outline' }
  const sectionId = proposal.payload.preview.affectedSectionIds[0]
  if (sectionId === undefined) return { key: '2:section:unknown', label: 'Manuscript section' }
  return {
    key: `2:section:${sectionId}`,
    label: sectionTitles[sectionId] ?? `Section ${sectionId.slice(0, 8)}`
  }
}

function combinedActivityStatus(
  tools: AgentToolActivity[],
  nativeTools: AgentNativeToolPresentation[],
  terminalStatus?: AgentRunTerminal['status']
): AgentActivityStatus {
  const failedCount =
    failedAgentToolCount(tools) + nativeTools.filter((tool) => tool.status === 'failed').length
  if (failedCount > 0) {
    return failedCount === tools.length + nativeTools.length ? 'error' : 'partial'
  }
  const nativeStopped = nativeTools.some(
    (tool) =>
      tool.status === 'cancelled' ||
      (terminalStatus !== undefined && (tool.status === 'pending' || tool.status === 'in_progress'))
  )
  if (
    nativeStopped ||
    tools.some((tool) => toolWasStopped(tool)) ||
    (terminalStatus !== undefined && tools.some((tool) => tool.result === null))
  ) {
    return 'stopped'
  }
  if (
    tools.some((tool) => tool.result === null) ||
    nativeTools.some((tool) => tool.status === 'pending' || tool.status === 'in_progress')
  ) {
    return 'running'
  }
  return 'complete'
}

export function activityStatus(
  tools: AgentToolActivity[],
  terminalStatus?: AgentRunTerminal['status']
): AgentActivityStatus {
  const failedCount = failedAgentToolCount(tools)
  if (failedCount > 0) return failedCount === tools.length ? 'error' : 'partial'
  if (
    tools.some((tool) => toolWasStopped(tool)) ||
    (terminalStatus !== undefined && tools.some((tool) => tool.result === null))
  )
    return 'stopped'
  if (tools.some((tool) => tool.result === null)) return 'running'
  return 'complete'
}

export function failedAgentToolCount(tools: AgentToolActivity[]): number {
  return tools.filter((tool) => tool.result?.isError === true && !toolWasStopped(tool)).length
}

export function toolDurationMs(startTimestamp: number, endTimestamp: number | undefined): number {
  if (endTimestamp === undefined) return 0
  if (!Number.isFinite(startTimestamp) || !Number.isFinite(endTimestamp)) return 0
  return Math.max(0, endTimestamp - startTimestamp)
}

export function formatAgentDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1_000))
  const hours = Math.floor(totalSeconds / 3_600)
  const minutes = Math.floor((totalSeconds % 3_600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`
  return `${seconds}s`
}

export function agentTerminalLabel(code: string): string {
  switch (code) {
    case 'provider_timeout':
      return 'Provider request timed out'
    case 'provider_retries_exhausted':
      return 'Provider request failed after 5 attempts'
    case 'user_stopped':
      return 'Stopped by user'
    case 'project_closed':
      return 'Interrupted because project closed'
    case 'process_restarted':
      return 'Interrupted because the app restarted'
    case 'skill_route_failed':
      return 'Writing skill routing failed'
    case 'skill_prompt_budget_exceeded':
      return 'Writing skill exceeds the prompt budget'
    case 'skill_mention_ambiguous':
      return 'Writing skill name is ambiguous'
    case 'skill_mention_unavailable':
      return 'Requested writing skill is unavailable'
    case 'skill_mention_limit':
      return 'Too many writing skills were requested'
    case 'skill_request_unfulfilled':
      return 'Requested writing skill was not loaded'
    case 'compaction_failed':
      return 'Session compaction failed'
    case 'compaction_required':
      return 'Conversation could not be compacted safely'
    case 'compaction_run_too_large':
      return 'A conversation run is too large to summarize safely'
    case 'continuation_lost':
      return 'Tool continuation could not be resumed safely'
    case 'model_request_start_failed':
      return 'Model request could not be started'
    case 'agent_context_failed':
      return 'Agent context could not be built'
    case 'current_turn_too_large':
      return 'The request is too large for this model context'
    case 'context_overflow':
      return 'The model context limit was exceeded'
    case 'context_overflow_after_activity':
      return 'The model context limit was exceeded after work began'
    case 'tool_batch_context_exhausted':
      return 'Reading context was too large to continue safely'
    case 'run_failed':
      return 'Run failed'
    default:
      return 'Run interrupted'
  }
}

export function writingSkillDegradationLabel(run: AgentRunRecord | null): string | null {
  const snapshot = run?.skillSnapshot
  if (
    snapshot === undefined ||
    snapshot.mode !== 'explicit' ||
    snapshot.routingStatus !== 'degraded'
  ) {
    return null
  }
  const reason = (() => {
    switch (snapshot.safeError) {
      case 'skill_mention_ambiguous':
        return 'the requested name is ambiguous'
      case 'skill_mention_unavailable':
        return 'the requested Skill is unavailable'
      case 'skill_mention_limit':
        return 'too many Skills were requested'
      case 'skill_dependency_cycle':
        return 'its dependency graph contains a cycle'
      case 'skill_dependency_limit':
        return 'its dependency graph exceeds the limit'
      case 'skill_dependency_unavailable':
        return 'a required dependency is unavailable'
      case 'skill_prompt_budget_exceeded':
        return 'the complete Skill bundle does not fit the context budget'
      default:
        return 'the Skill bundle could not be prepared'
    }
  })()
  return `Writing Skill injection was skipped because ${reason}. The Agent continued without it.`
}

export function agentTerminalDetail(code: string): string | null {
  if (code === 'compaction_required') {
    return (
      'WriteLLM stopped before dropping an earlier user requirement. Retry Compact, choose a ' +
      'larger-context model, or continue in a new conversation with the requirements you still need.'
    )
  }
  if (code === 'compaction_run_too_large') {
    return (
      'One complete run exceeds the safe summary limit. Original history was preserved; ' +
      'start a new conversation and carry forward the requirements you still need.'
    )
  }
  if (code === 'continuation_lost') {
    return 'WriteLLM stopped instead of marking an authorized but unconsumed model request complete.'
  }
  if (code === 'tool_batch_context_exhausted') {
    return (
      'WriteLLM continued with a smaller read. Earlier confirmed changes remain; ' +
      'the remaining content was not force-edited. Continue with one section or a smaller range.'
    )
  }
  return null
}

function terminalFromEvent(
  event: AgentTerminalEvent,
  run: AgentRunRecord | undefined,
  events: AgentEventRecord[],
  now: number
): AgentRunTerminal {
  const outcome =
    event.payload.outcome === 'awaiting_review' ||
    (event.type === 'run_interrupted' && hasHistoricalReviewPause(event.agentRunId, events))
      ? 'awaiting_review'
      : 'finished'
  const status =
    outcome === 'awaiting_review'
      ? 'completed'
      : event.type === 'run_completed'
        ? 'completed'
        : terminalStatus(event.payload.status)
  const code =
    outcome === 'awaiting_review'
      ? 'awaiting_review'
      : typeof event.payload.code === 'string'
        ? event.payload.code
        : status
  const completedAt = run?.completedAt === null ? undefined : run?.completedAt
  const endTimestamp =
    completedAt === undefined ? Date.parse(event.createdAt) : Date.parse(completedAt)
  const startedAt = run?.startedAt ?? firstRunTimestamp(event.agentRunId, events)
  const eventDiagnostic = agentDiagnosticErrorSchema.safeParse(event.payload.diagnostic)
  const diagnostic = eventDiagnostic.success
    ? eventDiagnostic.data
    : (run?.errorDetails ?? undefined)
  return {
    runId: event.agentRunId,
    status,
    outcome,
    code,
    ...(diagnostic === undefined ? {} : { diagnostic }),
    durationMs: toolDurationMs(
      Date.parse(startedAt),
      Number.isNaN(endTimestamp) ? now : endTimestamp
    )
  }
}

function hasHistoricalReviewPause(runId: string | null, events: AgentEventRecord[]): boolean {
  return events.some((event) => {
    if (event.agentRunId !== runId || event.type !== 'tool_result') return false
    const parsed = agentToolResultPayloadSchema.safeParse(event.payload)
    if (!parsed.success || parsed.data.isError || parsed.data.result === null) return false
    const result = parsed.data.result
    return (
      typeof result === 'object' &&
      'continuation' in result &&
      result.continuation === 'pause_for_review'
    )
  })
}

function terminalStatus(value: unknown): 'interrupted' | 'failed' {
  return value === 'failed' ? 'failed' : 'interrupted'
}

function firstRunTimestamp(runId: string | null, events: AgentEventRecord[]): string {
  const timestamp = events.find((event) => event.agentRunId === runId)?.createdAt
  return timestamp ?? new Date(0).toISOString()
}

function terminalTimestamp(
  runId: string,
  events: AgentEventRecord[],
  runs: Map<string, AgentRunRecord>,
  now: number
): number {
  const run = runs.get(runId)
  if (run?.completedAt !== null && run?.completedAt !== undefined) {
    const timestamp = Date.parse(run.completedAt)
    if (!Number.isNaN(timestamp)) return timestamp
  }
  const terminal = events.find(
    (event) =>
      event.agentRunId === runId &&
      (event.type === 'run_interrupted' || event.type === 'run_completed')
  )
  const timestamp = terminal === undefined ? Number.NaN : Date.parse(terminal.createdAt)
  return Number.isNaN(timestamp) ? now : timestamp
}

function toolEndTimestamp(
  event: AgentEventRecord,
  toolCallId: string,
  results: Map<string, AgentToolResultPayload>,
  events: AgentEventRecord[],
  runs: Map<string, AgentRunRecord>,
  now: number
): number | undefined {
  const resultTimestamp = results.get(`${event.agentRunId}:${toolCallId}`)?.timestamp
  if (resultTimestamp !== undefined) return resultTimestamp
  if (event.agentRunId === null) return undefined
  return terminalTimestamp(event.agentRunId, events, runs, now)
}

export function agentActivityDefaultOpen(status: AgentActivityStatus): boolean {
  return status !== 'complete'
}

export function agentThinkingVisualState(input: {
  currentVisual: AgentThinkingVisualState
  workflowState: AgentSessionRecord['workflowState']
  choosingSkill: boolean
  hasStreamingRun: boolean
}): AgentThinkingVisualState {
  if (input.workflowState === 'generating') return 'shaping'
  if (input.workflowState === 'compacting' || input.hasStreamingRun) return 'composing'
  if (input.workflowState === 'awaiting_input' || input.choosingSkill) return 'connecting'
  return input.currentVisual
}

function dedupeCitationDisplays(citations: AgentCitationDisplay[]): AgentCitationDisplay[] {
  const deduped = new Map<string, AgentCitationDisplay>()
  for (const citation of citations) {
    const current = deduped.get(citation.citationId)
    if (current === undefined || current.title === current.citationId) {
      deduped.set(citation.citationId, citation)
    }
  }
  return [...deduped.values()]
}

export function findLatestPrompt(events: AgentEventRecord[]): string | null {
  for (const event of [...events].reverse()) {
    if (event.type !== 'user_message') continue
    const parsed = agentUserMessagePayloadSchema.safeParse(event.payload)
    if (!parsed.success || parsed.data.delivery !== 'prompt') continue
    if (parsed.data.presentation?.kind === 'approval_continuation') continue
    if (parsed.data.presentation?.kind === 'review_feedback') {
      return parsed.data.presentation.displayContent
    }
    if (parsed.data.presentation?.kind === 'quick_action') {
      return parsed.data.presentation.displayInstruction ?? parsed.data.presentation.selectedText
    }
    return parsed.data.content
  }
  return null
}

export function aggregateAgentUsage(
  events: AgentEventRecord[],
  runs: AgentRunRecord[] = []
): {
  inputTokens: number
  outputTokens: number
  retryCount: number
  skillRouteRequests: number
} {
  let inputTokens = 0
  let outputTokens = 0
  let retryCount = 0
  let skillRouteRequests = 0
  for (const event of events) {
    if (event.inheritedFrom || event.type !== 'assistant_message') continue
    const parsed = agentAssistantMessagePayloadSchema.safeParse(event.payload)
    if (!parsed.success) continue
    inputTokens += parsed.data.metadata.usage.inputTokens ?? 0
    outputTokens += parsed.data.metadata.usage.outputTokens ?? 0
    retryCount += parsed.data.metadata.retryCount
  }
  for (const run of runs) {
    if (run.skillRouteUsage === null) continue
    skillRouteRequests += 1
    inputTokens += run.skillRouteUsage.inputTokens ?? 0
    outputTokens += run.skillRouteUsage.outputTokens ?? 0
    retryCount += run.skillRouteUsage.retryCount
  }
  return { inputTokens, outputTokens, retryCount, skillRouteRequests }
}

export interface AgentContextSnapshot {
  agentRunId: string
  used: number
  estimated: boolean
  contextWindowTokens: number
  percent: number
  /** Optional native harness cost, preserved in its own currency. */
  cost?: {
    amount: number
    currency: string
  }
}

export function latestAgentContextSnapshot(
  events: AgentEventRecord[],
  runs: AgentRunRecord[],
  selection: AgentModelSelection | null
): AgentContextSnapshot | null {
  if (selection === null) return null
  for (const event of [...events].reverse()) {
    if (event.inheritedFrom || event.type !== 'assistant_message') continue
    const parsed = agentAssistantMessagePayloadSchema.safeParse(event.payload)
    if (!parsed.success) continue
    const metadata = parsed.data.metadata
    const providerUsed =
      metadata.usage.inputTokens === null
        ? null
        : metadata.usage.inputTokens + (metadata.usage.cacheReadTokens ?? 0)
    const used = metadata.contextTokensUsed ?? providerUsed
    if (used !== null) {
      const run = runs.find((candidate) => candidate.agentRunId === event.agentRunId)
      if (
        run === undefined ||
        run.providerPresetId !== selection.presetId ||
        run.modelId !== selection.modelId
      ) {
        return null
      }
      const contextWindowTokens = run.modelLimits.contextWindowTokens
      return {
        agentRunId: run.agentRunId,
        used,
        estimated: metadata.contextTokensEstimated ?? false,
        contextWindowTokens,
        percent: Math.min(100, Math.max(0, (used / contextWindowTokens) * 100))
      }
    }
  }
  return null
}

export interface AcpContextUsageInput {
  harness: AcpHarnessSelection
  selection: AcpModelSelection | null
  selectionStale?: boolean
}

function latestRunByActivity(runs: readonly AgentRunRecord[]): AgentRunRecord | null {
  return (
    [...runs]
      .sort((left, right) =>
        left.updatedAt === right.updatedAt
          ? left.startedAt.localeCompare(right.startedAt)
          : left.updatedAt.localeCompare(right.updatedAt)
      )
      .at(-1) ?? null
  )
}

function sameAcpModel(
  runModel: AcpModelSelection | null | undefined,
  selection: AcpModelSelection
): boolean {
  if (runModel === null || runModel === undefined) return false
  if (runModel.method === 'model' || selection.method === 'model') {
    return (
      runModel.method === 'model' &&
      selection.method === 'model' &&
      runModel.modelId === selection.modelId
    )
  }
  return (
    runModel.model.configId === selection.model.configId &&
    runModel.model.value === selection.model.value
  )
}

/**
 * ACP reports cumulative native session usage, not per-request provider usage. Only the
 * latest run of the active ACP harness may supply it, and its native size is authoritative.
 * A known different model, another harness, an older/foreign run, or inherited evidence is
 * hidden instead of borrowing a context window from it.
 */
export function latestAcpContextSnapshot(
  events: readonly AgentEventRecord[],
  runs: readonly AgentRunRecord[],
  input: AcpContextUsageInput
): AgentContextSnapshot | null {
  if (input.selectionStale === true) return null
  const run = latestRunByActivity(runs)
  if (run === null || run.harness.type !== 'acp' || run.harness.agent !== input.harness.agent) {
    return null
  }
  if (input.selection !== null && !sameAcpModel(run.acpModel, input.selection)) return null
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (
      event === undefined ||
      event.inheritedFrom ||
      event.type !== 'acp_progress' ||
      event.agentRunId !== run.agentRunId
    ) {
      continue
    }
    const parsed = acpProgressPayloadSchema.safeParse(event.payload)
    if (!parsed.success || parsed.data.kind !== 'usage') continue
    const usage = parsed.data
    if (usage.size <= 0) continue
    return {
      agentRunId: run.agentRunId,
      used: usage.used,
      estimated: false,
      contextWindowTokens: usage.size,
      percent: Math.min(100, Math.max(0, (usage.used / usage.size) * 100)),
      ...(usage.cost === undefined ? {} : { cost: { ...usage.cost } })
    }
  }
  return null
}

type AcpToolProgressEntry = {
  event: AgentEventRecord
  payload: Extract<AcpProgressPayload, { kind: 'tool' }>
}
type AcpToolProgressGroup = {
  key: string
  first: AcpToolProgressEntry
  latest: AcpToolProgressEntry
  typedToolName: string | null
}
type AcpHarnessProgressEntry = {
  event: AgentEventRecord
  payload: AgentHarnessNotice | AgentHarnessCompaction
}
type AcpHarnessProgressGroup = {
  first: AcpHarnessProgressEntry
  latest: AcpHarnessProgressEntry
}
type AcpDurableCall = {
  event: AgentEventRecord
  toolCallId: string
  isError: boolean | null
}

function indexAcpProgress(events: AgentEventRecord[]): {
  tools: ReadonlyMap<string, AcpToolProgressGroup>
  confirmedToolKeys: ReadonlySet<string>
  harness: ReadonlyMap<string, AcpHarnessProgressGroup>
} {
  const toolGroups = new Map<string, AcpToolProgressGroup>()
  const harnessLatest = new Map<string, AcpHarnessProgressGroup>()
  const updateHarness = (key: string, entry: AcpHarnessProgressEntry): void => {
    const previous = harnessLatest.get(key)
    harnessLatest.set(key, { first: previous?.first ?? entry, latest: entry })
  }
  for (const event of events) {
    const parsed = acpProgressPayloadSchema.safeParse(event.payload)
    if (!parsed.success) continue
    const payload = parsed.data
    const runId = event.agentRunId ?? ''
    switch (payload.kind) {
      case 'tool': {
        const key = `tool:${runId}:${payload.toolCallId}`
        const entry = { event, payload }
        const previous = toolGroups.get(key)
        toolGroups.set(key, {
          key,
          first: previous?.first ?? entry,
          latest: entry,
          typedToolName: acpTypedToolName(payload)
        })
        continue
      }
      case 'plan': {
        const key = `plan:${runId}:${payload.planId ?? ''}`
        if (payload.operation === 'remove') harnessLatest.delete(key)
        else updateHarness(key, { event, payload })
        continue
      }
      case 'compaction':
        updateHarness(`compaction:${runId}:${payload.compactionId}`, { event, payload })
        continue
      case 'thought': {
        const key = `thought:${runId}:${payload.messageId ?? ''}`
        const previous = harnessLatest.get(key)
        updateHarness(key, {
          event,
          payload: {
            ...payload,
            text:
              previous?.latest.payload.kind === 'thought'
                ? `${previous.latest.payload.text}${payload.text}`
                : payload.text
          }
        })
        continue
      }
      case 'notice':
        updateHarness(`notice:${event.agentEventId}`, { event, payload })
        continue
      case 'commands':
      case 'session_info':
      case 'usage':
        continue
    }
  }

  const confirmedToolKeys = new Set<string>()
  const nativeByType = new Map<string, AcpToolProgressGroup[]>()
  for (const group of toolGroups.values()) {
    if (group.typedToolName === null) continue
    const key = `${group.latest.event.agentRunId}:${group.typedToolName}`
    const groups = nativeByType.get(key) ?? []
    groups.push(group)
    nativeByType.set(key, groups)
  }
  const durableResults = new Map<string, boolean>()
  for (const event of events) {
    if (event.type !== 'tool_result') continue
    const parsed = agentToolResultPayloadSchema.safeParse(event.payload)
    if (parsed.success) {
      durableResults.set(`${event.agentRunId}:${parsed.data.toolCallId}`, parsed.data.isError)
    }
  }
  const durableByType = new Map<string, AcpDurableCall[]>()
  for (const event of events) {
    if (event.type !== 'tool_call') continue
    const parsed = agentToolCallPayloadSchema.safeParse(event.payload)
    if (!parsed.success) continue
    const key = `${event.agentRunId}:${parsed.data.toolName}`
    const calls = durableByType.get(key) ?? []
    calls.push({
      event,
      toolCallId: parsed.data.toolCallId,
      isError: durableResults.get(`${event.agentRunId}:${parsed.data.toolCallId}`) ?? null
    })
    durableByType.set(key, calls)
  }
  for (const [key, groups] of nativeByType) {
    const calls = [...(durableByType.get(key) ?? [])].sort(
      (left, right) => left.event.sequence - right.event.sequence
    )
    groups.sort((left, right) => left.first.event.sequence - right.first.event.sequence)
    for (const group of groups) {
      const exactIndex = calls.findIndex(
        (call) => call.toolCallId === group.latest.payload.toolCallId
      )
      if (exactIndex >= 0) {
        calls.splice(exactIndex, 1)
        confirmedToolKeys.add(group.key)
      }
    }
    // Prefer outcome-compatible groups before falling back to sequence-only
    // correlation. An early failed call must not consume a sibling's success.
    for (const requireMatchingOutcome of [true, false]) {
      for (const group of groups) {
        if (confirmedToolKeys.has(group.key)) continue
        const inFlight =
          group.latest.payload.status === 'pending' || group.latest.payload.status === 'in_progress'
        const candidateIndex = calls.findIndex((call) => {
          const inWindow = inFlight
            ? call.event.sequence >= group.first.event.sequence
            : call.event.sequence <= group.latest.event.sequence
          if (!inWindow) return false
          if (!requireMatchingOutcome) return true
          if (group.latest.payload.status === 'completed') return call.isError === false
          if (
            group.latest.payload.status === 'failed' ||
            group.latest.payload.status === 'cancelled'
          ) {
            return call.isError === true
          }
          return call.isError !== true
        })
        if (candidateIndex >= 0) {
          calls.splice(candidateIndex, 1)
          confirmedToolKeys.add(group.key)
        }
      }
    }
  }

  return {
    tools: new Map(
      [...toolGroups.values()].map((group) => [group.latest.event.agentEventId, group])
    ),
    confirmedToolKeys,
    harness: new Map(
      [...harnessLatest.values()].map((group) => [group.first.event.agentEventId, group])
    )
  }
}

function acpTypedToolName(payload: Extract<AcpProgressPayload, { kind: 'tool' }>): string | null {
  for (const candidate of [payload.name, payload.title]) {
    if (candidate === undefined) continue
    const value = candidate.trim()
    const stripped = value.startsWith('writellm_')
      ? value.slice('writellm_'.length)
      : value.startsWith('writellm:')
        ? value.slice('writellm:'.length).trim()
        : null
    if (stripped === null) continue
    const parsed = persistedAgentToolNameSchema.safeParse(stripped)
    if (parsed.success) return parsed.data
  }
  return null
}

function presentNativeTool(group: AcpToolProgressGroup): AgentNativeToolPresentation {
  const { first, latest, typedToolName } = group
  const statusLabel = {
    pending: 'Harness pending',
    in_progress: 'Harness running',
    completed: 'Harness reported complete',
    failed: 'Harness reported failed',
    cancelled: 'Harness cancelled'
  }[latest.payload.status]
  return {
    eventId: first.event.agentEventId,
    latestEventId: latest.event.agentEventId,
    runId: latest.event.agentRunId,
    toolCallId: latest.payload.toolCallId,
    label:
      typedToolName === null
        ? latest.payload.title || latest.payload.name || 'Harness tool'
        : humanizeNativeToolName(typedToolName),
    ...(latest.payload.toolKind === undefined ? {} : { toolKind: latest.payload.toolKind }),
    typedToolName,
    status: latest.payload.status,
    statusLabel,
    startTimestamp: first.payload.timestamp,
    durationMs: toolDurationMs(first.payload.timestamp, latest.payload.timestamp)
  }
}

function humanizeNativeToolName(name: string): string {
  const label = name.replaceAll('_', ' ')
  return label.length === 0 ? 'WriteLLM tool' : `${label[0]?.toLocaleUpperCase()}${label.slice(1)}`
}

export function toolCallFromEvent(event: AgentEventRecord) {
  return event.type === 'tool_call' ? agentToolCallPayloadSchema.safeParse(event.payload) : null
}
