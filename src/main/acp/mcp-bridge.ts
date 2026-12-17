import { createHash, randomBytes } from 'node:crypto'
import {
  AGENT_TOOL_ARGUMENT_BYTES,
  AGENT_TOOL_RESULT_BYTES
} from '../../shared/contracts/agent-tools'
import { AcpJsonRpcError } from './json-rpc'
import type {
  AcpContinuationAuthorization,
  AcpContinuationRequest,
  AcpModelToolSpec,
  AcpToolRequest,
  AcpToolResponse,
  AcpTurnLogger
} from './types'

/** The ACP transport method that carries one inner MCP request. */
export const ACP_MCP_MESSAGE_METHOD = 'mcp/message'

/** The only MCP revision served by this binding. */
export const MCP_OVER_ACP_PROTOCOL_VERSION = '2026-07-28'

/** The fixed registration name declared to the agent. */
export const WRITELLM_MCP_SERVER_NAME = 'writellm'

export const MCP_MAX_OUTSTANDING_REQUESTS = 16

/** The JSON text copy is bounded; structuredContent keeps the complete data/error value. */
export const MCP_TOOL_RESULT_TEXT_BYTES = 65_536

const MCP_SERVER_VERSION = '1'
const MAX_IDENTIFIER_LENGTH = 1_024

const MCP_METHOD_NOT_FOUND = -32601
const MCP_INVALID_PARAMS = -32602
const MCP_UNSUPPORTED_PROTOCOL_VERSION = -32022
const ACP_REQUEST_CANCELLED = -32800
const ACP_RESOURCE_LIMIT = -33000
const ACP_SERVER_UNAVAILABLE = -33001
const ACP_BACKEND_FAILED = -33002

const PROTOCOL_VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'
const CLIENT_CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities'
const CLIENT_INFO_KEY = 'io.modelcontextprotocol/clientInfo'
const SERVER_INFO_KEY = 'io.modelcontextprotocol/serverInfo'

export interface AcpMcpServerDeclaration {
  readonly type: 'acp'
  readonly name: string
  readonly serverId: string
}

export interface AcpMcpInnerError {
  readonly code: number
  readonly message: string
  readonly data?: unknown
}

export type AcpMcpOutcomeCarrier =
  | { readonly result: Record<string, unknown> }
  | { readonly error: AcpMcpInnerError }

export interface AcpMcpHandleResult {
  readonly carrier: AcpMcpOutcomeCarrier
  /**
   * The parent must cancel the ACP prompt instead of starting another model call.
   * `carrier` is only advisory in this case and must not be returned as a tool result.
   */
  readonly pauseForReview?: boolean
}

export interface AcpMcpBridgeOptions {
  /** Parent-supplied opaque registration ID. A random one is generated when omitted. */
  readonly serverId?: string
  readonly tools: readonly AcpModelToolSpec[]
  readonly modelRequestId?: string
  readonly signal?: AbortSignal
  readonly logger: AcpTurnLogger
  readonly onToolRequest?: (
    request: AcpToolRequest,
    signal: AbortSignal
  ) => Promise<AcpToolResponse>
  readonly authorizeContinuation?: (
    request: AcpContinuationRequest,
    signal: AbortSignal
  ) => Promise<AcpContinuationAuthorization>
  readonly applyContinuation?: (
    authorization: AcpContinuationAuthorization,
    signal: AbortSignal
  ) => Promise<void>
}

export class AcpMcpBindingError extends AcpJsonRpcError {
  constructor(
    code: number,
    message: string,
    options?: { readonly data?: unknown; readonly cause?: unknown }
  ) {
    super(code, message, options)
    this.name = 'AcpMcpBindingError'
  }
}

interface AcpMcpEnvelope {
  readonly requestId: string
  readonly method: string
  readonly params: Record<string, unknown>
  readonly sessionId?: string
  readonly toolCallId?: string
}

interface SerializedValue {
  readonly json: string
  readonly bytes: number
}

type SerializedResult = SerializedValue | { readonly error: unknown }

type WorkResult =
  | { readonly ok: true; readonly value: AcpMcpHandleResult }
  | { readonly ok: false; readonly error: unknown }

export function createMcpServerId(): string {
  return randomBytes(32).toString('base64url')
}

