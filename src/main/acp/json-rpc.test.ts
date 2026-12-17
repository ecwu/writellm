import { getEventListeners } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AcpJsonRpcConnection,
  AcpJsonRpcError,
  AcpJsonRpcProtocolError,
  AcpJsonRpcResponseError,
  type AcpJsonRpcLimits
} from './json-rpc'

class FakeWritable extends Writable {
  readonly chunks: string[] = []
  readonly #pendingCallbacks: Array<(error?: Error | null) => void> = []
  readonly #autoFlush: boolean

  constructor(autoFlush = true) {
    super()
    this.#autoFlush = autoFlush
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void
  ): void {
    this.chunks.push(chunk.toString('utf8'))
    if (this.#autoFlush) callback()
    else this.#pendingCallbacks.push(callback)
  }

  flushNext(error?: Error): void {
    const callback = this.#pendingCallbacks.shift()
    if (callback === undefined) throw new Error('No pending write callback')
    callback(error)
  }

  get pendingWrites(): number {
    return this.#pendingCallbacks.length
  }
}

interface Harness {
  readonly input: PassThrough
  readonly output: FakeWritable
  readonly logger: {
    info: ReturnType<typeof vi.fn>
    warn: ReturnType<typeof vi.fn>
    error: ReturnType<typeof vi.fn>
  }
  readonly onRequest: ReturnType<typeof vi.fn>
  readonly onNotification: ReturnType<typeof vi.fn>
  readonly connection: AcpJsonRpcConnection
}

interface HarnessOptions {
  readonly limits?: AcpJsonRpcLimits
  readonly onRequest?: (method: string, params: unknown) => Promise<unknown>
  readonly onNotification?: (method: string, params: unknown) => void | Promise<void>
  readonly autoFlush?: boolean
}

const activeHarnesses: Harness[] = []

function harness(options: HarnessOptions = {}): Harness {
  const input = new PassThrough()
  const output = new FakeWritable(options.autoFlush ?? true)
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const onRequest = vi.fn(options.onRequest ?? (async () => null))
  const onNotification = vi.fn(options.onNotification ?? (() => {}))
  const connection = new AcpJsonRpcConnection({
    input,
    output,
    onRequest,
    onNotification,
    logger,
    limits: options.limits
  })
  connection.start()
  const built = { input, output, logger, onRequest, onNotification, connection }
  activeHarnesses.push(built)
  return built
}

afterEach(() => {
  for (const active of activeHarnesses.splice(0)) {
    active.connection.close()
    active.input.destroy()
    active.output.destroy()
  }
})

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return
    await tick()
  }
  throw new Error('Timed out waiting for the expected condition')
}

function sendLine(input: PassThrough, value: Record<string, unknown>): void {
  input.write(`${JSON.stringify(value)}\n`)
}

function messages(output: FakeWritable): Record<string, unknown>[] {
  return output.chunks
    .join('')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

async function settleOnce<T>(promise: Promise<T>): Promise<{ value?: T; error?: unknown }> {
  return promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  )
}

