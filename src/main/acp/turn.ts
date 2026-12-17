import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { buildAcpPromptContent, AcpPromptContentError } from './content'
import {
  ACP_ELICITATION_CANCEL_RESULT,
  AcpElicitationError,
  parseAcpElicitationRequest
} from './elicitation'
import { acpError, asAcpTurnError, AcpTurnError } from './errors'
import { ACP_MCP_MESSAGE_METHOD, AcpMcpBridge } from './mcp-bridge'
import { McpStdioServer } from './mcp-stdio'
import type { AcpMcpStdioHost, AcpMcpStdioHostOptions } from './mcp-stdio-host'
import {
  applyAcpModelSelection,
  assertAcpModelSelectionCurrent,
  type AcpModelStateSource
} from './model'
import {
  AcpUpdateNormalizer,
  assertCurrentModeSafe,
  parseInitializeResult,
  parsePromptResult,
  parseSessionSetup,
  parseSetConfigOptionsResult,
  selectSafeMode
} from './protocol'
import type {
  AcpContinuationAuthorization,
  AcpHarnessId,
  AcpModelToolSpec,
  AcpTurnLogger,
  AcpTurnOptions,
  AcpTurnResult,
  AcpTransportMode,
  AcpTurnEvent
} from './types'

const DEFAULT_INITIALIZE_TIMEOUT_MS = 15_000
const DEFAULT_SESSION_TIMEOUT_MS = 30_000
const DEFAULT_PROMPT_TIMEOUT_MS = 15 * 60_000
const DEFAULT_CANCEL_GRACE_MS = 2_000
const MAX_PROMPT_BYTES = 1_048_576

export interface AcpTurnProcessExit {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly spawnError?: Error
}

export interface AcpTurnProcess {
  stdin: NodeJS.WritableStream
  stdout: NodeJS.ReadableStream
  readonly exit: Promise<AcpTurnProcessExit>
  stop(signal?: NodeJS.Signals): Promise<void>
}

export interface AcpTurnRpc {
  start(): void
  request<T>(method: string, params?: unknown, signal?: AbortSignal): Promise<T>
  notify(method: string, params?: unknown): Promise<void>
  close(reason?: Error): void | Promise<void>
}

export interface AcpTurnDependencies {
  preferredModeIds: readonly string[]
  launch(options: {
    harnessId: AcpHarnessId
    cwd: string
    logger: AcpTurnLogger
  }): AcpTurnProcess | Promise<AcpTurnProcess>
  connect(options: {
    input: NodeJS.ReadableStream
    output: NodeJS.WritableStream
    logger: AcpTurnLogger
    onRequest(method: string, params: unknown): Promise<unknown>
    onNotification(method: string, params: unknown): void | Promise<void>
  }): AcpTurnRpc
  createStdioHost?: (
    options: Pick<AcpMcpStdioHostOptions, 'logger' | 'signal' | 'onChannel'>
  ) => AcpMcpStdioHost | Promise<AcpMcpStdioHost>
  initializeTimeoutMs?: number
  sessionTimeoutMs?: number
  promptTimeoutMs?: number
  cancelGraceMs?: number
}

function unsupportedClientMethod(method: string): Error {
  return Object.assign(new Error(`Unsupported ACP client method: ${method}`), { code: -32601 })
}

function invalidClientParams(details: unknown): Error {
  return Object.assign(acpError('ACP_PROTOCOL_ERROR', details), { code: -32602 })
}

function validateOptions(options: AcpTurnOptions): void {
  if (!isAbsolute(options.cwd) || options.cwd.includes('\0')) {
    throw acpError('ACP_LAUNCH_FAILED')
  }
  if (
    (options.prompt.trim().length === 0 && (options.images?.length ?? 0) === 0) ||
    Buffer.byteLength(options.prompt, 'utf8') > MAX_PROMPT_BYTES ||
    options.prompt.includes('\0')
  ) {
    throw acpError('ACP_PROTOCOL_ERROR')
  }
  if (
    options.sessionId !== undefined &&
    (options.sessionId.length === 0 ||
      options.sessionId.length > 1_024 ||
      options.sessionId.includes('\0'))
  ) {
    throw acpError('ACP_SESSION_UNAVAILABLE')
  }
  if (
    options.systemPrompt !== undefined &&
    (options.systemPrompt.trim().length === 0 ||
      Buffer.byteLength(options.systemPrompt, 'utf8') > 65_536 ||
      options.systemPrompt.includes('\0'))
  ) {
    throw acpError('ACP_PROTOCOL_ERROR')
  }
  if (options.modelRequestId !== undefined && options.modelRequestId.length > 1_024) {
    throw acpError('ACP_PROTOCOL_ERROR')
  }
  if (options.requireTools === true && (options.tools?.length ?? 0) === 0) {
    throw acpError('ACP_MCP_UNSUPPORTED')
  }
  if (options.signal?.aborted) throw acpError('ACP_CANCELLED')
}

