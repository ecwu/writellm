import { randomUUID } from 'node:crypto'
import type { Logger } from 'pino'
import { startAcpTurn } from '../acp'
import { prepareAcpWorkingDirectory } from '../acp/workdir'
import {
  ACP_ELICITATION_CANCEL_RESULT,
  ACP_ELICITATION_DECLINE_RESULT,
  boundAcpAskUserArgs,
  toAcpElicitationAcceptResult,
  toAskUserArgs
} from '../acp/elicitation'
import type { AcpContinuationAuthorization, AcpModelToolSpec, AcpTransportMode } from '../acp'
import type { ProviderConfig } from '../../shared/contracts/providers'
import {
  agentToolRequestSchema,
  askUserResultSchema,
  type AgentToolRequest,
  type AgentToolResponse
} from '../../shared/contracts/agent-tools'
import type {
  AgentFollowUpConsumptionAuthorization,
  AgentQueueActionCommand,
  AgentQueueCommand,
  AgentRuntimeEvent,
  AgentSessionRunResult
} from '../../shared/contracts/agent'
import type {
  AgentSessionRunHandle,
  AgentSessionRunInput,
  AgentSessionRuntime
} from '../providers/gateways'
import { agentModelVisibleToolSpecs } from '../../shared/agent-tool-specs'
import { emptyMetadata } from './session-event-utils'
import { AgentRunCancellationError, AgentUserQuestionDeclinedError } from './session-run-errors'
import { formatPromptBlock } from './prompts/prompt-block'
import type { AcpContextDelivery } from './acp-context'
import { buildAcpQuickActionOperations, supportsAcpQuickActionDraft } from './acp-quick-action'
import { AcpProgressMapper } from './acp-event-map'

interface PendingContinuation {
  resolve(authorization: AcpContinuationAuthorization): void
  reject(error: Error): void
}

interface ContinuationBatch {
  readonly modelRequestId: string
  readonly authorization: Promise<AcpContinuationAuthorization>
  readonly resolve: (authorization: AcpContinuationAuthorization) => void
  readonly reject: (error: Error) => void
  continuationId?: string
}

function createContinuationBatch(modelRequestId: string): ContinuationBatch {
  let resolve!: ContinuationBatch['resolve']
  let reject!: ContinuationBatch['reject']
  const authorization = new Promise<AcpContinuationAuthorization>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  // error-handling: allow owner=acp-continuation-batch reason=rejection-rethrown-by-each-caller
  void authorization.catch(() => undefined)
  return { modelRequestId, authorization, resolve, reject }
}

class AcpReviewPause extends Error {
  constructor() {
    super('ACP writing proposal requires review')
    this.name = 'AcpReviewPause'
  }
}

class AcpSteerCancellation extends Error {
  constructor() {
    super('ACP turn cancelled for an authorized steering message')
    this.name = 'AcpSteerCancellation'
  }
}

type FollowUpCommand = Omit<
  Extract<AgentQueueCommand, { operation: 'follow_up' }>,
  'operation' | 'requestId'
>
type SteerCommand = Omit<
  Extract<AgentQueueCommand, { operation: 'steer' }>,
  'operation' | 'requestId'
>

interface PendingFollowUpConsumption {
  readonly pendingMessageId: string
  readonly modelRequestId: string
  resolve(authorization: AgentFollowUpConsumptionAuthorization): void
  reject(error: Error): void
}

export interface AcpAgentSessionRuntimeOptions {
  projectRoot: string
  /** Test injection only. Defaults to Electron-managed temporary storage. */
  workRoot?: string
  log: Pick<Logger, 'info' | 'warn' | 'error'>
  context?: AcpContextDelivery
  startTurn?: typeof startAcpTurn
  createId?: () => string
  now?: () => number
}

/** Main-hosted AgentSessionRuntime for one explicitly selected local ACP harness. */
export class AcpAgentSessionRuntime implements AgentSessionRuntime {
  readonly #startTurn: typeof startAcpTurn
  readonly #createId: () => string
  readonly #now: () => number
  readonly #controllers = new Map<string, AbortController>()
  readonly #completions = new Map<string, Promise<AgentSessionRunResult>>()

  constructor(private readonly options: AcpAgentSessionRuntimeOptions) {
    this.#startTurn = options.startTurn ?? startAcpTurn
    this.#createId = options.createId ?? randomUUID
    this.#now = options.now ?? Date.now
  }