describe('ACP JSON-RPC framing', () => {
  it('dispatches coalesced notifications and fragmented requests', async () => {
    const h = harness({ onRequest: async () => ({ accepted: true }) })
    h.input.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'note.one', params: { n: 1 } })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', method: 'note.two' })}\n`
    )
    await waitFor(() => h.onNotification.mock.calls.length === 2)
    expect(h.onNotification).toHaveBeenNthCalledWith(1, 'note.one', { n: 1 })
    expect(h.onNotification).toHaveBeenNthCalledWith(2, 'note.two', undefined)

    const line = Buffer.from(
      `${JSON.stringify({ jsonrpc: '2.0', id: 41, method: 'ask', params: { q: 'x' } })}\n`
    )
    for (const byte of line) h.input.write(Buffer.from([byte]))
    await waitFor(() => messages(h.output).length === 1)
    expect(messages(h.output)).toEqual([{ jsonrpc: '2.0', id: 41, result: { accepted: true } }])
    expect(h.onRequest).toHaveBeenCalledWith('ask', { q: 'x' })
  })

  it('accepts CRLF-terminated lines', async () => {
    const h = harness()
    h.input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'note.crlf', params: {} })}\r\n`)
    await waitFor(() => h.onNotification.mock.calls.length === 1)
    expect(h.onNotification).toHaveBeenCalledWith('note.crlf', {})
  })

  it('preserves UTF-8 characters split across chunks and content lines', async () => {
    const h = harness()
    const value = 'héllo 😀 世界 — ok'
    const line = Buffer.from(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'note.utf8', params: { value } })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', method: 'note.utf8.again', params: { value } })}\n`
    )
    const emojiStart = line.indexOf(Buffer.from('😀'))
    for (const fragment of [
      line.subarray(0, emojiStart + 1),
      line.subarray(emojiStart + 1, emojiStart + 3),
      line.subarray(emojiStart + 3, emojiStart + 4),
      line.subarray(emojiStart + 4)
    ]) {
      h.input.write(fragment)
    }
    await waitFor(() => h.onNotification.mock.calls.length === 2)
    expect(h.onNotification).toHaveBeenNthCalledWith(1, 'note.utf8', { value })
    expect(h.onNotification).toHaveBeenNthCalledWith(2, 'note.utf8.again', { value })
  })
})

describe('ACP JSON-RPC outgoing requests', () => {
  it('correlates out-of-order responses and allocates numeric unique ids', async () => {
    const h = harness()
    const first = h.connection.request<{ n: number }>('first', { n: 1 })
    const second = h.connection.request<string>('second')
    await waitFor(() => messages(h.output).length === 2)
    expect(messages(h.output)).toEqual([
      { jsonrpc: '2.0', id: 1, method: 'first', params: { n: 1 } },
      { jsonrpc: '2.0', id: 2, method: 'second' }
    ])

    sendLine(h.input, { jsonrpc: '2.0', id: 2, result: 'two' })
    await expect(second).resolves.toBe('two')
    sendLine(h.input, { jsonrpc: '2.0', id: 1, result: { n: 1 } })
    await expect(first).resolves.toEqual({ n: 1 })

    const third = h.connection.request('third', {})
    await waitFor(() => messages(h.output).length === 3)
    expect(messages(h.output)[2]).toEqual({
      jsonrpc: '2.0',
      id: 3,
      method: 'third',
      params: {}
    })
    sendLine(h.input, { jsonrpc: '2.0', id: 3, result: null })
    await expect(third).resolves.toBeNull()
  })

  it('rejects with the remote structured error and keeps the connection usable', async () => {
    const h = harness()
    const pending = h.connection.request('fail')
    await waitFor(() => messages(h.output).length === 1)
    sendLine(h.input, {
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32000, message: 'Remote failure', data: { retry: true } }
    })
    const failure = await settleOnce(pending)
    expect(failure.error).toBeInstanceOf(AcpJsonRpcResponseError)
    expect(failure.error).toMatchObject({
      name: 'AcpJsonRpcResponseError',
      code: -32000,
      message: 'Remote failure',
      data: { retry: true }
    })
    expect(h.connection.closed).toBe(false)

    const next = h.connection.request('next')
    await waitFor(() => messages(h.output).length === 2)
    sendLine(h.input, { jsonrpc: '2.0', id: 2, result: 'ok' })
    await expect(next).resolves.toBe('ok')
  })

  it('rejects unencodable local request params without writing', async () => {
    const h = harness()
    await expect(h.connection.request('bad', { value: 1n })).rejects.toBeInstanceOf(
      AcpJsonRpcProtocolError
    )
    expect(h.output.chunks).toHaveLength(0)
    expect(h.logger.error).toHaveBeenCalledTimes(1)
    expect(h.connection.closed).toBe(false)
  })

  it('rejects requests beyond the outgoing concurrency limit', async () => {
    const h = harness({ limits: { maxConcurrentOutgoingRequests: 1 } })
    const first = h.connection.request('first')
    await expect(h.connection.request('second')).rejects.toThrow('outgoing request limit reached')
    await waitFor(() => messages(h.output).length === 1)
    sendLine(h.input, { jsonrpc: '2.0', id: 1, result: 'first' })
    await expect(first).resolves.toBe('first')
    const third = h.connection.request('third')
    await waitFor(() => messages(h.output).length === 2)
    sendLine(h.input, { jsonrpc: '2.0', id: 2, result: 'third' })
    await expect(third).resolves.toBe('third')
  })

  it('rejects requests and notifications before start and after close', async () => {
    const input = new PassThrough()
    const output = new FakeWritable()
    const connection = new AcpJsonRpcConnection({
      input,
      output,
      onRequest: async () => null,
      onNotification: () => {},
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    })
    await expect(connection.request('before.start')).rejects.toThrow('has not been started')
    await expect(connection.notify('before.start')).rejects.toThrow('has not been started')
    connection.start()
    connection.close('closed for test')
    await expect(connection.request('after.close')).rejects.toThrow('closed for test')
    await expect(connection.notify('after.close')).rejects.toThrow('closed for test')
    expect(output.chunks).toHaveLength(0)
    expect(() => connection.start()).toThrow('closed for test')
  })
})

