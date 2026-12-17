import type { AcpTurnLogger } from './types'

const DEFAULT_MAX_LINE_BYTES = 1024 * 1024
const DEFAULT_MAX_BUFFERED_INPUT_BYTES = 4 * 1024 * 1024
const DEFAULT_MAX_CONCURRENT_INCOMING_REQUESTS = 16
const DEFAULT_MAX_CONCURRENT_OUTGOING_REQUESTS = 32
const MAX_RETIRED_REQUEST_IDS = 256
const NEWLINE_BYTE = 0x0a
const CARRIAGE_RETURN_BYTE = 0x0d

export interface AcpJsonRpcLimits {
  readonly maxLineBytes?: number
  readonly maxBufferedInputBytes?: number
  readonly maxConcurrentIncomingRequests?: number
  readonly maxConcurrentOutgoingRequests?: number
}

export interface AcpJsonRpcConnectionOptions {
  readonly input: NodeJS.ReadableStream
  readonly output: NodeJS.WritableStream
  readonly onRequest: (method: string, params: unknown) => Promise<unknown>
  readonly onNotification: (method: string, params: unknown) => void | Promise<void>
  readonly logger: AcpTurnLogger
  readonly limits?: AcpJsonRpcLimits
}

export class AcpJsonRpcProtocolError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'AcpJsonRpcProtocolError'
  }
}

/** A JSON-RPC error returned by the remote peer for an outgoing request. */
export class AcpJsonRpcResponseError extends Error {
  readonly code: number
  readonly data: unknown

  constructor(error: JsonRpcErrorPayload) {
    super(error.message)
    this.name = 'AcpJsonRpcResponseError'
    this.code = error.code
    this.data = error.data
  }
}

/** A locally produced JSON-RPC error that should be returned to the remote peer. */
export class AcpJsonRpcError extends Error {
  readonly code: number
  readonly data: unknown

  constructor(
    code: number,
    message: string,
    options?: { readonly data?: unknown; readonly cause?: unknown }
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'AcpJsonRpcError'
    this.code = code
    this.data = options?.data
  }
}

interface JsonRpcErrorPayload {
  readonly code: number
  readonly message: string
  readonly data?: unknown
}

interface ActiveLimits {
  readonly maxLineBytes: number
  readonly maxBufferedInputBytes: number
  readonly maxConcurrentIncomingRequests: number
  readonly maxConcurrentOutgoingRequests: number
}

interface PendingOutgoingRequest {
  readonly id: number
  readonly signal: AbortSignal | undefined
  settled: boolean
  onAbort: (() => void) | undefined
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
}

interface PendingWrite {
  readonly text: string
  settled: boolean
  readonly resolve: () => void
  readonly reject: (error: Error) => void
}

type ResponseOutcome =
  | { readonly kind: 'result'; readonly value: unknown }
  | { readonly kind: 'error'; readonly error: JsonRpcErrorPayload }

export class AcpJsonRpcConnection {
  readonly #input: NodeJS.ReadableStream
  readonly #output: NodeJS.WritableStream
  readonly #onRequest: (method: string, params: unknown) => Promise<unknown>
  readonly #onNotification: (method: string, params: unknown) => void | Promise<void>
  readonly #log: AcpTurnLogger
  readonly #limits: ActiveLimits
  readonly #pendingOutgoing = new Map<number, PendingOutgoingRequest>()
  readonly #retiredRequestIds = new Set<number>()
  readonly #retiredRequestOrder: number[] = []
  readonly #activeIncomingIds = new Set<string>()
  readonly #writeQueue: PendingWrite[] = []
  #inputBuffer: Buffer = Buffer.alloc(0)
  #nextRequestId = 1
  #writingEntry: PendingWrite | undefined
  #started = false
  #closed = false
  #closedReason: Error | undefined
  #retainOutputListeners = false

