import { isDeepStrictEqual } from 'node:util'
import {
  AGENT_TOOL_ARGUMENT_BYTES,
  AGENT_TOOL_RESULT_BYTES
} from '../../shared/contracts/agent-tools'
import { MCP_TOOL_RESULT_TEXT_BYTES, WRITELLM_MCP_SERVER_NAME } from './mcp-bridge'
import type {
  AcpContinuationAuthorization,
  AcpContinuationRequest,
  AcpModelToolSpec,
  AcpToolRequest,
  AcpToolResponse,
  AcpTurnLogger
} from './types'

/**
 * The initialize-based MCP revisions served over stdio, newest first.
 *
 * MCP `2026-07-28` removed the initialize handshake and requires per-request
 * protocol metadata. That stateless revision is intentionally not served by
 * this binding; a client that probes `server/discover` receives a method-not-
 * found error and can fall back to the initialize handshake.
 */
export const MCP_STDIO_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18'] as const

export type McpStdioProtocolVersion = (typeof MCP_STDIO_PROTOCOL_VERSIONS)[number]

export const MCP_STDIO_SERVER_VERSION = '1'

export const MCP_STDIO_MAX_LINE_BYTES = 1024 * 1024
export const MCP_STDIO_MAX_BUFFERED_INPUT_BYTES = 4 * 1024 * 1024
export const MCP_STDIO_MAX_OUTPUT_LINE_BYTES = 1024 * 1024
export const MCP_STDIO_MAX_QUEUED_OUTPUT_BYTES = 8 * 1024 * 1024
export const MCP_STDIO_MAX_OUTSTANDING_REQUESTS = 16

const JSON_RPC_PARSE_ERROR = -32700
const JSON_RPC_INVALID_REQUEST = -32600
const JSON_RPC_METHOD_NOT_FOUND = -32601
const JSON_RPC_INVALID_PARAMS = -32602
const JSON_RPC_INTERNAL_ERROR = -32603
const MCP_STDIO_REQUEST_CANCELLED = -32800

const NEWLINE_BYTE = 0x0a
const CARRIAGE_RETURN_BYTE = 0x0d
const MAX_IDENTIFIER_LENGTH = 1_024

export interface McpStdioLimits {
  readonly maxLineBytes?: number
  readonly maxBufferedInputBytes?: number
  readonly maxOutputLineBytes?: number
  readonly maxQueuedOutputBytes?: number
  readonly maxOutstandingRequests?: number
}

/**
 * Main-owned transport binding for one ordinary MCP stdio server.
 *
 * `input` carries client-to-server bytes. For a child process launched by the
 * parent, that is the child's stdout. `output` carries server-to-client bytes,
 * which is the child's stdin. This class never launches or owns a process.
 */
export interface McpStdioServerOptions {
  readonly input: NodeJS.ReadableStream
  readonly output: NodeJS.WritableStream
  readonly tools: readonly AcpModelToolSpec[]
  readonly modelRequestId?: string
  /** Parent lifecycle signal. Aborting it closes the binding. */
  readonly signal?: AbortSignal
  readonly logger: AcpTurnLogger
  /** Main-owned typed tool executor. The server never executes tools itself. */
  readonly onToolRequest?: (
    request: AcpToolRequest,
    signal: AbortSignal
  ) => Promise<AcpToolResponse>
  /** Main-owned continuation gate. Called after every tool response. */
  readonly authorizeContinuation?: (
    request: AcpContinuationRequest,
    signal: AbortSignal
  ) => Promise<AcpContinuationAuthorization>
  /** Main-owned application of an authorized continuation. */
  readonly applyContinuation?: (
    authorization: AcpContinuationAuthorization,
    signal: AbortSignal
  ) => Promise<void>
  /**
   * Called after a tool response pauses for proposal review. The parent must
   * cancel the harness prompt and close this binding; later tool calls fail.
   */
  readonly onReviewPause?: (request: AcpToolRequest) => void | Promise<void>
  /** Optional deterministic tool-call IDs for parent correlation and tests. */
  readonly toolCallIdFactory?: (requestId: number | string) => string
  readonly limits?: McpStdioLimits
}

interface JsonRpcErrorPayload {
  readonly code: number
  readonly message: string
  readonly data?: unknown
}

interface RequestOutcome {
  readonly result?: Record<string, unknown>
  readonly error?: JsonRpcErrorPayload
  /** Set when the tool result paused for review. */
  readonly reviewPause?: AcpToolRequest
  /** Set when a successful continuation changed the authorized tool set. */
  readonly toolsChanged?: boolean
}

interface ActiveRequest {
  readonly id: number | string
  readonly key: string
  readonly controller: AbortController
  cancelled: boolean
}

interface PendingWrite {
  readonly line: string
  readonly bytes: number
  settled: boolean
  readonly resolve: () => void
  readonly reject: (error: Error) => void
}

interface ActiveLimits {
  readonly maxLineBytes: number
  readonly maxBufferedInputBytes: number
  readonly maxOutputLineBytes: number
  readonly maxQueuedOutputBytes: number
  readonly maxOutstandingRequests: number
}

type SerializedValue =
  | { readonly json: string; readonly bytes: number }
  | { readonly error: unknown }

type ContinuationState = 'continue' | 'pause_for_review' | 'finish'

class McpStdioCancelledError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'McpStdioCancelledError'
  }
}

/**
 * Newline-delimited JSON-RPC MCP server behind a Main-owned stream binding.
 *
 * The binding implements the legacy MCP lifecycle (`initialize`, then
 * `notifications/initialized`), `tools/list`, `tools/call`,
 * `notifications/cancelled`, bounded framing, and graceful shutdown when the
 * input stream ends. Tool execution and every continuation remain Main
 * callbacks; this class only validates and transports their typed results.
 */