  beginSessionRun(
    config: ProviderConfig,
    _credential: string,
    input: AgentSessionRunInput,
    signal: AbortSignal,
    onEvent: (event: AgentRuntimeEvent) => void | Promise<void>,
    onToolRequest?: (request: AgentToolRequest, signal: AbortSignal) => Promise<AgentToolResponse>
  ): AgentSessionRunHandle {
    const delegation = input.acp
    if (delegation === undefined || config.providerId !== `acp:${delegation.agent}`) {
      return rejectedHandle(new Error('ACP runtime selection does not match the active run'))
    }
    if (signal.aborted) return rejectedHandle(abortReason(signal))

    const requestId = this.#createId()
    const controller = new AbortController()
    const forwardAbort = (): void => controller.abort(signal.reason)
    signal.addEventListener('abort', forwardAbort, { once: true })
    this.#controllers.set(input.agentRunId, controller)
    const pending = new Map<string, PendingContinuation>()
    const continuationBatches = new Map<string, ContinuationBatch>()
    const pendingConsumptions = new Map<string, PendingFollowUpConsumption>()
    const followUps: FollowUpCommand[] = []
    const steers: SteerCommand[] = []
    let activeTurnController: AbortController | undefined
    let nativeSessionId = delegation.sessionId
    let currentModelRequestId = input.modelRequestId
    const authorizedModelRequestIds = new Set([input.modelRequestId])
    let currentSystemPrompt = input.systemPrompt
    let currentTools = modelTools(input)
    let currentActiveToolGroups = input.activeToolGroups ?? []
    let currentRuntimeMessageBudgetTokens = input.runtimeMessageBudgetTokens
    let reviewRequested = false
    let writingToolCalled = false
    let acceptingEvents = true
    let text = ''
    let nativeSessionSettled = false
    const settleNativeSession = (sessionId: string | null): void => {
      if (nativeSessionSettled) return
      nativeSessionSettled = true
      delegation.onSessionId?.(sessionId)
    }

    const rejectPending = (error: Error): void => {
      for (const batch of continuationBatches.values()) batch.reject(error)
      continuationBatches.clear()
      for (const continuation of pending.values()) continuation.reject(error)
      pending.clear()
      for (const consumption of pendingConsumptions.values()) consumption.reject(error)
      pendingConsumptions.clear()
    }
    const abortPending = (): void =>
      rejectPending(
        controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new AgentRunCancellationError('user_stopped', 'ACP run stopped')
      )
    controller.signal.addEventListener('abort', abortPending, { once: true })
    const emit = async (event: AgentRuntimeEvent): Promise<void> => {
      if (!acceptingEvents) throw new Error('Rejected a late ACP runtime event')
      await onEvent(event)
    }
    const assistantTextEvent = (
      content: string,
      stopReason: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted',
      interrupted: boolean
    ): AgentRuntimeEvent => ({
      type: 'assistant_message',
      modelRequestId: currentModelRequestId,
      message: {
        content,
        stopReason,
        provider: `acp:${delegation.agent}`,
        model: delegation.agent,
        metadata: emptyMetadata(delegation.agent),
        timestamp: this.#now(),
        interrupted
      }
    })
    /**
     * Publishes the authentic native text for the current phase without clearing it.
     * A quick-action draft is read again after this call to build its proposal.
     */
    const emitAssistantText = async (
      stopReason: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted',
      interrupted: boolean
    ): Promise<void> => {
      if (text.length === 0) return
      await emit(assistantTextEvent(text, stopReason, interrupted))
    }
    /**
     * Settles the authentic native text that precedes the next tool phase exactly
     * once, so durable history and reopen keep the model's own stage narrative in
     * order relative to the tools it describes. Later settlement of the same phase
     * must not duplicate or discard it.
     */
    const flushAssistantText = async (
      stopReason: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted',
      interrupted = false
    ): Promise<void> => {
      if (text.length === 0) return
      const content = text
      text = ''
      await emit(assistantTextEvent(content, stopReason, interrupted))
    }
    const finishCurrentModel = async (
      stopReason: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted',
      interrupted: boolean,
      outcome: 'succeeded' | 'failed' | 'aborted'
    ): Promise<void> => {
      await emitAssistantText(stopReason, interrupted)
      await emit({
        type: 'model_call_finished',
        modelRequestId: currentModelRequestId,
        outcome,
        metadata: emptyMetadata(delegation.agent),
        ...(outcome === 'failed'
          ? {
              failureCode: stopReason === 'length' ? ('output_limit_reached' as const) : undefined,
              retryable: false
            }
          : {})
      })
    }
    const requestFollowUpConsumption = async (
      followUp: FollowUpCommand
    ): Promise<AgentFollowUpConsumptionAuthorization> => {
      const consumptionId = this.#createId()
      const authorization = new Promise<AgentFollowUpConsumptionAuthorization>(
        (resolve, reject) => {
          pendingConsumptions.set(consumptionId, {
            pendingMessageId: followUp.pendingMessageId,
            modelRequestId: followUp.modelRequestId,
            resolve,
            reject
          })
        }
      )
      try {
        await emit({
          type: 'follow_up_consumption_requested',
          consumptionId,
          pendingMessageId: followUp.pendingMessageId,
          modelRequestId: followUp.modelRequestId
        })
        controller.signal.throwIfAborted()
        return await authorization
      } catch (error) {
        pendingConsumptions.delete(consumptionId)
        throw error
      }
    }
    const executeTool = async (
      raw: {
        toolCallId: string
        toolName: string
        args: Record<string, unknown>
        modelRequestId?: string
      },
      toolSignal: AbortSignal
    ): Promise<AgentToolResponse> => {
      if (onToolRequest === undefined)
        throw new Error('WriteLLM tools are unavailable for this ACP run')
      const modelRequestId = raw.modelRequestId ?? currentModelRequestId
      if (!authorizedModelRequestIds.has(modelRequestId)) {
        throw new Error('ACP tool request does not match the authorized model request')
      }
      const request = agentToolRequestSchema.parse({
        type: 'tool_request',
        requestId: this.#createId(),
        projectSessionId: input.projectSessionId,
        agentSessionId: input.agentSessionId,
        agentRunId: input.agentRunId,
        toolCallId: raw.toolCallId,
        modelRequestId,
        toolName: raw.toolName,
        args: raw.toolName === 'ask_user' ? boundAcpAskUserArgs(raw.args) : raw.args
      })
      if (request.toolName === 'submit_section_change') writingToolCalled = true
      // Display-only native tool notifications are optional. Commit the same
      // narrative boundary before an actual typed tool even when none arrived.
      await flushAssistantText('toolUse')
      const response = await onToolRequest(request, toolSignal)
      if (hasReviewPause(response)) reviewRequested = true
      return response
    }
    const elicit = async (
      form: Parameters<NonNullable<import('../acp/types').AcpTurnOptions['onElicitation']>>[0],
      elicitationSignal: AbortSignal
    ): Promise<import('../acp/elicitation').AcpElicitationResponse> => {
      try {
        const response = await executeTool(
          {
            toolCallId: `elicitation-${this.#createId()}`,
            toolName: 'ask_user',
            args: toAskUserArgs(form)
          },
          elicitationSignal
        )
        if (response.ok) {
          return toAcpElicitationAcceptResult(form, askUserResultSchema.parse(response.data))
        }
        if (elicitationSignal.aborted || response.error.code === 'aborted') {
          return ACP_ELICITATION_CANCEL_RESULT
        }
        throw new Error('ACP form elicitation failed', { cause: response.error })
      } catch (error) {
        if (error instanceof AgentUserQuestionDeclinedError) return ACP_ELICITATION_DECLINE_RESULT
        if (elicitationSignal.aborted) return ACP_ELICITATION_CANCEL_RESULT
        throw error
      }
    }
    const authorizeContinuation = async (
      request: { response: AgentToolResponse },
      continuationSignal: AbortSignal
    ): Promise<AcpContinuationAuthorization> => {
      if (hasReviewPause(request.response) || reviewRequested) {
        reviewRequested = true
        throw new AcpReviewPause()
      }
      const modelRequestId = request.response.modelRequestId
      const activeBatch = continuationBatches.get(modelRequestId)
      if (activeBatch !== undefined) {
        continuationSignal.throwIfAborted()
        return await activeBatch.authorization
      }
      if (modelRequestId !== currentModelRequestId) {
        throw new Error('ACP tool result belongs to an already-finished model request')
      }
      const batch = createContinuationBatch(modelRequestId)
      continuationBatches.set(modelRequestId, batch)
      try {
        await finishCurrentModel('toolUse', false, 'succeeded')
        text = ''
        const continuationId = this.#createId()
        batch.continuationId = continuationId
        pending.set(continuationId, { resolve: batch.resolve, reject: batch.reject })
        await emit({
          type: 'model_call_requested',
          continuationId,
          reason: 'tool_continuation'
        })
        continuationSignal.throwIfAborted()
        return await batch.authorization
      } catch (err) {
        if (batch.continuationId !== undefined) pending.delete(batch.continuationId)
        if (continuationBatches.get(modelRequestId) === batch) {
          continuationBatches.delete(modelRequestId)
        }
        batch.reject(
          err instanceof Error
            ? err
            : new Error('ACP continuation authorization failed', { cause: err })
        )
        throw err
      }
    }

    const createQuickActionProposal = async (): Promise<void> => {
      const quickAction = delegation.quickAction
      if (
        quickAction === undefined ||
        !supportsAcpQuickActionDraft(quickAction.action) ||
        writingToolCalled ||
        reviewRequested
      ) {
        return
      }
      const context = this.options.context
      const capabilityId = delegation.contextCapabilityId
      if (context === undefined || capabilityId === undefined) {
        throw new Error('The quick-action context capability is unavailable')
      }
      const binding = {
        projectSessionId: input.projectSessionId,
        agentSessionId: input.agentSessionId,
        agentRunId: input.agentRunId,
        modelRequestId: currentModelRequestId
      }
      const snapshot = await context.withSnapshot({
        capabilityId,
        binding,
        operation: (captured) => captured
      })
      const operations = buildAcpQuickActionOperations({
        snapshot,
        selectedText: quickAction.selectedText,
        draft: text
      })
      const activeSectionId = snapshot.editorContext.activeSectionId
      if (activeSectionId === null) throw new Error('The quick-action section is unavailable')
      await executeTool(
        {
          toolCallId: `writellm-quick-${this.#createId()}`,
          toolName: 'submit_section_change',
          args: { sectionId: activeSectionId, operations, citationIds: [] }
        },
        controller.signal
      )
    }

    const promptOnlyDraft =
      input.manuscriptFormat !== 'v2' &&
      delegation.quickAction !== undefined &&
      supportsAcpQuickActionDraft(delegation.quickAction.action)

    const completion = (async (): Promise<AgentSessionRunResult> => {
      let transportMode: AcpTransportMode = 'prompt-only'
      let currentPrompt = withDraftInstruction(
        initialPrompt(input, delegation.agent === 'opencode' ? currentSystemPrompt : undefined),
        promptOnlyDraft
      )
      let currentImages = input.images
      let quickActionPending = promptOnlyDraft
      try {
        const context = this.options.context
        const capabilityId = delegation.contextCapabilityId
        const deliveredContext =
          context !== undefined && capabilityId !== undefined
            ? context.deliver({
                capabilityId,
                binding: {
                  projectSessionId: input.projectSessionId,
                  agentSessionId: input.agentSessionId,
                  agentRunId: input.agentRunId,
                  modelRequestId: currentModelRequestId
                }
              })
            : undefined
        let embeddedContext =
          deliveredContext === undefined
            ? undefined
            : {
                capabilityId: deliveredContext.capabilityId,
                snapshotId: deliveredContext.snapshotId,
                observedAt: deliveredContext.observedAt,
                writingContext: deliveredContext.writingContext
              }
        const cwd = await prepareAcpWorkingDirectory(input.agentSessionId, this.options.workRoot)
        controller.signal.throwIfAborted()
        const progress = new AcpProgressMapper()
        while (true) {
          const turnController = new AbortController()
          activeTurnController = turnController
          const forwardTurnAbort = (): void => turnController.abort(controller.signal.reason)
          controller.signal.addEventListener('abort', forwardTurnAbort, { once: true })
          if (controller.signal.aborted) forwardTurnAbort()
          try {
            const skipCancelledStart = turnController.signal.aborted && steers.length > 0
            const result = skipCancelledStart
              ? {
                  sessionId: nativeSessionId ?? '',
                  stopReason: 'cancelled' as const,
                  transportMode
                }
              : await this.#startTurn({
                  harnessId: delegation.agent,
                  cwd,
                  ...(nativeSessionId === undefined ? {} : { sessionId: nativeSessionId }),
                  ...(delegation.agent === 'opencode' ? {} : { systemPrompt: currentSystemPrompt }),
                  continuationSystemPrompt: currentSystemPrompt,
                  model: delegation.model,
                  modelRequestId: currentModelRequestId,
                  interactionMode: input.interactionMode ?? 'write',
                  runtimeMessageBudgetTokens: currentRuntimeMessageBudgetTokens,
                  activeToolGroups: currentActiveToolGroups,
                  tools: promptOnlyDraft ? [] : currentTools,
                  requireTools: !promptOnlyDraft && currentTools.length > 0,
                  images: currentImages,
                  embeddedContext,
                  prompt: currentPrompt,
                  cancelPreservesSession: (reason) => reason instanceof AcpSteerCancellation,
                  signal: turnController.signal,
                  logger: this.options.log,
                  onEvent: async (event) => {
                    if (event.type === 'text') {
                      text += event.text
                      await emit({ type: 'assistant_delta', delta: event.text })
                      return
                    }
                    if (event.type === 'tool_call' && text.length > 0) {
                      // Native tool activity starts a new phase. Settle the text
                      // that introduced it first so the durable timeline keeps the
                      // model's stage narrative before the tools it describes.
                      await flushAssistantText('toolUse')
                    }
                    const payload = progress.map(event, this.#now())
                    if (payload !== undefined) {
                      await emit({
                        type: 'acp_progress',
                        modelRequestId: currentModelRequestId,
                        payload
                      })
                    }
                  },
                  onToolRequest: executeTool,
                  onElicitation: elicit,
                  authorizeContinuation
                })
            if (result.sessionId.length > 0) nativeSessionId = result.sessionId
            transportMode = result.transportMode
            if (reviewRequested) {
              // Preserve authentic text that followed the proposal tool call but
              // preceded the review pause. No synthesized outcome is added here.
              await flushAssistantText('toolUse')
              settleNativeSession(null)
              return { outcome: 'awaiting_review' }
            }
            if (
              result.stopReason === 'cancelled' &&
              steers.length > 0 &&
              !controller.signal.aborted
            ) {
              await finishCurrentModel('aborted', true, 'aborted')
              const steering = steers.shift()
              if (steering === undefined) throw new Error('ACP steering queue changed unexpectedly')
              currentModelRequestId = steering.modelRequestId
              authorizedModelRequestIds.add(currentModelRequestId)
              currentSystemPrompt = steering.systemPrompt
              currentTools = modelTools({ ...input, systemPrompt: currentSystemPrompt })
              currentPrompt = steering.content
              currentImages = steering.images
              embeddedContext = undefined
              text = ''
              continue
            }
            if (result.stopReason === 'cancelled') {
              settleNativeSession(null)
              await finishCurrentModel('aborted', true, 'aborted')
              throw abortReason(controller.signal)
            }
            if (result.stopReason !== 'end_turn') {
              const code =
                result.stopReason === 'max_tokens' ? 'output_limit_reached' : 'run_failed'
              settleNativeSession(null)
              await finishCurrentModel(
                result.stopReason === 'max_tokens' ? 'length' : 'error',
                true,
                'failed'
              )
              throw Object.assign(new Error(`ACP turn ended with ${result.stopReason}`), { code })
            }
            if (quickActionPending) {
              // Proposal creation must read the captured capability before
              // model_call_finished releases it in Main.
              await emitAssistantText('stop', false)
              await createQuickActionProposal()
              quickActionPending = false
              await emit({
                type: 'model_call_finished',
                modelRequestId: currentModelRequestId,
                outcome: 'succeeded',
                metadata: emptyMetadata(delegation.agent)
              })
            } else {
              await finishCurrentModel('stop', false, 'succeeded')
            }
            text = ''
            if (reviewRequested) {
              settleNativeSession(null)
              return { outcome: 'awaiting_review' }
            }
            const followUp = followUps.shift()
            if (followUp !== undefined) {
              const authorization = await requestFollowUpConsumption(followUp)
              currentModelRequestId = authorization.modelRequestId
              authorizedModelRequestIds.add(currentModelRequestId)
              currentSystemPrompt = followUp.systemPrompt
              currentTools = modelTools({ ...input, systemPrompt: currentSystemPrompt })
              currentPrompt = followUp.content
              currentImages = followUp.images
              embeddedContext = undefined
              continue
            }
            settleNativeSession(nativeSessionId ?? null)
            this.options.log.info(
              {
                event: 'agent.acp.turn_completed',
                agentSessionId: input.agentSessionId,
                agentRunId: input.agentRunId,
                harness: delegation.agent,
                transportMode,
                reviewRequested
              },
              'ACP turn completed'
            )
            return { outcome: 'finished' }
          } finally {
            controller.signal.removeEventListener('abort', forwardTurnAbort)
            if (activeTurnController === turnController) activeTurnController = undefined
          }
        }
      } catch (err) {
        if (isReviewPause(err)) {
          // Authentic text that preceded the pause is still this turn's truth.
          await flushAssistantText('toolUse')
          settleNativeSession(null)
          return { outcome: 'awaiting_review' }
        }
        settleNativeSession(null)
        this.options.log.error(
          { event: 'agent.acp.turn_failed', err, agentRunId: input.agentRunId },
          'ACP turn failed'
        )
        throw err
      } finally {
        acceptingEvents = false
        rejectPending(new Error('ACP run ended before continuation authorization completed'))
        controller.signal.removeEventListener('abort', abortPending)
        signal.removeEventListener('abort', forwardAbort)
        this.#controllers.delete(input.agentRunId)
        this.#completions.delete(input.agentRunId)
      }
    })()
    this.#completions.set(input.agentRunId, completion)