function timer(callback: () => void, milliseconds: number): ReturnType<typeof setTimeout> {
  const handle = setTimeout(callback, milliseconds)
  handle.unref()
  return handle
}

async function boundedWait<T>(
  promise: Promise<T>,
  milliseconds: number,
  signal: AbortSignal | undefined,
  timeoutCode: 'ACP_TIMEOUT' | 'ACP_CANCELLED' = 'ACP_TIMEOUT'
): Promise<T> {
  if (signal?.aborted) throw acpError('ACP_CANCELLED')
  return await new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (callback: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onAbort)
      callback()
    }
    const timeout = timer(() => {
      finish(() => reject(acpError(timeoutCode)))
    }, milliseconds)
    const onAbort = (): void => {
      finish(() => reject(acpError('ACP_CANCELLED')))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error))
    )
  })
}

async function promptWait(
  promise: Promise<unknown>,
  milliseconds: number,
  cancelGraceMs: number,
  signal: AbortSignal | undefined,
  cancel: () => Promise<void>,
  logger: AcpTurnLogger
): Promise<unknown> {
  if (signal?.aborted) {
    try {
      await cancel()
    } catch (error) {
      logger.error(
        { err: error, event: 'acp.turn.cancel_notification_failed' },
        'ACP cancel notification failed'
      )
    }
    throw acpError('ACP_CANCELLED')
  }
  return await new Promise((resolve, reject) => {
    let settled = false
    let cancelTimeout: ReturnType<typeof setTimeout> | undefined
    const clear = (): void => {
      clearTimeout(timeout)
      if (cancelTimeout !== undefined) clearTimeout(cancelTimeout)
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (callback: () => void): void => {
      if (settled) return
      settled = true
      clear()
      callback()
    }
    const timeout = timer(() => finish(() => reject(acpError('ACP_TIMEOUT'))), milliseconds)
    const onAbort = (): void => {
      void cancel().catch((error: unknown) => {
        logger.error(
          { err: error, event: 'acp.turn.cancel_notification_failed' },
          'ACP cancel notification failed'
        )
      })
      cancelTimeout = timer(() => finish(() => reject(acpError('ACP_CANCELLED'))), cancelGraceMs)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error))
    )
  })
}

function sameToolSpecs(
  left: readonly AcpModelToolSpec[],
  right: readonly AcpModelToolSpec[]
): boolean {
  return isDeepStrictEqual(left, right)
}

const permissionRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(1_024),
    toolCall: z
      .object({
        toolCallId: z.string().min(1).max(1_024),
        title: z.string().max(4_096).optional(),
        rawInput: z.unknown().optional(),
        _meta: z.record(z.string(), z.unknown()).optional()
      })
      .passthrough(),
    options: z
      .array(
        z
          .object({
            optionId: z.string().min(1).max(1_024),
            kind: z.enum(['allow_once', 'allow_always', 'reject_once', 'reject_always'])
          })
          .passthrough()
      )
      .max(32)
  })
  .passthrough()

