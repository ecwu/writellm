import { isAbsolute } from 'node:path'
import { z } from 'zod'
import {
  acpNativeModelCatalogSchema,
  type AcpModelOption,
  type AcpNativeModelCatalog
} from '../../shared/contracts/acp-harness'
import { acpError, asAcpTurnError, AcpTurnError } from './errors'
import {
  parseInitializeResult,
  parseSessionSetup,
  parseSetConfigOptionsResult,
  type AcpConfigOption
} from './protocol'
import type { AcpTurnProcess, AcpTurnRpc } from './turn'
import type { AcpHarnessId, AcpTurnLogger } from './types'

const DEFAULT_INITIALIZE_TIMEOUT_MS = 15_000
const DEFAULT_SESSION_TIMEOUT_MS = 30_000

export interface AcpModelDiscoveryOptions {
  readonly harnessId: AcpHarnessId
  readonly cwd: string
  readonly sessionId?: string
  /** Saved model to select before reading model-dependent effort options. */
  readonly preferredModelValue?: string
  readonly signal?: AbortSignal
  readonly logger: AcpTurnLogger
}

export interface AcpModelDiscoveryDependencies {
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
  initializeTimeoutMs?: number
  sessionTimeoutMs?: number
}

const identifierSchema = z.string().min(1).max(1_024)
const legacyModelsSchema = z
  .object({
    currentModelId: identifierSchema,
    availableModels: z
      .array(
        z
          .object({
            modelId: identifierSchema,
            name: z.string().min(1).max(1_024),
            description: z.string().max(4_096).optional()
          })
          .passthrough()
      )
      .max(1_024)
  })
  .passthrough()

const sessionCapabilitiesSchema = z
  .object({
    agentCapabilities: z
      .object({
        sessionCapabilities: z
          .object({
            resume: z.object({}).passthrough().nullish(),
            close: z.object({}).passthrough().nullish()
          })
          .passthrough()
          .optional()
      })
      .passthrough()
      .optional()
  })
  .passthrough()

function timer(callback: () => void, milliseconds: number): ReturnType<typeof setTimeout> {
  const handle = setTimeout(callback, milliseconds)
  handle.unref()
  return handle
}

async function boundedWait<T>(
  promise: Promise<T>,
  milliseconds: number,
  signal: AbortSignal | undefined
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
    const timeout = timer(() => finish(() => reject(acpError('ACP_TIMEOUT'))), milliseconds)
    const onAbort = (): void => finish(() => reject(acpError('ACP_CANCELLED')))
    signal?.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error))
    )
  })
}

function unsupportedClientMethod(method: string): Error {
  return Object.assign(new Error(`Unsupported ACP client method: ${method}`), { code: -32601 })
}

function configValues(option: Extract<AcpConfigOption, { type: 'select' }>): AcpModelOption[] {
  const values: AcpModelOption[] = []
  const append = (value: { value: string; name: string; description?: unknown }): void => {
    if (value.description !== undefined && typeof value.description !== 'string') {
      throw acpError('ACP_PROTOCOL_ERROR', 'ACP model option description is invalid')
    }
    values.push({
      id: value.value,
      name: value.name,
      ...(typeof value.description === 'string' ? { description: value.description } : {})
    })
  }
  for (const entry of option.options) {
    if ('value' in entry && typeof entry.value === 'string') {
      append({
        value: entry.value,
        name: entry.name,
        ...('description' in entry ? { description: entry.description } : {})
      })
      continue
    }
    if ('options' in entry && Array.isArray(entry.options)) {
      for (const value of entry.options) append(value)
    }
  }
  return values
}

function selectConfigOption(
  setup: ReturnType<typeof parseSessionSetup>,
  category: 'model' | 'thought_level'
): Extract<AcpConfigOption, { type: 'select' }> | undefined {
  return setup.configOptions?.find(
    (option): option is Extract<AcpConfigOption, { type: 'select' }> =>
      option.type === 'select' && option.category === category
  )
}

function configCatalog(
  options: AcpModelDiscoveryOptions,
  setup: ReturnType<typeof parseSessionSetup>
): AcpNativeModelCatalog | undefined {
  const model = selectConfigOption(setup, 'model')
  if (model === undefined) return undefined
  const effort = selectConfigOption(setup, 'thought_level')
  const models = configValues(model)
  const effortOptions = effort === undefined ? [] : configValues(effort)
  return acpNativeModelCatalogSchema.parse({
    agent: options.harnessId,
    method: 'config',
    models,
    effortOptions,
    current: {
      method: 'config',
      model: { configId: model.id, value: model.currentValue },
      ...(effort === undefined
        ? {}
        : { effort: { configId: effort.id, value: effort.currentValue } })
    }
  })
}

function legacyCatalog(
  options: AcpModelDiscoveryOptions,
  rawSetup: unknown
): AcpNativeModelCatalog {
  const parsed = z
    .object({ models: legacyModelsSchema.nullish() })
    .passthrough()
    .safeParse(rawSetup)
  if (!parsed.success || parsed.data.models == null) throw acpError('ACP_MODEL_UNAVAILABLE')
  const models = parsed.data.models
  return acpNativeModelCatalogSchema.parse({
    agent: options.harnessId,
    method: 'model',
    models: models.availableModels.map((model) => ({
      id: model.modelId,
      name: model.name,
      ...(model.description === undefined ? {} : { description: model.description })
    })),
    effortOptions: [],
    current: { method: 'model', modelId: models.currentModelId }
  })
}