describe('ACP JSON-RPC incoming requests and notifications', () => {
  it('answers incoming requests and translates handler failures', async () => {
    const h = harness({
      onRequest: async (method, params) => {
        if (method === 'echo') return params
        throw new Error('handler exploded')
      }
    })
    sendLine(h.input, {
      jsonrpc: '2.0',
      id: 7,
      method: 'echo',
      params: { secret: 'hidden-value' }
    })
    await waitFor(() => messages(h.output).length === 1)
    expect(messages(h.output)[0]).toEqual({
      jsonrpc: '2.0',
      id: 7,
      result: { secret: 'hidden-value' }
    })

    sendLine(h.input, {
      jsonrpc: '2.0',
      id: 8,
      method: 'fail',
      params: { secret: 'hidden-value' }
    })
    await waitFor(() => messages(h.output).length === 2)
    expect(messages(h.output)[1]).toEqual({
      jsonrpc: '2.0',
      id: 8,
      error: { code: -32603, message: 'Internal error' }
    })
    expect(h.logger.error).toHaveBeenCalledTimes(1)
    const fields = h.logger.error.mock.calls[0][0] as Record<string, unknown>
    expect(fields.err).toBeInstanceOf(Error)
    expect(JSON.stringify(h.logger.error.mock.calls)).not.toContain('hidden-value')
    expect(h.connection.closed).toBe(false)

    sendLine(h.input, { jsonrpc: '2.0', method: 'still.alive' })
    await waitFor(() => h.onNotification.mock.calls.length === 1)
  })

  it('returns explicit local JSON-RPC errors without closing', async () => {
    const h = harness({
      onRequest: async () => {
        throw new AcpJsonRpcError(-32601, 'Method not found', { data: { method: 'missing' } })
      }
    })
    sendLine(h.input, { jsonrpc: '2.0', id: 'request-1', method: 'missing' })
    await waitFor(() => messages(h.output).length === 1)
    expect(messages(h.output)[0]).toEqual({
      jsonrpc: '2.0',
      id: 'request-1',
      error: { code: -32601, message: 'Method not found', data: { method: 'missing' } }
    })
    expect(h.logger.error).not.toHaveBeenCalled()
    sendLine(h.input, { jsonrpc: '2.0', method: 'after.error' })
    await waitFor(() => h.onNotification.mock.calls.length === 1)
  })

  it('honours plain errors that carry a numeric JSON-RPC code', async () => {
    const h = harness({
      onRequest: async () => {
        throw Object.assign(new Error('Unsupported ACP client method: missing'), {
          code: -32601
        })
      }
    })
    sendLine(h.input, { jsonrpc: '2.0', id: 11, method: 'missing' })
    await waitFor(() => messages(h.output).length === 1)
    expect(messages(h.output)[0]).toEqual({
      jsonrpc: '2.0',
      id: 11,
      error: { code: -32601, message: 'Unsupported ACP client method: missing' }
    })
    expect(h.logger.error).not.toHaveBeenCalled()
  })

  it('returns an internal error when a handler result cannot be encoded', async () => {
    const h = harness({ onRequest: async () => ({ notJson: 1n }) })
    sendLine(h.input, { jsonrpc: '2.0', id: 12, method: 'unencodable' })
    await waitFor(() => messages(h.output).length === 1)
    expect(messages(h.output)[0]).toEqual({
      jsonrpc: '2.0',
      id: 12,
      error: { code: -32603, message: 'Internal error' }
    })
    expect(h.logger.error).toHaveBeenCalledTimes(1)
    expect(h.connection.closed).toBe(false)
    sendLine(h.input, { jsonrpc: '2.0', method: 'still.alive' })
    await waitFor(() => h.onNotification.mock.calls.length === 1)
  })

  it('does not log remote string request ids from handler failures', async () => {
    const h = harness({
      onRequest: async () => {
        throw new Error('handler exploded')
      }
    })
    sendLine(h.input, { jsonrpc: '2.0', id: 'secret-request-id', method: 'fail' })
    await waitFor(() => messages(h.output).length === 1)
    expect(JSON.stringify(h.logger.error.mock.calls)).not.toContain('secret-request-id')
  })

  it('maps an undefined handler result to null', async () => {
    const h = harness({ onRequest: async () => undefined })
    sendLine(h.input, { jsonrpc: '2.0', id: 4, method: 'empty' })
    await waitFor(() => messages(h.output).length === 1)
    expect(messages(h.output)[0]).toEqual({ jsonrpc: '2.0', id: 4, result: null })
  })

  it('bounds concurrent incoming requests with a JSON-RPC error', async () => {
    const resolvers: Array<(value: unknown) => void> = []
    const h = harness({
      limits: { maxConcurrentIncomingRequests: 1 },
      onRequest: () =>
        new Promise<unknown>((resolve) => {
          resolvers.push(resolve)
        })
    })
    sendLine(h.input, { jsonrpc: '2.0', id: 1, method: 'slow' })
    await waitFor(() => h.onRequest.mock.calls.length === 1)
    sendLine(h.input, { jsonrpc: '2.0', id: 2, method: 'over.limit' })
    await waitFor(() => messages(h.output).length === 1)
    expect(messages(h.output)[0]).toEqual({
      jsonrpc: '2.0',
      id: 2,
      error: { code: -32000, message: 'Too many concurrent requests' }
    })
    expect(h.onRequest).toHaveBeenCalledTimes(1)

    resolvers.shift()?.('finished')
    await waitFor(() => messages(h.output).length === 2)
    expect(messages(h.output)[1]).toEqual({ jsonrpc: '2.0', id: 1, result: 'finished' })
  })

  it('logs notification handler failures without closing the connection', async () => {
    const h = harness({
      onNotification: () => {
        throw new Error('notification exploded')
      }
    })
    sendLine(h.input, { jsonrpc: '2.0', method: 'first' })
    await waitFor(() => h.logger.error.mock.calls.length === 1)
    const fields = h.logger.error.mock.calls[0][0] as Record<string, unknown>
    expect(fields.err).toBeInstanceOf(Error)
    expect(h.connection.closed).toBe(false)
    sendLine(h.input, { jsonrpc: '2.0', method: 'second' })
    await waitFor(() => h.onNotification.mock.calls.length === 2)
  })
})