export class AcpMcpBridge {
  readonly #serverId: string
  readonly #logger: AcpTurnLogger
  readonly #onToolRequest:
    | ((request: AcpToolRequest, signal: AbortSignal) => Promise<AcpToolResponse>)
    | undefined
  readonly #authorizeContinuation:
    | ((
        request: AcpContinuationRequest,
        signal: AbortSignal
      ) => Promise<AcpContinuationAuthorization>)
    | undefined
  readonly #applyContinuation:
    | ((authorization: AcpContinuationAuthorization, signal: AbortSignal) => Promise<void>)
    | undefined
  readonly #controller = new AbortController()
  readonly #activeRequestIds = new Set<string>()
  readonly #pending = new Set<Promise<void>>()
  readonly #parentSignal: AbortSignal | undefined
  #tools: Map<string, AcpModelToolSpec>
  #modelRequestId: string | undefined
  #closed = false
  #aborted = false
  #closePromise: Promise<void> | undefined

  readonly #onParentAbort = (): void => {
    this.#aborted = true
    this.close().then(undefined, (error: unknown) => {
      this.#logger.error(
        { err: error, event: 'acp.mcp.close_failed' },
        'ACP MCP bridge cleanup failed'
      )
    })
  }

  constructor(options: AcpMcpBridgeOptions) {
    if (options.serverId !== undefined && !isIdentifier(options.serverId)) {
      throw new TypeError('ACP MCP serverId must be a nonempty opaque string')
    }
    if (options.modelRequestId !== undefined && !isIdentifier(options.modelRequestId)) {
      throw new TypeError('ACP MCP modelRequestId must be a nonempty identifier')
    }

    this.#serverId = options.serverId ?? createMcpServerId()
    this.#tools = normalizeToolSpecs(options.tools)
    this.#modelRequestId = options.modelRequestId
    this.#logger = options.logger
    this.#onToolRequest = options.onToolRequest
    this.#authorizeContinuation = options.authorizeContinuation
    this.#applyContinuation = options.applyContinuation
    this.#parentSignal = options.signal

    if (options.signal?.aborted === true) {
      this.#aborted = true
      this.#closed = true
      this.#controller.abort()
      return
    }
    options.signal?.addEventListener('abort', this.#onParentAbort, { once: true })
  }

  get serverId(): string {
    return this.#serverId
  }

  get declaration(): AcpMcpServerDeclaration {
    return {
      type: 'acp',
      name: WRITELLM_MCP_SERVER_NAME,
      serverId: this.#serverId
    }
  }

  get closed(): boolean {
    return this.#closed
  }

  get modelRequestId(): string | undefined {
    return this.#modelRequestId
  }

  get authorizedTools(): readonly AcpModelToolSpec[] {
    return [...this.#tools.values()]
  }

  /**
   * Handles the params of one outer `mcp/message` ACP request. Inner MCP outcomes are
   * returned in `carrier`. Binding failures throw `AcpMcpBindingError`, which the ACP
   * JSON-RPC layer turns into an outer error response.
   */
  async handleRequest(params: unknown, expectedSessionId?: string): Promise<AcpMcpHandleResult> {
    this.#assertOpen()
    if (expectedSessionId !== undefined && !isIdentifier(expectedSessionId)) {
      throw bindingInvalidParams('ACP MCP expected session ID is invalid')
    }

    const envelope = this.#parseEnvelope(params, expectedSessionId)
    this.#logger.info(
      {
        event: 'acp.mcp.request_received',
        serverId: this.#serverId,
        requestId: envelope.requestId,
        method: envelope.method
      },
      'ACP MCP request received'
    )
    if (this.#activeRequestIds.has(envelope.requestId)) {
      throw bindingInvalidParams('Duplicate active MCP request ID', {
        requestId: envelope.requestId
      })
    }
    if (this.#activeRequestIds.size >= MCP_MAX_OUTSTANDING_REQUESTS) {
      throw new AcpMcpBindingError(ACP_RESOURCE_LIMIT, 'MCP binding resource limit exceeded', {
        data: { maxOutstanding: MCP_MAX_OUTSTANDING_REQUESTS }
      })
    }

    const requestId = envelope.requestId
    const signal = this.#controller.signal
    this.#activeRequestIds.add(requestId)
    let settleTracking!: () => void
    const tracking = new Promise<void>((resolve) => {
      settleTracking = resolve
    })
    this.#pending.add(tracking)
    const work = this.#execute(envelope, signal).then(
      (value): WorkResult => ({ ok: true, value }),
      (error: unknown): WorkResult => {
        if (signal.aborted) {
          this.#logger.warn(
            {
              err: error,
              event: 'acp.mcp.request_failed_after_cancellation',
              serverId: this.#serverId,
              requestId
            },
            'ACP MCP request failed after cancellation'
          )
        }
        return { ok: false, error }
      }
    )
    const tracked = work.finally(() => {
      this.#activeRequestIds.delete(requestId)
      this.#pending.delete(tracking)
      settleTracking()
    })

    const outcome = await raceWithAbort(tracked, signal)
    if (!outcome.ok) {
      this.#logger.warn(
        {
          err: outcome.error,
          event: 'acp.mcp.request_failed',
          serverId: this.#serverId,
          requestId,
          method: envelope.method
        },
        'ACP MCP request failed'
      )
      throw outcome.error
    }
    if ('error' in outcome.value.carrier && outcome.value.pauseForReview !== true) {
      this.#logger.warn(
        {
          err: outcome.value.carrier.error,
          event: 'acp.mcp.inner_request_failed',
          serverId: this.#serverId,
          requestId,
          method: envelope.method
        },
        'ACP MCP inner request failed'
      )
    }
    return outcome.value
  }

  /**
   * Releases the registration, aborts all active work through the internal controller,
   * rejects new work, and resolves only after every admitted handler has settled.
   */
  close(): Promise<void> {
    if (this.#closePromise !== undefined) return this.#closePromise
    this.#closed = true
    this.#parentSignal?.removeEventListener('abort', this.#onParentAbort)
    this.#controller.abort()
    this.#closePromise = this.#joinPending()
    return this.#closePromise
  }

  async #joinPending(): Promise<void> {
    while (this.#pending.size > 0) {
      const pending = [...this.#pending]
      this.#pending.clear()
      await Promise.allSettled(pending)
    }
  }

  #assertOpen(): void {
    if (this.#aborted) {
      throw new AcpMcpBindingError(ACP_REQUEST_CANCELLED, 'MCP request cancelled')
    }
    if (this.#closed) {
      throw new AcpMcpBindingError(ACP_SERVER_UNAVAILABLE, 'MCP server registration is unavailable')
    }
  }

  #parseEnvelope(params: unknown, expectedSessionId: string | undefined): AcpMcpEnvelope {
    if (!isRecord(params)) {
      throw bindingInvalidParams('MCP envelope must be an object')
    }
    const serverId = params.serverId
    if (typeof serverId !== 'string' || !isIdentifier(serverId)) {
      throw bindingInvalidParams('MCP envelope serverId is invalid')
    }
    if (serverId !== this.#serverId) {
      throw new AcpMcpBindingError(ACP_SERVER_UNAVAILABLE, 'MCP server registration is unavailable')
    }
    const requestId = params.requestId
    if (!isIdentifier(requestId)) {
      throw bindingInvalidParams('MCP envelope requestId is invalid')
    }
    const method = params.method
    if (!isIdentifier(method)) {
      throw bindingInvalidParams('MCP envelope method is invalid')
    }
    const rawParams = params.params
    if (rawParams !== undefined && rawParams !== null && !isRecord(rawParams)) {
      throw bindingInvalidParams('MCP inner params must be an object')
    }
    const outerMeta = params._meta
    if (outerMeta !== undefined && outerMeta !== null && !isRecord(outerMeta)) {
      throw bindingInvalidParams('MCP envelope metadata must be an object')
    }
    const sessionId = optionalIdentifier(params.sessionId, 'sessionId')
    const toolCallId = optionalIdentifier(params.toolCallId, 'toolCallId')

    if (toolCallId !== undefined && sessionId === undefined) {
      throw bindingInvalidParams('toolCallId requires sessionId')
    }
    if (sessionId !== undefined && sessionId !== expectedSessionId) {
      throw bindingInvalidParams('MCP session identity mismatch')
    }
    if (method === 'tools/call') {
      if (expectedSessionId === undefined || sessionId !== expectedSessionId) {
        throw bindingInvalidParams('MCP tool call requires the active session')
      }
    }

    return {
      requestId,
      method,
      params: isRecord(rawParams) ? rawParams : {},
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(toolCallId === undefined ? {} : { toolCallId })
    }
  }

  async #execute(envelope: AcpMcpEnvelope, signal: AbortSignal): Promise<AcpMcpHandleResult> {
    if (signal.aborted) throw cancelledError()

    const metadataError = validateRequestMetadata(envelope.params)
    if (metadataError !== undefined) {
      return { carrier: { error: metadataError } }
    }

    switch (envelope.method) {
      case 'server/discover':
        return { carrier: { result: discoverResult() } }
      case 'tools/list':
        return { carrier: { result: this.#listToolsResult() } }
      case 'tools/call':
        return await this.#callTool(envelope, signal)
      default:
        return {
          carrier: {
            error: {
              code: MCP_METHOD_NOT_FOUND,
              message: 'Method not found',
              data: { method: envelope.method }
            }
          }
        }
    }
  }

  #listToolsResult(): Record<string, unknown> {
    return {
      resultType: 'complete',
      tools: [...this.#tools.values()].map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.parameters
      })),
      ttlMs: 0,
      cacheScope: 'private'
    }
  }

  async #callTool(envelope: AcpMcpEnvelope, signal: AbortSignal): Promise<AcpMcpHandleResult> {
    const name = envelope.params.name
    if (typeof name !== 'string' || !isIdentifier(name)) {
      return { carrier: { error: invalidParams('Invalid tool name') } }
    }
    if (!this.#tools.has(name)) {
      return {
        carrier: {
          error: {
            code: MCP_INVALID_PARAMS,
            message: 'Unknown tool',
            data: { name }
          }
        }
      }
    }
    const args = envelope.params.arguments
    if (!isRecord(args)) {
      return { carrier: { error: invalidParams('Tool arguments must be an object') } }
    }
    // MCP-over-ACP makes toolCallId advisory. Correlate unattributed calls with
    // their bounded logical request ID without rejecting an otherwise valid call.
    const toolCallId =
      envelope.toolCallId ?? `mcp-${createHash('sha256').update(envelope.requestId).digest('hex')}`

    const measuredArgs = measureJson(args)
    if ('error' in measuredArgs) {
      this.#logger.warn(
        {
          err: measuredArgs.error,
          event: 'acp.mcp.arguments_not_serializable',
          serverId: this.#serverId,
          requestId: envelope.requestId,
          toolName: name
        },
        'ACP MCP tool arguments could not be encoded'
      )
      return { carrier: { error: invalidParams('Tool arguments are not valid JSON') } }
    }
    if (measuredArgs.bytes > AGENT_TOOL_ARGUMENT_BYTES) {
      throw new AcpMcpBindingError(ACP_RESOURCE_LIMIT, 'MCP tool arguments exceed the size limit', {
        data: { maxBytes: AGENT_TOOL_ARGUMENT_BYTES }
      })
    }

    const onToolRequest = this.#onToolRequest
    if (onToolRequest === undefined) {
      throw backendError('MCP tool handler is unavailable')
    }
    const request: AcpToolRequest = {
      toolCallId,
      toolName: name,
      args
    }
    if (this.#modelRequestId !== undefined) request.modelRequestId = this.#modelRequestId

    let response: AcpToolResponse
    try {
      response = await onToolRequest(request, signal)
    } catch (error) {
      if (signal.aborted) throw cancelledError(error)
      this.#logger.error(
        {
          err: error,
          event: 'acp.mcp.tool_handler_failed',
          serverId: this.#serverId,
          requestId: envelope.requestId,
          toolName: name
        },
        'ACP MCP tool handler failed'
      )
      throw new AcpMcpBindingError(ACP_BACKEND_FAILED, 'MCP tool handler failed', {
        cause: error
      })
    }
    if (signal.aborted) throw cancelledError()
    if (!isToolResponse(response)) {
      throw backendError('MCP tool handler returned an invalid response')
    }

    const modelResponse = response.ok === true ? { data: response.data } : { error: response.error }
    const measuredResult = measureJson(modelResponse)
    if ('error' in measuredResult) {
      this.#logger.error(
        {
          err: measuredResult.error,
          event: 'acp.mcp.tool_result_not_serializable',
          serverId: this.#serverId,
          requestId: envelope.requestId,
          toolName: name
        },
        'ACP MCP tool result could not be encoded'
      )
      throw new AcpMcpBindingError(ACP_BACKEND_FAILED, 'MCP tool result could not be encoded', {
        cause: measuredResult.error
      })
    }
    if (measuredResult.bytes > AGENT_TOOL_RESULT_BYTES) {
      throw new AcpMcpBindingError(ACP_RESOURCE_LIMIT, 'MCP tool result exceeds the size limit', {
        data: { maxBytes: AGENT_TOOL_RESULT_BYTES }
      })
    }

    if (readContinuation(response) === 'pause_for_review') {
      return {
        carrier: {
          error: {
            code: ACP_REQUEST_CANCELLED,
            message: 'Cancelled',
            data: { reason: 'pause_for_review' }
          }
        },
        pauseForReview: true
      }
    }

    const authorizeContinuation = this.#authorizeContinuation
    const applyContinuation = this.#applyContinuation
    if (authorizeContinuation === undefined || applyContinuation === undefined) {
      throw backendError('MCP continuation hooks are unavailable')
    }

    let authorization: AcpContinuationAuthorization
    try {
      authorization = await authorizeContinuation({ ...request, response }, signal)
    } catch (error) {
      if (signal.aborted) throw cancelledError(error)
      this.#logger.error(
        {
          err: error,
          event: 'acp.mcp.continuation_authorization_failed',
          serverId: this.#serverId,
          requestId: envelope.requestId,
          toolName: name
        },
        'ACP MCP continuation authorization failed'
      )
      throw new AcpMcpBindingError(ACP_BACKEND_FAILED, 'MCP continuation authorization failed', {
        cause: error
      })
    }
    if (signal.aborted) throw cancelledError()

    let nextTools: Map<string, AcpModelToolSpec>
    try {
      if (!isRecord(authorization) || !isIdentifier(authorization.modelRequestId)) {
        throw new TypeError('MCP continuation modelRequestId is invalid')
      }
      nextTools = normalizeToolSpecs(authorization.tools)
    } catch (error) {
      this.#logger.error(
        {
          err: error,
          event: 'acp.mcp.continuation_authorization_invalid',
          serverId: this.#serverId,
          requestId: envelope.requestId,
          toolName: name
        },
        'ACP MCP continuation authorization was invalid'
      )
      throw new AcpMcpBindingError(
        ACP_BACKEND_FAILED,
        'MCP continuation authorization was invalid',
        { cause: error }
      )
    }
    const nextModelRequestId = authorization.modelRequestId

    try {
      await applyContinuation(authorization, signal)
    } catch (error) {
      if (signal.aborted) throw cancelledError(error)
      this.#logger.error(
        {
          err: error,
          event: 'acp.mcp.continuation_application_failed',
          serverId: this.#serverId,
          requestId: envelope.requestId,
          toolName: name
        },
        'ACP MCP continuation application failed'
      )
      throw new AcpMcpBindingError(ACP_BACKEND_FAILED, 'MCP continuation application failed', {
        cause: error
      })
    }
    if (signal.aborted) throw cancelledError()

    this.#tools = nextTools
    this.#modelRequestId = nextModelRequestId

    return {
      carrier: {
        result: {
          resultType: 'complete',
          content: [
            {
              type: 'text',
              text: boundedJsonText(measuredResult.json, MCP_TOOL_RESULT_TEXT_BYTES)
            }
          ],
          structuredContent: modelResponse,
          isError: response.ok === false
        }
      }
    }
  }
}