  constructor(options: AcpJsonRpcConnectionOptions) {
    this.#input = options.input
    this.#output = options.output
    this.#onRequest = options.onRequest
    this.#onNotification = options.onNotification
    this.#log = options.logger
    this.#limits = {
      maxLineBytes: readLimit(options.limits?.maxLineBytes, DEFAULT_MAX_LINE_BYTES, 'maxLineBytes'),
      maxBufferedInputBytes: readLimit(
        options.limits?.maxBufferedInputBytes,
        DEFAULT_MAX_BUFFERED_INPUT_BYTES,
        'maxBufferedInputBytes'
      ),
      maxConcurrentIncomingRequests: readLimit(
        options.limits?.maxConcurrentIncomingRequests,
        DEFAULT_MAX_CONCURRENT_INCOMING_REQUESTS,
        'maxConcurrentIncomingRequests'
      ),
      maxConcurrentOutgoingRequests: readLimit(
        options.limits?.maxConcurrentOutgoingRequests,
        DEFAULT_MAX_CONCURRENT_OUTGOING_REQUESTS,
        'maxConcurrentOutgoingRequests'
      )
    }
  }

  get closed(): boolean {
    return this.#closed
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
  }

  request<T>(method: string, params?: unknown, signal?: AbortSignal): Promise<T> {
    if (this.#closed) return Promise.reject(this.#closedError())
    if (!this.#started) return Promise.reject(this.#notStartedError())
    if (!isMethod(method)) {
      return Promise.reject(new TypeError('ACP JSON-RPC method must be a non-empty string'))
    }
    if (params !== undefined && !isParams(params)) {
      return Promise.reject(new TypeError('ACP JSON-RPC params must be an object or array'))
    }
    if (signal?.aborted === true) return Promise.reject(createAbortError(signal))
    if (this.#pendingOutgoing.size >= this.#limits.maxConcurrentOutgoingRequests) {
      return Promise.reject(new Error('ACP JSON-RPC outgoing request limit reached'))
    }
    if (this.#nextRequestId > Number.MAX_SAFE_INTEGER) {
      this.#failClosed(
        new AcpJsonRpcProtocolError('ACP JSON-RPC request ID space is exhausted'),
        'acp.jsonrpc.request_id_exhausted',
        'ACP JSON-RPC request ID space was exhausted'
      )
      return Promise.reject(this.#closedError())
    }

    const id = this.#nextRequestId
    this.#nextRequestId += 1
    let text: string
    try {
      text = `${JSON.stringify(outgoingRequestEnvelope(id, method, params))}\n`
    } catch (err) {
      this.#log.error(
        { event: 'acp.jsonrpc.request_encode_failed', err, requestId: id },
        'ACP JSON-RPC request could not be encoded'
      )
      return Promise.reject(
        new AcpJsonRpcProtocolError('ACP JSON-RPC request could not be encoded', { cause: err })
      )
    }

    return new Promise<T>((resolve, reject) => {
      const pending: PendingOutgoingRequest = {
        id,
        signal,
        settled: false,
        onAbort: undefined,
        resolve: (value: unknown) => resolve(value as T),
        reject
      }
      this.#pendingOutgoing.set(id, pending)

      if (signal !== undefined) {
        const onAbort = (): void => {
          if (pending.settled) return
          this.#rememberRetiredRequestId(id)
          this.#settlePending(pending, { kind: 'error', error: createAbortError(signal) })
        }
        pending.onAbort = onAbort
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) onAbort()
      }

      if (!pending.settled) {
        void this.#enqueueWrite(text).catch((err: unknown) => {
          this.#failClosed(
            toError(err, 'ACP JSON-RPC request write failed'),
            'acp.jsonrpc.request_write_failed',
            'ACP JSON-RPC request could not be written'
          )
        })
      }
    })
  }

  notify(method: string, params?: unknown): Promise<void> {
    if (this.#closed) return Promise.reject(this.#closedError())
    if (!this.#started) return Promise.reject(this.#notStartedError())
    if (!isMethod(method)) {
      return Promise.reject(new TypeError('ACP JSON-RPC method must be a non-empty string'))
    }
    if (params !== undefined && !isParams(params)) {
      return Promise.reject(new TypeError('ACP JSON-RPC params must be an object or array'))
    }

    let text: string
    try {
      text = `${JSON.stringify(notificationEnvelope(method, params))}\n`
    } catch (err) {
      this.#log.error(
        { event: 'acp.jsonrpc.notification_encode_failed', method },
        'ACP JSON-RPC notification could not be encoded'
      )
      return Promise.reject(
        new AcpJsonRpcProtocolError('ACP JSON-RPC notification could not be encoded', {
          cause: err
        })
      )
    }
    return this.#enqueueWrite(text)
  }

  close(reason?: string | Error): void {
    if (this.#closed) return
    this.#shutdown(toCloseError(reason))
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
        new AcpJsonRpcProtocolError('ACP JSON-RPC input line exceeds the maximum line size'),
        'acp.jsonrpc.input_line_too_large',
        'ACP JSON-RPC input line exceeded its limit'
      )
      return
    }
    if (this.#inputBuffer.length > this.#limits.maxBufferedInputBytes) {
      this.#failClosed(
        new AcpJsonRpcProtocolError('ACP JSON-RPC buffered input exceeds the maximum buffer size'),
        'acp.jsonrpc.input_buffer_too_large',
        'ACP JSON-RPC buffered input exceeded its limit'
      )
    }
  }

  #handleInputEnd = (): void => {
    if (this.#closed) return
    this.#log.warn({ event: 'acp.jsonrpc.input_ended' }, 'ACP JSON-RPC input ended')
    this.#shutdown(new Error('ACP JSON-RPC connection closed: input ended'))
  }

  #handleInputError = (err: Error): void => {
    this.#failClosed(err, 'acp.jsonrpc.input_error', 'ACP JSON-RPC input stream failed')
  }

  #handleInputClose = (): void => {
    if (this.#closed) return
    this.#log.warn({ event: 'acp.jsonrpc.input_closed' }, 'ACP JSON-RPC input stream closed')
    this.#shutdown(new Error('ACP JSON-RPC connection closed: input stream closed'))
  }

  #handleOutputError = (err: Error): void => {
    this.#retainOutputListeners = true
    this.#failClosed(err, 'acp.jsonrpc.output_error', 'ACP JSON-RPC output stream failed')
  }

  #handleOutputClose = (): void => {
    if (!this.#closed) {
      this.#log.warn({ event: 'acp.jsonrpc.output_closed' }, 'ACP JSON-RPC output stream closed')
      this.#shutdown(new Error('ACP JSON-RPC connection closed: output stream closed'))
    }
    this.#retainOutputListeners = false
    this.#detachOutputListenersIfClosed()
  }

  #handleLine(line: Buffer): void {
    if (line.length > this.#limits.maxLineBytes) {
      this.#failClosed(
        new AcpJsonRpcProtocolError('ACP JSON-RPC input line exceeds the maximum line size'),
        'acp.jsonrpc.input_line_too_large',
        'ACP JSON-RPC input line exceeded its limit'
      )
      return
    }
    if (line.length > this.#limits.maxBufferedInputBytes) {
      this.#failClosed(
        new AcpJsonRpcProtocolError('ACP JSON-RPC buffered input exceeds the maximum buffer size'),
        'acp.jsonrpc.input_buffer_too_large',
        'ACP JSON-RPC buffered input exceeded its limit'
      )
      return
    }

    const content =
      line.length > 0 && line[line.length - 1] === CARRIAGE_RETURN_BYTE
        ? line.subarray(0, line.length - 1)
        : line
    let message: unknown
    try {
      message = JSON.parse(content.toString('utf8'))
    } catch (err) {
      this.#failClosed(
        new AcpJsonRpcProtocolError('ACP JSON-RPC input is not valid JSON', { cause: err }),
        'acp.jsonrpc.malformed_json',
        'ACP JSON-RPC input was not valid JSON',
        false
      )
      return
    }
    this.#handleEnvelope(message)
  }

  #handleEnvelope(message: unknown): void {
    if (message === null || typeof message !== 'object' || Array.isArray(message)) {
      this.#rejectEnvelope('message is not an object')
      return
    }
    const record = message as Record<string, unknown>
    if (record.jsonrpc !== '2.0') {
      this.#rejectEnvelope('jsonrpc version is not 2.0')
      return
    }

    const hasMethod = Object.hasOwn(record, 'method')
    const hasId = Object.hasOwn(record, 'id')
    const hasResult = Object.hasOwn(record, 'result')
    const hasError = Object.hasOwn(record, 'error')
    const hasParams = Object.hasOwn(record, 'params')

    if (hasMethod) {
      if (!isMethod(record.method)) {
        this.#rejectEnvelope('method is not a non-empty string')
        return
      }
      if (hasResult || hasError) {
        this.#rejectEnvelope('request or notification also contains a response field')
        return
      }
      if (hasParams && !isParams(record.params)) {
        this.#rejectEnvelope('params is not an object or array')
        return
      }
      if (!hasId) {
        this.#dispatchNotification(record.method, record.params)
        return
      }
      if (!isValidId(record.id)) {
        this.#rejectEnvelope('request id is not a safe integer or non-empty string')
        return
      }
      this.#dispatchRequest(record.id, record.method, record.params)
      return
    }

    if (!hasId) {
      this.#rejectEnvelope('message has no method and no response id')
      return
    }
    if (hasResult === hasError) {
      this.#rejectEnvelope('response must contain exactly one of result or error')
      return
    }
    if (!isValidId(record.id)) {
      this.#rejectEnvelope('response id is not a safe integer or non-empty string')
      return
    }
    if (hasError) {
      const error = readErrorPayload(record.error)
      if (error === undefined) {
        this.#rejectEnvelope('response error is not a valid JSON-RPC error object')
        return
      }
      this.#handleResponse(record.id, { kind: 'error', error })
      return
    }
    this.#handleResponse(record.id, { kind: 'result', value: record.result })
  }

  #dispatchNotification(method: string, params: unknown): void {
    void Promise.resolve()
      .then(() => this.#onNotification(method, params))
      .catch((err: unknown) => {
        this.#log.error(
          { event: 'acp.jsonrpc.notification_handler_failed', err, method },
          'ACP JSON-RPC notification handler failed'
        )
      })
  }

  #dispatchRequest(id: number | string, method: string, params: unknown): void {
    const key = idKey(id)
    if (this.#activeIncomingIds.has(key)) {
      this.#failClosed(
        new AcpJsonRpcProtocolError('ACP JSON-RPC request id is already active'),
        'acp.jsonrpc.duplicate_request_id',
        'ACP JSON-RPC received a duplicate request id'
      )
      return
    }
    if (this.#activeIncomingIds.size >= this.#limits.maxConcurrentIncomingRequests) {
      this.#log.warn(
        { event: 'acp.jsonrpc.incoming_request_limit', ...idLogFields(id) },
        'ACP JSON-RPC incoming request limit reached'
      )
      void this.#writeResponse(
        id,
        errorResponseEnvelope(id, -32000, 'Too many concurrent requests')
      )
      return
    }

    this.#activeIncomingIds.add(key)
    void this.#runIncomingRequest(id, key, method, params)
  }

  async #runIncomingRequest(
    id: number | string,
    key: string,
    method: string,
    params: unknown
  ): Promise<void> {
    try {
      let result: unknown
      try {
        result = await this.#onRequest(method, params)
      } catch (err) {
        const handlerError = readHandlerError(err)
        if (handlerError !== undefined) {
          await this.#writeResponse(
            id,
            errorResponseEnvelope(id, handlerError.code, handlerError.message, handlerError.data)
          )
          return
        }
        this.#log.error(
          { event: 'acp.jsonrpc.request_handler_failed', err, method, ...idLogFields(id) },
          'ACP JSON-RPC request handler failed'
        )
        await this.#writeResponse(id, errorResponseEnvelope(id, -32603, 'Internal error'))
        return
      }
      if (this.#closed) return
      await this.#writeResponse(id, successResponseEnvelope(id, result))
    } finally {
      this.#activeIncomingIds.delete(key)
    }
  }

  #handleResponse(id: number | string, outcome: ResponseOutcome): void {
    if (typeof id !== 'number') {
      this.#failClosed(
        new AcpJsonRpcProtocolError('ACP JSON-RPC response id is not pending'),
        'acp.jsonrpc.unknown_response_id',
        'ACP JSON-RPC received an unknown response id'
      )
      return
    }
    const pending = this.#pendingOutgoing.get(id)
    if (pending === undefined) {
      if (this.#retiredRequestIds.has(id)) return
      this.#failClosed(
        new AcpJsonRpcProtocolError('ACP JSON-RPC response id is not pending'),
        'acp.jsonrpc.unknown_response_id',
        'ACP JSON-RPC received an unknown response id'
      )
      return
    }
    if (outcome.kind === 'error') {
      this.#settlePending(pending, {
        kind: 'error',
        error: new AcpJsonRpcResponseError(outcome.error)
      })
      return
    }
    this.#settlePending(pending, { kind: 'result', value: outcome.value })
  }

  #writeResponse(id: number | string, envelope: Record<string, unknown>): Promise<void> {
    let text: string
    try {
      text = `${JSON.stringify(envelope)}\n`
    } catch (err) {
      this.#log.error(
        { event: 'acp.jsonrpc.response_encode_failed', err, ...idLogFields(id) },
        'ACP JSON-RPC response could not be encoded'
      )
      return this.#writeResponse(id, errorResponseEnvelope(id, -32603, 'Internal error'))
    }
    return this.#enqueueWrite(text).catch((err: unknown) => {
      this.#failClosed(
        toError(err, 'ACP JSON-RPC response write failed'),
        'acp.jsonrpc.response_write_failed',
        'ACP JSON-RPC response could not be written'
      )
    })
  }

  #enqueueWrite(text: string): Promise<void> {
    if (this.#closed) return Promise.reject(this.#closedError())
    return new Promise<void>((resolve, reject) => {
      this.#writeQueue.push({ text, settled: false, resolve, reject })
      this.#pumpWrites()
    })
  }

  #pumpWrites(): void {
    if (this.#writingEntry !== undefined || this.#closed) return
    const entry = this.#writeQueue.shift()
    if (entry === undefined) return
    this.#writingEntry = entry
    try {
      this.#output.write(entry.text, 'utf8', (err?: Error | null) => {
        this.#writingEntry = undefined
        if (entry.settled) {
          if (err !== undefined && err !== null) {
            this.#log.warn(
              { event: 'acp.jsonrpc.write_failed_after_close', err },
              'ACP JSON-RPC write failed after the connection closed'
            )
          }
          this.#detachOutputListenersIfClosed()
          return
        }
        if (err !== undefined && err !== null) {
          entry.settled = true
          this.#retainOutputListeners = true
          entry.reject(
            new AcpJsonRpcProtocolError('ACP JSON-RPC output write failed', { cause: err })
          )
          this.#failClosed(err, 'acp.jsonrpc.write_error', 'ACP JSON-RPC output write failed')
          return
        }
        entry.settled = true
        entry.resolve()
        this.#pumpWrites()
      })
    } catch (err) {
      this.#writingEntry = undefined
      if (!entry.settled) {
        entry.settled = true
        entry.reject(
          new AcpJsonRpcProtocolError('ACP JSON-RPC output write failed', { cause: err })
        )
      }
      this.#retainOutputListeners = true
      this.#failClosed(
        toError(err, 'ACP JSON-RPC output write failed'),
        'acp.jsonrpc.write_error',
        'ACP JSON-RPC output write failed'
      )
    }
  }

  #settlePending(
    pending: PendingOutgoingRequest,
    outcome:
      | { readonly kind: 'result'; readonly value: unknown }
      | {
          readonly kind: 'error'
          readonly error: Error
        }
  ): void {
    if (pending.settled) return
    pending.settled = true
    this.#pendingOutgoing.delete(pending.id)
    if (pending.signal !== undefined && pending.onAbort !== undefined) {
      pending.signal.removeEventListener('abort', pending.onAbort)
    }
    if (outcome.kind === 'result') pending.resolve(outcome.value)
    else pending.reject(outcome.error)
  }

  #rememberRetiredRequestId(id: number): void {
    this.#retiredRequestIds.add(id)
    this.#retiredRequestOrder.push(id)
    while (this.#retiredRequestOrder.length > MAX_RETIRED_REQUEST_IDS) {
      const retired = this.#retiredRequestOrder.shift()
      if (retired !== undefined) this.#retiredRequestIds.delete(retired)
    }
  }

  #rejectEnvelope(reason: string): void {
    this.#failClosed(
      new AcpJsonRpcProtocolError(`ACP JSON-RPC envelope is invalid: ${reason}`),
      'acp.jsonrpc.invalid_envelope',
      'ACP JSON-RPC envelope was invalid'
    )
  }

  #failClosed(error: Error, event: string, message: string, logOriginal = true): void {
    if (this.#closed) return
    if (logOriginal) this.#log.error({ event, err: error }, message)
    else this.#log.error({ event }, message)
    this.#shutdown(
      error instanceof AcpJsonRpcProtocolError
        ? error
        : new AcpJsonRpcProtocolError(message, { cause: error })
    )
  }

  #shutdown(reason: Error): void {
    this.#closed = true
    this.#closedReason = reason
    this.#detachInputListeners()
    this.#inputBuffer = Buffer.alloc(0)

    const queuedWrites = this.#writeQueue.splice(0)
    for (const entry of queuedWrites) {
      if (entry.settled) continue
      entry.settled = true
      entry.reject(reason)
    }

    const pending = [...this.#pendingOutgoing.values()]
    this.#pendingOutgoing.clear()
    for (const request of pending) {
      if (request.settled) continue
      request.settled = true
      if (request.signal !== undefined && request.onAbort !== undefined) {
        request.signal.removeEventListener('abort', request.onAbort)
      }
      request.reject(reason)
    }

    this.#retiredRequestIds.clear()
    this.#retiredRequestOrder.length = 0
    this.#activeIncomingIds.clear()

    if (this.#writingEntry !== undefined && !this.#writingEntry.settled) {
      this.#writingEntry.settled = true
      this.#writingEntry.reject(reason)
    }
    this.#detachOutputListenersIfClosed()
  }

  #detachInputListeners(): void {
    this.#input.removeListener('data', this.#handleInputData)
    this.#input.removeListener('end', this.#handleInputEnd)
    this.#input.removeListener('error', this.#handleInputError)
    this.#input.removeListener('close', this.#handleInputClose)
  }

  #detachOutputListenersIfClosed(): void {
    if (!this.#closed || this.#writingEntry !== undefined || this.#retainOutputListeners) return
    this.#output.removeListener('error', this.#handleOutputError)
    this.#output.removeListener('close', this.#handleOutputClose)
  }

  #closedError(): Error {
    return this.#closedReason ?? new Error('ACP JSON-RPC connection is closed')
  }

  #notStartedError(): Error {
    return new Error('ACP JSON-RPC connection has not been started')
  }
}