describe('ACP JSON-RPC fail-closed behaviour', () => {
  async function expectFailure(
    line: string,
    options: HarnessOptions = {}
  ): Promise<{ h: Harness; failure: unknown }> {
    const h = harness(options)
    const pending = h.connection.request('pending')
    let settlements = 0
    void pending.then(
      () => {
        settlements += 1
      },
      () => {
        settlements += 1
      }
    )
    h.input.write(line)
    const failure = await settleOnce(pending)
    expect(failure.error).toBeInstanceOf(AcpJsonRpcProtocolError)
    await tick()
    expect(settlements).toBe(1)
    expect(h.connection.closed).toBe(true)
    expect(h.input.listenerCount('data')).toBe(0)
    expect(h.input.listenerCount('end')).toBe(0)
    expect(h.input.listenerCount('error')).toBe(0)
    expect(h.input.listenerCount('close')).toBe(0)
    return { h, failure: failure.error }
  }

  it.each([
    ['malformed JSON', '{not-json}\n'],
    ['a batch array', '[]\n'],
    ['a missing JSON-RPC version', '{"method":"x"}\n'],
    ['a wrong JSON-RPC version', '{"jsonrpc":"1.0","method":"x"}\n'],
    ['a message without method or response id', '{"jsonrpc":"2.0"}\n'],
    ['a request carrying a result', '{"jsonrpc":"2.0","method":"x","result":1}\n'],
    ['a request with an invalid id', '{"jsonrpc":"2.0","method":"x","id":null}\n'],
    ['a request with invalid params', '{"jsonrpc":"2.0","method":"x","params":"value"}\n'],
    [
      'a response with both result and error',
      '{"jsonrpc":"2.0","id":99,"result":1,"error":{"code":1,"message":"x"}}\n'
    ],
    ['a response without result or error', '{"jsonrpc":"2.0","id":99}\n'],
    [
      'a response with an invalid error code',
      '{"jsonrpc":"2.0","id":99,"error":{"code":1.5,"message":"x"}}\n'
    ],
    [
      'a response with an invalid error message',
      '{"jsonrpc":"2.0","id":99,"error":{"code":1,"message":2}}\n'
    ],
    ['an unknown response id', '{"jsonrpc":"2.0","id":99,"result":null}\n'],
    ['a string response id never issued', '{"jsonrpc":"2.0","id":"99","result":null}\n']
  ])('fails closed on %s', async (_name, line) => {
    await expectFailure(line)
  })

  it('keeps parse details out of logs and preserves the parse error as a cause', async () => {
    const { h, failure } = await expectFailure(
      '{"jsonrpc":"2.0","method":"private-prompt-content" BROKEN}\n'
    )
    expect(h.logger.error).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(h.logger.error.mock.calls)).not.toContain('private-prompt-content')
    const protocolError = failure as Error
    expect(protocolError.cause).toBeInstanceOf(SyntaxError)
  })

  it('fails closed on a duplicate active incoming request id', async () => {
    let release: ((value: unknown) => void) | undefined
    const h = harness({
      onRequest: () =>
        new Promise<unknown>((resolve) => {
          release = resolve
        })
    })
    const pending = h.connection.request('pending')
    const failure = settleOnce(pending)
    sendLine(h.input, { jsonrpc: '2.0', id: 5, method: 'first' })
    await waitFor(() => h.onRequest.mock.calls.length === 1)
    sendLine(h.input, { jsonrpc: '2.0', id: 5, method: 'second' })
    expect((await failure).error).toBeInstanceOf(AcpJsonRpcProtocolError)
    expect(h.onRequest).toHaveBeenCalledTimes(1)
    release?.(null)
    await tick()
    expect(messages(h.output).filter((message) => message.id === 5)).toHaveLength(0)
  })

  it('allows a numeric and a string request id to be active together', async () => {
    const resolvers: Array<(value: unknown) => void> = []
    const h = harness({
      onRequest: () =>
        new Promise<unknown>((resolve) => {
          resolvers.push(resolve)
        })
    })
    sendLine(h.input, { jsonrpc: '2.0', id: 5, method: 'numeric' })
    sendLine(h.input, { jsonrpc: '2.0', id: '5', method: 'string' })
    await waitFor(() => h.onRequest.mock.calls.length === 2)
    resolvers[0]?.('numeric result')
    resolvers[1]?.('string result')
    await waitFor(() => messages(h.output).length === 2)
    expect(messages(h.output)).toEqual([
      { jsonrpc: '2.0', id: 5, result: 'numeric result' },
      { jsonrpc: '2.0', id: '5', result: 'string result' }
    ])
  })

  it('fails closed on an oversized line', async () => {
    const { h } = await expectFailure(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'x'.repeat(80) })}\n`,
      { limits: { maxLineBytes: 32 } }
    )
    expect(h.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acp.jsonrpc.input_line_too_large' }),
      expect.any(String)
    )
  })

  it('fails closed when the buffered partial line exceeds the buffer limit', async () => {
    const { h } = await expectFailure('{"jsonrpc":"2.0","method"', {
      limits: { maxBufferedInputBytes: 16 }
    })
    expect(h.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acp.jsonrpc.input_buffer_too_large' }),
      expect.any(String)
    )
  })

  it('fails closed on input errors and preserves the stream error as a cause', async () => {
    const h = harness()
    const pending = h.connection.request('pending')
    await waitFor(() => messages(h.output).length === 1)
    const cause = new Error('input read failure')
    h.input.destroy(cause)
    const failure = await settleOnce(pending)
    expect(failure.error).toBeInstanceOf(AcpJsonRpcProtocolError)
    expect((failure.error as Error).cause).toBe(cause)
    expect(h.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acp.jsonrpc.input_error', err: cause }),
      expect.any(String)
    )
    expect(h.connection.closed).toBe(true)
    expect(h.input.listenerCount('data')).toBe(0)
  })

  it('fails closed when the input ends', async () => {
    const h = harness()
    const pending = h.connection.request('pending')
    await waitFor(() => messages(h.output).length === 1)
    h.input.end()
    await expect(pending).rejects.toThrow('input ended')
    expect(h.connection.closed).toBe(true)
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acp.jsonrpc.input_ended' }),
      expect.any(String)
    )
  })

  it('fails closed when the output stream emits an error', async () => {
    const h = harness()
    const pending = h.connection.request('pending')
    await waitFor(() => messages(h.output).length === 1)
    const cause = new Error('output stream failure')
    h.output.emit('error', cause)
    const failure = await settleOnce(pending)
    expect(failure.error).toBeInstanceOf(AcpJsonRpcProtocolError)
    expect((failure.error as Error).cause).toBe(cause)
    expect(h.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acp.jsonrpc.output_error', err: cause }),
      expect.any(String)
    )
    expect(h.connection.closed).toBe(true)
    h.output.destroy()
    await waitFor(() => h.output.listenerCount('error') === 0)
    expect(h.output.listenerCount('close')).toBe(0)
  })

  it('fails closed on output write errors and retains protection until close', async () => {
    const h = harness({ autoFlush: false })
    const pending = h.connection.request('pending')
    await waitFor(() => h.output.pendingWrites === 1)
    const cause = new Error('output write failure')
    h.output.flushNext(cause)
    const failure = await settleOnce(pending)
    expect(failure.error).toBeInstanceOf(AcpJsonRpcProtocolError)
    expect(h.connection.closed).toBe(true)
    expect(h.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acp.jsonrpc.write_error', err: cause }),
      expect.any(String)
    )
    await waitFor(() => h.output.listenerCount('error') === 0)
    expect(h.output.listenerCount('close')).toBe(0)
  })
})

describe('ACP JSON-RPC cancellation and shutdown', () => {
  it('rejects an aborted request once, ignores its late response, and keeps working', async () => {
    const h = harness()
    const controller = new AbortController()
    const reason = new Error('user cancelled')
    const pending = h.connection.request('slow', undefined, controller.signal)
    await waitFor(() => messages(h.output).length === 1)

    let settlements = 0
    void pending.then(
      () => {
        settlements += 1
      },
      () => {
        settlements += 1
      }
    )
    controller.abort(reason)
    const failure = await settleOnce(pending)
    expect(failure.error).toMatchObject({ name: 'AbortError' })
    expect((failure.error as Error).cause).toBe(reason)
    await tick()
    expect(settlements).toBe(1)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)

    sendLine(h.input, { jsonrpc: '2.0', id: 1, result: 'late' })
    await tick()
    expect(h.connection.closed).toBe(false)
    expect(settlements).toBe(1)

    const next = h.connection.request('next')
    await waitFor(() => messages(h.output).length === 2)
    sendLine(h.input, { jsonrpc: '2.0', id: 2, result: 'ok' })
    await expect(next).resolves.toBe('ok')
  })

  it('rejects an already aborted request without writing it', async () => {
    const h = harness()
    const controller = new AbortController()
    const reason = new Error('already cancelled')
    controller.abort(reason)
    const failure = await settleOnce(h.connection.request('slow', undefined, controller.signal))
    expect(failure.error).toMatchObject({ name: 'AbortError' })
    expect((failure.error as Error).cause).toBe(reason)
    expect(h.output.chunks).toHaveLength(0)
  })

  it('rejects every pending request exactly once on close and removes listeners', async () => {
    const h = harness()
    const firstController = new AbortController()
    const secondController = new AbortController()
    const first = h.connection.request('first', undefined, firstController.signal)
    const second = h.connection.request('second', undefined, secondController.signal)
    await waitFor(() => messages(h.output).length === 2)
    await tick()

    const settlements = [0, 0]
    void first.then(
      () => {
        settlements[0] += 1
      },
      () => {
        settlements[0] += 1
      }
    )
    void second.then(
      () => {
        settlements[1] += 1
      },
      () => {
        settlements[1] += 1
      }
    )

    const reason = new Error('shutdown')
    h.connection.close(reason)
    h.connection.close('ignored second close')
    const firstFailure = await settleOnce(first)
    const secondFailure = await settleOnce(second)
    expect(firstFailure.error).toBe(reason)
    expect(secondFailure.error).toBe(reason)
    await tick()
    expect(settlements).toEqual([1, 1])
    expect(getEventListeners(firstController.signal, 'abort')).toHaveLength(0)
    expect(getEventListeners(secondController.signal, 'abort')).toHaveLength(0)
    expect(h.input.listenerCount('data')).toBe(0)
    expect(h.input.listenerCount('end')).toBe(0)
    expect(h.input.listenerCount('error')).toBe(0)
    expect(h.input.listenerCount('close')).toBe(0)
    expect(h.output.listenerCount('error')).toBe(0)
    expect(h.output.listenerCount('close')).toBe(0)

    firstController.abort(new Error('late abort'))
    await tick()
    expect(settlements).toEqual([1, 1])
    expect(h.onNotification).not.toHaveBeenCalled()
    h.input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'ignored' })}\n`)
    await tick()
    expect(h.onNotification).not.toHaveBeenCalled()
  })

  it('honours output backpressure while preserving message order', async () => {
    const h = harness({ autoFlush: false })
    const first = settleOnce(h.connection.notify('one'))
    const second = settleOnce(h.connection.notify('two'))
    await waitFor(() => h.output.chunks.length === 1)
    expect(h.output.chunks).toHaveLength(1)
    expect(h.output.pendingWrites).toBe(1)

    h.output.flushNext()
    const firstResult = await first
    expect(firstResult.error).toBeUndefined()
    await waitFor(() => h.output.chunks.length === 2)
    expect(h.output.chunks).toEqual([
      `${JSON.stringify({ jsonrpc: '2.0', method: 'one' })}\n`,
      `${JSON.stringify({ jsonrpc: '2.0', method: 'two' })}\n`
    ])

    h.output.flushNext()
    const secondResult = await second
    expect(secondResult.error).toBeUndefined()
  })

  it('rejects queued writes on close and detaches output protection afterwards', async () => {
    const h = harness({ autoFlush: false })
    const first = settleOnce(h.connection.notify('one'))
    const second = settleOnce(h.connection.notify('two'))
    await waitFor(() => h.output.chunks.length === 1)
    h.connection.close('closed while writing')
    expect((await first).error).toMatchObject({ message: 'closed while writing' })
    expect((await second).error).toMatchObject({ message: 'closed while writing' })
    expect(h.output.listenerCount('error')).toBe(1)
    h.output.flushNext()
    await waitFor(() => h.output.listenerCount('error') === 0)
    expect(h.output.listenerCount('close')).toBe(0)
  })
})