    const assertQueueIdentity = (command: {
      projectSessionId: string
      agentSessionId: string
      agentRunId: string
    }): void => {
      if (
        command.projectSessionId !== input.projectSessionId ||
        command.agentSessionId !== input.agentSessionId ||
        command.agentRunId !== input.agentRunId
      ) {
        throw new Error('ACP queue capability mismatch')
      }
      if (promptOnlyDraft) throw new Error('ACP quick-action turns cannot be queued')
      if (reviewRequested) throw new Error('Agent conversation is waiting for review')
    }
    const completeQueueAction = async (
      command: Pick<AgentQueueActionCommand, 'actionId' | 'operation'>,
      outcome: 'completed' | 'stale'
    ): Promise<'completed' | 'stale'> => {
      await emit({
        type: 'queue_action_completed',
        actionId: command.actionId,
        operation: command.operation,
        outcome
      })
      return outcome
    }
    const reservedFollowUps = new Map<string, FollowUpCommand>()

    return {
      requestId,
      completion,
      steer: (command) => {
        assertQueueIdentity(command)
        steers.push(command)
        activeTurnController?.abort(new AcpSteerCancellation())
      },
      followUp: (command) => {
        assertQueueIdentity(command)
        followUps.push(command)
      },
      queueAction: async (command) => {
        assertQueueIdentity(command)
        if (command.operation === 'commit_follow_up_steer') {
          const reserved = reservedFollowUps.get(command.reservationId)
          if (reserved === undefined) return await completeQueueAction(command, 'stale')
          reservedFollowUps.delete(command.reservationId)
          steers.push({
            ...reserved,
            modelRequestId: command.modelRequestId,
            systemPrompt: command.systemPrompt
          })
          activeTurnController?.abort(new AcpSteerCancellation())
          return await completeQueueAction(command, 'completed')
        }
        const index = followUps.findIndex(
          (entry) => entry.pendingMessageId === command.pendingMessageId
        )
        if (index < 0) return await completeQueueAction(command, 'stale')
        const [entry] = followUps.splice(index, 1)
        if (entry === undefined) throw new Error('ACP Follow-up queue removal failed')
        if (command.operation === 'reserve_follow_up')
          reservedFollowUps.set(command.actionId, entry)
        return await completeQueueAction(command, 'completed')
      },
      authorizeFollowUpConsumption: (command) => {
        const pending = pendingConsumptions.get(command.consumptionId)
        if (
          pending === undefined ||
          pending.pendingMessageId !== command.pendingMessageId ||
          pending.modelRequestId !== command.modelRequestId
        ) {
          throw new Error('ACP Follow-up consumption authorization is stale')
        }
        pendingConsumptions.delete(command.consumptionId)
        pending.resolve({
          operation: 'authorize_follow_up_consumption',
          requestId: this.#createId(),
          ...command
        })
      },
      authorizeModelCall: (command) => {
        if (
          command.projectSessionId !== input.projectSessionId ||
          command.agentSessionId !== input.agentSessionId ||
          command.agentRunId !== input.agentRunId
        ) {
          throw new Error('ACP continuation capability mismatch')
        }
        const continuation = pending.get(command.continuationId)
        if (continuation === undefined) throw new Error('ACP continuation is stale')
        pending.delete(command.continuationId)
        currentModelRequestId = command.modelRequestId
        authorizedModelRequestIds.add(currentModelRequestId)
        currentSystemPrompt = command.systemPrompt
        currentActiveToolGroups = command.activeToolGroups ?? []
        if (command.runtimeMessageBudgetTokens !== undefined) {
          currentRuntimeMessageBudgetTokens = command.runtimeMessageBudgetTokens
        }
        currentTools = modelTools({
          ...input,
          systemPrompt: currentSystemPrompt,
          activeToolGroups: currentActiveToolGroups
        })
        continuation.resolve({
          modelRequestId: currentModelRequestId,
          systemPrompt: currentSystemPrompt,
          activeToolGroups: command.activeToolGroups ?? [],
          ...(command.runtimeMessageBudgetTokens === undefined
            ? {}
            : { runtimeMessageBudgetTokens: command.runtimeMessageBudgetTokens }),
          tools: currentTools
        })
      }
    }
  }

  async close(): Promise<void> {
    const cancellation = new AgentRunCancellationError('project_closed', 'Project is closing')
    for (const controller of this.#controllers.values()) controller.abort(cancellation)
    await Promise.allSettled([...this.#completions.values()])
    this.#controllers.clear()
    this.#completions.clear()
  }
}

function modelTools(input: AgentSessionRunInput): AcpModelToolSpec[] {
  return agentModelVisibleToolSpecs(
    input.toolProfile ?? 'writing',
    input.activeToolGroups ?? [],
    input.interactionMode ?? 'write',
    input.manuscriptFormat
  ).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters as Readonly<Record<string, unknown>>
  }))
}