function discoverResult(): Record<string, unknown> {
  return {
    resultType: 'complete',
    supportedVersions: [MCP_OVER_ACP_PROTOCOL_VERSION],
    capabilities: { tools: {} },
    _meta: {
      [SERVER_INFO_KEY]: {
        name: WRITELLM_MCP_SERVER_NAME,
        version: MCP_SERVER_VERSION
      }
    },
    ttlMs: 0,
    cacheScope: 'private'
  }
}

function validateRequestMetadata(params: Record<string, unknown>): AcpMcpInnerError | undefined {
  const meta = params._meta
  if (!isRecord(meta)) return invalidParams('Missing MCP request metadata')

  const protocolVersion = meta[PROTOCOL_VERSION_KEY]
  if (!isIdentifier(protocolVersion)) {
    return invalidParams('Missing MCP protocol version')
  }
  if (protocolVersion !== MCP_OVER_ACP_PROTOCOL_VERSION) {
    return {
      code: MCP_UNSUPPORTED_PROTOCOL_VERSION,
      message: 'Unsupported protocol version',
      data: {
        supported: [MCP_OVER_ACP_PROTOCOL_VERSION],
        requested: protocolVersion
      }
    }
  }
  if (!isRecord(meta[CLIENT_CAPABILITIES_KEY])) {
    return invalidParams('Missing MCP client capabilities')
  }
  if (!isClientInfo(meta[CLIENT_INFO_KEY])) {
    return invalidParams('Invalid MCP client info')
  }
  return undefined
}