export class McpStdioServer {
  readonly #input: NodeJS.ReadableStream
  readonly #output: NodeJS.WritableStream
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
  readonly #onReviewPause: ((request: AcpToolRequest) => void | Promise<void>) | undefined
  readonly #toolCallIdFactory: ((requestId: number | string) => string) | undefined
  readonly #parentSignal: AbortSignal | undefined
  readonly #limits: ActiveLimits
  readonly #active = new Map<string, ActiveRequest>()
  readonly #pending = new Set<Promise<void>>()
  readonly #writeQueue: PendingWrite[] = []
  #tools: Map<string, AcpModelToolSpec>
  #modelRequestId: string | undefined
  #inputBuffer: Buffer = Buffer.alloc(0)
  #writingEntry: PendingWrite | undefined
  #queuedOutputBytes = 0
  #started = false
  #closed = false
  #closedReason: Error | undefined
  #closePromise: Promise<void> | undefined
  #legacyInitialized = false
  #clientInitialized = false
  #negotiatedProtocolVersion: McpStdioProtocolVersion | undefined
  #pausedForReview = false
  #nextToolCallId = 1
  #retainOutputListeners = false

  readonly #onParentAbort = (): void => {
    void this.close(
      new Error('MCP stdio binding closed: parent signal aborted', {
        cause: this.#parentSignal?.reason
      })
    ).catch((error: unknown) => {
      this.#logger.error(
        { err: error, event: 'mcp.stdio.close_failed' },
        'MCP stdio binding cleanup failed'
      )
    })
  }

  constructor(options: McpStdioServerOptions) {
    if (options.modelRequestId !== undefined && !isIdentifier(options.modelRequestId)) {
      throw new TypeError('MCP stdio modelRequestId must be a nonempty identifier')
    }

    this.#input = options.input
    this.#output = options.output
    this.#logger = options.logger
    this.#tools = normalizeTools(options.tools)
    this.#modelRequestId = options.modelRequestId
    this.#onToolRequest = options.onToolRequest
    this.#authorizeContinuation = options.authorizeContinuation
    this.#applyContinuation = options.applyContinuation
    this.#onReviewPause = options.onReviewPause
    this.#toolCallIdFactory = options.toolCallIdFactory
    this.#parentSignal = options.signal
    this.#limits = {
      maxLineBytes: readLimit(
        options.limits?.maxLineBytes,
        MCP_STDIO_MAX_LINE_BYTES,
        'maxLineBytes'
      ),
      maxBufferedInputBytes: readLimit(
        options.limits?.maxBufferedInputBytes,
        MCP_STDIO_MAX_BUFFERED_INPUT_BYTES,
        'maxBufferedInputBytes'
      ),
      maxOutputLineBytes: readLimit(
        options.limits?.maxOutputLineBytes,
        MCP_STDIO_MAX_OUTPUT_LINE_BYTES,
        'maxOutputLineBytes'
      ),
      maxQueuedOutputBytes: readLimit(
        options.limits?.maxQueuedOutputBytes,
        MCP_STDIO_MAX_QUEUED_OUTPUT_BYTES,
        'maxQueuedOutputBytes'
      ),
      maxOutstandingRequests: readLimit(
        options.limits?.maxOutstandingRequests,
        MCP_STDIO_MAX_OUTSTANDING_REQUESTS,
        'maxOutstandingRequests'
      )
    }
    if (this.#limits.maxBufferedInputBytes < this.#limits.maxLineBytes) {
      throw new TypeError(
        'MCP stdio maxBufferedInputBytes must be greater than or equal to maxLineBytes'
      )
    }

    if (options.signal?.aborted === true) {
      this.#closed = true
      this.#closedReason = new Error('MCP stdio binding closed: parent signal aborted')
      this.#closePromise = Promise.resolve()
      return
    }
    options.signal?.addEventListener('abort', this.#onParentAbort, { once: true })
  }

  get closed(): boolean {
    return this.#closed
  }

  get started(): boolean {
    return this.#started
  }

  /** True after a valid legacy `initialize` request was accepted. */
  get initialized(): boolean {
    return this.#legacyInitialized
  }

  /** True after `notifications/initialized` was received. */
  get clientInitialized(): boolean {
    return this.#clientInitialized
  }

  get protocolVersion(): McpStdioProtocolVersion | undefined {
    return this.#negotiatedProtocolVersion
  }

  get authorizedTools(): readonly AcpModelToolSpec[] {
    return [...this.#tools.values()]
  }

  get modelRequestId(): string | undefined {
    return this.#modelRequestId
  }

  /** Tool calls fail closed after a proposal review pause. */
  get pausedForReview(): boolean {
    return this.#pausedForReview
  }

  start(): void {
    if (this.#closed) throw this.#closedError()
    if (this.#started) return
    this.#started = true
    this.#input.on('data', this.#handleInputData)
    this.#input.once('end', this.#handleInputEnd)
    this.#input.on('error', this.#handleInputError)
    this.#input.once('close', this.#handleInputClose)
    this.#output.on('error', this.#handleOutputError)
    this.#output.once('close', this.#handleOutputClose)
    this.#logger.info(
      {
        event: 'mcp.stdio.started',
        protocolVersions: [...MCP_STDIO_PROTOCOL_VERSIONS],
        toolCount: this.#tools.size
      },
      'MCP stdio binding started'
    )
  }

  /**
   * Stops accepting input, aborts every active request, rejects queued writes,
   * and resolves after all admitted requests settle. The streams remain owned
   * by the parent and are not destroyed.
   */
  close(reason?: string | Error): Promise<void> {
    if (this.#closePromise !== undefined) return this.#closePromise
    this.#closed = true
    this.#closedReason = toCloseError(reason)
    this.#parentSignal?.removeEventListener('abort', this.#onParentAbort)
    this.#detachInputListeners()
    this.#inputBuffer = Buffer.alloc(0)

    for (const active of this.#active.values()) {
      if (!active.controller.signal.aborted) active.controller.abort(this.#closedReason)
    }

    const queued = this.#writeQueue.splice(0)
    for (const entry of queued) {
      if (entry.settled) continue
      entry.settled = true
      this.#queuedOutputBytes -= entry.bytes
      entry.reject(this.#closedReason)
    }
    if (this.#writingEntry !== undefined && !this.#writingEntry.settled) {
      this.#writingEntry.settled = true
      this.#writingEntry.reject(this.#closedReason)
    }

    this.#closePromise = this.#joinPending().then(() => {
      this.#detachOutputListenersIfClosed()
    })
    return this.#closePromise
  }

  async #joinPending(): Promise<void> {
    while (this.#pending.size > 0) {
      const pending = [...this.#pending]
      this.#pending.clear()
      await Promise.allSettled(pending)
    }
  }

  #handleInputData = (chunk: Buffer | string): void => {
    if (this.#closed) return
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
    if (bytes.length === 0) return
    this.#inputBuffer =
      this.#inputBuffer.length === 0 ? bytes : Buffer.concat([this.#inputBuffer, bytes])

    let newlineIndex = this.#inputBuffer.indexOf(NEWLINE_BYTE)
    while (newlineIndex !== -1) {
      const line = this.#inputBuffer.subarray(0, newlineIndex)
      this.#inputBuffer = this.#inputBuffer.subarray(newlineIndex + 1)
      this.#handleLine(line)
      if (this.#closed) return
      newlineIndex = this.#inputBuffer.indexOf(NEWLINE_BYTE)
    }

    if (this.#inputBuffer.length > this.#limits.maxLineBytes) {
      this.#failClosed(
        new Error('MCP stdio input line exceeds the maximum line size'),
        'mcp.stdio.input_line_too_large',
        'MCP stdio input line exceeded its limit'
      )
      return
    }
    if (this.#inputBuffer.length > this.#limits.maxBufferedInputBytes) {
      this.#failClosed(
        new Error('MCP stdio buffered input exceeds the maximum buffer size'),
        'mcp.stdio.input_buffer_too_large',
        'MCP stdio buffered input exceeded its limit'
      )
    }
  }

  #handleInputEnd = (): void => {
    if (this.#closed) return
    this.#logger.info({ event: 'mcp.stdio.input_ended' }, 'MCP stdio input ended')
    void this.close('MCP stdio input ended').catch((error: unknown) => {
      this.#logger.error(
        { err: error, event: 'mcp.stdio.close_failed' },
        'MCP stdio binding cleanup failed'
      )
    })
  }

  #handleInputError = (error: Error): void => {
    this.#logger.error(
      { err: error, event: 'mcp.stdio.input_error' },
      'MCP stdio input stream failed'
    )
    void this.close(
      new Error('MCP stdio binding closed: input stream failed', { cause: error })
    ).catch((closeError: unknown) => {
      this.#logger.error(
        { err: closeError, event: 'mcp.stdio.close_failed' },
        'MCP stdio binding cleanup failed'
      )
    })
  }

  #handleInputClose = (): void => {
    if (this.#closed) return
    this.#logger.warn({ event: 'mcp.stdio.input_closed' }, 'MCP stdio input stream closed')
    void this.close('MCP stdio input stream closed').catch((error: unknown) => {
      this.#logger.error(
        { err: error, event: 'mcp.stdio.close_failed' },
        'MCP stdio binding cleanup failed'
      )
    })
  }

  #handleOutputError = (error: Error): void => {
    this.#retainOutputListeners = true
    this.#logger.error(
      { err: error, event: 'mcp.stdio.output_error' },
      'MCP stdio output stream failed'
    )
    void this.close(
      new Error('MCP stdio binding closed: output stream failed', { cause: error })
    ).catch((closeError: unknown) => {
      this.#logger.error(
        { err: closeError, event: 'mcp.stdio.close_failed' },
        'MCP stdio binding cleanup failed'
      )
    })
  }

  #handleOutputClose = (): void => {
    this.#retainOutputListeners = false
    if (this.#closed) {
      this.#detachOutputListenersIfClosed()
      return
    }
    this.#logger.warn({ event: 'mcp.stdio.output_closed' }, 'MCP stdio output stream closed')
    void this.close('MCP stdio output stream closed').catch((error: unknown) => {
      this.#logger.error(
        { err: error, event: 'mcp.stdio.close_failed' },
        'MCP stdio binding cleanup failed'
      )
    })
  }

  #handleLine(line: Buffer): void {
    if (line.length > this.#limits.maxLineBytes) {
      this.#failClosed(
        new Error('MCP stdio input line exceeds the maximum line size'),
        'mcp.stdio.input_line_too_large',
        'MCP stdio input line exceeded its limit'
      )
      return
    }
    if (line.length > this.#limits.maxBufferedInputBytes) {
      this.#failClosed(
        new Error('MCP stdio buffered input exceeds the maximum buffer size'),
        'mcp.stdio.input_buffer_too_large',
        'MCP stdio buffered input exceeded its limit'
      )
      return
    }

    const content =
      line.length > 0 && line[line.length - 1] === CARRIAGE_RETURN_BYTE
        ? line.subarray(0, line.length - 1)
        : line
    const text = content.toString('utf8')
    if (text.trim().length === 0) return

    let message: unknown
    try {
      message = JSON.parse(text)
    } catch (error) {
      this.#logger.warn(
        {
          err: new Error('MCP stdio input was not valid JSON', { cause: error }),
          event: 'mcp.stdio.parse_failed',
          lineBytes: content.length
        },
        'MCP stdio input was not valid JSON'
      )
      this.#sendError(null, {
        code: JSON_RPC_PARSE_ERROR,
        message: 'Parse error'
      })
      return
    }
    this.#handleEnvelope(message)
  }

  #handleEnvelope(message: unknown): void {
    if (!isRecord(message)) {
      this.#sendError(null, invalidRequestError('Message must be a JSON object'))
      return
    }
    if (message.jsonrpc !== '2.0') {
      this.#sendError(validIdOrNull(message.id), invalidRequestError('jsonrpc must be "2.0"'))
      return
    }

    const hasMethod = Object.hasOwn(message, 'method')
    const hasId = Object.hasOwn(message, 'id')
    const hasResult = Object.hasOwn(message, 'result')
    const hasError = Object.hasOwn(message, 'error')
    const hasParams = Object.hasOwn(message, 'params')

    if (hasMethod) {
      if (!isIdentifier(message.method)) {
        this.#sendError(validIdOrNull(message.id), invalidRequestError('method is invalid'))
        return
      }
      if (hasResult || hasError) {
        this.#sendError(
          validIdOrNull(message.id),
          invalidRequestError('request also contains a response field')
        )
        return
      }
      if (!hasId) {
        if (hasParams && (message.params === null || typeof message.params !== 'object')) {
          this.#logger.warn(
            { event: 'mcp.stdio.invalid_notification_params', method: message.method },
            'MCP stdio notification params were invalid'
          )
          return
        }
        this.#handleNotification(message.method, message.params)
        return
      }
      if (!isValidId(message.id)) {
        this.#sendError(null, invalidRequestError('request id is invalid'))
        return
      }
      if (hasParams && (message.params === null || typeof message.params !== 'object')) {
        this.#sendError(message.id, invalidRequestError('params must be an object or array'))
        return
      }
      this.#dispatchRequest(message.id, message.method, message.params)
      return
    }

    if (!hasId) {
      this.#sendError(null, invalidRequestError('message has no method and no response id'))
      return
    }
    if (!isValidId(message.id)) {
      this.#sendError(null, invalidRequestError('response id is invalid'))
      return
    }
    if (hasResult === hasError) {
      this.#sendError(
        message.id,
        invalidRequestError('response must contain exactly one of result or error')
      )
      return
    }
    this.#logger.warn(
      { event: 'mcp.stdio.unexpected_response' },
      'MCP stdio client sent an unexpected response'
    )
  }

  #handleNotification(method: string, params: unknown): void {
    if (method === 'notifications/initialized') {
      if (!this.#legacyInitialized) {
        this.#logger.warn(
          { event: 'mcp.stdio.initialized_too_early' },
          'MCP stdio client initialized before the initialize response'
        )
        return
      }
      this.#clientInitialized = true
      this.#logger.info(
        { event: 'mcp.stdio.client_initialized', protocolVersion: this.#negotiatedProtocolVersion },
        'MCP stdio client initialized'
      )
      return
    }
    if (method === 'notifications/cancelled') {
      this.#handleCancellation(params)
      return
    }
    this.#logger.info(
      { event: 'mcp.stdio.notification_ignored', method },
      'MCP stdio notification ignored'
    )
  }

  #handleCancellation(params: unknown): void {
    if (!isRecord(params)) {
      this.#logger.warn(
        { event: 'mcp.stdio.invalid_cancellation' },
        'MCP stdio cancellation notification was malformed'
      )
      return
    }
    const requestId = params.requestId
    if (!isValidId(requestId)) {
      this.#logger.warn(
        { event: 'mcp.stdio.invalid_cancellation' },
        'MCP stdio cancellation request ID was invalid'
      )
      return
    }
    const active = this.#active.get(idKey(requestId))
    if (active === undefined || active.cancelled) return
    active.cancelled = true
    active.controller.abort(new McpStdioCancelledError('MCP request cancelled'))
    this.#logger.info(
      {
        event: 'mcp.stdio.request_cancelled',
        ...idLogFields(requestId),
        reasonProvided: typeof params.reason === 'string'
      },
      'MCP stdio request cancelled'
    )
  }

  #dispatchRequest(id: number | string, method: string, params: unknown): void {
    if (this.#closed) return
    const key = idKey(id)
    if (this.#active.has(key)) {
      this.#sendError(id, invalidRequestError('Duplicate active request id'))
      return
    }
    if (this.#active.size >= this.#limits.maxOutstandingRequests) {
      this.#sendError(id, {
        code: JSON_RPC_INTERNAL_ERROR,
        message: 'Too many concurrent requests',
        data: { maxOutstanding: this.#limits.maxOutstandingRequests }
      })
      return
    }

    const active: ActiveRequest = {
      id,
      key,
      controller: new AbortController(),
      cancelled: false
    }
    this.#active.set(key, active)
    let tracked!: Promise<void>
    const work = this.#runRequest(active, method, params)
    tracked = work
      .catch((error: unknown) => {
        this.#logger.error(
          {
            err: error,
            event: 'mcp.stdio.request_tracking_failed',
            method,
            ...idLogFields(id)
          },
          'MCP stdio request tracking failed'
        )
      })
      .finally(() => {
        this.#active.delete(key)
        this.#pending.delete(tracked)
        this.#detachOutputListenersIfClosed()
      })
    this.#pending.add(tracked)
  }

  async #runRequest(active: ActiveRequest, method: string, params: unknown): Promise<void> {
    let outcome: RequestOutcome
    try {
      outcome = await this.#execute(active, method, params)
    } catch (error) {
      if (this.#isAborted(active)) {
        this.#logger.warn(
          {
            err: error,
            event: 'mcp.stdio.request_failed_after_cancellation',
            ...idLogFields(active.id)
          },
          'MCP stdio request failed after cancellation'
        )
        return
      }
      this.#logger.error(
        {
          err: error,
          event: 'mcp.stdio.request_failed',
          method,
          ...idLogFields(active.id)
        },
        'MCP stdio request failed'
      )
      outcome = { error: internalError('MCP request failed') }
    }

    if (this.#isAborted(active) || this.#closed) return

    try {
      if (outcome.error !== undefined) {
        await this.#writeError(active.id, outcome.error)
      } else {
        await this.#writeResult(active.id, outcome.result ?? {})
      }
    } catch (error) {
      this.#logger.error(
        {
          err: error,
          event: 'mcp.stdio.response_write_failed',
          ...idLogFields(active.id)
        },
        'MCP stdio response write failed'
      )
    }

    if (outcome.reviewPause !== undefined) {
      this.#notifyReviewPause(outcome.reviewPause)
    }
    if (outcome.toolsChanged === true && this.#clientInitialized && !this.#closed) {
      this.#notifyToolsChanged()
    }
  }

  async #execute(active: ActiveRequest, method: string, params: unknown): Promise<RequestOutcome> {
    if (method === 'initialize') return this.#initialize(params)
    if (!this.#legacyInitialized) {
      if (method === 'ping') return { result: {} }
      return { error: invalidRequestError('Server is not initialized') }
    }

    switch (method) {
      case 'ping':
        return { result: {} }
      case 'tools/list':
        return this.#listTools()
      case 'tools/call':
        return await this.#callTool(active, params)
      default:
        return {
          error: {
            code: JSON_RPC_METHOD_NOT_FOUND,
            message: 'Method not found',
            data: { method }
          }
        }
    }
  }

  #initialize(params: unknown): RequestOutcome {
    if (this.#legacyInitialized) {
      return { error: invalidRequestError('Server is already initialized') }
    }
    if (!isRecord(params)) {
      return { error: invalidParamsError('Initialize parameters must be an object') }
    }
    const requestedVersion = params.protocolVersion
    if (!isIdentifier(requestedVersion)) {
      return { error: invalidParamsError('Missing or invalid protocol version') }
    }
    if (!isRecord(params.capabilities)) {
      return { error: invalidParamsError('Missing client capabilities') }
    }
    if (!isClientInfo(params.clientInfo)) {
      return { error: invalidParamsError('Invalid client info') }
    }

    const negotiatedVersion = MCP_STDIO_PROTOCOL_VERSIONS.includes(
      requestedVersion as McpStdioProtocolVersion
    )
      ? (requestedVersion as McpStdioProtocolVersion)
      : MCP_STDIO_PROTOCOL_VERSIONS[0]
    this.#legacyInitialized = true
    this.#negotiatedProtocolVersion = negotiatedVersion
    this.#logger.info(
      {
        event: 'mcp.stdio.initialized',
        requestedProtocolVersion: requestedVersion,
        protocolVersion: negotiatedVersion
      },
      'MCP stdio server initialized'
    )
    return {
      result: {
        protocolVersion: negotiatedVersion,
        capabilities: { tools: { listChanged: true } },
        serverInfo: {
          name: WRITELLM_MCP_SERVER_NAME,
          version: MCP_STDIO_SERVER_VERSION
        }
      }
    }
  }

  #listTools(): RequestOutcome {
    return {
      result: {
        tools: [...this.#tools.values()].map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.parameters
        }))
      }
    }
  }

  async #callTool(active: ActiveRequest, params: unknown): Promise<RequestOutcome> {
    if (this.#pausedForReview) {
      return { error: reviewPauseError() }
    }
    if (!isRecord(params)) {
      return { error: invalidParamsError('Tool call parameters must be an object') }
    }
    const name = params.name
    if (!isIdentifier(name)) {
      return { error: invalidParamsError('Invalid tool name') }
    }
    if (!this.#tools.has(name)) {
      return {
        error: {
          code: JSON_RPC_INVALID_PARAMS,
          message: 'Unknown tool',
          data: { name }
        }
      }
    }
    const rawArguments = params.arguments
    if (rawArguments !== undefined && rawArguments !== null && !isRecord(rawArguments)) {
      return { error: invalidParamsError('Tool arguments must be an object') }
    }
    const args = isRecord(rawArguments) ? rawArguments : {}

    const measuredArguments = measureJson(args)
    if ('error' in measuredArguments) {
      this.#logger.warn(
        {
          err: measuredArguments.error,
          event: 'mcp.stdio.arguments_not_serializable',
          ...idLogFields(active.id),
          toolName: name
        },
        'MCP stdio tool arguments could not be encoded'
      )
      return { error: invalidParamsError('Tool arguments are not valid JSON') }
    }
    if (measuredArguments.bytes > AGENT_TOOL_ARGUMENT_BYTES) {
      return {
        error: invalidParamsError('Tool arguments exceed the size limit', {
          maxBytes: AGENT_TOOL_ARGUMENT_BYTES
        })
      }
    }

    const onToolRequest = this.#onToolRequest
    const authorizeContinuation = this.#authorizeContinuation
    const applyContinuation = this.#applyContinuation
    if (onToolRequest === undefined) {
      return { error: internalError('MCP tool handler is unavailable') }
    }
    if (authorizeContinuation === undefined || applyContinuation === undefined) {
      return { error: internalError('MCP continuation hooks are unavailable') }
    }

    const request: AcpToolRequest = {
      toolCallId: this.#createToolCallId(active.id),
      toolName: name,
      args
    }
    if (this.#modelRequestId !== undefined) {
      request.modelRequestId = this.#modelRequestId
    }
    const signal = active.controller.signal

    let response: AcpToolResponse
    try {
      response = await raceWithAbort(onToolRequest(request, signal), signal)
    } catch (error) {
      if (signal.aborted) throw cancelledRequestError(error)
      this.#logger.error(
        {
          err: error,
          event: 'mcp.stdio.tool_handler_failed',
          ...idLogFields(active.id),
          toolName: name
        },
        'MCP stdio tool handler failed'
      )
      return { error: internalError('MCP tool handler failed') }
    }
    if (signal.aborted) throw cancelledRequestError()
    if (!isToolResponse(response)) {
      this.#logger.error(
        {
          event: 'mcp.stdio.invalid_tool_response',
          ...idLogFields(active.id),
          toolName: name
        },
        'MCP stdio tool handler returned an invalid response'
      )
      return { error: internalError('MCP tool handler returned an invalid response') }
    }

    const modelResponse: Record<string, unknown> =
      response.ok === true ? { data: response.data } : { error: response.error }
    const measuredResult = measureJson(modelResponse)
    if ('error' in measuredResult) {
      this.#logger.error(
        {
          err: measuredResult.error,
          event: 'mcp.stdio.tool_result_not_serializable',
          ...idLogFields(active.id),
          toolName: name
        },
        'MCP stdio tool result could not be encoded'
      )
      return { error: internalError('MCP tool result could not be encoded') }
    }
    if (measuredResult.bytes > AGENT_TOOL_RESULT_BYTES) {
      return {
        error: internalError('MCP tool result exceeds the size limit', {
          maxBytes: AGENT_TOOL_RESULT_BYTES
        })
      }
    }

    if (readContinuation(response) === 'pause_for_review') {
      this.#markReviewPause(active, request)
      return { error: reviewPauseError(), reviewPause: request }
    }

    let authorization: AcpContinuationAuthorization
    try {
      authorization = await raceWithAbort(
        authorizeContinuation({ ...request, response }, signal),
        signal
      )
    } catch (error) {
      if (signal.aborted) throw cancelledRequestError(error)
      this.#logger.error(
        {
          err: error,
          event: 'mcp.stdio.continuation_authorization_failed',
          ...idLogFields(active.id),
          toolName: name
        },
        'MCP stdio continuation authorization failed'
      )
      return { error: internalError('MCP continuation authorization failed') }
    }
    if (signal.aborted) throw cancelledRequestError()

    let nextTools: Map<string, AcpModelToolSpec>
    try {
      if (!isRecord(authorization) || !isIdentifier(authorization.modelRequestId)) {
        throw new TypeError('MCP continuation modelRequestId is invalid')
      }
      nextTools = normalizeTools(authorization.tools)
    } catch (error) {
      this.#logger.error(
        {
          err: error,
          event: 'mcp.stdio.continuation_authorization_invalid',
          ...idLogFields(active.id),
          toolName: name
        },
        'MCP stdio continuation authorization was invalid'
      )
      return { error: internalError('MCP continuation authorization was invalid') }
    }
    const nextModelRequestId = authorization.modelRequestId

    try {
      await raceWithAbort(applyContinuation(authorization, signal), signal)
    } catch (error) {
      if (signal.aborted) throw cancelledRequestError(error)
      this.#logger.error(
        {
          err: error,
          event: 'mcp.stdio.continuation_application_failed',
          ...idLogFields(active.id),
          toolName: name
        },
        'MCP stdio continuation application failed'
      )
      return { error: internalError('MCP continuation application failed') }
    }
    if (signal.aborted) throw cancelledRequestError()

    const toolsChanged = !isDeepStrictEqual([...this.#tools.values()], [...nextTools.values()])
    this.#tools = nextTools
    this.#modelRequestId = nextModelRequestId

    return {
      result: {
        content: [
          {
            type: 'text',
            text: boundedJsonText(measuredResult.json, MCP_TOOL_RESULT_TEXT_BYTES)
          }
        ],
        structuredContent: modelResponse,
        isError: response.ok === false
      },
      ...(toolsChanged ? { toolsChanged: true } : {})
    }
  }

  #markReviewPause(active: ActiveRequest, request: AcpToolRequest): void {
    if (this.#pausedForReview) return
    this.#pausedForReview = true
    this.#logger.warn(
      {
        event: 'mcp.stdio.review_pause',
        ...idLogFields(active.id),
        toolName: request.toolName
      },
      'MCP stdio tool call paused for review'
    )
    for (const other of this.#active.values()) {
      if (other === active || other.controller.signal.aborted) continue
      other.cancelled = true
      other.controller.abort(new McpStdioCancelledError('MCP request cancelled by review pause'))
    }
  }

  #notifyReviewPause(request: AcpToolRequest): void {
    const callback = this.#onReviewPause
    if (callback === undefined) return
    try {
      void Promise.resolve(callback(request)).catch((error: unknown) => {
        this.#logger.error(
          { err: error, event: 'mcp.stdio.review_pause_callback_failed' },
          'MCP stdio review pause callback failed'
        )
      })
    } catch (error) {
      this.#logger.error(
        { err: error, event: 'mcp.stdio.review_pause_callback_failed' },
        'MCP stdio review pause callback failed'
      )
    }
  }

  #notifyToolsChanged(): void {
    void this.#writeNotification('notifications/tools/list_changed').catch((error: unknown) => {
      this.#logger.error(
        { err: error, event: 'mcp.stdio.tool_list_changed_failed' },
        'MCP stdio tool-list-changed notification failed'
      )
    })
  }

  #createToolCallId(requestId: number | string): string {
    const factory = this.#toolCallIdFactory
    if (factory !== undefined) {
      try {
        const generated = factory(requestId)
        if (isIdentifier(generated)) return generated
        this.#logger.warn(
          { event: 'mcp.stdio.tool_call_id_invalid' },
          'MCP stdio tool-call ID factory returned an invalid ID'
        )
      } catch (error) {
        this.#logger.error(
          { err: error, event: 'mcp.stdio.tool_call_id_failed' },
          'MCP stdio tool-call ID factory failed'
        )
      }
    }
    const generated = `mcp-call-${this.#nextToolCallId}`
    this.#nextToolCallId += 1
    return generated
  }

  #sendError(id: number | string | null, error: JsonRpcErrorPayload): void {
    void this.#writeError(id, error).catch((writeError: unknown) => {
      this.#logger.error(
        { err: writeError, event: 'mcp.stdio.response_write_failed' },
        'MCP stdio response write failed'
      )
    })
  }

  #writeResult(id: number | string, result: Record<string, unknown>): Promise<void> {
    return this.#writeEnvelope(id, { jsonrpc: '2.0', id, result })
  }

  #writeNotification(method: string): Promise<void> {
    let line: string
    try {
      line = `${JSON.stringify({ jsonrpc: '2.0', method })}\n`
    } catch (error) {
      this.#logger.error(
        { err: error, event: 'mcp.stdio.notification_encode_failed', method },
        'MCP stdio notification could not be encoded'
      )
      return Promise.reject(
        new Error('MCP stdio notification could not be encoded', { cause: error })
      )
    }
    if (Buffer.byteLength(line, 'utf8') > this.#limits.maxOutputLineBytes) {
      const error = new Error('MCP stdio notification exceeds the output line limit')
      this.#failClosed(
        error,
        'mcp.stdio.notification_too_large',
        'MCP stdio notification exceeded its limit'
      )
      return Promise.reject(error)
    }
    return this.#enqueueLine(line)
  }

  #writeError(id: number | string | null, error: JsonRpcErrorPayload): Promise<void> {
    const payload: Record<string, unknown> = {
      code: error.code,
      message: error.message
    }
    if (error.data !== undefined) payload.data = error.data
    return this.#writeEnvelope(id, { jsonrpc: '2.0', id, error: payload })
  }

  #writeEnvelope(id: number | string | null, envelope: Record<string, unknown>): Promise<void> {
    let line: string
    try {
      line = `${JSON.stringify(envelope)}\n`
    } catch (error) {
      this.#logger.error(
        { err: error, event: 'mcp.stdio.response_encode_failed', ...idLogFields(id) },
        'MCP stdio response could not be encoded'
      )
      return this.#writeFallbackError(id, 'MCP response could not be encoded')
    }
    if (Buffer.byteLength(line, 'utf8') > this.#limits.maxOutputLineBytes) {
      this.#logger.warn(
        {
          event: 'mcp.stdio.response_too_large',
          ...idLogFields(id),
          maxBytes: this.#limits.maxOutputLineBytes
        },
        'MCP stdio response exceeded the output line limit'
      )
      return this.#writeFallbackError(id, 'MCP response exceeds the size limit')
    }
    return this.#enqueueLine(line)
  }

  #writeFallbackError(id: number | string | null, message: string): Promise<void> {
    const envelope = {
      jsonrpc: '2.0',
      id,
      error: {
        code: JSON_RPC_INTERNAL_ERROR,
        message,
        data: { maxBytes: this.#limits.maxOutputLineBytes }
      }
    }
    const line = `${JSON.stringify(envelope)}\n`
    if (Buffer.byteLength(line, 'utf8') > this.#limits.maxOutputLineBytes) {
      const error = new Error('MCP stdio fallback response exceeds the output line limit')
      this.#failClosed(
        error,
        'mcp.stdio.output_line_too_large',
        'MCP stdio fallback response exceeded its limit'
      )
      return Promise.reject(error)
    }
    return this.#enqueueLine(line)
  }

  #enqueueLine(line: string): Promise<void> {
    if (this.#closed) return Promise.reject(this.#closedError())
    const bytes = Buffer.byteLength(line, 'utf8')
    if (this.#queuedOutputBytes + bytes > this.#limits.maxQueuedOutputBytes) {
      const error = new Error('MCP stdio output queue exceeds the maximum size')
      this.#failClosed(
        error,
        'mcp.stdio.output_queue_too_large',
        'MCP stdio output queue exceeded its limit'
      )
      return Promise.reject(error)
    }
    this.#queuedOutputBytes += bytes
    return new Promise<void>((resolve, reject) => {
      this.#writeQueue.push({ line, bytes, settled: false, resolve, reject })
      this.#pumpWrites()
    })
  }

  #pumpWrites(): void {
    if (this.#writingEntry !== undefined || this.#closed) return
    const entry = this.#writeQueue.shift()
    if (entry === undefined) return
    this.#writingEntry = entry
    try {
      this.#output.write(entry.line, 'utf8', (error?: Error | null) => {
        this.#writingEntry = undefined
        this.#queuedOutputBytes -= entry.bytes
        if (entry.settled) {
          if (error !== undefined && error !== null) {
            this.#retainOutputListeners = true
            this.#logger.warn(
              { err: error, event: 'mcp.stdio.write_failed_after_close' },
              'MCP stdio write failed after the binding closed'
            )
          }
          this.#detachOutputListenersIfClosed()
          return
        }
        if (error !== undefined && error !== null) {
          entry.settled = true
          this.#retainOutputListeners = true
          const writeError = new Error('MCP stdio output write failed', { cause: error })
          entry.reject(writeError)
          this.#failClosed(writeError, 'mcp.stdio.write_error', 'MCP stdio output write failed')
          return
        }
        entry.settled = true
        entry.resolve()
        this.#pumpWrites()
      })
    } catch (error) {
      this.#writingEntry = undefined
      this.#queuedOutputBytes -= entry.bytes
      if (!entry.settled) {
        entry.settled = true
        this.#retainOutputListeners = true
        const writeError =
          error instanceof Error
            ? error
            : new Error('MCP stdio output write failed', { cause: error })
        entry.reject(writeError)
        this.#failClosed(writeError, 'mcp.stdio.write_error', 'MCP stdio output write failed')
        return
      }
      this.#retainOutputListeners = true
      this.#logger.warn(
        { err: error, event: 'mcp.stdio.write_failed_after_close' },
        'MCP stdio write failed after the binding closed'
      )
      this.#detachOutputListenersIfClosed()
    }
  }

  #isAborted(active: ActiveRequest): boolean {
    return this.#closed || active.cancelled || active.controller.signal.aborted
  }

  #failClosed(error: Error, event: string, message: string): void {
    if (this.#closed) return
    this.#logger.error({ err: error, event }, message)
    void this.close(error).catch((closeError: unknown) => {
      this.#logger.error(
        { err: closeError, event: 'mcp.stdio.close_failed' },
        'MCP stdio binding cleanup failed'
      )
    })
  }

  #detachInputListeners(): void {
    this.#input.removeListener('data', this.#handleInputData)
    this.#input.removeListener('end', this.#handleInputEnd)
    this.#input.removeListener('error', this.#handleInputError)
    this.#input.removeListener('close', this.#handleInputClose)
  }

  #detachOutputListenersIfClosed(): void {
    if (!this.#closed || this.#writingEntry !== undefined || this.#retainOutputListeners) {
      return
    }
    this.#output.removeListener('error', this.#handleOutputError)
    this.#output.removeListener('close', this.#handleOutputClose)
  }

  #closedError(): Error {
    return this.#closedReason ?? new Error('MCP stdio binding is closed')
  }
}