function initialPrompt(input: AgentSessionRunInput, systemContext?: string): string {
  let prompt = input.prompt
  if (input.acp?.sessionId === undefined && input.history.length > 0) {
    const history = input.history
      .map((message) => {
        const content = message.role === 'user' ? message.content : message.message.content
        return formatPromptBlock({
          tag: message.role === 'user' ? 'USER' : 'ASSISTANT',
          content,
          instructionSemantics: 'false'
        })
      })
      .join('\n')
    prompt = `${formatPromptBlock({
      tag: 'CONVERSATION_HISTORY',
      content: history,
      instructionSemantics: 'false'
    })}\n\n${formatPromptBlock({
      tag: 'CURRENT_REQUEST',
      content: input.prompt,
      instructionSemantics: 'true'
    })}`
  }
  if (systemContext === undefined) return prompt
  return `${formatPromptBlock({
    tag: 'WRITELLM_SYSTEM_CONTEXT',
    content: systemContext,
    instructionSemantics: 'true'
  })}\n\n${prompt}`
}

function withDraftInstruction(prompt: string, promptOnlyDraft: boolean): string {
  if (!promptOnlyDraft) return prompt
  return `${prompt}\n\n${formatPromptBlock({
    tag: 'WRITELLM_DRAFT_RESPONSE',
    content:
      'Return only the replacement text for the exact captured selection. Preserve the supported meaning. Do not call tools, explain the answer, or add Markdown fences.',
    instructionSemantics: 'true'
  })}`
}

function hasReviewPause(response: AgentToolResponse): boolean {
  if (!response.ok) return false
  const data = response.data
  return (
    data !== null &&
    typeof data === 'object' &&
    'continuation' in data &&
    data.continuation === 'pause_for_review'
  )
}

function isReviewPause(error: unknown): boolean {
  let current = error
  for (let depth = 0; depth < 8; depth += 1) {
    if (current instanceof AcpReviewPause) return true
    if (current === null || typeof current !== 'object' || !('cause' in current)) return false
    current = current.cause
  }
  return false
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new AgentRunCancellationError('user_stopped', 'ACP turn stopped by user')
}

function rejectedHandle(error: Error): AgentSessionRunHandle {
  return {
    requestId: '00000000-0000-4000-8000-000000000000',
    completion: Promise.reject(error),
    steer: () => {
      throw error
    },
    followUp: () => {
      throw error
    },
    queueAction: () => Promise.reject(error),
    authorizeFollowUpConsumption: () => {
      throw error
    },
    authorizeModelCall: () => {
      throw error
    }
  }
}