function readLimit(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`ACP JSON-RPC limit ${name} must be a positive safe integer`)
  }
  return value
}

function isMethod(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isParams(value: unknown): boolean {
  return value !== null && typeof value === 'object'
}

function isValidId(value: unknown): value is number | string {
  if (typeof value === 'number') return Number.isSafeInteger(value)
  return typeof value === 'string' && value.length > 0
}

function idKey(id: number | string): string {
  return `${typeof id === 'number' ? 'n' : 's'}:${String(id)}`
}

/** Only local numeric IDs are safe to log; remote string IDs can carry private content. */
function idLogFields(id: number | string): { requestId?: number } {
  return typeof id === 'number' ? { requestId: id } : {}
}

/** Honor protocol errors raised by the request owner, including plain errors with a numeric code. */
function readHandlerError(value: unknown): JsonRpcErrorPayload | undefined {
  if (value instanceof AcpJsonRpcError) {
    return { code: value.code, message: value.message, data: value.data }
  }
  if (!(value instanceof Error)) return undefined
  const record = value as Error & { readonly code?: unknown; readonly data?: unknown }
  if (typeof record.code !== 'number' || !Number.isSafeInteger(record.code)) return undefined
  return { code: record.code, message: value.message, data: record.data }
}

function readErrorPayload(value: unknown): JsonRpcErrorPayload | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.code !== 'number' || !Number.isSafeInteger(record.code)) return undefined
  if (typeof record.message !== 'string') return undefined
  return { code: record.code, message: record.message, data: record.data }
}