function isClientInfo(value: unknown): boolean {
  if (!isRecord(value)) return false
  return isIdentifier(value.name) && isIdentifier(value.version)
}

function optionalIdentifier(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (!isIdentifier(value)) throw bindingInvalidParams(`MCP envelope ${field} is invalid`)
  return value
}

function isIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    !value.includes('\0')
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isToolResponse(value: unknown): value is AcpToolResponse {
  return (
    isRecord(value) &&
    typeof value.ok === 'boolean' &&
    typeof value.toolName === 'string' &&
    value.toolName.length > 0
  )
}

type ContinuationState = 'continue' | 'pause_for_review' | 'finish'

function readContinuation(response: AcpToolResponse): ContinuationState | undefined {
  if (response.ok !== true) return undefined
  const data: unknown = response.data
  if (!isRecord(data)) return undefined
  const continuation = data.continuation
  return continuation === 'continue' ||
    continuation === 'pause_for_review' ||
    continuation === 'finish'
    ? continuation
    : undefined
}

function normalizeToolSpecs(tools: readonly AcpModelToolSpec[]): Map<string, AcpModelToolSpec> {
  if (!Array.isArray(tools)) {
    throw new TypeError('ACP MCP tools must be an array')
  }
  const normalized = new Map<string, AcpModelToolSpec>()
  for (const tool of tools) {
    if (!isRecord(tool)) throw new TypeError('ACP MCP tool descriptor must be an object')
    const name = tool.name
    if (!isIdentifier(name)) throw new TypeError('ACP MCP tool name is invalid')
    if (typeof tool.description !== 'string') {
      throw new TypeError('ACP MCP tool description must be a string')
    }
    if (!isRecord(tool.parameters)) {
      throw new TypeError('ACP MCP tool parameters must be an object')
    }
    if (normalized.has(name)) {
      throw new TypeError(`ACP MCP tool name is duplicated: ${name}`)
    }
    normalized.set(name, {
      name,
      description: tool.description,
      parameters: tool.parameters
    })
  }
  return normalized
}

