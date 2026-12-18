import { completeModelCall, type ModelCallFinishedEvent } from './model-call-completion'
import {
  AgentRunCoordinator,
  type ActiveRun,
  type StartingRun,
  type ActiveCompaction,
  type PendingUserQuestion,
  type PendingFollowUpMessage
} from './session-run-coordinator'
import { AgentSessionCompactor } from './session-compactor'
import { AgentSessionTitles } from './session-titles'
import { AgentSessionQueries } from './session-queries'
import { manuscriptFormat } from '../manuscript/section-repository'
import { ToolContinuationRequests } from './tool-continuation-requests'
import {
  agentAttachmentIdsSchema,
  AGENT_IMAGES_MAX_BASE64,
  imageDataBytes,
  type AgentImageContent
} from '../../shared/contracts/agent-attachments'
import type { AgentAttachmentService } from './attachment-service'
import {
  assertMessageReplacement,
  commitMessageReplacement,
  type MessageReplacement
} from './message-replacement'
import { randomUUID } from 'node:crypto'
import {
  reconstructAgentDiagnosticError,
  serializeAgentDiagnosticError,
  agentDiagnosticSensitiveValues
} from '../../shared/agent-diagnostic-error'
import type { Logger } from 'pino'
import {
  AGENT_PENDING_MESSAGE_LIMIT,
  AGENT_PENDING_MESSAGE_MAX_BYTES,
  AGENT_EVENT_SCHEMA_VERSION,
  AGENT_RUNTIME_VERSION,
  agentAssistantMessagePayloadSchema,
  agentEditorContextSchema,
  agentHistorySchema,
  agentUserMessagePayloadSchema,
  type AgentAssistantMessagePayload,
  type AgentApprovalMode,
  type AgentCompactionTrigger,
  type AgentEditorContext,
  type AgentEventType,
  type AgentHistoryMessage,
  type AgentInteractionMode,
  type AgentRuntimeModel,
  type AgentRuntimeEvent,
  type AgentModelLimits,
  type AgentUserMessagePayload,
  type WritingToolGroup
} from '../../shared/contracts/agent'
import {
  agentMessageBudget,
  agentOutputLimit,
  agentRuntimeMessageBudget,
  estimateAgentTokens
} from '../../shared/agent-context-budget'
import { agentModelVisibleToolSpecs, agentToolEnvelope } from '../../shared/agent-tool-specs'
import {
  AGENT_LIVE_PARTIAL_MAX_BYTES,
  AGENT_EVENT_PAGE_LIMIT,
  agentProjectActivitySnapshotSchema,
  agentSessionRecordSchema,
  type AgentEventPage,
  type AgentEventRecord,
  type AgentProjectActivitySnapshot,
  type AgentRunRecord,
  type AgentSessionRecord
} from '../../shared/contracts/agent-ipc'
import {
  AGENT_TOOL_DESCRIPTORS,
  AGENT_TOOL_RESULT_SCHEMA_VERSION,
  agentToolCallPayloadSchema,
  agentToolResponseSchema,
  agentToolResultPayloadSchema,
  askUserResultSchema,
  type AskUserAnswer,
  type AskUserResult,
  type AgentToolRequest,
  type AgentToolResponse
} from '../../shared/contracts/agent-tools'
import {
  mutationProposalToolResultSchema,
  submitChangeResultSchema
} from '../../shared/contracts/agent-mutations'
import {
  agentThinkingLevelSchema,
  type AgentModelSelection,
  type ImageModelSelection,
  type AgentThinkingLevel,
  type ProviderConfig
} from '../../shared/contracts/providers'
import { skillRunSnapshotSchema, type SkillRunSnapshot } from '../../shared/contracts/skills'
import type { AgentRunInput, AgentRunResult } from '../../shared/contracts/model-runtime'
import { withLogContext } from '../observability/log-context'
import type { ProjectDatabase } from '../project/project-database'
import type { AgentSessionRunHandle, AgentSessionRuntime } from '../providers/gateways'
import { ModelRequestRepository } from '../providers/model-request-repository'
import {
  agentCredentialFromResolved,
  agentModelLimitsFromResolved,
  agentProviderConfigFromResolved,
  agentRuntimeModelFromResolved,
  clampResolvedAgentThinkingLevel,
  type AgentProviderCatalogService,
  type ResolvedAgentCatalogModel
} from '../providers/agent-provider-catalog'
import {
  SkillPromptBudgetError,
  MAX_SYSTEM_PROMPT_BYTES,
  type AgentContextBuilder,
  type WritingSnapshot
} from './context'
import { SKILL_COMPANION_NOTE } from './prompts/skill-companion'
import { formatPromptBlock } from './prompts/prompt-block'
import { SkillRouteError, type WritingSkillRuntime } from '../skills/skill-router'
import { AgentToolDomainError } from './tool-errors'
import type { WritingTaskService } from './writing-task-service'
import type { AgentToolExecutor } from './tools'
import type { AcpContextDelivery } from './acp-context'
import {
  buildSessionTitleContext,
  fallbackSessionTitle,
  isGenericSessionTitle
} from './session-title'
import { FALLBACK_AGENT_SYSTEM_PROMPT, TOOL_CONTINUATION_REQUEST } from './prompts/task-prompts'
import { AgentContextPlanner, AgentCurrentTurnTooLargeError } from './context-planner'
import { AgentTraceRepository } from './trace-repository'
import { loadContinuousRuntimeHistory } from './context-checkpoint'
import {
  pendingSkillSnapshot,
  insertEvent,
  fingerprint,
  emptyMetadata
} from './session-event-utils'
import {
  AgentRunCancellationError,
  AgentUserQuestionDeclinedError,
  AgentRunSetupError,
  AgentRunContextOverflowError,
  AgentCompactionRequiredError,
  AgentRunContinuationLostError,
  classifyRunFailure,
  compactionFailurePayload,
  isContextOverflowError,
  toolResponseCapability,
  toolErrorResponse,
  clarificationHistoryMessage,
  safeToolError,
  structuredToolError,
  submitResultFromOutcome
} from './session-run-errors'
import { truncateUtf8 } from './session-history'
import {
  extractToolProvenance,
  skillResultProjection,
  safeSkillActivityProjection
} from './session-projections'
import { authorizeAgentToolRequest } from './tool-request-policy'
import {
  acpModelCatalogSchema,
  acpModelSelectionAvailable,
  acpModelSelectionId,
  acpModelSelectionSchema,
  acpModelSelectionsSchema,
  harnessSelectionSchema,
  harnessSelectionLabel,
  snapshotAcpModelSelection,
  snapshotHarnessSelection,
  type AcpAgentId,
  type AcpModelCatalog,
  type AcpModelSelection,
  type AcpModelSelections,
  type AcpNativeModelCatalog,
  type HarnessSelection
} from '../../shared/contracts/acp-harness'
import type { AcpModelDiscovery } from './acp-model-catalog'
import type { AgentQuickActionId } from '../../shared/contracts/agent-quick-actions'

function skillPromptOverhead(): string {
  return `\n\n${SKILL_COMPANION_NOTE}\n\n${formatPromptBlock({
    tag: 'WRITING_SKILL_ENTRYPOINT',
    content: '',
    instructionSemantics: 'true'
  })}`
}

function citationRecoveryStateAfterToolResult(
  current: 'none' | 'searched' | 'expanded',
  toolName: AgentToolRequest['toolName'],
  data: unknown
): 'none' | 'searched' | 'expanded' {
  if (current === 'expanded' || data === null || typeof data !== 'object') return current
  const result = data as Record<string, unknown>
  if (
    toolName === 'read_citations' &&
    Array.isArray(result['citations']) &&
    result['citations'].length > 0
  ) {
    return 'expanded'
  }
  if (
    toolName === 'search_knowledge' &&
    Array.isArray(result['hits']) &&
    result['hits'].length > 0
  ) {
    return 'searched'
  }
  return current
}

export interface StartedAgentRun {
  agentRunId: string
  completion: Promise<void>
}

type ReservedRunInput = {
  agentSessionId: string
  prompt: string
  attachmentIds?: string[]
  editorContext: AgentEditorContext
  systemPrompt?: string
  maxOutputTokens?: number
  temperature?: number
  replacement?: MessageReplacement
  presentation?: AgentUserMessagePayload['presentation']
  interactionMode?: AgentInteractionMode
  harness: HarnessSelection
  acpSessionId?: string
  acpModel?: AcpModelSelection
  exactEditorSelection: boolean
  quickAction?: { action: AgentQuickActionId; selectedText: string }
  operationId: string
  agentRunId: string
  controller: AbortController
}

type QueueableRun = ActiveRun & { handle: AgentSessionRunHandle }

type QueuedUserMessage = Pick<AgentUserMessagePayload, 'content' | 'attachmentIds' | 'timestamp'>

type QueuedMessageDelivery = { modelRequestId: string } & (
  | { kind: 'steer'; message: QueuedUserMessage & { images: AgentImageContent[] } }
  | { kind: 'promote'; message: PendingFollowUpMessage; reservationId: string }
  | { kind: 'consume'; message: PendingFollowUpMessage; consumptionId: string }
)

type PreparedReservedRun = {
  active: ActiveRun
  automaticTitle: string | null
  reasoningModel: boolean
}

function traceCompletion(event: ModelCallFinishedEvent): {
  modelRequestId: string
  physicalAttemptCount: number
  httpStatus?: number
  ttftMs?: number
  totalDurationMs?: number
} {
  return {
    modelRequestId: event.modelRequestId,
    physicalAttemptCount: event.physicalAttemptCount ?? event.metadata.retryCount + 1,
    ...(event.httpStatus === undefined ? {} : { httpStatus: event.httpStatus }),
    ...(event.ttftMs === undefined ? {} : { ttftMs: event.ttftMs }),
    ...(event.totalDurationMs === undefined ? {} : { totalDurationMs: event.totalDurationMs })
  }
}