function outgoingRequestEnvelope(
  id: number,
  method: string,
  params: unknown
): Record<string, unknown> {
  const envelope: Record<string, unknown> = { jsonrpc: '2.0', id, method }
  if (params !== undefined) envelope.params = params
  return envelope
}

function notificationEnvelope(method: string, params: unknown): Record<string, unknown> {
  const envelope: Record<string, unknown> = { jsonrpc: '2.0', method }
  if (params !== undefined) envelope.params = params
  return envelope
}

function successResponseEnvelope(id: number | string, value: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result: value === undefined ? null : value }
}

function errorResponseEnvelope(
  id: number | string,
  code: number,
  message: string,
  data?: unknown
): Record<string, unknown> {
  const error: Record<string, unknown> = { code, message }
  if (data !== undefined) error.data = data
  return { jsonrpc: '2.0', id, error }
}

function createAbortError(signal: AbortSignal): Error {
  const error = new Error('ACP JSON-RPC request aborted', { cause: signal.reason })
  error.name = 'AbortError'
  return error
}

function toError(value: unknown, message: string): Error {
  return value instanceof Error ? value : new Error(message, { cause: value })
}

function toCloseError(reason: string | Error | undefined): Error {
  if (reason instanceof Error) return reason
  if (typeof reason === 'string' && reason.length > 0) return new Error(reason)
  return new Error('ACP JSON-RPC connection closed')
}