/** Prompt-free native model discovery. Temporary sessions are never returned to callers. */
export async function runAcpModelDiscovery(
  options: AcpModelDiscoveryOptions,
  dependencies: AcpModelDiscoveryDependencies
): Promise<AcpNativeModelCatalog> {
  if (!isAbsolute(options.cwd) || options.cwd.includes('\0')) throw acpError('ACP_LAUNCH_FAILED')
  if (options.signal?.aborted) throw acpError('ACP_CANCELLED')
  let child: AcpTurnProcess | undefined
  let rpc: AcpTurnRpc | undefined
  let createdSessionId: string | undefined
  let closeSupported = false
  let discoverySessionClosed = false
  let failure: unknown
  let closeFailure: unknown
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
      onRequest: async (method) => {
        throw unsupportedClientMethod(method)
      },
      onNotification: () => {}
    })
    rpc.start()
    const rawInitialize = await boundedWait(
      rpc.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false
        },
        clientInfo: { name: 'writellm', version: '1' }
      }),
      dependencies.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS,
      options.signal
    )
    const initialize = parseInitializeResult(rawInitialize)
    const capabilities = sessionCapabilitiesSchema.safeParse(rawInitialize)
    if (!capabilities.success) throw acpError('ACP_PROTOCOL_ERROR', capabilities.error)
    const sessionCapabilities = capabilities.data.agentCapabilities?.sessionCapabilities
    const resume = sessionCapabilities?.resume != null
    closeSupported = sessionCapabilities?.close != null
    if (options.sessionId !== undefined && !resume && !initialize.loadSession) {
      throw acpError('ACP_SESSION_UNAVAILABLE')
    }
    const sessionParameters = { cwd: options.cwd, mcpServers: [] }
    const method =
      options.sessionId === undefined ? 'session/new' : resume ? 'session/resume' : 'session/load'
    const rawSetup = await boundedWait(
      rpc.request(method, {
        ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
        ...sessionParameters
      }),
      dependencies.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS,
      options.signal
    )
    const setup = parseSessionSetup(rawSetup, options.sessionId)
    if (method === 'session/new') createdSessionId = setup.sessionId
    const modelOption = selectConfigOption(setup, 'model')
    const preferredModelValue = options.preferredModelValue
    if (
      modelOption !== undefined &&
      preferredModelValue !== undefined &&
      modelOption.currentValue !== preferredModelValue &&
      configValues(modelOption).some((model) => model.id === preferredModelValue)
    ) {
      setup.configOptions = parseSetConfigOptionsResult(
        await boundedWait(
          rpc.request('session/set_config_option', {
            sessionId: setup.sessionId,
            configId: modelOption.id,
            value: preferredModelValue
          }),
          dependencies.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS,
          options.signal
        )
      )
    }
    try {
      return configCatalog(options, setup) ?? legacyCatalog(options, rawSetup)
    } catch (error) {
      if (error instanceof AcpTurnError) throw error
      throw acpError('ACP_MODEL_UNAVAILABLE', error)
    }
  } catch (error) {
    failure = error
    let processExit: Awaited<AcpTurnProcess['exit']> | undefined
    if (child !== undefined && (createdSessionId === undefined || !closeSupported)) {
      try {
        await child.stop()
        processExit = await child.exit
      } catch (cleanupError) {
        options.logger.error(
          { err: cleanupError, event: 'acp.discovery.error_cleanup_failed' },
          'ACP discovery process cleanup after a failure failed'
        )
      }
    }
    const terminalError = processExit?.spawnError ?? error
    options.logger.error(
      { err: terminalError, event: 'acp.discovery.failed', harnessId: options.harnessId },
      'ACP model discovery failed'
    )
    throw asAcpTurnError(
      terminalError,
      processExit?.spawnError === undefined && child !== undefined
        ? 'ACP_TRANSPORT_FAILED'
        : 'ACP_LAUNCH_FAILED'
    )
  } finally {
    if (
      rpc !== undefined &&
      createdSessionId !== undefined &&
      closeSupported &&
      !discoverySessionClosed
    ) {
      try {
        await boundedWait(
          rpc.request('session/close', { sessionId: createdSessionId }),
          dependencies.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS,
          undefined
        )
        discoverySessionClosed = true
      } catch (closeError) {
        closeFailure = closeError
        options.logger.error(
          { err: closeError, event: 'acp.discovery.session_close_failed' },
          'ACP temporary discovery session cleanup failed'
        )
      }
    }
    if (rpc !== undefined) {
      try {
        await rpc.close()
      } catch (error) {
        options.logger.error(
          { err: error, event: 'acp.discovery.connection_cleanup_failed' },
          'ACP discovery connection cleanup failed'
        )
      }
    }
    if (child !== undefined) {
      try {
        await child.stop()
        await child.exit
      } catch (error) {
        options.logger.error(
          { err: error, event: 'acp.discovery.process_cleanup_failed' },
          'ACP discovery process cleanup failed'
        )
      }
    }
  }
  if (closeFailure !== undefined && failure === undefined) {
    throw asAcpTurnError(closeFailure, 'ACP_TRANSPORT_FAILED')
  }
}