function readLimit(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`MCP stdio limit ${name} must be a positive safe integer`)
  }
  return value
}

function normalizeTools(tools: readonly AcpModelToolSpec[]): Map<string, AcpModelToolSpec> {
  if (!Array.isArray(tools)) {
    throw new TypeError('MCP stdio tools must be an array')
  }
  const normalized = new Map<string, AcpModelToolSpec>()
  for (const tool of tools) {
    if (!isRecord(tool)) throw new TypeError('MCP stdio tool descriptor must be an object')
    const name = tool.name
    if (!isIdentifier(name)) throw new TypeError('MCP stdio tool name is invalid')
    if (typeof tool.description !== 'string') {
      throw new TypeError('MCP stdio tool description must be a string')
    }
    if (!isRecord(tool.parameters)) {
      throw new TypeError('MCP stdio tool parameters must be an object')
    }
    if (normalized.has(name)) {
      throw new TypeError(`MCP stdio tool name is duplicated: ${name}`)
    }
    normalized.set(name, {
      name,
      description: tool.description,
      parameters: tool.parameters
    })
  }
  return normalized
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

function isClientInfo(value: unknown): boolean {
  if (!isRecord(value)) return false
  return isIdentifier(value.name) && isIdentifier(value.version)
}

function isValidId(value: unknown): value is number | string {
  if (typeof value === 'number') return Number.isSafeInteger(value)
  return isIdentifier(value)
}

function validIdOrNull(value: unknown): number | string | null {
  return isValidId(value) ? value : null
}

function idKey(id: number | string): string {
  return `${typeof id === 'number' ? 'n' : 's'}:${String(id)}`
}

/** Only local numeric IDs are safe to log; remote string IDs can carry private content. */
function idLogFields(id: number | string | null): { requestId?: number } {
  return typeof id === 'number' ? { requestId: id } : {}
}

function measureJson(value: unknown): SerializedValue {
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

function isToolResponse(value: unknown): value is AcpToolResponse {
  return (
    isRecord(value) &&
    typeof value.ok === 'boolean' &&
    typeof value.toolName === 'string' &&
    value.toolName.length > 0
  )
}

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

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(cancelledRequestError())
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (callback: () => void): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      callback()
    }
    const onAbort = (): void => {
      finish(() => reject(cancelledRequestError()))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error))
    )
  })
}

function cancelledRequestError(cause?: unknown): McpStdioCancelledError {
  return new McpStdioCancelledError(
    'MCP request cancelled',
    cause === undefined ? undefined : { cause }
  )
}

function invalidParamsError(message: string, data?: unknown): JsonRpcErrorPayload {
  return {
    code: JSON_RPC_INVALID_PARAMS,
    message,
    ...(data === undefined ? {} : { data })
  }
}

function invalidRequestError(message: string): JsonRpcErrorPayload {
  return { code: JSON_RPC_INVALID_REQUEST, message }
}

function internalError(message: string, data?: unknown): JsonRpcErrorPayload {
  return {
    code: JSON_RPC_INTERNAL_ERROR,
    message,
    ...(data === undefined ? {} : { data })
  }
}

function reviewPauseError(): JsonRpcErrorPayload {
  return {
    code: MCP_STDIO_REQUEST_CANCELLED,
    message: 'Cancelled',
    data: { reason: 'pause_for_review' }
  }
}

function toCloseError(reason: string | Error | undefined): Error {
  if (reason instanceof Error) return reason
  if (typeof reason === 'string' && reason.length > 0) return new Error(reason)
  return new Error('MCP stdio binding closed')
}