function measureJson(value: unknown): SerializedResult {
  try {
    const json = JSON.stringify(value)
    if (typeof json !== 'string') {
      return { error: new TypeError('Value is not JSON serializable') }
    }
    return { json, bytes: Buffer.byteLength(json, 'utf8') }
  } catch (error) {
    return { error }
  }
}

function boundedJsonText(json: string, maxBytes: number): string {
  const originalBytes = Buffer.byteLength(json, 'utf8')
  if (originalBytes <= maxBytes) return json

  let low = 0
  let high = json.length
  let bounded = JSON.stringify({ truncated: true, originalBytes, preview: '' })
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const candidate = JSON.stringify({
      truncated: true,
      originalBytes,
      preview: json.slice(0, middle)
    })
    if (Buffer.byteLength(candidate, 'utf8') <= maxBytes) {
      bounded = candidate
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return bounded
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(cancelledError())
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (callback: () => void): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      callback()
    }
    const onAbort = (): void => {
      finish(() => reject(cancelledError()))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error))
    )
  })
}

function invalidParams(message: string, data?: unknown): AcpMcpInnerError {
  return {
    code: MCP_INVALID_PARAMS,
    message,
    ...(data === undefined ? {} : { data })
  }
}

function bindingInvalidParams(message: string, data?: unknown): AcpMcpBindingError {
  return new AcpMcpBindingError(MCP_INVALID_PARAMS, message, {
    ...(data === undefined ? {} : { data })
  })
}

function backendError(message: string, cause?: unknown): AcpMcpBindingError {
  return new AcpMcpBindingError(ACP_BACKEND_FAILED, message, {
    ...(cause === undefined ? {} : { cause })
  })
}

function cancelledError(cause?: unknown): AcpMcpBindingError {
  return new AcpMcpBindingError(ACP_REQUEST_CANCELLED, 'MCP request cancelled', {
    ...(cause === undefined ? {} : { cause })
  })
}