function acpCatalogModel(
  harness: Extract<HarnessSelection, { type: 'acp' }>,
  selection: AcpModelSelection,
  catalog: AcpNativeModelCatalog
): ResolvedAgentCatalogModel {
  const harnessLabel = harnessSelectionLabel(harness)
  const providerId = `acp:${harness.agent}`
  const modelId = acpModelSelectionId(selection)
  const modelLabel = catalog.models.find((option) => option.id === modelId)?.name ?? modelId
  const effortLabel =
    selection.method === 'config' && selection.effort !== undefined
      ? catalog.effortOptions.find((option) => option.id === selection.effort?.value)?.name
      : undefined
  const displayLabel = (
    effortLabel === undefined ? modelLabel : `${modelLabel} · ${effortLabel}`
  ).slice(0, 500)
  return {
    presetId: providerId,
    presetName: harnessLabel,
    providerId,
    timeoutMs: 120_000,
    model: {
      id: modelId,
      name: displayLabel,
      api: 'openai-completions',
      provider: providerId,
      baseUrl: 'https://acp.invalid/',
      reasoning: false,
      input: ['text', 'image'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 262_144,
      maxTokens: 32_768
    },
    auth: { auth: {}, source: 'Local ACP harness' }
  }
}

function storedAcpModelSelections(value: unknown): AcpModelSelections {
  if (value === undefined) throw new Error('Agent session does not exist')
  return acpModelSelectionsSchema.parse(value === null ? {} : JSON.parse(String(value)))
}

export interface AgentSessionServiceOptions {
  projectId: string
  projectSessionId: string
  database: ProjectDatabase
  attachments: AgentAttachmentService
  agentCatalog: Pick<AgentProviderCatalogService, 'resolve' | 'defaultSelection'>
  runtime: AgentSessionRuntime
  acpRuntime?: AgentSessionRuntime
  acpModels?: AcpModelDiscovery
  acpContext?: AcpContextDelivery
  contextBuilder: Pick<AgentContextBuilder, 'build'>
  skillRouter: Pick<WritingSkillRuntime, 'route'> &
    Partial<Pick<WritingSkillRuntime, 'displayNameForUri' | 'read'>>
  tools: AgentToolExecutor
  writingTasks: Pick<WritingTaskService, 'activeCorrelation' | 'getView'>
  log: Pick<Logger, 'info' | 'warn' | 'error'>
  publishEvent?: (event: AgentEventRecord) => void | Promise<void>
  publishDelta?: (event: {
    agentSessionId: string
    agentRunId: string
    delta: string
  }) => void | Promise<void>
  publishSession?: (event: {
    session: AgentSessionRecord
    titleGenerating: boolean
  }) => void | Promise<void>
  publishActivity?: (snapshot: AgentProjectActivitySnapshot) => void | Promise<void>
  generateTitle?: (input: {
    modelRequestId: string
    agentSessionId: string
    agentRunId: string
    operationId: string
    config: Extract<ProviderConfig, { role: 'agent' }>
    credential: string
    request: AgentRunInput
    modelLimits: AgentModelLimits
    signal: AbortSignal
  }) => Promise<AgentRunResult>
  summarizeHistory?: (input: {
    agentSessionId: string
    agentRunId: string | null
    compactionId: string
    trigger: AgentCompactionTrigger
    config: Extract<ProviderConfig, { role: 'agent' }>
    credential: string
    modelLimits: AgentModelLimits
    images?: AgentImageContent[]
    sourcePayloadJson: string
    coveredThroughSequence: number
    estimatedInputTokens: number
    maxOutputTokens: number
    signal: AbortSignal
  }) => Promise<{ summary: string; modelRequestId: string }>
  now?: () => Date
  createId?: () => string
  defaultApprovalMode?: () => AgentApprovalMode
}

export class AgentSessionService {
  readonly #now: () => Date
  readonly #createId: () => string
  readonly #coordinator = new AgentRunCoordinator()
  readonly #queries: AgentSessionQueries
  readonly #manuscriptFormat: ReturnType<typeof manuscriptFormat>
  readonly #titles: AgentSessionTitles
  readonly #compactor: AgentSessionCompactor
  readonly #contextPlanner = new AgentContextPlanner()
  readonly #modelRequestAborts = new Map<string, Promise<void>>()

  constructor(private readonly options: AgentSessionServiceOptions) {
    for (const dependency of [
      'runtime',
      'agentCatalog',
      'contextBuilder',
      'skillRouter',
      'tools',
      'writingTasks',
      'attachments'
    ] as const) {
      if (options[dependency] == null) throw new TypeError(`Agent runtime requires ${dependency}`)
    }
    this.#now = options.now ?? (() => new Date())
    this.#createId = options.createId ?? randomUUID
    this.#manuscriptFormat = options.database.read(manuscriptFormat)
    this.#queries = new AgentSessionQueries(
      options.database,
      options.log,
      this.#coordinator,
      options.writingTasks
    )
    this.#titles = new AgentSessionTitles({
      database: options.database,
      log: options.log,
      projectSessionId: options.projectSessionId,
      generateTitle: options.generateTitle,
      now: this.#now,
      createId: this.#createId,
      requireSession: (id) => this.#queries.requireSession(id),
      publishSession: (session, titleGenerating) => this.#publishSession(session, titleGenerating)
    })
    this.#compactor = new AgentSessionCompactor({
      database: options.database,
      log: options.log,
      summarizeHistory: options.summarizeHistory,
      now: this.#now,
      loadImages: (id, attachments) => this.#loadImages(id, attachments),
      assertImageModel: (model, hasImages) => this.#assertImageModel(model, hasImages),
      appendAndPublishEvent: (event) => this.#appendAndPublishEvent(event)
    })
  }

  createSession(
    title = 'New conversation',
    approvalMode = this.options.defaultApprovalMode?.() ?? 'manual',
    modelSelection: AgentModelSelection | null = null,
    thinkingLevel: AgentThinkingLevel = 'off',
    harness: HarnessSelection = { type: 'pi' }
  ): AgentSessionRecord {
    const agentSessionId = this.#createId()
    const now = this.#now().toISOString()
    const normalizedTitle = title.trim().slice(0, 500) || 'New conversation'
    const selectedHarness = snapshotHarnessSelection(harness)
    this.options.database.immediate((database) => {
      database
        .prepare(
          `INSERT INTO agent_sessions (
             agent_session_id, title, pi_runtime_version, event_schema_version,
             status, approval_mode, interaction_mode, provider_preset_id, selected_model_id, thinking_level,
             harness_type, harness_agent, skill_mode, skill_id,
             created_at, updated_at, archived_at
           ) VALUES (?, ?, ?, ?, 'active', ?, 'write', ?, ?, ?, ?, ?, 'auto', NULL, ?, ?, NULL)`
        )
        .run(
          agentSessionId,
          normalizedTitle,
          AGENT_RUNTIME_VERSION,
          AGENT_EVENT_SCHEMA_VERSION,
          approvalMode,
          modelSelection?.presetId ?? null,
          modelSelection?.modelId ?? null,
          thinkingLevel,
          selectedHarness.type,
          selectedHarness.type === 'acp' ? selectedHarness.agent : null,
          now,
          now
        )
    })
    this.options.log.info(
      {
        event: 'agent.session.created',
        agentSessionId,
        harnessType: selectedHarness.type,
        harnessAgent: selectedHarness.type === 'acp' ? selectedHarness.agent : null
      },
      'Agent session created'
    )
    return agentSessionRecordSchema.parse({
      agentSessionId,
      title: normalizedTitle,
      status: 'active',
      compatible: true,
      approvalMode,
      interactionMode: 'write',
      workflowState: 'idle',
      harness: selectedHarness,
      modelSelection,
      thinkingLevel,
      createdAt: now,
      updatedAt: now,
      archivedAt: null
    })
  }

  forkConversation(input: {
    sourceSessionId: string
    targetEventId: string
    requestId: string
  }): AgentSessionRecord {
    const agentSessionId = this.options.database.immediate((database) => {
      const existing = database
        .prepare(`SELECT agent_session_id, source_session_id, target_event_id
        FROM agent_conversation_forks WHERE request_id = ?`)
        .get(input.requestId) as
        | { agent_session_id: string; source_session_id: string; target_event_id: string }
        | undefined
      if (existing !== undefined) {
        if (
          existing.source_session_id !== input.sourceSessionId ||
          existing.target_event_id !== input.targetEventId
        )
          throw new Error('Fork request was already used for another message')
        return existing.agent_session_id
      }
      const source = this.#queries.requireSession(input.sourceSessionId)
      if (!source.compatible)
        throw new Error('Agent session is incompatible with the current runtime')
      const target = database
        .prepare(`SELECT sequence, forkable FROM agent_conversation_history
        WHERE agent_session_id = ? AND agent_event_id = ?`)
        .get(input.sourceSessionId, input.targetEventId) as
        | { sequence: number; forkable: number }
        | undefined
      if (target?.forkable !== 1)
        throw new Error('This reply is unavailable or has not completed. Reload the conversation.')
      const created = { agentSessionId: this.#createId() }
      const now = this.#now().toISOString()
      database
        .prepare(`INSERT INTO agent_sessions (
        agent_session_id, title, pi_runtime_version, event_schema_version, status,
        approval_mode, interaction_mode, provider_preset_id, selected_model_id, thinking_level,
        harness_type, harness_agent, acp_model_selections_json,
        image_source_id, image_model_id, skill_mode, skill_id, created_at, updated_at, archived_at)
        SELECT ?, ?, ?, ?, 'active', approval_mode, interaction_mode, provider_preset_id,
          selected_model_id, thinking_level, harness_type, harness_agent, acp_model_selections_json,
          image_source_id, image_model_id, 'auto', NULL, ?, ?, NULL
        FROM agent_sessions WHERE agent_session_id = ?`)
        .run(
          created.agentSessionId,
          `${source.title.slice(0, 489)} · 分支`,
          AGENT_RUNTIME_VERSION,
          AGENT_EVENT_SCHEMA_VERSION,
          now,
          now,
          input.sourceSessionId
        )
      database
        .prepare(`INSERT INTO agent_conversation_forks
        (agent_session_id, source_session_id, target_event_id, through_sequence, request_id)
        VALUES (?, ?, ?, ?, ?)`)
        .run(
          created.agentSessionId,
          input.sourceSessionId,
          input.targetEventId,
          target.sequence,
          input.requestId
        )
      const rows = database
        .prepare(`SELECT COALESCE(source_event_id, agent_event_id) AS source_event_id, sequence
        FROM agent_conversation_history WHERE agent_session_id = ? AND sequence <= ?
        AND type NOT IN ('compaction_started', 'compaction_summary', 'compaction_failed') ORDER BY sequence`)
        .all(input.sourceSessionId, target.sequence) as Array<{
        source_event_id: string
        sequence: number
      }>
      const insert = database.prepare(`INSERT INTO agent_history_references
        (history_entry_id, agent_session_id, source_event_id, sequence) VALUES (?, ?, ?, ?)`)
      for (const row of rows)
        insert.run(this.#createId(), created.agentSessionId, row.source_event_id, row.sequence)
      return created.agentSessionId
    })
    const session = this.#queries.requireSession(agentSessionId)
    this.options.log.info(
      {
        event: 'agent.session.forked',
        agentSessionId,
        sourceSessionId: input.sourceSessionId,
        requestId: input.requestId
      },
      'Conversation fork created'
    )
    void this.#publishSession(session, false)
    return session
  }

  getSession(agentSessionId: string): AgentSessionRecord {
    return this.#queries.requireSession(agentSessionId)
  }

  listSessions(status: 'active' | 'archived' = 'active'): AgentSessionRecord[] {
    return this.#queries.listSessions(status)
  }

  async generateSessionTitle(agentSessionId: string): Promise<AgentSessionRecord> {
    this.#assertCompatibleSession(agentSessionId)
    if (this.#sessionHarness(agentSessionId).type === 'acp') {
      throw new Error('ACP conversation titles come from the first message')
    }
    this.#assertSessionIdle(agentSessionId, 'generating another title')
    const run = this.listRuns(agentSessionId, 1)[0]
    if (run === undefined) throw new Error('Send a message before generating a conversation title')
    const context = this.#titles.loadContext(agentSessionId)
    if (context.length === 0) {
      throw new Error('Send a message before generating a conversation title')
    }
    const expectedTitle = this.#queries.requireSession(agentSessionId).title
    const controller = new AbortController()
    const completion = this.#withSessionProvider(
      agentSessionId,
      async (config, credential, resolved) => {
        const modelLimits = agentModelLimitsFromResolved(resolved, this.#now())
        return this.#titles.execute({
          agentSessionId,
          agentRunId: run.agentRunId,
          operationId: this.#createId(),
          config,
          credential,
          modelLimits,
          context,
          expectedTitle,
          controller,
          automatic: false,
          reasoningModel: resolved.model.reasoning
        })
      }
    )
    return this.#titles.track(agentSessionId, controller, completion)
  }

  archiveSession(agentSessionId: string): AgentSessionRecord {
    const current = this.#queries.requireSession(agentSessionId)
    if (current.status === 'archived') return current
    this.#assertSessionIdle(agentSessionId, 'archive')
    const now = this.#now().toISOString()
    this.options.database.immediate((database) => {
      const result = database
        .prepare(
          `UPDATE agent_sessions
              SET status = 'archived', archived_at = ?, updated_at = ?
            WHERE agent_session_id = ? AND status = 'active'`
        )
        .run(now, now, agentSessionId)
      if (result.changes !== 1) throw new Error('Agent session could not be archived')
    })
    const archived = this.#queries.requireSession(agentSessionId)
    this.options.log.info(
      { event: 'agent.session.archived', agentSessionId },
      'Agent session archived'
    )
    void this.#publishSession(archived, false)
    return archived
  }

  restoreSession(agentSessionId: string): AgentSessionRecord {
    const current = this.#queries.requireSession(agentSessionId)
    if (current.status === 'active') return current
    const now = this.#now().toISOString()
    this.options.database.immediate((database) => {
      const result = database
        .prepare(
          `UPDATE agent_sessions
              SET status = 'active', archived_at = NULL, updated_at = ?
            WHERE agent_session_id = ? AND status = 'archived'`
        )
        .run(now, agentSessionId)
      if (result.changes !== 1) throw new Error('Agent session could not be restored')
    })
    const restored = this.#queries.requireSession(agentSessionId)
    this.options.log.info(
      { event: 'agent.session.restored', agentSessionId },
      'Agent session restored'
    )
    void this.#publishSession(restored, false)
    return restored
  }

  setApprovalMode(agentSessionId: string, mode: AgentApprovalMode): AgentSessionRecord {
    this.#assertCompatibleSession(agentSessionId)
    const now = this.#now().toISOString()
    this.options.database.immediate((database) => {
      database
        .prepare(
          'UPDATE agent_sessions SET approval_mode = ?, updated_at = ? WHERE agent_session_id = ?'
        )
        .run(mode, now, agentSessionId)
    })
    const session = this.listSessions().find((item) => item.agentSessionId === agentSessionId)
    if (session === undefined) throw new Error('Agent session does not exist')
    this.options.log.info(
      { event: 'agent.session.approval_mode_updated', agentSessionId, mode },
      'Agent session approval mode updated'
    )
    return session
  }

  setInteractionMode(agentSessionId: string, mode: AgentInteractionMode): AgentSessionRecord {
    if (this.#coordinator.isBusy(agentSessionId)) {
      throw new Error('Agent interaction mode cannot change while work is active')
    }
    this.#assertCompatibleSession(agentSessionId)
    const now = this.#now().toISOString()
    this.options.database.immediate((database) => {
      const result = database
        .prepare(
          'UPDATE agent_sessions SET interaction_mode = ?, updated_at = ? WHERE agent_session_id = ?'
        )
        .run(mode, now, agentSessionId)
      if (result.changes !== 1) throw new Error('Agent session does not exist')
    })
    const session = this.#queries.requireSession(agentSessionId)
    this.options.log.info(
      { event: 'agent.session.interaction_mode_updated', agentSessionId, mode },
      'Agent session interaction mode updated'
    )
    void this.#publishSession(session, false)
    return session
  }

  setHarness(agentSessionId: string, selection: HarnessSelection): AgentSessionRecord {
    this.#assertCompatibleSession(agentSessionId)
    this.#assertSessionIdle(agentSessionId, 'changing the harness')
    const harness = snapshotHarnessSelection(harnessSelectionSchema.parse(selection))
    const current = this.#queries.requireSession(agentSessionId)
    if (
      (current.harness.type === 'pi' && harness.type === 'pi') ||
      (current.harness.type === 'acp' &&
        harness.type === 'acp' &&
        current.harness.agent === harness.agent)
    ) {
      return current
    }
    const now = this.#now().toISOString()
    this.options.database.immediate((database) => {
      const result = database
        .prepare(
          `UPDATE agent_sessions
              SET harness_type = ?, harness_agent = ?, acp_session_id = NULL, updated_at = ?
            WHERE agent_session_id = ?`
        )
        .run(harness.type, harness.type === 'acp' ? harness.agent : null, now, agentSessionId)
      if (result.changes !== 1) throw new Error('Agent session does not exist')
    })
    const session = this.#queries.requireSession(agentSessionId)
    this.options.log.info(
      {
        event: 'agent.session.harness_updated',
        agentSessionId,
        harnessType: harness.type,
        harnessAgent: harness.type === 'acp' ? harness.agent : null
      },
      'Agent session harness updated'
    )
    void this.#publishSession(session, false)
    return session
  }

  async getAcpModelCatalog(agentSessionId: string): Promise<AcpModelCatalog> {
    this.#assertCompatibleSession(agentSessionId)
    this.#assertSessionIdle(agentSessionId, 'loading ACP models')
    const harness = this.#sessionHarness(agentSessionId)
    if (harness.type !== 'acp') throw new Error('ACP models require an ACP conversation')
    const native = await this.#discoverAcpNative(agentSessionId, harness.agent)
    this.#assertCompatibleSession(agentSessionId)
    this.#assertSessionIdle(agentSessionId, 'loading ACP models')
    const currentHarness = this.#sessionHarness(agentSessionId)
    if (currentHarness.type !== 'acp' || currentHarness.agent !== harness.agent) {
      throw new Error('The ACP harness changed while its models were loading')
    }
    const stored = this.#sessionAcpModelSelections(agentSessionId)[harness.agent]
    const methodMatches = stored?.method === native.method
    const selection = stored !== undefined && methodMatches ? stored : native.current
    return acpModelCatalogSchema.parse({
      ...native,
      selection,
      selectionStale:
        (stored !== undefined && !acpModelSelectionAvailable(native, stored)) ||
        (stored === undefined && !acpModelSelectionAvailable(native, selection))
    })
  }

  async setAcpModelSelection(
    agentSessionId: string,
    selection: AcpModelSelection,
    verify?: () => void
  ): Promise<AgentSessionRecord> {
    this.#assertCompatibleSession(agentSessionId)
    this.#assertSessionIdle(agentSessionId, 'changing the ACP model')
    const harness = this.#sessionHarness(agentSessionId)
    if (harness.type !== 'acp') throw new Error('ACP models require an ACP conversation')
    const parsed = snapshotAcpModelSelection(acpModelSelectionSchema.parse(selection))
    const native = await this.#discoverAcpNative(
      agentSessionId,
      harness.agent,
      parsed.method === 'config' ? parsed.model.value : undefined
    )
    this.#assertCompatibleSession(agentSessionId)
    this.#assertSessionIdle(agentSessionId, 'changing the ACP model')
    const currentHarness = this.#sessionHarness(agentSessionId)
    if (currentHarness.type !== 'acp' || currentHarness.agent !== harness.agent) {
      throw new Error('The ACP harness changed while its models were loading')
    }
    if (!acpModelSelectionAvailable(native, parsed)) {
      throw new Error('The selected ACP model or effort is no longer advertised. Choose another.')
    }
    verify?.()
    const session = this.#storeAcpModelSelection(agentSessionId, harness.agent, parsed)
    this.options.log.info(
      {
        event: 'agent.session.acp_model_selection_updated',
        agentSessionId,
        harnessAgent: harness.agent,
        modelId: acpModelSelectionId(parsed),
        effortId: parsed.method === 'config' ? parsed.effort?.value : undefined
      },
      'ACP model selection updated'
    )
    void this.#publishSession(session, false)
    return session
  }

  setModelSelection(
    agentSessionId: string,
    selection: AgentModelSelection,
    thinkingLevel: AgentThinkingLevel = 'off'
  ): AgentSessionRecord {
    if (this.#coordinator.isBusy(agentSessionId)) {
      throw new Error('Agent model cannot change while a run is active')
    }
    this.#assertCompatibleSession(agentSessionId)
    if (this.#sessionHarness(agentSessionId).type === 'acp') {
      throw new Error('Switch to Pi before changing the Pi model')
    }
    this.#assertConversationReady(agentSessionId)
    const now = this.#now().toISOString()
    this.options.database.immediate((database) => {
      database
        .prepare(
          `UPDATE agent_sessions
              SET provider_preset_id = ?, selected_model_id = ?, thinking_level = ?, updated_at = ?
            WHERE agent_session_id = ?`
        )
        .run(selection.presetId, selection.modelId, thinkingLevel, now, agentSessionId)
    })
    const session = this.listSessions().find((item) => item.agentSessionId === agentSessionId)
    if (session === undefined) throw new Error('Agent session does not exist')
    this.options.log.info(
      {
        event: 'agent.session.model_selection_updated',
        agentSessionId,
        presetId: selection.presetId,
        modelId: selection.modelId,
        thinkingLevel
      },
      'Agent session model selection updated'
    )
    return session
  }

  /**
   * Stores this conversation's image model override, or clears it to use the application default.
   * Generation resolves the selection when it starts, so an active run does not block this change.
   */
  setImageModelSelection(
    agentSessionId: string,
    selection: ImageModelSelection | null
  ): AgentSessionRecord {
    this.#assertCompatibleSession(agentSessionId)
    const now = this.#now().toISOString()
    this.options.database.immediate((database) => {
      const result = database
        .prepare(
          `UPDATE agent_sessions
              SET image_source_id = ?, image_model_id = ?, updated_at = ?
            WHERE agent_session_id = ?`
        )
        .run(selection?.sourceId ?? null, selection?.modelId ?? null, now, agentSessionId)
      if (result.changes !== 1) throw new Error('Agent session does not exist')
    })
    const session = this.#queries.requireSession(agentSessionId)
    this.options.log.info(
      {
        event: 'agent.session.image_model_selection_updated',
        agentSessionId,
        sourceId: selection?.sourceId ?? null,
        modelId: selection?.modelId ?? null
      },
      'Agent session image model selection updated'
    )
    void this.#publishSession(session, false)
    return session
  }

  imageModelSelection(agentSessionId: string): ImageModelSelection | null {
    const row = this.options.database.read(
      (database) =>
        database
          .prepare(
            'SELECT image_source_id, image_model_id FROM agent_sessions WHERE agent_session_id = ?'
          )
          .get(agentSessionId) as
          | { image_source_id: string | null; image_model_id: string | null }
          | undefined
    )
    if (row === undefined) throw new Error('Agent session does not exist')
    if (row.image_source_id === null || row.image_model_id === null) return null
    return { sourceId: row.image_source_id, modelId: row.image_model_id }
  }

  setThinkingLevel(agentSessionId: string, level: AgentThinkingLevel): AgentSessionRecord {
    if (this.#coordinator.isBusy(agentSessionId)) {
      throw new Error('Agent Thinking level cannot change while a run is active')
    }
    this.#assertCompatibleSession(agentSessionId)
    if (this.#sessionHarness(agentSessionId).type === 'acp') {
      throw new Error('Switch to Pi before changing Pi Thinking')
    }
    this.#assertConversationReady(agentSessionId)
    const thinkingLevel = agentThinkingLevelSchema.parse(level)
    const now = this.#now().toISOString()
    this.options.database.immediate((database) => {
      database
        .prepare(
          'UPDATE agent_sessions SET thinking_level = ?, updated_at = ? WHERE agent_session_id = ?'
        )
        .run(thinkingLevel, now, agentSessionId)
    })
    const session = this.listSessions().find((item) => item.agentSessionId === agentSessionId)
    if (session === undefined) throw new Error('Agent session does not exist')
    this.options.log.info(
      { event: 'agent.session.thinking_level_updated', agentSessionId, thinkingLevel },
      'Agent session Thinking level updated'
    )
    return session
  }

  listEvents(agentSessionId: string): AgentEventRecord[] {
    return this.#queries.listEvents(agentSessionId)
  }

  listEventPage(
    agentSessionId: string,
    afterSequence = 0,
    limit = AGENT_EVENT_PAGE_LIMIT
  ): AgentEventPage {
    return this.#queries.listEventPage(agentSessionId, afterSequence, limit)
  }

  listRuns(agentSessionId: string, limit = 200): AgentRunRecord[] {
    return this.#queries.listRuns(agentSessionId, limit)
  }

  requireRun(agentRunId: string): AgentRunRecord {
    return this.#queries.requireRun(agentRunId)
  }

  get attachments(): AgentAttachmentService {
    return this.options.attachments
  }

  async #loadImages(
    agentSessionId: string,
    ids: readonly string[] = []
  ): Promise<AgentImageContent[]> {
    return ids.length === 0 ? [] : this.attachments.load(agentSessionId, ids)
  }

  async #hydrateHistory(
    agentSessionId: string,
    history: AgentHistoryMessage[]
  ): Promise<AgentHistoryMessage[]> {
    return Promise.all(
      history.map(async (message) => {
        if (message.role !== 'user' || !message.attachmentIds?.length) return message
        const { attachmentIds, ...text } = message
        return { ...text, images: await this.#loadImages(agentSessionId, attachmentIds) }
      })
    )
  }

  #historyImageBytes(agentSessionId: string, history: readonly AgentHistoryMessage[]): number {
    return history.reduce(
      (sum, message) =>
        sum +
        (message.role === 'user'
          ? (message.attachmentIds ?? []).reduce(
              (total, id) =>
                total + Math.ceil(this.attachments.get(agentSessionId, id).image_bytes / 3) * 4,
              0
            )
          : 0),
      0
    )
  }

  #assertQueueImageBudget(active: ActiveRun, images: AgentImageContent[]): void {
    const history = loadContinuousRuntimeHistory(this.options.database, active.agentSessionId)
    if (
      this.#historyImageBytes(active.agentSessionId, history) +
        imageDataBytes(active.pendingMessages) +
        imageDataBytes(images) >
      AGENT_IMAGES_MAX_BASE64
    )
      throw new Error(
        'Agent history and waiting images exceed 32 MiB. Finish this run and summarize the conversation first.'
      )
  }

  #assertImageModel(model: AgentRuntimeModel, hasImages: boolean): void {
    if (hasImages && !model.input.includes('image'))
      throw new Error(
        'The selected model does not support image input. Choose a model with image input.'
      )
  }

  editLastMessageAndRestart(input: {
    agentSessionId: string
    targetEventId: string
    expectedThroughSequence: number
    content: string
    attachmentIds?: string[]
    editorContext: AgentEditorContext
  }): Promise<StartedAgentRun> {
    return this.startRun({
      agentSessionId: input.agentSessionId,
      prompt: input.content.trim(),
      attachmentIds: input.attachmentIds,
      editorContext: input.editorContext,
      replacement: {
        targetEventId: input.targetEventId,
        expectedThroughSequence: input.expectedThroughSequence
      }
    })
  }

  startRun(input: {
    agentSessionId: string
    prompt: string
    attachmentIds?: string[]
    editorContext: AgentEditorContext
    systemPrompt?: string
    maxOutputTokens?: number
    temperature?: number
    operationId?: string
    replacement?: MessageReplacement
    presentation?: AgentUserMessagePayload['presentation']
    interactionMode?: AgentInteractionMode
  }): Promise<StartedAgentRun> {
    try {
      const prompt = agentUserMessagePayloadSchema.shape.content.parse(input.prompt)
      const ids = agentAttachmentIdsSchema.parse(input.attachmentIds ?? [])
      if (prompt.trim().length === 0 && ids.length === 0)
        throw new Error('Enter text or add an image')
      for (const id of ids) this.attachments.get(input.agentSessionId, id)
      const editorContext = agentEditorContextSchema.parse(input.editorContext)
      const operationId = input.operationId ?? this.#createId()
      const agentRunId = this.#createId()
      const controller = new AbortController()
      this.#assertCompatibleSession(input.agentSessionId)
      const harness = this.#sessionHarness(input.agentSessionId)
      const acpSessionId =
        harness.type === 'acp' ? this.#sessionAcpSessionId(input.agentSessionId) : undefined
      const exactEditorSelection = input.presentation?.kind === 'quick_action'
      const quickAction =
        input.presentation?.kind === 'quick_action'
          ? { action: input.presentation.action, selectedText: input.presentation.selectedText }
          : undefined
      const replacement = input.replacement
      if (replacement === undefined) this.#assertConversationReady(input.agentSessionId)
      else
        this.options.database.immediate((database) =>
          assertMessageReplacement(database, input.agentSessionId, replacement)
        )
      this.#reserveRunSlot(input.agentSessionId, agentRunId, controller)
      const starting: StartingRun = {
        agentSessionId: input.agentSessionId,
        agentRunId,
        startedAt: this.#now().toISOString(),
        controller,
        completion: Promise.resolve({ agentRunId, completion: Promise.resolve() })
      }
      this.#coordinator.registerStarting(starting)
      void this.#publishActivitySnapshot()
      starting.completion = this.#startReservedRun({
        ...input,
        prompt,
        editorContext,
        operationId,
        agentRunId,
        controller,
        harness,
        ...(acpSessionId === undefined ? {} : { acpSessionId }),
        exactEditorSelection,
        ...(quickAction === undefined ? {} : { quickAction })
      }).finally(() => {
        this.#coordinator.finishStarting(starting)
        if (!this.#coordinator.runs.has(agentRunId)) {
          this.#releaseRunSlot(input.agentSessionId, agentRunId)
        }
      })
      return starting.completion
    } catch (err) {
      return Promise.reject(err)
    }
  }

  async #startReservedRun(input: ReservedRunInput): Promise<StartedAgentRun> {
    input.controller.signal.throwIfAborted()
    return withLogContext(
      {
        operationId: input.operationId,
        projectId: this.options.projectId,
        projectSessionId: this.options.projectSessionId,
        agentSessionId: input.agentSessionId,
        agentRunId: input.agentRunId
      },
      async () => {
        const launch = async (
          config: Extract<ProviderConfig, { role: 'agent' }>,
          credential: string,
          resolved: ResolvedAgentCatalogModel
        ): Promise<StartedAgentRun> => {
          const prepared = await this.#prepareReservedRun(input, config, credential, resolved)
          return this.#launchReservedRun(input, prepared)
        }
        if (input.harness.type === 'acp') {
          const native = await this.#discoverAcpNative(input.agentSessionId, input.harness.agent)
          this.#assertCompatibleSession(input.agentSessionId)
          const currentHarness = this.#sessionHarness(input.agentSessionId)
          if (currentHarness.type !== 'acp' || currentHarness.agent !== input.harness.agent) {
            throw new AgentRunSetupError(
              'agent_harness_changed',
              new Error('The ACP harness changed while its models were loading')
            )
          }
          input.controller.signal.throwIfAborted()
          const storedSelection = this.#sessionAcpModelSelections(input.agentSessionId)[
            input.harness.agent
          ]
          if (
            storedSelection === undefined &&
            !acpModelSelectionAvailable(native, native.current)
          ) {
            throw new AgentRunSetupError(
              'agent_acp_model_unavailable',
              new Error('The native current ACP model is unavailable. Choose another model first.')
            )
          }
          const selection = this.#adoptAcpModelSelection(
            input.agentSessionId,
            input.harness.agent,
            native
          )
          if (!acpModelSelectionAvailable(native, selection)) {
            throw new AgentRunSetupError(
              'agent_acp_model_unavailable',
              new Error('The selected ACP model or effort is no longer advertised. Choose another.')
            )
          }
          input.acpModel = selection
          const resolved = acpCatalogModel(input.harness, selection, native)
          return launch(
            {
              ...agentProviderConfigFromResolved(resolved),
              modelRevision: fingerprint(selection)
            },
            agentCredentialFromResolved(resolved),
            resolved
          )
        }
        return this.#withSessionProvider(input.agentSessionId, launch)
      }
    )
  }

  async #prepareReservedRun(
    input: ReservedRunInput,
    config: Extract<ProviderConfig, { role: 'agent' }>,
    credential: string,
    resolved: ResolvedAgentCatalogModel
  ): Promise<PreparedReservedRun> {
    const modelLimits = agentModelLimitsFromResolved(resolved, this.#now())
    if (input.harness.type === 'acp') {
      modelLimits.source = 'legacy_fallback'
      modelLimits.catalogModelKey = null
      modelLimits.resolvedAt = null
    }
    const maxOutputTokens = agentOutputLimit(input.maxOutputTokens, modelLimits)
    const approvalMode = this.#sessionApprovalMode(input.agentSessionId)
    const interactionMode =
      input.interactionMode ?? this.#sessionInteractionMode(input.agentSessionId)
    const storedThinkingLevel = this.#sessionThinkingLevel(input.agentSessionId)
    const thinkingLevel =
      input.harness.type === 'acp'
        ? 'off'
        : clampResolvedAgentThinkingLevel(resolved, storedThinkingLevel)
    if (input.harness.type === 'pi' && thinkingLevel !== storedThinkingLevel) {
      this.#reconcileThinkingLevel(input.agentSessionId, storedThinkingLevel, thinkingLevel)
    }
    const runtimeModel = agentRuntimeModelFromResolved(resolved)
    const currentImages = await this.#loadImages(input.agentSessionId, input.attachmentIds)
    const history = loadContinuousRuntimeHistory(this.options.database, input.agentSessionId)
    this.#assertImageModel(
      runtimeModel,
      currentImages.length > 0 ||
        (input.harness.type === 'pi' &&
          history.some(
            (message) => message.role === 'user' && (message.attachmentIds?.length ?? 0) > 0
          ))
    )
    input.controller.signal.throwIfAborted()
    const now = this.#now()
    const automaticTitle = this.#insertRunAndUserEvent({
      agentSessionId: input.agentSessionId,
      agentRunId: input.agentRunId,
      config,
      editorContext: input.editorContext,
      prompt: input.prompt,
      attachmentIds: input.attachmentIds,
      approvalMode,
      interactionMode,
      thinkingLevel,
      modelLimits,
      presentation: input.presentation,
      replacement: input.replacement,
      harness: input.harness,
      acpModel: input.acpModel ?? null,
      now
    })
    this.options.attachments.release(`draft:${input.agentSessionId}`, input.attachmentIds ?? [])
    const active: ActiveRun = {
      agentSessionId: input.agentSessionId,
      agentRunId: input.agentRunId,
      operationId: input.operationId,
      controller: input.controller,
      handle: null,
      toolContinuations: new ToolContinuationRequests(),
      phase: 'routing',
      config,
      editorContext: input.editorContext,
      approvalMode,
      interactionMode,
      thinkingLevel,
      harness: input.harness,
      acpModel: input.acpModel ?? null,
      exactEditorSelection: input.exactEditorSelection,
      ...(input.quickAction === undefined ? {} : { quickAction: input.quickAction }),
      ...(input.acpSessionId === undefined ? {} : { acpSessionId: input.acpSessionId }),
      acpCapabilityIds: new Map(),
      runtimeModel,
      modelLimits,
      credential,
      currentRequest: input.prompt,
      currentImages,
      maxOutputTokens,
      ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
      authorizedModelRequestIds: new Set(),
      pendingModelRequestIds: new Set(),
      queueRequestSaves: new Set(),
      pendingMessages: [],
      activeToolGroups:
        input.harness.type === 'acp' && interactionMode === 'write'
          ? ['review', 'writing_task', 'brief', 'writing_rules', 'outline', 'section']
          : [],
      citationRecoveryState: 'none',
      snapshots: new Map(),
      skillSnapshot: pendingSkillSnapshot(),
      skillState: null,
      skillPrompt: { mode: 'auto', mandatory: '', references: [] },
      systemPrompt: input.systemPrompt ?? FALLBACK_AGENT_SYSTEM_PROMPT,
      partialText: '',
      reviewPause: null,
      pendingQuestion: null,
      overflowRetryAttempted: false,
      completion: Promise.resolve()
    }
    return { active, automaticTitle, reasoningModel: resolved.model.reasoning }
  }

  #launchReservedRun(input: ReservedRunInput, prepared: PreparedReservedRun): StartedAgentRun {
    const { active, automaticTitle, reasoningModel } = prepared
    active.completion = this.#prepareAndRun(active, {
      credential: active.credential,
      prompt: input.prompt,
      maxOutputTokens: active.maxOutputTokens,
      ...(input.temperature === undefined ? {} : { temperature: input.temperature })
    })
      .catch((err) => this.#settleSetupFailure(active, err))
      .finally(() => {
        if (this.#coordinator.runs.get(active.agentRunId) === active) {
          this.#coordinator.finishRun(active)
        }
        this.#releaseRunSlot(active.agentSessionId, active.agentRunId)
        if (active.harness.type === 'acp') {
          this.options.acpContext?.releaseRun(active.agentRunId)
        }
        void this.#publishSession(active.agentSessionId, false)
      })
    this.#coordinator.registerRun(active)
    void this.#publishActivitySnapshot()
    void this.#publishSession(
      input.agentSessionId,
      automaticTitle !== null &&
        active.harness.type === 'pi' &&
        this.options.generateTitle !== undefined
    )
    if (
      automaticTitle !== null &&
      active.harness.type === 'pi' &&
      this.options.generateTitle !== undefined
    ) {
      const titleController = new AbortController()
      void this.#titles
        .begin({
          agentSessionId: input.agentSessionId,
          agentRunId: input.agentRunId,
          operationId: input.operationId,
          config: active.config,
          credential: active.credential,
          modelLimits: active.modelLimits,
          context: buildSessionTitleContext([{ sequence: 1, role: 'user', content: input.prompt }]),
          expectedTitle: automaticTitle,
          controller: titleController,
          automatic: true,
          reasoningModel
        })
        // error-handling: allow owner=agent-title reason=background-completion
        .catch(() => undefined)
    }
    this.options.log.info(
      {
        event: 'agent.run.started',
        replacedEventId: input.replacement?.targetEventId,
        agentSessionId: input.agentSessionId,
        agentRunId: input.agentRunId,
        phase: 'skill_preparation',
        interactionMode: active.interactionMode,
        thinkingLevel: active.thinkingLevel,
        activeCount: this.#coordinator.activeCount
      },
      'Agent run started and entered writing skill preparation'
    )
    return { agentRunId: input.agentRunId, completion: active.completion }
  }

  #releaseAcpModelRequest(active: ActiveRun, modelRequestId: string): void {
    const delivery = this.options.acpContext
    const capabilityId = active.acpCapabilityIds.get(modelRequestId)
    if (delivery === undefined || capabilityId === undefined) return
    active.acpCapabilityIds.delete(modelRequestId)
    try {
      delivery.release({
        capabilityId,
        binding: {
          projectSessionId: this.options.projectSessionId,
          agentSessionId: active.agentSessionId,
          agentRunId: active.agentRunId,
          modelRequestId
        }
      })
    } catch (err) {
      this.options.log.warn(
        { event: 'agent.acp_context.release_failed', err, agentRunId: active.agentRunId },
        'Failed to release an ACP model-request context capability'
      )
    }
  }

  async #captureAcpSnapshot(
    active: ActiveRun,
    modelRequestId: string
  ): Promise<WritingSnapshot | null> {
    const delivery = this.options.acpContext
    if (active.harness.type === 'pi' || delivery === undefined) return null
    const binding = {
      projectSessionId: this.options.projectSessionId,
      agentSessionId: active.agentSessionId,
      agentRunId: active.agentRunId,
      modelRequestId
    }
    const capture = await delivery.capture({
      binding,
      editorContext: active.editorContext,
      quickAction: active.exactEditorSelection
    })
    active.acpCapabilityIds.set(modelRequestId, capture.capabilityId)
    return delivery.withSnapshot({
      capabilityId: capture.capabilityId,
      binding,
      operation: (snapshot) => snapshot
    })
  }

  async #prepareAndRun(
    active: ActiveRun,
    input: {
      credential: string
      prompt: string
      maxOutputTokens: number
      temperature?: number
    }
  ): Promise<void> {
    const modelRequests = new ModelRequestRepository(
      this.options.database,
      this.options.log,
      this.#now,
      this.#createId
    )
    let modelRequestId: string
    try {
      modelRequestId = (
        await modelRequests.start({
          operation: 'agent',
          provider: active.config,
          request: {
            prompt: input.prompt,
            delivery: 'prompt'
          },
          thinkingLevel: active.thinkingLevel,
          inputItems: 1,
          operationId: active.operationId,
          agentRunId: active.agentRunId,
          projectSessionId: this.options.projectSessionId
        })
      ).modelRequestId
    } catch (err) {
      throw new AgentRunSetupError('model_request_start_failed', err)
    }
    active.authorizedModelRequestIds.add(modelRequestId)
    active.pendingModelRequestIds.add(modelRequestId)
    const initialEvent = this.#linkInitialUserEvent(
      active.agentSessionId,
      active.agentRunId,
      modelRequestId
    )
    await this.#publishDurable(initialEvent)

    const baselineContext = this.options.contextBuilder.build({
      prompt: input.prompt,
      editorContext: active.editorContext,
      snapshotId: modelRequestId,
      interactionMode: active.interactionMode
    })
    const baselineSystemPrompt = baselineContext.systemPrompt
    if (active.interactionMode !== 'ask') {
      const catalogPlan = this.#contextPlanner.plan({
        modelLimits: active.modelLimits,
        requestedOutputTokens: active.maxOutputTokens,
        systemPrompt: baselineSystemPrompt,
        history: [],
        currentRequest: input.prompt,
        advertisedTools: this.#activeToolEnvelope(active.activeToolGroups, active.interactionMode)
      })
      try {
        const routed = await this.options.skillRouter.route({
          userPrompt: input.prompt,
          maxCatalogBytes: Math.max(
            0,
            MAX_SYSTEM_PROMPT_BYTES -
              Buffer.byteLength(baselineSystemPrompt) -
              Buffer.byteLength(skillPromptOverhead())
          ),
          maxCatalogTokens: Math.max(
            0,
            catalogPlan.conversationBudgetTokens - estimateAgentTokens(skillPromptOverhead())
          ),
          config: active.config,
          credential: input.credential,
          modelLimits: active.modelLimits,
          database: this.options.database,
          operationId: active.operationId,
          agentRunId: active.agentRunId,
          projectSessionId: this.options.projectSessionId,
          signal: active.controller.signal,
          createId: this.#createId,
          now: this.#now
        })
        active.skillSnapshot = routed.snapshot
        active.skillPrompt = routed.prompt
        active.skillState = routed.state ?? null
      } catch (err) {
        throw new AgentRunSetupError(
          active.controller.signal.aborted
            ? 'user_stopped'
            : err instanceof SkillRouteError
              ? err.code
              : 'skill_route_failed',
          err
        )
      }
    } else {
      active.skillSnapshot = { ...active.skillSnapshot, routingStatus: 'not_needed' }
    }
    active.controller.signal.throwIfAborted()
    this.#updateSkillSnapshot(active.agentRunId, active.skillSnapshot)

    let builtContext: ReturnType<AgentContextBuilder['build']>
    let acpSnapshot: WritingSnapshot | null = null
    try {
      builtContext = this.options.contextBuilder.build({
        prompt: input.prompt,
        editorContext: active.editorContext,
        snapshotId: modelRequestId,
        skillPrompt: active.skillPrompt,
        interactionMode: active.interactionMode
      })
      acpSnapshot = await this.#captureAcpSnapshot(active, modelRequestId)
    } catch (err) {
      throw new AgentRunSetupError(
        err instanceof SkillPromptBudgetError
          ? 'skill_prompt_budget_exceeded'
          : 'agent_context_failed',
        err
      )
    }
    active.snapshots.set(modelRequestId, acpSnapshot ?? builtContext.snapshot)
    if (builtContext.skillPromptDropped)
      active.skillPrompt = { mode: 'auto', mandatory: '', references: [] }
    this.#updateSkillSnapshot(active.agentRunId, active.skillSnapshot)
    active.systemPrompt = builtContext.systemPrompt
    let history: AgentHistoryMessage[]
    const currentRequest = builtContext.userRequest ?? input.prompt
    active.currentRequest = currentRequest
    try {
      history = await this.#prepareRuntimeHistory({
        active,
        credential: input.credential,
        currentRequest,
        maxOutputTokens: input.maxOutputTokens
      })
    } catch (err) {
      throw new AgentRunSetupError(
        active.controller.signal.aborted
          ? 'user_stopped'
          : err instanceof AgentCurrentTurnTooLargeError
            ? 'current_turn_too_large'
            : err instanceof AgentCompactionRequiredError
              ? err.code
              : 'agent_context_failed',
        err
      )
    }
    active.controller.signal.throwIfAborted()
    const acpRuntime = this.options.acpRuntime
    if (active.harness.type === 'acp' && acpRuntime === undefined) {
      throw new AgentRunSetupError(
        'agent_harness_unavailable',
        new Error('The selected ACP harness is not available for this project')
      )
    }
    if (active.harness.type === 'acp' && active.acpModel === null) {
      throw new AgentRunSetupError(
        'agent_acp_model_unavailable',
        new Error('Choose an advertised ACP model before starting work')
      )
    }
    active.handle = this.options.runtime.beginSessionRun(
      active.config,
      input.credential,
      {
        projectSessionId: this.options.projectSessionId,
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        modelRequestId,
        systemPrompt: active.systemPrompt,
        history,
        prompt: currentRequest,
        images: active.currentImages,
        maxOutputTokens: input.maxOutputTokens,
        modelLimits: active.modelLimits,
        toolProfile: 'writing',
        ...(this.#manuscriptFormat === 'v2' ? { manuscriptFormat: 'v2' } : {}),
        interactionMode: active.interactionMode,
        activeToolGroups: active.activeToolGroups,
        runtimeMessageBudgetTokens: this.#runtimeMessageBudget(
          active,
          active.systemPrompt,
          active.activeToolGroups
        ),
        traceCapture: true,
        thinkingLevel: active.thinkingLevel,
        runtimeModel: active.runtimeModel,
        ...(active.harness.type === 'pi'
          ? {}
          : {
              acp: {
                agent: active.harness.agent,
                model: active.acpModel as AcpModelSelection,
                ...(active.acpSessionId === undefined ? {} : { sessionId: active.acpSessionId }),
                contextCapabilityId: active.acpCapabilityIds.get(modelRequestId),
                ...(active.quickAction === undefined ? {} : { quickAction: active.quickAction }),
                onSessionId: (sessionId) => this.#storeAcpSessionId(active, sessionId),
                runtime: acpRuntime as AgentSessionRuntime
              }
            }),
        ...(input.temperature === undefined ? {} : { temperature: input.temperature })
      },
      active.controller.signal,
      (event) => this.#handleRuntimeEvent(active.agentRunId, event),
      (request, signal) => this.#handleToolRequest(active.agentRunId, request, signal)
    )
    active.phase = 'running'
    this.options.log.info(
      {
        event: 'skill.route.completed',
        agentRunId: active.agentRunId,
        routingStatus: active.skillSnapshot.routingStatus,
        skillIds: active.skillSnapshot.skills.map((skill) => skill.skillId)
      },
      'Writing skill routing completed'
    )
    await this.#settleRun(active)
  }

  async #settleSetupFailure(active: ActiveRun, err: unknown): Promise<void> {
    const diagnostic = this.#runDiagnostic(active, err, active.phase)
    this.options.log.error(
      { event: 'agent.run.setup_failed', err, agentRunId: active.agentRunId, phase: active.phase },
      'Agent run failed before provider generation started'
    )
    await this.#abortPendingModelRequests(active, 'agent_run_setup_failed')
    const cancellation = classifyRunFailure(err, active.controller.signal)
    const code = err instanceof AgentRunSetupError ? err.code : cancellation.code
    const status = active.controller.signal.aborted ? cancellation.status : 'failed'
    const current = this.requireRun(active.agentRunId)
    if (current.status !== 'running') return
    if (active.skillSnapshot.routingStatus === 'pending') {
      active.skillSnapshot = { ...active.skillSnapshot, routingStatus: 'failed', safeError: code }
      this.#updateSkillSnapshot(active.agentRunId, active.skillSnapshot)
    }
    // The initial user event is persisted at run start but normally published only after
    // routing; publish it here so a setup failure still shows the prompt in the timeline.
    const initialUserEvent = this.#unlinkedInitialUserEvent(
      active.agentSessionId,
      active.agentRunId
    )
    if (initialUserEvent !== null) await this.#publishDurable(initialUserEvent)
    await this.#finishRunAndAppendEvent({
      agentRunId: active.agentRunId,
      agentSessionId: active.agentSessionId,
      status,
      error: { schemaVersion: 2, code, diagnostic },
      eventPayload: { schemaVersion: 2, code, status, diagnostic }
    })
  }

  steer(agentRunId: string, content: string, attachmentIds?: string[]): Promise<void> {
    return this.#queueMessage(agentRunId, 'steer', content, attachmentIds)
  }

  followUp(agentRunId: string, content: string, attachmentIds?: string[]): Promise<void> {
    return this.#queueMessage(agentRunId, 'follow_up', content, attachmentIds)
  }

  async deletePendingFollowUp(agentRunId: string, pendingMessageId: string): Promise<void> {
    const active = this.#requireQueueableRun(agentRunId)
    const pending = this.#requirePendingMessage(active, pendingMessageId)
    const repository = new ModelRequestRepository(
      this.options.database,
      this.options.log,
      this.#now,
      this.#createId
    )
    await this.#takePendingFollowUp(active, pending, repository, 'delete_follow_up')
    await this.#publishActivitySnapshot()
    this.options.log.info(
      {
        event: 'agent.run.follow_up_deleted',
        agentRunId,
        pendingMessageId,
        modelRequestId: pending.modelRequestId,
        pendingCount: active.pendingMessages.length
      },
      'Deleted a pending Agent Follow-up'
    )
  }

  async steerPendingFollowUp(agentRunId: string, pendingMessageId: string): Promise<void> {
    const active = this.#requireQueueableRun(agentRunId)
    const handle = active.handle
    const pending = this.#requirePendingMessage(active, pendingMessageId)
    const repository = new ModelRequestRepository(
      this.options.database,
      this.options.log,
      this.#now,
      this.#createId
    )
    const reservationId = await this.#takePendingFollowUp(
      active,
      pending,
      repository,
      'reserve_follow_up'
    )
    let modelRequestId: string | undefined
    try {
      this.#assertQueueRuntime(active, handle)
      modelRequestId = await this.#startQueuedModelRequest(
        active,
        repository,
        pending.content,
        'steer'
      )
      this.#assertQueueRuntime(active, handle)
      await this.#deliverQueuedMessage(active, handle, {
        kind: 'promote',
        message: pending,
        reservationId,
        modelRequestId
      })
      await this.#publishActivitySnapshot()
      this.options.log.info(
        {
          event: 'agent.run.follow_up_promoted',
          agentRunId,
          pendingMessageId,
          modelRequestId,
          pendingCount: active.pendingMessages.length
        },
        'Promoted a pending Agent Follow-up to Steer'
      )
    } catch (err) {
      this.options.log.error(
        { event: 'agent.run.follow_up_steer_failed', err, agentRunId, pendingMessageId },
        'Failed to promote an Agent Follow-up to Steer'
      )
      await this.#cleanupFailedQueueDelivery(active, handle, repository, {
        modelRequestId,
        reason: 'queue_promotion_failed',
        err
      })
      throw err
    }
  }

  async abort(agentRunId: string): Promise<void> {
    const active = this.#coordinator.runs.get(agentRunId)
    if (active === undefined) {
      const run = this.requireRun(agentRunId)
      if (run.status !== 'running') return
      throw new Error('Agent run is not active')
    }
    active.controller.abort(
      new AgentRunCancellationError('user_stopped', 'Agent run stopped by user')
    )
    this.options.log.info(
      {
        event: 'agent.run.stop_requested',
        agentSessionId: active.agentSessionId,
        agentRunId,
        activeCount: this.#coordinator.activeCount
      },
      'Agent run stop requested'
    )
    await active.completion
  }

  async answerUserQuestion(input: {
    agentSessionId: string
    agentRunId: string
    toolCallId: string
    answers: AskUserAnswer[]
    action?: 'answer' | 'decline'
  }): Promise<void> {
    const active = this.#requireActive(input.agentRunId)
    if (active.agentSessionId !== input.agentSessionId) {
      throw new Error('Agent clarification capability mismatch')
    }
    const pending = active.pendingQuestion
    if (pending === null || pending.toolCallId !== input.toolCallId) {
      throw new Error('Agent clarification is no longer pending')
    }
    if (pending.submitting) throw new Error('Agent clarification answer is already being submitted')
    if (input.action === 'decline') {
      await this.#declineUserQuestion(active, pending)
      return
    }
    const result = askUserResultSchema.parse({ answers: input.answers })
    if (result.answers.length !== pending.args.questions.length) {
      throw new Error('Every pending Agent question must be answered exactly once')
    }
    for (const [index, question] of pending.args.questions.entries()) {
      const answer = result.answers[index]
      if (answer?.questionId !== question.id) {
        throw new Error('Agent clarification answers must preserve question order and identity')
      }
      if (
        answer.kind === 'option' &&
        !question.options.some((option) => option.label === answer.value)
      ) {
        throw new Error('Agent clarification option is not available')
      }
    }
    pending.submitting = true
    await this.#publishActivitySnapshot()
    try {
      await this.#appendAndPublishEvent({
        sessionId: active.agentSessionId,
        runId: active.agentRunId,
        type: 'user_message',
        payload: agentUserMessagePayloadSchema.parse({
          content: clarificationHistoryMessage(result),
          delivery: 'clarification',
          timestamp: this.#now().getTime(),
          presentation: {
            kind: 'clarification_answer',
            toolCallId: pending.toolCallId
          }
        }),
        modelRequestId: pending.modelRequestId
      })
    } catch (err) {
      pending.submitting = false
      await this.#publishActivitySnapshot()
      throw err
    }
    this.options.log.info(
      {
        event: 'agent.question.answer_received',
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        toolCallId: pending.toolCallId,
        questionCount: pending.args.questions.length,
        answerKinds: result.answers.map((answer) => answer.kind),
        durationMs: Math.max(0, this.#now().getTime() - Date.parse(pending.startedAt))
      },
      'Received a bounded Agent clarification answer'
    )
    pending.resolveAnswers(result)
    const completion = await pending.completion
    if (!completion.ok) throw new Error('Agent clarification answer could not be delivered')
  }

  async #declineUserQuestion(active: ActiveRun, pending: PendingUserQuestion): Promise<void> {
    pending.submitting = true
    await this.#publishActivitySnapshot()
    try {
      await this.#appendAndPublishEvent({
        sessionId: active.agentSessionId,
        runId: active.agentRunId,
        type: 'user_message',
        payload: agentUserMessagePayloadSchema.parse({
          content:
            'The user declined to answer this clarification. Treat this as a decline, not an answer.',
          delivery: 'clarification',
          timestamp: this.#now().getTime(),
          presentation: {
            kind: 'clarification_answer',
            toolCallId: pending.toolCallId
          }
        }),
        modelRequestId: pending.modelRequestId
      })
    } catch (err) {
      pending.submitting = false
      await this.#publishActivitySnapshot()
      throw err
    }
    this.options.log.info(
      {
        event: 'agent.question.declined',
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        toolCallId: pending.toolCallId,
        questionCount: pending.args.questions.length
      },
      'Agent clarification was declined'
    )
    pending.rejectAnswers(new AgentUserQuestionDeclinedError())
    // ACP elicitation treats decline as a normal outcome. The waiter completes
    // with ok:false, but that must not become a Renderer operation failure.
    await pending.completion
  }

  async compactSession(agentSessionId: string): Promise<{ compactionId: string }> {
    this.#assertCompatibleSession(agentSessionId)
    if (this.#sessionHarness(agentSessionId).type === 'acp') {
      throw new Error('ACP conversations use the selected harness session history')
    }
    this.#assertSessionIdle(agentSessionId, 'compressing earlier conversation')
    this.#assertConversationReady(agentSessionId)
    const hasCompactionCandidate = this.options.database.immediate((native) =>
      native
        .prepare(`SELECT 1 FROM agent_events WHERE agent_session_id = ?
        AND type IN ('user_message', 'compaction_summary') LIMIT 1`)
        .get(agentSessionId)
    )
    if (!hasCompactionCandidate) {
      throw new Error('This conversation does not yet have an earlier completed turn to compress')
    }
    const compactionId = this.#createId()
    const controller = new AbortController()
    this.#reserveWorkSlot(agentSessionId, compactionId, 'manual_compaction', controller)
    const active: ActiveCompaction = {
      compactionId,
      agentSessionId,
      trigger: 'manual',
      phase: 'planning',
      startedAt: this.#now().toISOString(),
      controller,
      completion: Promise.resolve()
    }
    this.#coordinator.registerCompaction(active)
    try {
      await this.#compactor.started({
        agentSessionId,
        agentRunId: null,
        compactionId,
        trigger: 'manual'
      })
    } catch (err) {
      this.#coordinator.finishCompaction(active)
      this.#releaseWorkSlot(agentSessionId, compactionId, 'manual_compaction')
      throw err
    }
    active.completion = this.#executeManualCompaction(active).finally(() => {
      if (this.#coordinator.compactions.get(compactionId) === active) {
        this.#coordinator.finishCompaction(active)
      }
      this.#releaseWorkSlot(agentSessionId, compactionId, 'manual_compaction')
      void this.#publishSession(agentSessionId, false)
    })
    void this.#publishActivitySnapshot()
    await this.#publishSession(agentSessionId, false)
    // error-handling: allow owner=agent-compaction reason=background-completion
    void active.completion.catch(() => undefined)
    return { compactionId }
  }

  async stopCompaction(agentSessionId: string, compactionId: string): Promise<void> {
    const active = this.#coordinator.compactions.get(compactionId)
    if (active === undefined || active.agentSessionId !== agentSessionId) {
      throw new Error('Conversation compaction is not active')
    }
    active.controller.abort(new Error('Conversation compaction stopped by user'))
    await active.completion
  }

  async #executeManualCompaction(active: ActiveCompaction): Promise<void> {
    try {
      await this.#withSessionProvider(
        active.agentSessionId,
        async (config, credential, resolved) => {
          const modelLimits = agentModelLimitsFromResolved(resolved, this.#now())
          active.phase = 'summarizing'
          void this.#publishActivitySnapshot()
          const compacted = await this.#compactor.run({
            agentSessionId: active.agentSessionId,
            agentRunId: null,
            compactionId: active.compactionId,
            trigger: 'manual',
            config,
            credential,
            modelLimits,
            runtimeModel: agentRuntimeModelFromResolved(resolved),
            signal: active.controller.signal,
            conversationBudgetTokens: agentMessageBudget(8_192, modelLimits),
            estimatedHistoryTokensBefore: estimateAgentTokens(
              loadContinuousRuntimeHistory(this.options.database, active.agentSessionId)
            ),
            requestedOutputTokens: 8_192
          })
          if (!compacted) throw new Error('Conversation has no history to summarize')
        }
      )
      this.options.log.info(
        {
          event: 'agent.compaction.manual_completed',
          agentSessionId: active.agentSessionId,
          compactionId: active.compactionId
        },
        'Manual Agent context compaction completed'
      )
    } catch (err) {
      const failure = compactionFailurePayload(err, active.controller.signal.aborted)
      this.options.log.error(
        {
          event: 'agent.compaction.manual_failed',
          err,
          agentSessionId: active.agentSessionId,
          compactionId: active.compactionId
        },
        'Manual Agent context compaction failed'
      )
      await this.#compactor.failed({
        agentSessionId: active.agentSessionId,
        agentRunId: null,
        compactionId: active.compactionId,
        trigger: 'manual',
        ...failure,
        aborted: active.controller.signal.aborted
      })
    }
  }

  async close(): Promise<void> {
    const cancellation = new AgentRunCancellationError('project_closed', 'Project is closing')
    const startingRuns = [...this.#coordinator.starting.values()]
    for (const starting of startingRuns) starting.controller.abort(cancellation)
    for (const active of this.#coordinator.runs.values()) active.controller.abort(cancellation)
    const titleCompletions = this.#titles.abortAll()
    const compactions = [...this.#coordinator.compactions.values()]
    for (const compaction of compactions) {
      compaction.controller.abort(new Error('Project is closing'))
    }
    await Promise.allSettled(startingRuns.map((starting) => starting.completion))
    const activeRuns = [...this.#coordinator.runs.values()]
    for (const active of activeRuns) active.controller.abort(cancellation)
    await Promise.allSettled([
      ...activeRuns.map((active) => active.completion),
      ...titleCompletions,
      ...compactions.map((compaction) => compaction.completion)
    ])
    this.options.acpContext?.revokeSession(this.options.projectSessionId)
    this.options.attachments.releaseAll()
  }

  projectActivitySnapshot(): AgentProjectActivitySnapshot {
    const activeRuns = [...this.#coordinator.runs.values()].map((active) => {
      const persisted = this.requireRun(active.agentRunId)
      return {
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        phase: active.phase,
        partialText: truncateUtf8(active.partialText, AGENT_LIVE_PARTIAL_MAX_BYTES),
        pendingMessages: active.pendingMessages.map((message) => ({
          pendingMessageId: message.pendingMessageId,
          content: message.content,
          attachmentIds: message.attachmentIds,
          queuedAt: message.queuedAt
        })),
        pendingQuestion:
          active.pendingQuestion === null
            ? null
            : {
                toolCallId: active.pendingQuestion.toolCallId,
                questions: active.pendingQuestion.args.questions,
                submitting: active.pendingQuestion.submitting,
                startedAt: active.pendingQuestion.startedAt
              },
        startedAt: persisted.startedAt
      }
    })
    const startingRuns = [...this.#coordinator.starting.values()]
      .filter((starting) => !this.#coordinator.runs.has(starting.agentRunId))
      .map((starting) => ({
        agentSessionId: starting.agentSessionId,
        agentRunId: starting.agentRunId,
        phase: 'routing' as const,
        partialText: '',
        pendingMessages: [],
        startedAt: starting.startedAt
      }))
    const compactions = [...this.#coordinator.compactions.values()].map((compaction) => ({
      compactionId: compaction.compactionId,
      agentSessionId: compaction.agentSessionId,
      trigger: compaction.trigger,
      phase: compaction.phase,
      startedAt: compaction.startedAt
    }))
    return agentProjectActivitySnapshotSchema.parse({
      activeCount: this.#coordinator.activeCount,
      runs: [...startingRuns, ...activeRuns],
      compactions
    })
  }

  async recordApprovalDecision(input: {
    agentSessionId: string
    agentRunId: string
    proposalId: string
    decision: 'approved' | 'rejected'
    continueRequested: boolean
  }): Promise<void> {
    const run = this.requireRun(input.agentRunId)
    if (run.agentSessionId !== input.agentSessionId) {
      throw new Error('Approval decision does not belong to the Agent run')
    }
    await this.#appendAndPublishEvent({
      sessionId: input.agentSessionId,
      runId: input.agentRunId,
      type: 'approval_decision',
      payload: {
        schemaVersion: 2,
        proposalId: input.proposalId,
        decision: input.decision,
        continueRequested: input.continueRequested,
        actor: 'user',
        timestamp: this.#now().getTime()
      },
      modelRequestId: null
    })
  }

  #requireQueueableRun(agentRunId: string): QueueableRun {
    const active = this.#requireActive(agentRunId)
    if (active.phase !== 'running') {
      throw new Error(
        active.phase === 'compacting'
          ? 'Earlier conversation is still being summarized'
          : 'Writing skill selection is still in progress'
      )
    }
    if (active.reviewPause !== null) {
      throw new Error('Agent conversation is waiting for review')
    }
    if (active.controller.signal.aborted) {
      throw active.controller.signal.reason instanceof Error
        ? active.controller.signal.reason
        : new AgentRunCancellationError('user_stopped', 'Agent run was stopped')
    }
    if (active.handle === null) throw new Error('Agent run is not active')
    return active as QueueableRun
  }

  #isCurrentQueueRuntime(active: ActiveRun, handle: AgentSessionRunHandle): boolean {
    return (
      active.handle === handle &&
      (active.phase === 'running' || active.phase === 'awaiting_input') &&
      active.reviewPause === null &&
      !active.controller.signal.aborted &&
      this.#coordinator.runs.get(active.agentRunId) === active
    )
  }

  #assertQueueRuntime(active: ActiveRun, handle: AgentSessionRunHandle): void {
    if (!this.#isCurrentQueueRuntime(active, handle)) {
      throw new Error('Agent run ended or changed before the message could be delivered')
    }
  }

  #requirePendingMessage(active: ActiveRun, pendingMessageId: string): PendingFollowUpMessage {
    const pending = active.pendingMessages.find(
      (message) => message.pendingMessageId === pendingMessageId
    )
    if (pending === undefined) throw new Error('The waiting message is no longer pending')
    return pending
  }

  #removePendingMessage(active: ActiveRun, pendingMessageId: string): void {
    const index = active.pendingMessages.findIndex(
      (message) => message.pendingMessageId === pendingMessageId
    )
    if (index >= 0) {
      active.pendingMessages.splice(index, 1)
      this.options.attachments.release(`queue:${pendingMessageId}`)
    }
  }

  async #takePendingFollowUp(
    active: QueueableRun,
    pending: PendingFollowUpMessage,
    repository: ModelRequestRepository,
    operation: 'delete_follow_up' | 'reserve_follow_up'
  ): Promise<string> {
    const handle = active.handle
    const actionId = this.#createId()
    const outcome = await handle.queueAction({
      operation,
      projectSessionId: this.options.projectSessionId,
      agentSessionId: active.agentSessionId,
      agentRunId: active.agentRunId,
      actionId,
      pendingMessageId: pending.pendingMessageId
    })
    if (outcome !== 'completed') throw new Error('The waiting message is already being processed')
    try {
      this.#removePendingMessage(active, pending.pendingMessageId)
      await this.#retireQueuedModelRequest(
        active,
        repository,
        pending.modelRequestId,
        operation === 'delete_follow_up' ? 'queue_deleted' : 'queue_promoted_to_steer'
      )
    } catch (err) {
      this.options.log.error(
        {
          event: 'agent.run.follow_up_retirement_failed',
          err,
          operation,
          agentRunId: active.agentRunId,
          pendingMessageId: pending.pendingMessageId,
          modelRequestId: pending.modelRequestId
        },
        'Failed to retire a pending Agent Follow-up after worker removal'
      )
      if (this.#isCurrentQueueRuntime(active, handle)) active.controller.abort(err)
      throw err
    }
    return actionId
  }

  async #cleanupFailedQueueDelivery(
    active: ActiveRun,
    handle: AgentSessionRunHandle,
    repository: ModelRequestRepository,
    failure: {
      modelRequestId: string | undefined
      pendingMessageId?: string
      reason: 'queue_delivery_failed' | 'queue_promotion_failed'
      err: unknown
    }
  ): Promise<void> {
    try {
      if (failure.pendingMessageId !== undefined) {
        this.#removePendingMessage(active, failure.pendingMessageId)
      }
      if (failure.modelRequestId !== undefined) {
        await this.#retireQueuedModelRequest(
          active,
          repository,
          failure.modelRequestId,
          failure.reason
        )
      }
    } finally {
      if (this.#isCurrentQueueRuntime(active, handle)) active.controller.abort(failure.err)
    }
  }

  #retireQueuedModelRequest(
    active: ActiveRun,
    repository: ModelRequestRepository,
    modelRequestId: string,
    reason: string
  ): Promise<void> {
    active.authorizedModelRequestIds.delete(modelRequestId)
    active.snapshots.delete(modelRequestId)
    return this.#abortPendingModelRequest(active, repository, modelRequestId, reason)
  }

  #abortPendingModelRequest(
    active: ActiveRun,
    repository: ModelRequestRepository,
    modelRequestId: string,
    reason: string
  ): Promise<void> {
    const inFlight = this.#modelRequestAborts.get(modelRequestId)
    if (inFlight !== undefined) return inFlight
    if (!active.pendingModelRequestIds.has(modelRequestId)) return Promise.resolve()

    const abort = repository
      .abort(modelRequestId, reason)
      .then(() => {
        active.pendingModelRequestIds.delete(modelRequestId)
        this.#releaseAcpModelRequest(active, modelRequestId)
      })
      .finally(() => {
        this.#modelRequestAborts.delete(modelRequestId)
      })
    this.#modelRequestAborts.set(modelRequestId, abort)
    return abort
  }

  async #startQueuedModelRequest(
    active: ActiveRun,
    repository: ModelRequestRepository,
    content: string,
    delivery: 'steer' | 'follow_up'
  ): Promise<string> {
    const save = repository
      .start({
        operation: 'agent',
        provider: active.config,
        request: { content, delivery },
        thinkingLevel: active.thinkingLevel,
        inputItems: 1,
        operationId: active.operationId,
        agentRunId: active.agentRunId,
        projectSessionId: this.options.projectSessionId
      })
      .then(({ modelRequestId }) => {
        active.pendingModelRequestIds.add(modelRequestId)
        return modelRequestId
      })
    active.queueRequestSaves.add(save)
    try {
      return await save
    } finally {
      active.queueRequestSaves.delete(save)
    }
  }

  async #deliverQueuedMessage(
    active: ActiveRun,
    handle: AgentSessionRunHandle,
    delivery: QueuedMessageDelivery
  ): Promise<void> {
    const { message, modelRequestId } = delivery
    await this.#appendAndPublishEvent({
      sessionId: active.agentSessionId,
      runId: active.agentRunId,
      type: 'user_message',
      payload: agentUserMessagePayloadSchema.parse({
        content: message.content,
        attachmentIds: message.attachmentIds,
        delivery: delivery.kind === 'consume' ? 'follow_up' : 'steer',
        timestamp: message.timestamp
      }),
      modelRequestId
    })
    // A stopped run no longer needs a reply to its worker's consumption request.
    if (delivery.kind === 'consume' && !this.#isCurrentQueueRuntime(active, handle)) return
    this.#assertQueueRuntime(active, handle)

    const { snapshot, systemPrompt } =
      delivery.kind === 'steer'
        ? this.#buildQueuedContext(active, modelRequestId, message.content)
        : delivery.message
    if (delivery.kind === 'consume') {
      this.#removePendingMessage(active, delivery.message.pendingMessageId)
    }
    active.authorizedModelRequestIds.add(modelRequestId)
    active.snapshots.set(modelRequestId, snapshot)
    const capability = {
      projectSessionId: this.options.projectSessionId,
      agentSessionId: active.agentSessionId,
      agentRunId: active.agentRunId,
      modelRequestId
    }
    active.systemPrompt = systemPrompt

    switch (delivery.kind) {
      case 'steer':
        handle.steer({
          ...capability,
          content: message.content,
          images: delivery.message.images,
          timestamp: message.timestamp,
          systemPrompt
        })
        return
      case 'promote': {
        const outcome = await handle.queueAction({
          ...capability,
          operation: 'commit_follow_up_steer',
          actionId: this.#createId(),
          reservationId: delivery.reservationId,
          systemPrompt
        })
        if (outcome !== 'completed') throw new Error('The waiting message could not be steered')
        return
      }
      case 'consume':
        handle.authorizeFollowUpConsumption({
          ...capability,
          consumptionId: delivery.consumptionId,
          pendingMessageId: delivery.message.pendingMessageId
        })
        await this.#publishActivitySnapshot()
        this.options.log.info(
          {
            event: 'agent.run.follow_up_consumed',
            agentRunId: active.agentRunId,
            pendingMessageId: delivery.message.pendingMessageId,
            modelRequestId
          },
          'Authorized a consumed Agent Follow-up'
        )
    }
  }

  #buildQueuedContext(active: ActiveRun, modelRequestId: string, content: string) {
    return this.options.contextBuilder.build({
      prompt: content,
      editorContext: active.editorContext,
      snapshotId: modelRequestId,
      skillPrompt: active.skillPrompt,
      interactionMode: active.interactionMode
    })
  }

  async #queueMessage(
    agentRunId: string,
    delivery: 'steer' | 'follow_up',
    rawContent: string,
    attachmentIds?: string[]
  ): Promise<void> {
    const active = this.#requireQueueableRun(agentRunId)
    const handle = active.handle
    const content = agentUserMessagePayloadSchema.shape.content.parse(rawContent)
    const images = await this.#loadImages(active.agentSessionId, attachmentIds)
    this.#requireQueueableRun(agentRunId)
    this.#assertQueueRuntime(active, handle)
    if (!content.trim() && images.length === 0) throw new Error('Enter text or add an image')
    this.#assertImageModel(active.runtimeModel, images.length > 0)
    this.#assertQueueImageBudget(active, images)
    if (delivery === 'follow_up') this.#assertFollowUpCapacity(active, content)
    const timestamp = this.#now().getTime()
    const waiting =
      delivery === 'follow_up'
        ? { queuedAt: this.#now().toISOString(), pendingMessageId: this.#createId() }
        : null
    const repository = new ModelRequestRepository(
      this.options.database,
      this.options.log,
      this.#now,
      this.#createId
    )
    const modelRequestId = await this.#startQueuedModelRequest(
      active,
      repository,
      content,
      delivery
    )
    let pendingBytes = 0
    try {
      this.#requireQueueableRun(agentRunId)
      this.#assertQueueRuntime(active, handle)
      this.#assertQueueImageBudget(active, images)
      // Model request persistence yields. Recheck capacity before adding a waiting item.
      if (waiting !== null) pendingBytes = this.#assertFollowUpCapacity(active, content)
    } catch (err) {
      this.options.log.error(
        {
          event: 'agent.run.queue_authorization_failed',
          err,
          agentRunId,
          modelRequestId,
          delivery
        },
        'Agent queued message authorization failed'
      )
      try {
        await this.#abortPendingModelRequest(
          active,
          repository,
          modelRequestId,
          'queue_authorization_failed'
        )
      } catch (abortErr) {
        this.options.log.error(
          {
            event: 'agent.run.queue_rejection_abort_failed',
            err: abortErr,
            agentRunId,
            modelRequestId
          },
          'Failed to abort an Agent model request rejected by queue admission'
        )
        if (this.#isCurrentQueueRuntime(active, handle)) active.controller.abort(abortErr)
      }
      throw err
    }

    try {
      if (waiting === null) {
        await this.#deliverQueuedMessage(active, handle, {
          kind: 'steer',
          modelRequestId,
          message: { content, attachmentIds, images, timestamp }
        })
      } else {
        const { systemPrompt, snapshot } = this.#buildQueuedContext(active, modelRequestId, content)
        this.options.attachments.retain(
          `queue:${waiting.pendingMessageId}`,
          active.agentSessionId,
          attachmentIds ?? []
        )
        const message = {
          pendingMessageId: waiting.pendingMessageId,
          modelRequestId,
          content,
          images,
          timestamp,
          systemPrompt
        }
        active.pendingMessages.push({
          ...message,
          attachmentIds,
          queuedAt: waiting.queuedAt,
          snapshot
        })
        handle.followUp({
          ...message,
          projectSessionId: this.options.projectSessionId,
          agentSessionId: active.agentSessionId,
          agentRunId: active.agentRunId
        })
      }
      this.options.attachments.release(`draft:${active.agentSessionId}`, attachmentIds ?? [])
    } catch (err) {
      this.options.log.error(
        {
          event: waiting === null ? 'agent.run.steer_failed' : 'agent.run.follow_up_queue_failed',
          err,
          agentRunId,
          modelRequestId
        },
        waiting === null ? 'Failed to steer an Agent message' : 'Failed to queue an Agent Follow-up'
      )
      await this.#cleanupFailedQueueDelivery(active, handle, repository, {
        modelRequestId,
        pendingMessageId: waiting?.pendingMessageId,
        reason: 'queue_delivery_failed',
        err
      })
      throw err
    }
    if (waiting === null) return
    const { pendingMessageId } = waiting
    await this.#publishActivitySnapshot()
    this.options.log.info(
      {
        event: 'agent.run.follow_up_queued',
        agentRunId,
        pendingMessageId,
        modelRequestId,
        pendingCount: active.pendingMessages.length,
        pendingBytes
      },
      'Queued an Agent Follow-up'
    )
  }

  #assertFollowUpCapacity(active: ActiveRun, content: string): number {
    if (active.pendingMessages.length >= AGENT_PENDING_MESSAGE_LIMIT) {
      throw new Error(`Up to ${AGENT_PENDING_MESSAGE_LIMIT} messages can wait in this run`)
    }
    const pendingBytes = active.pendingMessages.reduce(
      (total, message) => total + Buffer.byteLength(message.content),
      Buffer.byteLength(content)
    )
    if (pendingBytes > AGENT_PENDING_MESSAGE_MAX_BYTES) {
      throw new Error('Waiting messages cannot exceed 1 MiB in this run')
    }
    return pendingBytes
  }

  async #handleRuntimeEvent(agentRunId: string, event: AgentRuntimeEvent): Promise<void> {
    const active = this.#requireActive(agentRunId)
    if (event.type === 'assistant_delta') {
      active.partialText = truncateUtf8(
        `${active.partialText}${event.delta}`,
        AGENT_LIVE_PARTIAL_MAX_BYTES
      )
      await this.#publishDelta(active.agentSessionId, active.agentRunId, event.delta)
      return
    }
    if (event.type === 'queue_updated') return
    if (event.type === 'queue_action_completed') return
    if (event.type === 'follow_up_consumption_requested') {
      await this.#authorizeFollowUpConsumption(active, event)
      return
    }
    if (event.type === 'model_call_requested') {
      await this.#authorizeToolContinuation(active, event.continuationId)
      return
    }
    if (!active.authorizedModelRequestIds.has(event.modelRequestId)) {
      throw new Error('Agent event refers to an unauthorized model request')
    }
    if (event.type === 'model_trace_capture_requested') {
      const trace = new AgentTraceRepository(
        this.options.database,
        this.options.log,
        this.#now,
        this.#createId
      )
      const toolCallId = event.documents
        .map((document) => document.metadata?.toolCallId)
        .find((value): value is string => typeof value === 'string')
      trace.capture({
        modelRequestId: event.modelRequestId,
        purpose: event.purpose,
        apiId: event.apiId,
        traceId: active.agentRunId,
        spanId: event.modelRequestId,
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        ...(toolCallId === undefined ? {} : { toolCallId }),
        physicalAttempt: event.physicalAttempt,
        documents: event.documents
      })
      if (
        event.purpose === 'tool_continuation' &&
        active.skillTraceToolCallId !== undefined &&
        event.documents.some((document) => document.kind === 'harness_request')
      ) {
        trace.capture({
          modelRequestId: event.modelRequestId,
          purpose: event.purpose,
          apiId: event.apiId,
          traceId: active.agentRunId,
          spanId: event.modelRequestId,
          agentSessionId: active.agentSessionId,
          agentRunId: active.agentRunId,
          toolCallId: active.skillTraceToolCallId,
          physicalAttempt: trace.nextDocumentOccurrence(event.modelRequestId, 'skill_content'),
          documents: [
            {
              kind: 'skill_content',
              value: {
                snapshot: active.skillSnapshot,
                injectedPrompt: active.skillPrompt
              },
              metadata: { nextModelRequestId: event.modelRequestId }
            }
          ]
        })
        active.skillTraceToolCallId = undefined
      }
      return
    }
    if (event.type === 'model_call_retrying') {
      this.options.log.info(
        {
          event: 'agent.provider_retry.scheduled',
          agentRunId: active.agentRunId,
          modelRequestId: event.modelRequestId,
          completedAttempts: event.completedAttempts,
          maxAttempts: event.maxAttempts,
          delayMs: event.delayMs,
          reasonCode: event.reasonCode
        },
        'Agent provider retry scheduled'
      )
      return
    }
    const repository = new ModelRequestRepository(
      this.options.database,
      this.options.log,
      this.#now,
      this.#createId
    )
    if (event.type === 'tool_attempted' || event.type === 'tool_preflight_failed') {
      const { type, modelRequestId, ...payload } = event
      if (event.type === 'tool_preflight_failed') {
        const err =
          event.diagnostic?.details === undefined
            ? new Error(event.diagnostic?.message ?? 'Tool preparation failed before Main dispatch')
            : reconstructAgentDiagnosticError(event.diagnostic.details)
        const details = this.#runDiagnostic(active, err, 'tool.preflight')
        this.options.log.warn(
          {
            event: 'agent.tool.preflight_failed',
            err,
            agentRunId: active.agentRunId,
            modelRequestId,
            toolName: event.requestedToolName,
            phase: event.phase,
            code: event.diagnostic?.code,
            paths: event.diagnostic?.paths,
            pathCount: event.diagnostic?.paths.length ?? 0,
            durationMs: event.durationMs
          },
          'Agent tool failed before Main dispatch'
        )
        Object.assign(payload, {
          diagnostic: {
            code: event.diagnostic?.code ?? 'preparation_failed',
            paths: event.diagnostic?.paths ?? [],
            message: details.message.slice(0, 1_000),
            details
          }
        })
      }
      await this.#appendAndPublishEvent({
        sessionId: active.agentSessionId,
        runId: active.agentRunId,
        type,
        payload,
        modelRequestId
      })
      return
    }
    if (event.type === 'acp_progress') {
      await this.#appendAndPublishEvent({
        sessionId: active.agentSessionId,
        runId: active.agentRunId,
        type: 'acp_progress',
        payload: event.payload,
        modelRequestId: event.modelRequestId
      })
      return
    }
    if (event.type === 'model_call_finished') {
      const trace = new AgentTraceRepository(
        this.options.database,
        this.options.log,
        this.#now,
        this.#createId
      )
      const failure = await completeModelCall(repository, event, 'writing')
      if (trace.exists(event.modelRequestId)) {
        const completion = traceCompletion(event)
        if (failure === null) trace.complete(completion)
        else trace.fail({ ...completion, failureCode: failure.code })
      }
      active.pendingModelRequestIds.delete(event.modelRequestId)
      this.#releaseAcpModelRequest(active, event.modelRequestId)
      return
    }
    if (event.type !== 'assistant_message') return
    await this.#appendAndPublishEvent({
      sessionId: active.agentSessionId,
      runId: active.agentRunId,
      type: 'assistant_message',
      payload: event.message,
      modelRequestId: event.modelRequestId
    })
    active.partialText = ''
  }

  async #authorizeFollowUpConsumption(
    active: ActiveRun,
    event: Extract<AgentRuntimeEvent, { type: 'follow_up_consumption_requested' }>
  ): Promise<void> {
    const handle = active.handle
    if (handle === null || !this.#isCurrentQueueRuntime(active, handle)) return
    const pending = this.#requirePendingMessage(active, event.pendingMessageId)
    if (pending.modelRequestId !== event.modelRequestId) {
      throw new Error('Agent Follow-up consumption capability mismatch')
    }
    await this.#deliverQueuedMessage(active, handle, {
      kind: 'consume',
      message: pending,
      consumptionId: event.consumptionId,
      modelRequestId: pending.modelRequestId
    })
  }

  async #authorizeToolContinuation(active: ActiveRun, continuationId: string): Promise<void> {
    if (active.phase !== 'running' || active.handle === null) {
      throw new Error('Agent continuation is unavailable during writing skill selection')
    }
    const handle = active.handle
    if (active.reviewPause !== null) {
      throw new Error('Agent continuation is blocked while review is pending')
    }
    if (active.controller.signal.aborted) {
      throw active.controller.signal.reason instanceof Error
        ? active.controller.signal.reason
        : new AgentRunCancellationError('user_stopped', 'Agent run was stopped')
    }
    const repository = new ModelRequestRepository(
      this.options.database,
      this.options.log,
      this.#now,
      this.#createId
    )
    try {
      await active.toolContinuations.authorize({
        repository,
        log: this.options.log,
        request: {
          provider: active.config,
          thinkingLevel: active.thinkingLevel,
          operationId: active.operationId,
          agentRunId: active.agentRunId,
          projectSessionId: this.options.projectSessionId
        },
        continuationId,
        pendingModelRequestIds: active.pendingModelRequestIds,
        canSend: () => active.phase === 'running' && this.#isCurrentQueueRuntime(active, handle),
        send: async (modelRequestId) => {
          const { snapshot, systemPrompt: rebuiltSystemPrompt } = this.options.contextBuilder.build(
            {
              prompt: TOOL_CONTINUATION_REQUEST,
              editorContext: active.editorContext,
              snapshotId: modelRequestId,
              skillPrompt: active.skillPrompt,
              interactionMode: active.interactionMode
            }
          )
          const systemPrompt =
            active.harness.type === 'acp' ? active.systemPrompt : rebuiltSystemPrompt
          const acpSnapshot = await this.#captureAcpSnapshot(active, modelRequestId)
          active.authorizedModelRequestIds.add(modelRequestId)
          active.snapshots.set(modelRequestId, acpSnapshot ?? snapshot)
          active.systemPrompt = systemPrompt
          handle.authorizeModelCall({
            projectSessionId: this.options.projectSessionId,
            agentSessionId: active.agentSessionId,
            agentRunId: active.agentRunId,
            continuationId,
            modelRequestId,
            systemPrompt,
            interactionMode: active.interactionMode,
            activeToolGroups: active.activeToolGroups,
            runtimeMessageBudgetTokens: this.#runtimeMessageBudget(
              active,
              systemPrompt,
              active.activeToolGroups
            )
          })
          this.options.log.info(
            {
              event: 'agent.run.tool_continuation_authorized',
              agentRunId: active.agentRunId,
              modelRequestId,
              continuationId
            },
            'Authorized an Agent model call after tool execution'
          )
        }
      })
    } catch (err) {
      this.options.log.error(
        {
          event: 'agent.run.tool_continuation_authorization_failed',
          err,
          agentRunId: active.agentRunId,
          continuationId
        },
        'Failed to authorize an Agent model call after tool execution'
      )
      active.controller.abort(err)
      throw err
    }
  }

  async #handleToolRequest(
    agentRunId: string,
    request: AgentToolRequest,
    signal: AbortSignal
  ): Promise<AgentToolResponse> {
    const active = this.#requireActive(agentRunId)
    const authorization = authorizeAgentToolRequest({
      request,
      projectSessionId: this.options.projectSessionId,
      agentSessionId: active.agentSessionId,
      agentRunId: active.agentRunId,
      authorizedModelRequestIds: active.authorizedModelRequestIds,
      activeToolGroups: active.activeToolGroups,
      interactionMode: active.interactionMode,
      signalAborted: signal.aborted
    })
    if (authorization === 'capability_mismatch') {
      this.options.log.error(
        {
          event: 'agent.tool.unauthorized',
          traceId: active.agentRunId,
          agentSessionId: active.agentSessionId,
          err: new Error('Agent tool request capability mismatch'),
          agentRunId,
          modelRequestId: request.modelRequestId,
          toolCallId: request.toolCallId,
          toolName: request.toolName
        },
        'Rejected an unauthorized Agent tool request'
      )
      return toolErrorResponse(request, 'unauthorized', 'Agent tool request is unauthorized', false)
    }
    if (authorization === 'aborted') {
      return toolErrorResponse(request, 'aborted', 'Agent tool request was aborted', true)
    }
    if (authorization === 'inactive_group') {
      this.options.log.warn(
        {
          event: 'agent.tool.inactive_group_rejected',
          traceId: active.agentRunId,
          agentSessionId: active.agentSessionId,
          agentRunId,
          modelRequestId: request.modelRequestId,
          toolCallId: request.toolCallId,
          toolName: request.toolName,
          activeToolGroups: active.activeToolGroups
        },
        'Rejected an Agent tool outside the active writing tool groups'
      )
      return toolErrorResponse(
        request,
        'unauthorized',
        'Agent tool is not active for this run',
        false
      )
    }
    const toolStartedAt = this.#now().getTime()
    const skillDisplayName =
      request.toolName === 'read_writing_skill' &&
      active.skillState !== null &&
      this.options.skillRouter.displayNameForUri !== undefined
        ? this.options.skillRouter.displayNameForUri(active.skillState, request.args.uri)
        : null
    const callArgs =
      request.toolName === 'read_writing_skill'
        ? safeSkillActivityProjection(request.args.uri, skillDisplayName ?? 'Writing Skill')
        : request.args
    const callPayload = agentToolCallPayloadSchema.parse({
      toolCallId: request.toolCallId,
      toolName: request.toolName,
      contractVersion: AGENT_TOOL_DESCRIPTORS[request.toolName].contractVersion,
      args: callArgs,
      timestamp: toolStartedAt
    })
    const toolCallEvent = await this.#appendAndPublishEvent({
      sessionId: active.agentSessionId,
      runId: active.agentRunId,
      type: 'tool_call',
      payload: callPayload,
      modelRequestId: request.modelRequestId
    })
    const deadlineSignal =
      request.toolName === 'ask_user'
        ? null
        : AbortSignal.timeout(AGENT_TOOL_DESCRIPTORS[request.toolName].deadlineMs)
    const toolSignal = deadlineSignal === null ? signal : AbortSignal.any([signal, deadlineSignal])
    try {
      const data = await this.#dispatchToolRequest(active, request, toolSignal, toolCallEvent)
      return await this.#projectToolSuccess(active, request, data)
    } catch (err) {
      return this.#projectToolFailure(active, request, signal, deadlineSignal, toolStartedAt, err)
    }
  }

  async #dispatchToolRequest(
    active: ActiveRun,
    request: AgentToolRequest,
    signal: AbortSignal,
    toolCallEvent: AgentEventRecord
  ): Promise<unknown> {
    if (request.toolName === 'ask_user') {
      return this.#waitForUserAnswer(active, request, signal)
    }
    if (request.toolName === 'activate_tool_groups') {
      const requested = request.args.groups
      const alreadyActive = requested.filter((group) => active.activeToolGroups.includes(group))
      const activated = requested.filter((group) => !active.activeToolGroups.includes(group))
      const activeGroups = [...active.activeToolGroups, ...activated]
      try {
        this.#runtimeMessageBudget(active, active.systemPrompt, activeGroups)
      } catch (err) {
        throw new AgentToolDomainError(
          'unavailable',
          'The selected model cannot safely fit the requested writing tool groups',
          false,
          { cause: err }
        )
      }
      active.activeToolGroups = activeGroups
      const data = { activated, alreadyActive, activeGroups }
      this.options.log.info(
        {
          event: 'agent.tool_groups.activated',
          agentRunId: active.agentRunId,
          activated,
          alreadyActive,
          activeToolGroups: activeGroups
        },
        'Activated writing tool groups for the current Agent run'
      )
      return data
    }
    if (request.toolName === 'read_writing_skill') {
      if (this.options.skillRouter.read === undefined || active.skillState === null) {
        throw new AgentToolDomainError('unavailable', 'Writing Skills are unavailable', true)
      }
      const read = await this.options.skillRouter.read(
        active.skillState,
        request.args.uri,
        request.modelRequestId,
        signal
      )
      active.skillSnapshot = read.snapshot
      active.skillPrompt = read.prompt
      active.skillTraceToolCallId = request.toolCallId
      this.#updateSkillSnapshot(active.agentRunId, read.snapshot)
      const trace = new AgentTraceRepository(
        this.options.database,
        this.options.log,
        this.#now,
        this.#createId
      )
      trace.capture({
        modelRequestId: request.modelRequestId,
        purpose: 'tool_continuation',
        apiId: active.runtimeModel.api,
        traceId: active.agentRunId,
        spanId: request.modelRequestId,
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        toolCallId: request.toolCallId,
        physicalAttempt: trace.nextDocumentOccurrence(request.modelRequestId, 'skill_content'),
        documents: [
          {
            kind: 'skill_content',
            value: {
              skillId: read.data.skillId,
              displayName: read.data.displayName,
              commit: read.data.commit,
              relativePath: read.data.relativePath,
              sha256: read.data.sha256,
              byteSize: read.data.byteSize,
              content: read.data.content
            }
          }
        ]
      })
      return read.data
    }
    return this.options.tools.execute({
      toolName: request.toolName,
      args: request.args,
      editorContext: active.editorContext,
      agentSessionId: active.agentSessionId,
      agentRunId: active.agentRunId,
      toolCallId: request.toolCallId,
      toolCallEventId: toolCallEvent.agentEventId,
      modelRequestId: request.modelRequestId,
      snapshot: active.snapshots.get(request.modelRequestId),
      signal
    })
  }

  async #projectToolSuccess(
    active: ActiveRun,
    request: AgentToolRequest,
    rawData: unknown
  ): Promise<AgentToolResponse> {
    let data = rawData
    const tools = this.options.tools
    const proposal = mutationProposalToolResultSchema.safeParse(data)
    if (proposal.success) {
      // The approval decision reads the session's current mode rather than the
      // run-start snapshot so mid-run mode changes apply to the next proposal.
      const currentApprovalMode = this.#sessionApprovalMode(active.agentSessionId)
      const shouldAutoApprove =
        tools.shouldAutoApprove?.(
          active.agentSessionId,
          proposal.data.proposalId,
          currentApprovalMode
        ) ?? false
      if (shouldAutoApprove) {
        if (tools.approveProposalAutomatically === undefined) {
          throw new AgentToolDomainError('unavailable', 'Automatic approval is unavailable', true)
        }
        this.options.log.info(
          {
            event: 'agent.approval.auto_started',
            proposalId: proposal.data.proposalId,
            kind: proposal.data.kind,
            mode: currentApprovalMode
          },
          'Automatic Agent proposal approval started'
        )
        const outcome = await tools.approveProposalAutomatically(
          active.agentSessionId,
          proposal.data.proposalId,
          true
        )
        data = submitResultFromOutcome(
          outcome,
          tools.getProposal?.(active.agentSessionId, outcome.effectiveProposalId),
          {
            createdSectionRefs: proposal.data.createdSectionRefs,
            createdBlockRefs: proposal.data.createdBlockRefs
          }
        )
      } else {
        data = submitChangeResultSchema.parse({
          proposal: {
            proposalId: proposal.data.proposalId,
            kind: proposal.data.kind,
            status: 'pending'
          },
          application: {
            status: 'not_applied',
            ...(proposal.data.createdSectionRefs === undefined
              ? {}
              : { createdSectionRefs: proposal.data.createdSectionRefs }),
            ...(proposal.data.createdBlockRefs === undefined
              ? {}
              : { createdBlockRefs: proposal.data.createdBlockRefs })
          },
          continuation: 'pause_for_review',
          warnings: []
        })
        active.reviewPause = {
          proposalId: proposal.data.proposalId,
          kind: proposal.data.kind
        }
      }
    }
    const provenance = extractToolProvenance(data)
    const resultPayload = agentToolResultPayloadSchema.parse({
      toolCallId: request.toolCallId,
      toolName: request.toolName,
      contractVersion: AGENT_TOOL_DESCRIPTORS[request.toolName].contractVersion,
      isError: false,
      result: request.toolName === 'read_writing_skill' ? skillResultProjection(data) : data,
      error: null,
      ...provenance,
      timestamp: this.#now().getTime()
    })
    await this.#appendAndPublishEvent({
      sessionId: active.agentSessionId,
      runId: active.agentRunId,
      type: 'tool_result',
      payload: resultPayload,
      modelRequestId: request.modelRequestId
    })
    const response = agentToolResponseSchema.parse({
      ...toolResponseCapability(request),
      schemaVersion: AGENT_TOOL_RESULT_SCHEMA_VERSION,
      ok: true,
      data
    })
    active.citationRecoveryState = citationRecoveryStateAfterToolResult(
      active.citationRecoveryState,
      request.toolName,
      data
    )
    if (request.toolName === 'ask_user') {
      this.#completePendingUserQuestion(active, request.toolCallId, true)
    }
    return response
  }

  async #projectToolFailure(
    active: ActiveRun,
    request: AgentToolRequest,
    signal: AbortSignal,
    deadlineSignal: ReturnType<typeof AbortSignal.timeout> | null,
    toolStartedAt: number,
    err: unknown
  ): Promise<AgentToolResponse> {
    if (err instanceof AgentUserQuestionDeclinedError) {
      this.#completePendingUserQuestion(active, request.toolCallId, false)
      throw err
    }
    const diagnostic = this.#runDiagnostic(active, err, 'tool')
    this.options.log.error(
      {
        event: 'agent.tool.execution_failed',
        traceId: active.agentRunId,
        agentSessionId: active.agentSessionId,
        err,
        agentRunId: active.agentRunId,
        modelRequestId: request.modelRequestId,
        toolCallId: request.toolCallId,
        toolName: request.toolName
      },
      'Agent tool execution failed'
    )
    const safe = safeToolError(err, request.toolName, signal, deadlineSignal)
    if (diagnostic.message) safe.message = diagnostic.message.slice(0, 1_000)
    const citationRecoveryState = /citation|source label/iu.test(safe.message)
      ? active.citationRecoveryState
      : 'none'
    const structured = structuredToolError(
      safe.code,
      safe.message,
      safe.retryable,
      request.toolName,
      safe.recoveryUri,
      citationRecoveryState
    )
    this.options.log.warn(
      {
        event: 'agent.tool.safe_failure_projected',
        traceId: active.agentRunId,
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        modelRequestId: request.modelRequestId,
        toolCallId: request.toolCallId,
        toolName: request.toolName,
        phase: 'dispatched',
        code: structured.code,
        category: structured.category,
        citationRecoveryState,
        recoveryAction: structured.recovery?.action,
        recoveryTool: structured.recovery?.tool,
        durationMs: Math.max(0, this.#now().getTime() - toolStartedAt)
      },
      'Projected a safe Agent tool failure'
    )
    const resultPayload = agentToolResultPayloadSchema.parse({
      toolCallId: request.toolCallId,
      toolName: request.toolName,
      contractVersion: AGENT_TOOL_DESCRIPTORS[request.toolName].contractVersion,
      isError: true,
      result: null,
      error: {
        code: structured.code,
        message: structured.message,
        retryable: safe.retryable,
        operationId: active.operationId,
        category: structured.category,
        recovery: structured.recovery,
        details: diagnostic
      },
      citationIds: [],
      knowledgeItemIds: [],
      parseRevisionIds: [],
      timestamp: this.#now().getTime()
    })
    try {
      await this.#appendAndPublishEvent({
        sessionId: active.agentSessionId,
        runId: active.agentRunId,
        type: 'tool_result',
        payload: resultPayload,
        modelRequestId: request.modelRequestId
      })
      return agentToolResponseSchema.parse({
        ...toolResponseCapability(request),
        schemaVersion: AGENT_TOOL_RESULT_SCHEMA_VERSION,
        ok: false,
        error: { ...structured, details: diagnostic }
      })
    } finally {
      if (request.toolName === 'ask_user') {
        this.#completePendingUserQuestion(active, request.toolCallId, false)
      }
    }
  }

  async #waitForUserAnswer(
    active: ActiveRun,
    request: Extract<AgentToolRequest, { toolName: 'ask_user' }>,
    signal: AbortSignal
  ): Promise<AskUserResult> {
    if (active.pendingQuestion !== null) {
      throw new AgentToolDomainError(
        'conflict',
        'Another Agent clarification is already pending',
        false
      )
    }
    let resolveAnswers: (result: AskUserResult) => void = () => undefined
    let rejectAnswers: (error: Error) => void = () => undefined
    const answers = new Promise<AskUserResult>((resolve, reject) => {
      resolveAnswers = resolve
      rejectAnswers = reject
    })
    let complete: (result: { ok: boolean }) => void = () => undefined
    const completion = new Promise<{ ok: boolean }>((resolve) => {
      complete = resolve
    })
    const pending: PendingUserQuestion = {
      toolCallId: request.toolCallId,
      modelRequestId: request.modelRequestId,
      args: request.args,
      startedAt: this.#now().toISOString(),
      submitting: false,
      resolveAnswers,
      rejectAnswers,
      completion,
      complete
    }
    const onAbort = (): void => {
      const error = new Error('Agent clarification wait was aborted', {
        cause: signal.reason
      })
      error.name = 'AbortError'
      pending.rejectAnswers(error)
    }
    active.pendingQuestion = pending
    active.phase = 'awaiting_input'
    signal.addEventListener('abort', onAbort, { once: true })
    await this.#publishActivitySnapshot()
    void this.#publishSession(active.agentSessionId, false)
    this.options.log.info(
      {
        event: 'agent.question.wait_started',
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        modelRequestId: request.modelRequestId,
        toolCallId: request.toolCallId,
        questionCount: request.args.questions.length
      },
      'Agent run is waiting for user clarification'
    )
    if (signal.aborted) onAbort()
    try {
      return await answers
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  #completePendingUserQuestion(active: ActiveRun, toolCallId: string, ok: boolean): void {
    const pending = active.pendingQuestion
    if (pending === null || pending.toolCallId !== toolCallId) return
    active.pendingQuestion = null
    if (!active.controller.signal.aborted) active.phase = 'running'
    pending.complete({ ok })
    void this.#publishActivitySnapshot()
    void this.#publishSession(active.agentSessionId, false)
    this.options.log.info(
      {
        event: ok ? 'agent.question.wait_completed' : 'agent.question.wait_cancelled',
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        modelRequestId: pending.modelRequestId,
        toolCallId: pending.toolCallId,
        questionCount: pending.args.questions.length,
        durationMs: Math.max(0, this.#now().getTime() - Date.parse(pending.startedAt))
      },
      ok
        ? 'Agent clarification resumed the run'
        : 'Agent clarification wait ended without an answer'
    )
  }

  async #settleRun(active: ActiveRun): Promise<void> {
    const handle = active.handle
    if (handle === null) throw new Error('Agent runtime did not start')
    try {
      const result = await handle.completion.finally(async () => {
        // Revoke this worker before waiting for saves. Delivery can wait on Renderer publication.
        active.handle = null
        await Promise.all([
          active.toolContinuations.close(),
          Promise.allSettled(active.queueRequestSaves)
        ])
      })
      if (result.outcome === 'awaiting_review') {
        if (active.reviewPause === null) {
          throw new Error('Agent review pause completed without a pending proposal')
        }
        await this.#abortPendingModelRequests(active, 'review_pause')
        const event = await this.#finishRunAndAppendEvent({
          agentRunId: active.agentRunId,
          agentSessionId: active.agentSessionId,
          status: 'completed',
          error: null,
          eventPayload: {
            status: 'completed',
            outcome: 'awaiting_review',
            proposalId: active.reviewPause.proposalId,
            proposalKind: active.reviewPause.kind
          }
        })
        this.options.log.info(
          {
            event: 'agent.run.review_wait_started',
            agentRunId: active.agentRunId,
            proposalId: active.reviewPause.proposalId,
            proposalKind: active.reviewPause.kind,
            sequence: event.sequence
          },
          'Agent run is waiting for proposal review'
        )
        return
      }
      if (
        active.pendingMessages.length > 0 ||
        [...active.pendingModelRequestIds].some((id) => active.authorizedModelRequestIds.has(id))
      ) {
        throw new AgentRunContinuationLostError(
          new Error('Agent run completed with authorized model requests that were not consumed')
        )
      }
      if (active.pendingModelRequestIds.size > 0) {
        await this.#abortPendingModelRequests(active, 'agent_run_ended')
      }
      if (active.skillSnapshot.routingStatus === 'available') {
        active.skillSnapshot = { ...active.skillSnapshot, routingStatus: 'not_needed' }
        this.#updateSkillSnapshot(active.agentRunId, active.skillSnapshot)
      }
      const event = await this.#finishRunAndAppendEvent({
        agentRunId: active.agentRunId,
        agentSessionId: active.agentSessionId,
        status: 'completed',
        error: null,
        eventPayload: { status: 'completed', outcome: 'finished' }
      })
      this.options.log.info(
        { event: 'agent.run.completed', agentRunId: active.agentRunId, sequence: event.sequence },
        'Agent run completed'
      )
    } catch (caught) {
      let err = caught
      this.#runDiagnostic(active, err, 'run')
      this.options.log.error(
        { event: 'agent.run.failed', err, agentRunId: active.agentRunId },
        'Agent run did not complete'
      )
      if (active.harness.type === 'pi' && isContextOverflowError(err)) {
        const activityOccurred = this.#runHasReplayUnsafeActivity(active)
        if (!activityOccurred && !active.overflowRetryAttempted) {
          active.overflowRetryAttempted = true
          try {
            await this.#restartAfterContextOverflow(active)
            return await this.#settleRun(active)
          } catch (recoveryErr) {
            this.#runDiagnostic(active, recoveryErr, 'compaction')
            this.options.log.error(
              {
                event: 'agent.run.context_overflow_recovery_failed',
                err: recoveryErr,
                agentRunId: active.agentRunId
              },
              'Agent context overflow recovery failed'
            )
            err = new AgentRunContextOverflowError('context_overflow', recoveryErr)
          }
        } else {
          err = new AgentRunContextOverflowError(
            activityOccurred ? 'context_overflow_after_activity' : 'context_overflow',
            err
          )
        }
      }
      const termination = classifyRunFailure(err, active.controller.signal)
      this.options.log.warn(
        {
          event: 'agent.run.terminated',
          agentRunId: active.agentRunId,
          status: termination.status,
          code: termination.code
        },
        'Agent run terminated'
      )
      const partialModelRequestId =
        [...active.pendingModelRequestIds].find((id) => active.authorizedModelRequestIds.has(id)) ??
        null
      await this.#abortPendingModelRequests(active, 'agent_run_ended')
      if (active.partialText.length > 0) {
        const payload: AgentAssistantMessagePayload = agentAssistantMessagePayloadSchema.parse({
          content: active.partialText,
          stopReason:
            termination.code === 'provider_timeout' ||
            termination.code === 'provider_retries_exhausted'
              ? 'error'
              : 'aborted',
          provider: active.config.providerId,
          model: active.config.model,
          metadata: emptyMetadata(active.config.model),
          timestamp: this.#now().getTime(),
          interrupted:
            termination.code !== 'provider_timeout' &&
            termination.code !== 'provider_retries_exhausted'
        })
        await this.#appendAndPublishEvent({
          sessionId: active.agentSessionId,
          runId: active.agentRunId,
          type: 'assistant_message',
          payload,
          modelRequestId: partialModelRequestId
        })
      }
      const diagnostic = this.#runDiagnostic(active, err, 'run')
      await this.#finishRunAndAppendEvent({
        agentRunId: active.agentRunId,
        agentSessionId: active.agentSessionId,
        status: termination.status,
        error: { schemaVersion: 2, code: termination.code, diagnostic },
        eventPayload: {
          schemaVersion: 2,
          code: termination.code,
          status: termination.status,
          diagnostic
        }
      })
    } finally {
      if (this.#coordinator.runs.get(active.agentRunId) === active) {
        this.#coordinator.finishRun(active)
      }
      this.#releaseRunSlot(active.agentSessionId, active.agentRunId)
    }
  }

  #runHasReplayUnsafeActivity(active: ActiveRun): boolean {
    if (active.partialText.length > 0) return true
    return this.options.database.immediate((database) => {
      const event = database
        .prepare(
          `SELECT 1 FROM agent_events
            WHERE agent_run_id = ?
              AND (
                (type = 'assistant_message'
                  AND length(COALESCE(json_extract(payload_json, '$.content'), '')) > 0)
                OR type IN (
                  'tool_attempted', 'tool_preflight_failed', 'tool_call', 'tool_result',
                  'approval_decision'
                )
              )
            LIMIT 1`
        )
        .pluck()
        .get(active.agentRunId)
      if (event === 1) return true
      return (
        database
          .prepare('SELECT 1 FROM mutation_proposals WHERE agent_run_id = ? LIMIT 1')
          .pluck()
          .get(active.agentRunId) === 1
      )
    })
  }

  #runDiagnostic(active: ActiveRun, error: unknown, stage: string) {
    const credential = agentDiagnosticSensitiveValues(active.credential)
    const sourceStage =
      error instanceof Error && 'stage' in error && typeof error.stage === 'string'
        ? error.stage
        : stage
    return serializeAgentDiagnosticError(error, sourceStage, {
      knownSensitiveValues: credential,
      privateBodies: [active.currentRequest, active.systemPrompt, active.partialText]
    })
  }

  async #restartAfterContextOverflow(active: ActiveRun): Promise<void> {
    active.phase = 'compacting'
    void this.#publishActivitySnapshot()
    await this.#abortPendingModelRequests(active, 'context_overflow_retry')
    const historyBefore = loadContinuousRuntimeHistory(
      this.options.database,
      active.agentSessionId,
      active.agentRunId
    )
    const plan = this.#contextPlanner.plan({
      modelLimits: active.modelLimits,
      requestedOutputTokens: active.maxOutputTokens,
      systemPrompt: active.systemPrompt,
      history: historyBefore,
      historyImageBytes: this.#historyImageBytes(active.agentSessionId, historyBefore),
      currentImages: active.currentImages,
      currentRequest: active.currentRequest,
      advertisedTools: this.#activeToolEnvelope(active.activeToolGroups, active.interactionMode)
    })
    const compactionId = this.#createId()
    await this.#compactor.started({
      agentSessionId: active.agentSessionId,
      agentRunId: active.agentRunId,
      compactionId,
      trigger: 'provider_overflow'
    })
    try {
      const compacted = await this.#compactor.run({
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        compactionId,
        trigger: 'provider_overflow',
        config: active.config,
        credential: active.credential,
        modelLimits: active.modelLimits,
        runtimeModel: active.runtimeModel,
        signal: active.controller.signal,
        conversationBudgetTokens: plan.conversationBudgetTokens,
        estimatedHistoryTokensBefore: plan.historyTokens,
        requestedOutputTokens: active.maxOutputTokens,
        currentImageBytes: imageDataBytes(active.currentImages)
      })
      if (!compacted) throw new Error('Provider overflow recovery found no history to compact')
    } catch (err) {
      this.#runDiagnostic(active, err, 'compaction')
      const failure = compactionFailurePayload(err, active.controller.signal.aborted)
      this.options.log.error(
        {
          event: 'agent.compaction.overflow_failed',
          err,
          agentRunId: active.agentRunId,
          compactionId
        },
        'Overflow context compaction failed'
      )
      await this.#compactor.failed({
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        compactionId,
        trigger: 'provider_overflow',
        ...failure,
        aborted: active.controller.signal.aborted
      })
      throw err
    }
    const history = loadContinuousRuntimeHistory(
      this.options.database,
      active.agentSessionId,
      active.agentRunId
    )
    const repository = new ModelRequestRepository(
      this.options.database,
      this.options.log,
      this.#now,
      this.#createId
    )
    const modelRequestId = (
      await repository.start({
        operation: 'agent',
        provider: active.config,
        request: { prompt: active.currentRequest, delivery: 'prompt', retry: 'context_overflow' },
        thinkingLevel: active.thinkingLevel,
        inputItems: 1,
        operationId: active.operationId,
        agentRunId: active.agentRunId,
        projectSessionId: this.options.projectSessionId
      })
    ).modelRequestId
    active.authorizedModelRequestIds.add(modelRequestId)
    active.pendingModelRequestIds.add(modelRequestId)
    const snapshot = active.snapshots.values().next().value as WritingSnapshot | undefined
    if (snapshot !== undefined) active.snapshots.set(modelRequestId, snapshot)
    active.toolContinuations = new ToolContinuationRequests()
    active.handle = this.options.runtime.beginSessionRun(
      active.config,
      active.credential,
      {
        projectSessionId: this.options.projectSessionId,
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        modelRequestId,
        systemPrompt: active.systemPrompt,
        history: agentHistorySchema.parse(
          await this.#hydrateHistory(active.agentSessionId, history)
        ),
        images: active.currentImages,
        prompt: active.currentRequest,
        maxOutputTokens: active.maxOutputTokens,
        modelLimits: active.modelLimits,
        toolProfile: 'writing',
        ...(this.#manuscriptFormat === 'v2' ? { manuscriptFormat: 'v2' } : {}),
        interactionMode: active.interactionMode,
        activeToolGroups: active.activeToolGroups,
        runtimeMessageBudgetTokens: this.#runtimeMessageBudget(
          active,
          active.systemPrompt,
          active.activeToolGroups
        ),
        traceCapture: true,
        thinkingLevel: active.thinkingLevel,
        runtimeModel: active.runtimeModel,
        ...(active.temperature === undefined ? {} : { temperature: active.temperature })
      },
      active.controller.signal,
      (event) => this.#handleRuntimeEvent(active.agentRunId, event),
      (request, signal) => this.#handleToolRequest(active.agentRunId, request, signal)
    )
    active.phase = 'running'
    void this.#publishActivitySnapshot()
    this.options.log.info(
      {
        event: 'agent.run.context_overflow_retried',
        agentRunId: active.agentRunId,
        modelRequestId
      },
      'Agent run retried once after a pre-activity context overflow'
    )
  }

  async #abortPendingModelRequests(active: ActiveRun, reason: string): Promise<void> {
    const repository = new ModelRequestRepository(
      this.options.database,
      this.options.log,
      this.#now,
      this.#createId
    )
    for (const modelRequestId of [...active.pendingModelRequestIds]) {
      try {
        await this.#abortPendingModelRequest(active, repository, modelRequestId, reason)
      } catch (err) {
        this.options.log.warn(
          {
            event: 'agent.run.model_request_abort_retry',
            err,
            modelRequestId,
            agentRunId: active.agentRunId
          },
          'Retrying an Agent model request abort during run settlement'
        )
        try {
          await this.#abortPendingModelRequest(active, repository, modelRequestId, reason)
        } catch (retryErr) {
          this.options.log.error(
            {
              event: 'agent.run.model_request_abort_failed',
              err: retryErr,
              modelRequestId,
              agentRunId: active.agentRunId
            },
            'Failed to abort an unfinished Agent model request'
          )
        }
      }
      active.pendingModelRequestIds.delete(modelRequestId)
    }
    if (active.pendingMessages.length > 0) {
      for (const pending of active.pendingMessages) {
        this.options.attachments.release(`queue:${pending.pendingMessageId}`)
      }
      active.pendingMessages.length = 0
      void this.#publishActivitySnapshot()
    }
  }

  #insertRunAndUserEvent(input: {
    agentSessionId: string
    agentRunId: string
    config: Extract<ProviderConfig, { role: 'agent' }>
    editorContext: AgentEditorContext
    prompt: string
    attachmentIds?: string[]
    approvalMode: AgentApprovalMode
    interactionMode: AgentInteractionMode
    thinkingLevel: AgentThinkingLevel
    modelLimits: AgentModelLimits
    replacement?: MessageReplacement
    presentation?: AgentUserMessagePayload['presentation']
    harness: HarnessSelection
    acpModel: AcpModelSelection | null
    now: Date
  }): string | null {
    const now = input.now.toISOString()
    const skillSnapshot = pendingSkillSnapshot()
    if (input.harness.type === 'acp') {
      skillSnapshot.mode = 'none'
      skillSnapshot.routingStatus = 'not_needed'
    }
    return this.options.database.immediate((database) => {
      const fromSequence =
        input.replacement === undefined
          ? null
          : assertMessageReplacement(database, input.agentSessionId, input.replacement)
      const session = database
        .prepare(
          `SELECT title,
                  NOT EXISTS (
                    SELECT 1 FROM agent_events
                     WHERE agent_events.agent_session_id = agent_sessions.agent_session_id
                       AND agent_events.type = 'user_message'
                  ) AS is_first_prompt
             FROM agent_sessions
            WHERE agent_session_id = ?`
        )
        .get(input.agentSessionId) as { title: string; is_first_prompt: number } | undefined
      if (session === undefined) throw new Error('Agent session does not exist')
      const automaticTitle =
        session.is_first_prompt === 1 && isGenericSessionTitle(session.title)
          ? fallbackSessionTitle(input.prompt)
          : null
      const taskCorrelation = this.options.writingTasks.activeCorrelation(
        input.agentSessionId,
        database
      )
      database
        .prepare(
          `INSERT INTO agent_runs (
             agent_run_id, agent_session_id, status, provider_id, model_id,
             provider_preset_id, provider_label, model_label, api_id,
             provider_fingerprint, model_fingerprint, approval_mode, interaction_mode, thinking_level, model_limits_json,
             harness_type, harness_agent, acp_model_snapshot_json, editor_context_json, skill_snapshot_json, writing_task_id, writing_task_step_id,
             error_json, started_at, completed_at, created_at, updated_at
           ) VALUES (?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)`
        )
        .run(
          input.agentRunId,
          input.agentSessionId,
          input.config.providerId,
          input.config.model,
          input.harness.type === 'acp' ? null : (input.config.presetId ?? null),
          input.config.providerName ?? input.config.providerId,
          input.config.modelName ?? input.config.model,
          input.harness.type === 'acp' ? 'acp' : (input.config.api ?? 'openai-completions'),
          fingerprint({
            providerId: input.config.providerId,
            baseUrl: input.config.baseUrl,
            role: input.config.role,
            api: input.config.api ?? 'openai-completions',
            presetId: input.config.presetId ?? null
          }),
          fingerprint({
            model: input.config.model,
            revision: input.config.modelRevision,
            api: input.config.api ?? 'openai-completions'
          }),
          input.approvalMode,
          input.interactionMode,
          input.thinkingLevel,
          JSON.stringify(input.modelLimits),
          input.harness.type,
          input.harness.type === 'acp' ? input.harness.agent : null,
          input.acpModel === null ? null : JSON.stringify(input.acpModel),
          JSON.stringify(input.editorContext),
          JSON.stringify(skillSnapshot),
          taskCorrelation?.taskId ?? null,
          taskCorrelation?.stepId ?? null,
          now,
          now,
          now
        )
      if (input.replacement !== undefined && fromSequence !== null) {
        commitMessageReplacement(database, {
          ...input.replacement,
          agentSessionId: input.agentSessionId,
          agentRunId: input.agentRunId,
          fromSequence,
          now
        })
      }
      insertEvent(database, {
        eventId: this.#createId(),
        sessionId: input.agentSessionId,
        runId: input.agentRunId,
        type: 'user_message',
        payload: agentUserMessagePayloadSchema.parse({
          content: input.prompt,
          ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds } : {}),
          delivery: 'prompt',
          timestamp: input.now.getTime(),
          ...(input.presentation === undefined ? {} : { presentation: input.presentation })
        }),
        modelRequestId: null,
        createdAt: now
      })
      if (automaticTitle === null) {
        database
          .prepare('UPDATE agent_sessions SET updated_at = ? WHERE agent_session_id = ?')
          .run(now, input.agentSessionId)
      } else {
        database
          .prepare('UPDATE agent_sessions SET title = ?, updated_at = ? WHERE agent_session_id = ?')
          .run(automaticTitle, now, input.agentSessionId)
      }
      return automaticTitle
    })
  }

  #updateSkillSnapshot(agentRunId: string, snapshot: SkillRunSnapshot): void {
    const parsed = skillRunSnapshotSchema.parse(snapshot)
    this.options.database.immediate((database) => {
      const result = database
        .prepare(
          'UPDATE agent_runs SET skill_snapshot_json = ?, updated_at = ? WHERE agent_run_id = ?'
        )
        .run(JSON.stringify(parsed), this.#now().toISOString(), agentRunId)
      if (result.changes !== 1) throw new Error('Agent run does not exist')
    })
  }

  #assertSessionIdle(agentSessionId: string, action: string): void {
    const session = this.#queries.requireSession(agentSessionId)
    if (this.#titles.has(agentSessionId)) {
      throw new Error(`Conversation title must finish before ${action}`)
    }
    if (this.#coordinator.isBusy(agentSessionId) || session.workflowState === 'running') {
      throw new Error(`Agent run must finish before ${action}`)
    }
    if (session.workflowState === 'generating') {
      throw new Error(`Image generation must finish before ${action}`)
    }
    if (session.workflowState === 'awaiting_review') {
      throw new Error(`Review the pending proposal before ${action}`)
    }
  }

  async #publishSession(
    sessionOrId: AgentSessionRecord | string,
    titleGenerating: boolean
  ): Promise<void> {
    const agentSessionId =
      typeof sessionOrId === 'string' ? sessionOrId : sessionOrId.agentSessionId
    try {
      const session =
        typeof sessionOrId === 'string' ? this.#queries.requireSession(sessionOrId) : sessionOrId
      await this.options.publishSession?.({ session, titleGenerating })
    } catch (err) {
      this.options.log.warn(
        {
          event: 'agent.session.delivery_failed',
          err,
          agentSessionId
        },
        'Agent session renderer delivery failed without changing durable truth'
      )
    }
  }

  async #withSessionProvider<T>(
    agentSessionId: string,
    operation: (
      config: Extract<ProviderConfig, { role: 'agent' }>,
      credential: string,
      resolved: ResolvedAgentCatalogModel
    ) => Promise<T>
  ): Promise<T> {
    const stored = this.#sessionModelSelection(agentSessionId)
    // Conversations without a stored model use the catalog default, matching the Renderer.
    const selection = stored ?? (await this.options.agentCatalog.defaultSelection())
    if (selection === null) {
      throw new AgentRunSetupError(
        'agent_model_not_configured',
        new Error('Choose an Agent model before starting work')
      )
    }
    const resolved = await this.options.agentCatalog.resolve(selection)
    if (stored === null) this.#adoptDefaultModelSelection(agentSessionId, selection)
    return operation(
      agentProviderConfigFromResolved(resolved),
      agentCredentialFromResolved(resolved),
      resolved
    )
  }

  #adoptDefaultModelSelection(agentSessionId: string, selection: AgentModelSelection): void {
    const adopted = this.options.database.immediate(
      (database) =>
        database
          .prepare(
            `UPDATE agent_sessions
                SET provider_preset_id = ?, selected_model_id = ?, updated_at = ?
              WHERE agent_session_id = ?
                AND (provider_preset_id IS NULL OR selected_model_id IS NULL)`
          )
          .run(selection.presetId, selection.modelId, this.#now().toISOString(), agentSessionId)
          .changes === 1
    )
    if (!adopted) return
    this.options.log.info(
      {
        event: 'agent.session.model_selection_defaulted',
        agentSessionId,
        presetId: selection.presetId,
        modelId: selection.modelId
      },
      'Agent session adopted the default model selection'
    )
  }

  #storeAcpSessionId(active: ActiveRun, sessionId: string | null): void {
    if (active.harness.type !== 'acp') return
    if (this.#coordinator.runs.get(active.agentRunId) !== active) {
      this.options.log.warn(
        { event: 'agent.acp.session_identity_rejected', agentRunId: active.agentRunId },
        'Rejected a late ACP native session identity'
      )
      return
    }
    if (sessionId !== null && (sessionId.length < 1 || sessionId.length > 512)) {
      throw new Error('ACP native session identity is invalid')
    }
    const agent = active.harness.agent
    this.options.database.immediate((database) => {
      const result = database
        .prepare(
          `UPDATE agent_sessions SET acp_session_id = ?, updated_at = ?
            WHERE agent_session_id = ? AND harness_type = 'acp' AND harness_agent = ?`
        )
        .run(sessionId, this.#now().toISOString(), active.agentSessionId, agent)
      if (result.changes !== 1) throw new Error('ACP native session owner is no longer current')
    })
    active.acpSessionId = sessionId ?? undefined
    this.options.log.info(
      {
        event: 'agent.acp.session_identity_updated',
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        cleared: sessionId === null
      },
      'ACP native session identity updated'
    )
  }

  #sessionAcpSessionId(agentSessionId: string): string | undefined {
    const value = this.options.database.read((database) =>
      database
        .prepare('SELECT acp_session_id FROM agent_sessions WHERE agent_session_id = ?')
        .pluck()
        .get(agentSessionId)
    )
    if (value === null || value === undefined) return undefined
    if (typeof value !== 'string' || value.length < 1 || value.length > 512) {
      throw new Error('Stored ACP session identity is invalid')
    }
    return value
  }

  async #discoverAcpNative(
    agentSessionId: string,
    agent: AcpAgentId,
    requestedModelValue?: string
  ): Promise<AcpNativeModelCatalog> {
    const discovery = this.options.acpModels
    if (discovery === undefined) {
      throw new Error('The selected ACP harness cannot discover models in this project')
    }
    const sessionId = this.#sessionAcpSessionId(agentSessionId)
    const selection = this.#sessionAcpModelSelections(agentSessionId)[agent]
    return await discovery.discover({
      agent,
      workingDirectoryId: agentSessionId,
      ...(requestedModelValue !== undefined
        ? { preferredModelValue: requestedModelValue }
        : selection?.method === 'config'
          ? { preferredModelValue: selection.model.value }
          : {}),
      ...(sessionId === undefined ? {} : { sessionId })
    })
  }

  #sessionAcpModelSelections(agentSessionId: string): AcpModelSelections {
    const row = this.options.database.read((database) =>
      database
        .prepare('SELECT acp_model_selections_json FROM agent_sessions WHERE agent_session_id = ?')
        .pluck()
        .get(agentSessionId)
    )
    return storedAcpModelSelections(row)
  }

  #storeAcpModelSelection(
    agentSessionId: string,
    agent: AcpAgentId,
    selection: AcpModelSelection
  ): AgentSessionRecord {
    const now = this.#now().toISOString()
    this.options.database.immediate((database) => {
      const current = storedAcpModelSelections(
        database
          .prepare(
            'SELECT acp_model_selections_json FROM agent_sessions WHERE agent_session_id = ?'
          )
          .pluck()
          .get(agentSessionId)
      )
      const updated = { ...current, [agent]: selection }
      const result = database
        .prepare(
          `UPDATE agent_sessions
              SET acp_model_selections_json = ?, updated_at = ?
            WHERE agent_session_id = ? AND harness_type = 'acp' AND harness_agent = ?`
        )
        .run(JSON.stringify(updated), now, agentSessionId, agent)
      if (result.changes !== 1) throw new Error('ACP model selection owner is no longer current')
    })
    return this.#queries.requireSession(agentSessionId)
  }

  #adoptAcpModelSelection(
    agentSessionId: string,
    agent: AcpAgentId,
    native: AcpNativeModelCatalog
  ): AcpModelSelection {
    return this.options.database.immediate((database) => {
      const current = storedAcpModelSelections(
        database
          .prepare(
            'SELECT acp_model_selections_json FROM agent_sessions WHERE agent_session_id = ?'
          )
          .pluck()
          .get(agentSessionId)
      )
      const existing = current[agent]
      if (existing !== undefined) return existing
      const adopted = snapshotAcpModelSelection(native.current)
      const now = this.#now().toISOString()
      const result = database
        .prepare(
          `UPDATE agent_sessions
              SET acp_model_selections_json = ?, updated_at = ?
            WHERE agent_session_id = ? AND harness_type = 'acp' AND harness_agent = ?`
        )
        .run(JSON.stringify({ ...current, [agent]: adopted }), now, agentSessionId, agent)
      if (result.changes !== 1) throw new Error('ACP model selection owner is no longer current')
      this.options.log.info(
        {
          event: 'agent.session.acp_model_selection_defaulted',
          agentSessionId,
          harnessAgent: agent,
          modelId: acpModelSelectionId(adopted)
        },
        'ACP session adopted the advertised current model'
      )
      return adopted
    })
  }

  #sessionHarness(agentSessionId: string): HarnessSelection {
    const row = this.options.database.read(
      (database) =>
        database
          .prepare(
            `SELECT harness_type, harness_agent FROM agent_sessions WHERE agent_session_id = ?`
          )
          .get(agentSessionId) as
          | {
              harness_type: 'pi' | 'acp'
              harness_agent: 'opencode' | 'codex' | 'claude-code' | 'antigravity' | null
            }
          | undefined
    )
    if (row === undefined) throw new Error('Agent session does not exist')
    return snapshotHarnessSelection(
      harnessSelectionSchema.parse({
        type: row.harness_type,
        ...(row.harness_type === 'acp' ? { agent: row.harness_agent } : {})
      })
    )
  }

  #sessionModelSelection(agentSessionId: string): AgentModelSelection | null {
    const row = this.options.database.read(
      (database) =>
        database
          .prepare(
            `SELECT provider_preset_id, selected_model_id
               FROM agent_sessions
              WHERE agent_session_id = ?`
          )
          .get(agentSessionId) as
          | { provider_preset_id: string | null; selected_model_id: string | null }
          | undefined
    )
    if (row === undefined) throw new Error('Agent session does not exist')
    if (row.provider_preset_id === null || row.selected_model_id === null) return null
    return { presetId: row.provider_preset_id, modelId: row.selected_model_id }
  }

  #sessionThinkingLevel(agentSessionId: string): AgentThinkingLevel {
    const value = this.options.database.immediate((database) =>
      database
        .prepare('SELECT thinking_level FROM agent_sessions WHERE agent_session_id = ?')
        .pluck()
        .get(agentSessionId)
    )
    return agentThinkingLevelSchema.parse(value)
  }

  #reconcileThinkingLevel(
    agentSessionId: string,
    requested: AgentThinkingLevel,
    effective: AgentThinkingLevel
  ): void {
    const now = this.#now().toISOString()
    this.options.database.immediate((database) => {
      database
        .prepare(
          'UPDATE agent_sessions SET thinking_level = ?, updated_at = ? WHERE agent_session_id = ?'
        )
        .run(effective, now, agentSessionId)
    })
    this.options.log.info(
      {
        event: 'agent.session.thinking_level_clamped',
        agentSessionId,
        requestedThinkingLevel: requested,
        thinkingLevel: effective
      },
      'Agent session Thinking level was clamped to current model capabilities'
    )
  }

  #unlinkedInitialUserEvent(agentSessionId: string, agentRunId: string): AgentEventRecord | null {
    return this.options.database.immediate((database) => {
      const row = database
        .prepare(
          `SELECT agent_event_id, sequence, payload_json, created_at
             FROM agent_events
            WHERE agent_session_id = ? AND agent_run_id = ? AND type = 'user_message'
              AND model_request_id IS NULL
            ORDER BY sequence
            LIMIT 1`
        )
        .get(agentSessionId, agentRunId) as
        | { agent_event_id: string; sequence: number; payload_json: string; created_at: string }
        | undefined
      if (row === undefined) return null
      return {
        agentEventId: row.agent_event_id,
        agentSessionId,
        agentRunId,
        sequence: row.sequence,
        type: 'user_message',
        payload: JSON.parse(row.payload_json) as Record<string, unknown>,
        modelRequestId: null,
        createdAt: row.created_at
      }
    })
  }

  #linkInitialUserEvent(
    agentSessionId: string,
    agentRunId: string,
    modelRequestId: string
  ): AgentEventRecord {
    return this.options.database.immediate((database) => {
      const row = database
        .prepare(
          `SELECT agent_event_id, sequence, payload_json, created_at
             FROM agent_events
            WHERE agent_session_id = ? AND agent_run_id = ? AND type = 'user_message'
            ORDER BY sequence
            LIMIT 1`
        )
        .get(agentSessionId, agentRunId) as
        | { agent_event_id: string; sequence: number; payload_json: string; created_at: string }
        | undefined
      if (row === undefined) throw new Error('Initial Agent user event is missing')
      const result = database
        .prepare(
          `UPDATE agent_events
              SET model_request_id = ?
            WHERE agent_event_id = ? AND model_request_id IS NULL`
        )
        .run(modelRequestId, row.agent_event_id)
      if (result.changes !== 1) throw new Error('Initial Agent user event is already linked')
      return {
        agentEventId: row.agent_event_id,
        agentSessionId,
        agentRunId,
        sequence: row.sequence,
        type: 'user_message',
        payload: JSON.parse(row.payload_json) as Record<string, unknown>,
        modelRequestId,
        createdAt: row.created_at
      }
    })
  }

  async #finishRunAndAppendEvent(input: {
    agentRunId: string
    agentSessionId: string
    status: 'completed' | 'interrupted' | 'failed'
    error: Record<string, unknown> | null
    eventPayload: Record<string, unknown>
  }): Promise<AgentEventRecord> {
    const now = this.#now().toISOString()
    const event = this.options.database.immediate((database) => {
      const result = database
        .prepare(
          `UPDATE agent_runs
              SET status = ?, error_json = ?, completed_at = ?, updated_at = ?
            WHERE agent_run_id = ? AND status = 'running'`
        )
        .run(
          input.status,
          input.error === null ? null : JSON.stringify(input.error),
          now,
          now,
          input.agentRunId
        )
      if (result.changes !== 1) throw new Error('Agent run is not active')
      const inserted = insertEvent(database, {
        eventId: this.#createId(),
        sessionId: input.agentSessionId,
        runId: input.agentRunId,
        type: input.status === 'completed' ? 'run_completed' : 'run_interrupted',
        payload: input.eventPayload,
        modelRequestId: null,
        createdAt: now
      })
      database
        .prepare('UPDATE agent_sessions SET updated_at = ? WHERE agent_session_id = ?')
        .run(now, input.agentSessionId)
      return inserted
    })
    await this.#publishDurable(event)
    await this.#publishSession(this.#queries.requireSession(input.agentSessionId), false)
    return event
  }

  async #appendAndPublishEvent(input: {
    sessionId: string
    runId: string | null
    type: AgentEventType
    payload: Record<string, unknown>
    modelRequestId: string | null
  }): Promise<AgentEventRecord> {
    const createdAt = this.#now().toISOString()
    const event = this.options.database.immediate((database) => {
      const inserted = insertEvent(database, {
        eventId: this.#createId(),
        sessionId: input.sessionId,
        runId: input.runId,
        type: input.type,
        payload: input.payload,
        modelRequestId: input.modelRequestId,
        createdAt
      })
      database
        .prepare('UPDATE agent_sessions SET updated_at = ? WHERE agent_session_id = ?')
        .run(createdAt, input.sessionId)
      return inserted
    })
    await this.#publishDurable(event)
    return event
  }

  async #publishDurable(event: AgentEventRecord): Promise<void> {
    try {
      await this.options.publishEvent?.(event)
    } catch (err) {
      this.options.log.warn(
        {
          event: 'agent.event.delivery_failed',
          err,
          agentRunId: event.agentRunId,
          agentEventId: event.agentEventId,
          eventType: event.type
        },
        'Agent renderer delivery failed without changing durable run truth'
      )
    }
  }

  #assertCompatibleSession(agentSessionId: string): void {
    // This preflight does not reserve the session across later asynchronous work.
    const row = this.options.database.read(
      (database) =>
        database
          .prepare(
            `SELECT event_schema_version, status
               FROM agent_sessions WHERE agent_session_id = ?`
          )
          .get(agentSessionId) as { event_schema_version: number; status: string } | undefined
    )
    if (row === undefined) throw new Error('Agent session does not exist')
    if (row.status !== 'active') throw new Error('Agent session is archived')
    if (row.event_schema_version !== AGENT_EVENT_SCHEMA_VERSION) {
      throw new Error('Agent session is incompatible with the current runtime')
    }
  }

  #assertConversationReady(agentSessionId: string): void {
    const blocker = this.options.database.immediate(
      (database) =>
        database
          .prepare(
            `SELECT status
               FROM mutation_proposals
              WHERE agent_session_id = ?
                AND status IN ('pending', 'generating')
              ORDER BY CASE status WHEN 'generating' THEN 0 ELSE 1 END, created_at
              LIMIT 1`
          )
          .get(agentSessionId) as { status: 'pending' | 'generating' } | undefined
    )
    if (blocker?.status === 'generating') {
      throw new Error('Agent conversation is waiting for image generation')
    }
    if (blocker?.status === 'pending') {
      throw new Error('Agent conversation is waiting for review')
    }
  }

  async #prepareRuntimeHistory(input: {
    active: ActiveRun
    credential: string
    currentRequest: string
    maxOutputTokens: number
  }): Promise<AgentHistoryMessage[]> {
    const active = input.active
    let history = loadContinuousRuntimeHistory(
      this.options.database,
      active.agentSessionId,
      active.agentRunId
    )
    if (active.harness.type === 'acp') {
      // Native ACP sessions compact themselves. Pi's summarizer must never run
      // against the synthetic ACP provider or invent a checkpoint it cannot see.
      return agentHistorySchema.parse(await this.#hydrateHistory(active.agentSessionId, history))
    }
    const plan = this.#contextPlanner.plan({
      modelLimits: active.modelLimits,
      requestedOutputTokens: input.maxOutputTokens,
      systemPrompt: active.systemPrompt,
      history,
      historyImageBytes: this.#historyImageBytes(active.agentSessionId, history),
      currentImages: active.currentImages,
      currentRequest: input.currentRequest,
      advertisedTools: this.#activeToolEnvelope(active.activeToolGroups, active.interactionMode)
    })
    if (!plan.requiresCompaction)
      return agentHistorySchema.parse(await this.#hydrateHistory(active.agentSessionId, history))

    const compactionId = this.#createId()
    active.phase = 'compacting'
    void this.#publishActivitySnapshot()
    await this.#compactor.started({
      agentSessionId: active.agentSessionId,
      agentRunId: active.agentRunId,
      compactionId,
      trigger: 'auto_threshold'
    })
    try {
      const compacted = await this.#compactor.run({
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        compactionId,
        trigger: 'auto_threshold',
        config: active.config,
        credential: input.credential,
        modelLimits: active.modelLimits,
        runtimeModel: active.runtimeModel,
        signal: active.controller.signal,
        conversationBudgetTokens: plan.conversationBudgetTokens,
        estimatedHistoryTokensBefore: plan.historyTokens,
        requestedOutputTokens: active.maxOutputTokens,
        currentImageBytes: imageDataBytes(active.currentImages)
      })
      if (!compacted) throw new Error('No historical content was available for compaction')
    } catch (err) {
      this.#runDiagnostic(active, err, 'compaction')
      const failure = compactionFailurePayload(err, active.controller.signal.aborted)
      this.options.log.error(
        { event: 'agent.compaction.failed', err, agentRunId: active.agentRunId, compactionId },
        'Automatic Agent context compaction failed'
      )
      await this.#compactor.failed({
        agentSessionId: active.agentSessionId,
        agentRunId: active.agentRunId,
        compactionId,
        trigger: 'auto_threshold',
        ...failure,
        aborted: active.controller.signal.aborted
      })
      throw new AgentCompactionRequiredError(err)
    } finally {
      active.phase = 'routing'
      void this.#publishActivitySnapshot()
    }
    history = loadContinuousRuntimeHistory(
      this.options.database,
      active.agentSessionId,
      active.agentRunId
    )
    return agentHistorySchema.parse(await this.#hydrateHistory(active.agentSessionId, history))
  }

  #activeToolEnvelope(
    activeToolGroups: readonly WritingToolGroup[],
    interactionMode: AgentInteractionMode
  ): unknown[] {
    return agentToolEnvelope(
      agentModelVisibleToolSpecs(
        'writing',
        activeToolGroups,
        interactionMode,
        this.#manuscriptFormat
      )
    )
  }

  #runtimeMessageBudget(
    active: Pick<ActiveRun, 'maxOutputTokens' | 'modelLimits' | 'interactionMode'>,
    systemPrompt: string,
    activeToolGroups: readonly WritingToolGroup[]
  ): number {
    return agentRuntimeMessageBudget({
      maxOutputTokens: active.maxOutputTokens,
      limits: active.modelLimits,
      systemPrompt,
      advertisedTools: this.#activeToolEnvelope(activeToolGroups, active.interactionMode)
    })
  }

  async #publishDelta(agentSessionId: string, agentRunId: string, delta: string): Promise<void> {
    try {
      await this.options.publishDelta?.({ agentSessionId, agentRunId, delta })
    } catch (err) {
      this.options.log.warn(
        { event: 'agent.delta.delivery_failed', err, agentRunId },
        'Agent delta delivery failed without changing durable run truth'
      )
    }
  }

  #requireActive(agentRunId: string): ActiveRun {
    const active = this.#coordinator.runs.get(agentRunId)
    if (active === undefined) {
      throw new Error('Agent run is not active')
    }
    return active
  }

  #reserveRunSlot(agentSessionId: string, agentRunId: string, controller: AbortController): void {
    this.#reserveWorkSlot(agentSessionId, agentRunId, 'run', controller)
  }

  #reserveWorkSlot(
    agentSessionId: string,
    workId: string,
    kind: 'run' | 'manual_compaction',
    controller: AbortController
  ): void {
    if (this.#coordinator.isBusy(agentSessionId)) {
      this.options.log.warn(
        {
          event: 'agent.work.slot_rejected',
          agentSessionId,
          workId,
          kind,
          reason: 'conversation_active',
          activeCount: this.#coordinator.activeCount
        },
        'Agent work slot rejected because the conversation is already active'
      )
      throw new Error('Agent work is already active in this conversation')
    }
    this.#coordinator.reserve(agentSessionId, workId, controller.signal)
    this.options.log.info(
      {
        event: 'agent.work.slot_acquired',
        agentSessionId,
        workId,
        kind,
        activeCount: this.#coordinator.activeCount
      },
      'Agent work slot acquired'
    )
  }

  #releaseRunSlot(agentSessionId: string, agentRunId: string): void {
    this.#releaseWorkSlot(agentSessionId, agentRunId, 'run')
  }

  #releaseWorkSlot(
    agentSessionId: string,
    workId: string,
    kind: 'run' | 'manual_compaction'
  ): void {
    if (!this.#coordinator.release(agentSessionId, workId)) return
    void this.#publishActivitySnapshot()
    this.options.log.info(
      {
        event: 'agent.work.slot_released',
        agentSessionId,
        workId,
        kind,
        activeCount: this.#coordinator.activeCount
      },
      'Agent work slot released'
    )
  }

  async #publishActivitySnapshot(): Promise<void> {
    try {
      await this.options.publishActivity?.(this.projectActivitySnapshot())
    } catch (err) {
      this.options.log.warn(
        {
          event: 'agent.activity.delivery_failed',
          err,
          activeCount: this.#coordinator.activeCount
        },
        'Agent project activity delivery failed without changing run truth'
      )
    }
  }

  #sessionApprovalMode(agentSessionId: string): AgentApprovalMode {
    const mode = this.options.database.immediate((database) =>
      database
        .prepare('SELECT approval_mode FROM agent_sessions WHERE agent_session_id = ?')
        .pluck()
        .get(agentSessionId)
    )
    if (mode !== 'manual' && mode !== 'section_auto' && mode !== 'yolo') {
      throw new Error('Agent session approval mode is invalid')
    }
    return mode
  }

  #sessionInteractionMode(agentSessionId: string): AgentInteractionMode {
    const mode = this.options.database.immediate((database) =>
      database
        .prepare('SELECT interaction_mode FROM agent_sessions WHERE agent_session_id = ?')
        .pluck()
        .get(agentSessionId)
    )
    if (mode !== 'ask' && mode !== 'plan' && mode !== 'write') {
      throw new Error('Agent session interaction mode is invalid')
    }
    return mode
  }
}