export async function runAcpTurn(
  options: AcpTurnOptions,
  dependencies: AcpTurnDependencies
): Promise<AcpTurnResult> {
  validateOptions(options)
  let child: AcpTurnProcess | undefined
  let rpc: AcpTurnRpc | undefined
  let mcpBridge: AcpMcpBridge | undefined
  let stdioHost: AcpMcpStdioHost | undefined
  let stdioServer: McpStdioServer | undefined
  let sessionId = options.sessionId
  let acceptEvents = false
  let settled = false
  let pauseForReview = false
  let permissionDenied = false
  let closeSupported = false
  let notificationError: unknown
  let continuationError: unknown
  let currentTools = options.tools ?? []
  const currentSystemPrompt = options.continuationSystemPrompt ?? options.systemPrompt
  const currentRuntimeMessageBudgetTokens = options.runtimeMessageBudgetTokens
  let transportMode: AcpTransportMode = 'prompt-only'
  const bufferedUpdates: unknown[] = []
  const normalizer = new AcpUpdateNormalizer(dependencies.preferredModeIds, {
    plan: true,
    notices: true,
    compaction: true,
    subagents: false
  })

  const validateModelUpdate = (params: unknown): void => {
    if (options.model?.method !== 'config') return
    const notification = z
      .object({
        update: z
          .object({
            sessionUpdate: z.literal('config_option_update'),
            configOptions: z.unknown()
          })
          .passthrough()
      })
      .passthrough()
      .safeParse(params)
    if (!notification.success) return
    const configOptions = parseSetConfigOptionsResult({
      configOptions: notification.data.update.configOptions
    })
    assertAcpModelSelectionCurrent(options.model, { configOptions })
  }
  const deliverEvent = async (event: AcpTurnEvent, replayed: boolean): Promise<void> => {
    if (
      replayed &&
      event.type !== 'available_commands' &&
      event.type !== 'usage' &&
      event.type !== 'session_info' &&
      event.type !== 'notice'
    ) {
      return
    }
    if (!settled) await options.onEvent?.(event)
  }
  const processUpdate = async (params: unknown, replayed: boolean): Promise<void> => {
    if (sessionId === undefined) return
    if (replayed) {
      const update = z
        .object({ update: z.object({ sessionUpdate: z.string() }).passthrough() })
        .passthrough()
        .safeParse(params)
      const kind = update.success ? update.data.update.sessionUpdate : undefined
      // Setup/set-option responses already verified the final mode and model.
      // Replaying their older intermediate states is not live drift.
      if (kind === 'config_option_update' || kind === 'current_mode_update') return
    }
    validateModelUpdate(params)
    const event = normalizer.normalize(params, sessionId)
    if (event !== undefined) await deliverEvent(event, replayed)
  }
  const onNotification = async (method: string, params: unknown): Promise<void> => {
    if (method !== 'session/update' || settled || sessionId === undefined) return
    if (!acceptEvents) {
      if (bufferedUpdates.length >= 256) {
        const error = acpError('ACP_PROTOCOL_ERROR', 'ACP setup update capacity exceeded')
        notificationError ??= error
        await rpc?.close()
        await child?.stop()
        throw error
      }
      bufferedUpdates.push(params)
      return
    }
    try {
      await processUpdate(params, false)
    } catch (error) {
      notificationError ??= error
      await rpc?.close()
      await child?.stop()
      throw error
    }
  }
  const applyContinuation = async (
    authorization: AcpContinuationAuthorization,
    signal: AbortSignal
  ): Promise<void> => {
    if (signal.aborted) throw acpError('ACP_CANCELLED')
    const unsupported =
      authorization.systemPrompt !== currentSystemPrompt ||
      authorization.runtimeMessageBudgetTokens !== currentRuntimeMessageBudgetTokens ||
      !sameToolSpecs(authorization.tools, currentTools) ||
      !Array.isArray(authorization.activeToolGroups) ||
      authorization.activeToolGroups.some((group) => typeof group !== 'string')
    if (unsupported) {
      continuationError = acpError('ACP_CONTINUATION_UNSUPPORTED')
      throw continuationError
    }
    currentTools = authorization.tools
  }
  const onRequest = async (method: string, params: unknown): Promise<unknown> => {
    if (method === ACP_MCP_MESSAGE_METHOD) {
      if (mcpBridge === undefined) throw unsupportedClientMethod(method)
      const handled = await mcpBridge.handleRequest(params, sessionId)
      if (handled.pauseForReview === true) {
        pauseForReview = true
        if (sessionId !== undefined) await rpc?.notify('session/cancel', { sessionId })
        await rpc?.close()
        await child?.stop()
      }
      return handled.carrier
    }
    if (method === 'elicitation/create') {
      const onElicitation = options.onElicitation
      if (onElicitation === undefined) throw unsupportedClientMethod(method)
      if (options.signal?.aborted) return ACP_ELICITATION_CANCEL_RESULT
      try {
        const form = parseAcpElicitationRequest(params, {
          sessionId: sessionId ?? '',
          ...(typeof params === 'object' && params !== null && 'toolCallId' in params
            ? {
                toolCallId: (params as { toolCallId?: string | null }).toolCallId
              }
            : {})
        })
        return await onElicitation(form, options.signal ?? new AbortController().signal)
      } catch (error) {
        if (error instanceof AcpElicitationError) {
          throw Object.assign(error, { code: -32602 })
        }
        throw error
      }
    }
    if (method !== 'session/request_permission') throw unsupportedClientMethod(method)
    const request = permissionRequestSchema.safeParse(params)
    if (!request.success) throw invalidClientParams(request.error)
    if (sessionId === undefined || request.data.sessionId !== sessionId) {
      throw invalidClientParams('ACP permission session identity mismatch')
    }
    const rawInput = request.data.toolCall.rawInput
    options.logger.info(
      {
        event: 'acp.permission.requested',
        harnessId: options.harnessId,
        toolCallId: request.data.toolCall.toolCallId,
        rawInputKeys:
          typeof rawInput === 'object' && rawInput !== null && !Array.isArray(rawInput)
            ? Object.keys(rawInput).slice(0, 32)
            : [],
        metaKeys: Object.keys(request.data.toolCall._meta ?? {}).slice(0, 32),
        rawInputToolName:
          typeof rawInput === 'object' && rawInput !== null && 'name' in rawInput
            ? String(rawInput.name).slice(0, 256)
            : undefined
      },
      'ACP tool permission requested'
    )
    if (options.signal?.aborted) return { outcome: { outcome: 'cancelled' } }
    permissionDenied = true
    const rejection = request.data.options.find(
      (option) => option.kind === 'reject_once' || option.kind === 'reject_always'
    )
    if (rejection === undefined) return { outcome: { outcome: 'cancelled' } }
    return { outcome: { outcome: 'selected', optionId: rejection.optionId } }
  }
  const closeNativeSession = async (): Promise<void> => {
    if (!closeSupported || sessionId === undefined || rpc === undefined) return
    try {
      await boundedWait(
        rpc.request('session/close', { sessionId }),
        dependencies.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS,
        undefined
      )
    } catch (error) {
      options.logger.error(
        { err: error, event: 'acp.turn.session_close_failed', harnessId: options.harnessId },
        'ACP native session close failed'
      )
    }
  }

  try {
    child = await dependencies.launch({
      harnessId: options.harnessId,
      cwd: options.cwd,
      logger: options.logger
    })
    rpc = dependencies.connect({
      input: child.stdout,
      output: child.stdin,
      logger: options.logger,
      onRequest,
      onNotification
    })
    rpc.start()

    const initialize = parseInitializeResult(
      await boundedWait(
        rpc.request('initialize', {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
            plan: {},
            session: { notices: {}, compaction: {} },
            ...(options.onElicitation === undefined ? {} : { elicitation: { form: {} } })
          },
          clientInfo: { name: 'writellm', version: '1' }
        }),
        dependencies.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS,
        options.signal
      )
    )
    if (options.systemPrompt !== undefined && !initialize.systemPrompt) {
      throw acpError('ACP_SYSTEM_PROMPT_UNSUPPORTED')
    }
    closeSupported = initialize.close
    const hasToolCallbacks =
      options.onToolRequest !== undefined && options.authorizeContinuation !== undefined
    const wantsTools = (options.tools?.length ?? 0) > 0 && hasToolCallbacks
    const transportPreference = options.toolTransport ?? 'auto'
    if (wantsTools && transportPreference !== 'prompt-only') {
      if (transportPreference !== 'mcp-over-acp' && dependencies.createStdioHost !== undefined) {
        try {
          stdioHost = await dependencies.createStdioHost({
            signal: options.signal,
            logger: options.logger,
            onChannel: (channel) => {
              stdioServer = new McpStdioServer({
                input: channel.input,
                output: channel.output,
                tools: currentTools,
                modelRequestId: options.modelRequestId,
                signal: options.signal,
                logger: options.logger,
                onToolRequest: options.onToolRequest,
                authorizeContinuation: options.authorizeContinuation,
                applyContinuation,
                onReviewPause: async () => {
                  pauseForReview = true
                  if (sessionId !== undefined) await rpc?.notify('session/cancel', { sessionId })
                  await rpc?.close()
                  await child?.stop()
                }
              })
              stdioServer.start()
            }
          })
          transportMode = 'mcp-stdio'
        } catch (error) {
          options.logger.warn(
            { err: error, event: 'acp.turn.stdio_setup_failed', harnessId: options.harnessId },
            'ACP stdio MCP setup failed'
          )
          if (transportPreference === 'stdio' || !initialize.mcpOverAcp) {
            if (options.requireTools === true) throw acpError('ACP_MCP_UNSUPPORTED', error)
          }
        }
      }
      if (
        transportMode === 'prompt-only' &&
        transportPreference !== 'stdio' &&
        initialize.mcpOverAcp
      ) {
        transportMode = 'mcp-over-acp'
      }
    }
    if (options.requireTools === true && transportMode === 'prompt-only') {
      throw acpError('ACP_MCP_UNSUPPORTED')
    }
    if (sessionId !== undefined && !initialize.resume && !initialize.loadSession) {
      throw acpError('ACP_SESSION_UNAVAILABLE')
    }
    if (transportMode === 'mcp-over-acp') {
      mcpBridge = new AcpMcpBridge({
        tools: currentTools,
        modelRequestId: options.modelRequestId,
        signal: options.signal,
        logger: options.logger,
        onToolRequest: options.onToolRequest,
        authorizeContinuation: options.authorizeContinuation,
        applyContinuation
      })
    }

    const sessionParameters = {
      cwd: options.cwd,
      mcpServers:
        transportMode === 'mcp-over-acp' && mcpBridge !== undefined
          ? [mcpBridge.declaration]
          : transportMode === 'mcp-stdio' && stdioHost !== undefined
            ? [stdioHost.declaration]
            : [],
      ...(options.systemPrompt === undefined
        ? {}
        : {
            systemPrompt: {
              mode: 'append',
              content: [{ type: 'text', text: options.systemPrompt }]
            }
          })
    }
    const setup = parseSessionSetup(
      await boundedWait(
        sessionId === undefined
          ? rpc.request('session/new', sessionParameters)
          : initialize.resume
            ? rpc.request('session/resume', { sessionId, ...sessionParameters })
            : rpc.request('session/load', { sessionId, ...sessionParameters }),
        dependencies.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS,
        options.signal
      ),
      sessionId
    )
    sessionId = setup.sessionId
    const mode =
      dependencies.preferredModeIds.length === 0
        ? null
        : selectSafeMode(setup, dependencies.preferredModeIds)
    if (dependencies.preferredModeIds.length > 0 && mode === null) {
      throw acpError('ACP_SAFE_MODE_UNAVAILABLE')
    }
    if (mode?.needsChange && mode.method === 'config') {
      const updated = parseSetConfigOptionsResult(
        await boundedWait(
          rpc.request('session/set_config_option', {
            sessionId,
            configId: mode.configId,
            value: mode.value
          }),
          dependencies.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS,
          options.signal
        )
      )
      assertCurrentModeSafe(
        { configOptions: updated, modes: undefined },
        dependencies.preferredModeIds
      )
      setup.configOptions = updated
    } else if (mode?.needsChange) {
      await boundedWait(
        rpc.request('session/set_mode', { sessionId, modeId: mode.value }),
        dependencies.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS,
        options.signal
      )
      if (setup.modes != null) setup.modes.currentModeId = mode.value
    }
    if (options.model !== undefined) {
      const applied = await applyAcpModelSelection({
        harnessId: options.harnessId,
        sessionId,
        selection: options.model,
        setup: setup as AcpModelStateSource,
        request: async (method, params) =>
          await boundedWait(
            rpc?.request(method, params) ?? Promise.reject(acpError('ACP_TRANSPORT_FAILED')),
            dependencies.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS,
            options.signal
          )
      })
      if (applied.configOptions !== undefined) setup.configOptions = [...applied.configOptions]
      if (applied.models !== undefined) setup.models = applied.models
    }
    assertCurrentModeSafe(setup, dependencies.preferredModeIds)
    if (transportMode === 'mcp-stdio' && stdioHost !== undefined && options.requireTools === true) {
      const ready = await boundedWait(
        stdioHost.ready,
        dependencies.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS,
        options.signal
      )
      if (!ready) throw acpError('ACP_MCP_UNSUPPORTED', stdioHost.failure)
    }

    acceptEvents = true
    if (setup.availableCommands != null) {
      await options.onEvent?.({
        type: 'available_commands',
        commands: setup.availableCommands.map((command) => ({
          name: command.name,
          description: command.description,
          ...(command.input == null ? {} : { input: { hint: command.input.hint } })
        }))
      })
    }
    for (const params of bufferedUpdates.splice(0)) await processUpdate(params, true)
    let promptContent: ReturnType<typeof buildAcpPromptContent>
    try {
      promptContent = buildAcpPromptContent({
        promptCapabilities: initialize.promptCapabilities,
        text: options.prompt,
        images: options.images,
        embeddedContext: options.embeddedContext
      })
    } catch (error) {
      if (error instanceof AcpPromptContentError) throw acpError('ACP_PROMPT_UNSUPPORTED', error)
      throw error
    }
    options.logger.info(
      {
        event: 'acp.turn.mode_verified',
        harnessId: options.harnessId,
        interactionMode: options.interactionMode ?? 'write',
        nativeModeId: mode?.value ?? null,
        resumed: options.sessionId !== undefined
      },
      'ACP interaction profile verified before prompt'
    )
    const prompt = parsePromptResult(
      await promptWait(
        rpc.request('session/prompt', {
          sessionId,
          prompt: promptContent
        }),
        dependencies.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS,
        dependencies.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS,
        options.signal,
        () => rpc?.notify('session/cancel', { sessionId }) ?? Promise.resolve(),
        options.logger
      )
    )
    if (notificationError !== undefined) throw notificationError
    if (continuationError !== undefined) throw continuationError
    if (permissionDenied && options.requireTools === true) {
      throw acpError('ACP_PERMISSION_DENIED')
    }
    settled = true
    acceptEvents = false
    if (
      prompt.stopReason === 'cancelled' &&
      options.cancelPreservesSession?.(options.signal?.reason) !== true
    ) {
      await closeNativeSession()
    }
    return {
      sessionId,
      stopReason: options.signal?.aborted || pauseForReview ? 'cancelled' : prompt.stopReason,
      transportMode
    }
  } catch (error) {
    settled = true
    acceptEvents = false
    const cancelled =
      options.signal?.aborted === true ||
      (error instanceof AcpTurnError && error.code === 'ACP_CANCELLED')
    if (!cancelled || options.cancelPreservesSession?.(options.signal?.reason) !== true) {
      await closeNativeSession()
    }
    if ((pauseForReview || cancelled) && sessionId !== undefined) {
      options.logger.info(
        {
          err: error,
          event: pauseForReview ? 'acp.turn.pause_for_review' : 'acp.turn.cancelled',
          harnessId: options.harnessId
        },
        pauseForReview ? 'ACP turn paused for review' : 'ACP turn cancelled'
      )
      return { sessionId, stopReason: 'cancelled', transportMode }
    }
    let processExit: AcpTurnProcessExit | undefined
    if (child !== undefined) {
      try {
        await child.stop()
        processExit = await child.exit
      } catch (cleanupError) {
        options.logger.error(
          {
            err: cleanupError,
            event: 'acp.turn.error_cleanup_failed',
            harnessId: options.harnessId
          },
          'ACP process cleanup after a turn failure failed'
        )
      }
    }
    const terminalError = processExit?.spawnError ?? error
    options.logger.error(
      { err: terminalError, event: 'acp.turn.failed', harnessId: options.harnessId },
      'ACP turn failed'
    )
    throw asAcpTurnError(
      terminalError,
      processExit?.spawnError === undefined && child !== undefined
        ? 'ACP_TRANSPORT_FAILED'
        : 'ACP_LAUNCH_FAILED'
    )
  } finally {
    settled = true
    acceptEvents = false
    if (stdioServer !== undefined) {
      try {
        await stdioServer.close()
      } catch (error) {
        options.logger.error(
          { err: error, event: 'acp.turn.mcp_stdio_cleanup_failed' },
          'ACP MCP stdio binding cleanup failed'
        )
      }
    }
    if (stdioHost !== undefined) {
      try {
        await stdioHost.close()
      } catch (error) {
        options.logger.error(
          { err: error, event: 'acp.turn.mcp_stdio_host_cleanup_failed' },
          'ACP MCP stdio host cleanup failed'
        )
      }
    }
    if (mcpBridge !== undefined) {
      try {
        await mcpBridge.close()
      } catch (error) {
        options.logger.error(
          { err: error, event: 'acp.turn.mcp_cleanup_failed', harnessId: options.harnessId },
          'ACP MCP cleanup failed'
        )
      }
    }
    if (rpc !== undefined) {
      try {
        await rpc.close()
      } catch (error) {
        options.logger.error(
          { err: error, event: 'acp.turn.connection_cleanup_failed', harnessId: options.harnessId },
          'ACP connection cleanup failed'
        )
      }
    }
    if (child !== undefined) {
      try {
        await child.stop()
        await child.exit
      } catch (error) {
        options.logger.error(
          { err: error, event: 'acp.turn.process_cleanup_failed', harnessId: options.harnessId },
          'ACP process cleanup failed'
        )
      }
    }
  }
}
