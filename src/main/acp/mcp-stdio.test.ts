import { PassThrough, Writable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_TOOL_ARGUMENT_BYTES,
  AGENT_TOOL_RESULT_BYTES
} from '../../shared/contracts/agent-tools'
import {
  MCP_STDIO_MAX_OUTSTANDING_REQUESTS,
  MCP_STDIO_PROTOCOL_VERSIONS,
  McpStdioServer,
  type McpStdioServerOptions
} from './mcp-stdio'
import { MCP_TOOL_RESULT_TEXT_BYTES } from './mcp-bridge'
import type {
  AcpContinuationAuthorization,
  AcpContinuationRequest,
  AcpModelToolSpec,
  AcpToolRequest,
  AcpToolResponse,
  AcpTurnLogger
} from './types'

const MODEL_REQUEST_ID = '11111111-1111-4111-8111-111111111111'
const NEXT_MODEL_REQUEST_ID = '22222222-2222-4222-8222-222222222222'

const READ_OUTLINE: AcpModelToolSpec = {
  name: 'read_outline',
  description: 'Read the manuscript outline.',
  parameters: {
    type: 'object',
    properties: {
      limit: { type: 'number' }
    },
    additionalProperties: false
  }
}

const SEARCH_MANUSCRIPT: AcpModelToolSpec = {
  name: 'search_manuscript',
  description: 'Search the manuscript.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string' }
    },
    required: ['query'],
    additionalProperties: false
  }
}

type TestLogger = {
  info: ReturnType<typeof vi.fn>
  warn: ReturnType<typeof vi.fn>
  error: ReturnType<typeof vi.fn>
}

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

interface BuiltServer {
  readonly input: PassThrough
  readonly output: FakeWritable
  readonly logger: TestLogger
  readonly server: McpStdioServer
}

interface Harness extends BuiltServer {
  readonly onToolRequest: ReturnType<typeof vi.fn>
  readonly authorizeContinuation: ReturnType<typeof vi.fn>
  readonly applyContinuation: ReturnType<typeof vi.fn>
  readonly onReviewPause: ReturnType<typeof vi.fn>
}

const activeServers: BuiltServer[] = []

function createLogger(): TestLogger {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}

function continuation(
  overrides: Partial<AcpContinuationAuthorization> = {}
): AcpContinuationAuthorization {
  return {
    modelRequestId: NEXT_MODEL_REQUEST_ID,
    systemPrompt: 'WriteLLM system instructions',
    activeToolGroups: [],
    tools: [READ_OUTLINE],
    ...overrides
  }
}

function successResponse(overrides: Record<string, unknown> = {}): AcpToolResponse {
  return {
    type: 'tool_response',
    schemaVersion: 2,
    requestId: '33333333-3333-4333-8333-333333333333',
    projectSessionId: '44444444-4444-4444-8444-444444444444',
    agentSessionId: '55555555-5555-4555-8555-555555555555',
    agentRunId: '66666666-6666-4666-8666-666666666666',
    toolCallId: 'mcp-call-1',
    modelRequestId: MODEL_REQUEST_ID,
    ok: true,
    toolName: 'read_outline',
    data: { sections: [] },
    ...overrides
  } as unknown as AcpToolResponse
}

function failureResponse(): AcpToolResponse {
  return successResponse({
    ok: false,
    data: undefined,
    error: {
      code: 'unavailable',
      category: 'transient',
      message: 'Try again later.'
    }
  })
}

function buildServer(options: McpStdioServerOptions): BuiltServer {
  const built = {
    input: options.input as PassThrough,
    output: options.output as FakeWritable,
    logger: options.logger as unknown as TestLogger,
    server: new McpStdioServer(options)
  }
  built.server.start()
  activeServers.push(built)
  return built
}

function createHarness(overrides: Partial<McpStdioServerOptions> = {}): Harness {
  const {
    input: inputOverride,
    output: outputOverride,
    logger: loggerOverride,
    onToolRequest: toolOverride,
    authorizeContinuation: authorizeOverride,
    applyContinuation: applyOverride,
    onReviewPause: reviewOverride,
    ...rest
  } = overrides
  const input = inputOverride ?? new PassThrough()
  const output = outputOverride ?? new FakeWritable()
  const logger = loggerOverride ?? createLogger()
  const onToolRequest = vi.fn(
    toolOverride ?? (async (_request: AcpToolRequest, _signal: AbortSignal) => successResponse())
  )
  const authorizeContinuation = vi.fn(
    authorizeOverride ??
      (async (
        _request: AcpContinuationRequest,
        _signal: AbortSignal
      ): Promise<AcpContinuationAuthorization> => continuation())
  )
  const applyContinuation = vi.fn(
    applyOverride ??
      (async (
        _authorization: AcpContinuationAuthorization,
        _signal: AbortSignal
      ): Promise<void> => {})
  )
  const onReviewPause = vi.fn(reviewOverride ?? (() => {}))
  const built = buildServer({
    input,
    output,
    tools: [READ_OUTLINE],
    modelRequestId: MODEL_REQUEST_ID,
    logger: logger as unknown as AcpTurnLogger,
    onToolRequest,
    authorizeContinuation,
    applyContinuation,
    onReviewPause,
    ...rest
  })
  return {
    ...built,
    onToolRequest,
    authorizeContinuation,
    applyContinuation,
    onReviewPause
  }
}

afterEach(async () => {
  for (const built of activeServers.splice(0)) {
    await built.server.close()
    built.input.destroy()
    built.output.destroy()
  }
})

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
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

function responsesFor(output: FakeWritable, id: number | string): Record<string, unknown>[] {
  return messages(output).filter((message) => message.id === id)
}

async function waitForResponse(
  output: FakeWritable,
  id: number | string
): Promise<Record<string, unknown>> {
  await waitFor(() => responsesFor(output, id).length > 0)
  const responses = responsesFor(output, id)
  return responses[responses.length - 1] as Record<string, unknown>
}

let requestSequence = 0
function nextId(prefix = 'request'): string {
  requestSequence += 1
  return `${prefix}-${requestSequence}`
}

async function request(
  h: BuiltServer,
  method: string,
  params?: unknown
): Promise<{ id: string; response: Record<string, unknown> }> {
  const id = nextId(method.replaceAll('/', '-'))
  sendLine(h.input, {
    jsonrpc: '2.0',
    id,
    method,
    ...(params === undefined ? {} : { params })
  })
  return { id, response: await waitForResponse(h.output, id) }
}

async function initialize(
  h: BuiltServer,
  protocolVersion: string = MCP_STDIO_PROTOCOL_VERSIONS[0]
): Promise<Record<string, unknown>> {
  const { response } = await request(h, 'initialize', {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'test-client', version: '1' }
  })
  if (response.error === undefined) {
    sendLine(h.input, { jsonrpc: '2.0', method: 'notifications/initialized' })
    await waitFor(() => h.server.clientInitialized)
  }
  return response
}

async function listTools(h: BuiltServer): Promise<Record<string, unknown>> {
  return (await request(h, 'tools/list', {})).response
}

function sendToolCall(
  h: BuiltServer,
  name: string,
  args?: Record<string, unknown>,
  id = nextId('tool')
): string {
  sendLine(h.input, {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: {
      name,
      ...(args === undefined ? {} : { arguments: args })
    }
  })
  return id
}

async function callTool(
  h: BuiltServer,
  name: string,
  args?: Record<string, unknown>,
  id = nextId('tool')
): Promise<Record<string, unknown>> {
  sendToolCall(h, name, args, id)
  return waitForResponse(h.output, id)
}

function resultOf(message: Record<string, unknown>): Record<string, unknown> {
  return message.result as Record<string, unknown>
}

function errorOf(message: Record<string, unknown>): {
  code: number
  message: string
  data?: unknown
} {
  return message.error as { code: number; message: string; data?: unknown }
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('MCP stdio lifecycle', () => {
  it('negotiates a supported protocol version and records client initialization', async () => {
    const h = createHarness()

    const response = await initialize(h, '2025-11-25')

    expect(errorOf(response)).toBeUndefined()
    expect(resultOf(response)).toMatchObject({
      protocolVersion: '2025-11-25',
      capabilities: { tools: {} },
      serverInfo: { name: 'writellm', version: '1' }
    })
    expect(h.server.initialized).toBe(true)
    expect(h.server.clientInitialized).toBe(true)
    expect(h.server.protocolVersion).toBe('2025-11-25')
  })

  it('falls back to the newest supported version for an unknown request', async () => {
    const h = createHarness()

    const response = await initialize(h, '1900-01-01')

    expect(errorOf(response)).toBeUndefined()
    expect(resultOf(response).protocolVersion).toBe(MCP_STDIO_PROTOCOL_VERSIONS[0])
  })

  it('rejects invalid and duplicate initialize requests', async () => {
    const h = createHarness()
    const first = await request(h, 'initialize', {
      protocolVersion: '2025-11-25',
      clientInfo: { name: 'test-client', version: '1' }
    })
    expect(errorOf(first.response).code).toBe(-32602)

    const second = await initialize(h)
    expect(errorOf(second)).toBeUndefined()

    const duplicate = await request(h, 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1' }
    })
    expect(errorOf(duplicate.response).code).toBe(-32600)
  })

  it('allows ping before initialize but rejects other requests', async () => {
    const h = createHarness()

    const ping = await request(h, 'ping')
    expect(resultOf(ping.response)).toEqual({})

    const list = await request(h, 'tools/list', {})
    expect(errorOf(list.response).code).toBe(-32600)
    expect(h.onToolRequest).not.toHaveBeenCalled()
  })

  it('ignores an early initialized notification and accepts the later one', async () => {
    const h = createHarness()
    sendLine(h.input, { jsonrpc: '2.0', method: 'notifications/initialized' })
    await tick()
    expect(h.server.clientInitialized).toBe(false)

    await initialize(h)
    expect(h.server.clientInitialized).toBe(true)
  })

  it('ignores unknown notifications without writing a response', async () => {
    const h = createHarness()
    await initialize(h)
    const before = messages(h.output).length

    sendLine(h.input, { jsonrpc: '2.0', method: 'notifications/unknown', params: {} })
    await tick()
    await tick()
    expect(messages(h.output)).toHaveLength(before)
  })
})

describe('MCP stdio message handling', () => {
  it('lists the exact typed tool specs in deterministic order', async () => {
    const h = createHarness({ tools: [SEARCH_MANUSCRIPT, READ_OUTLINE] })
    await initialize(h)

    const response = await listTools(h)

    expect(resultOf(response).tools).toEqual([
      {
        name: SEARCH_MANUSCRIPT.name,
        description: SEARCH_MANUSCRIPT.description,
        inputSchema: SEARCH_MANUSCRIPT.parameters
      },
      {
        name: READ_OUTLINE.name,
        description: READ_OUTLINE.description,
        inputSchema: READ_OUTLINE.parameters
      }
    ])
  })

  it('returns method-not-found for unknown requests', async () => {
    const h = createHarness()
    await initialize(h)

    const response = await request(h, 'resources/list', {})

    expect(errorOf(response.response)).toMatchObject({
      code: -32601,
      message: 'Method not found',
      data: { method: 'resources/list' }
    })
  })

  it('reports malformed JSON and remains usable', async () => {
    const h = createHarness()
    h.input.write('{not-json\n')

    await waitFor(() => messages(h.output).length === 1)
    expect(messages(h.output)[0]).toMatchObject({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' }
    })

    const response = await initialize(h)
    expect(errorOf(response)).toBeUndefined()
  })

  it('rejects batch arrays and non-object messages', async () => {
    const h = createHarness()
    h.input.write('[]\n')
    h.input.write('null\n')

    await waitFor(() => messages(h.output).length === 2)
    expect(messages(h.output)).toEqual([
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Message must be a JSON object' }
      },
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Message must be a JSON object' }
      }
    ])
  })

  it('handles fragmented input and strips CRLF line endings', async () => {
    const h = createHarness()
    const initializeLine = Buffer.from(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 'fragmented',
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1' }
        }
      })}\r\n`
    )
    for (const byte of initializeLine) h.input.write(Buffer.from([byte]))

    const response = await waitForResponse(h.output, 'fragmented')
    expect(errorOf(response)).toBeUndefined()

    h.input.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\r\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: 'ping-after-crlf', method: 'ping' })}\r\n`
    )
    const ping = await waitForResponse(h.output, 'ping-after-crlf')
    expect(resultOf(ping)).toEqual({})
    expect(h.server.clientInitialized).toBe(true)
  })
})

describe('MCP stdio tool execution', () => {
  it('executes through Main and authorizes the continuation', async () => {
    const toolResponse = successResponse({ data: { sections: ['one'] } })
    const h = createHarness({ onToolRequest: async () => toolResponse })
    await initialize(h)

    const response = await callTool(h, 'read_outline', { limit: 5 })

    expect(errorOf(response)).toBeUndefined()
    expect(h.onToolRequest).toHaveBeenCalledTimes(1)
    const request = h.onToolRequest.mock.calls[0]?.[0] as AcpToolRequest
    expect(request).toEqual({
      toolCallId: 'mcp-call-1',
      toolName: 'read_outline',
      args: { limit: 5 },
      modelRequestId: MODEL_REQUEST_ID
    })
    expect(h.authorizeContinuation).toHaveBeenCalledTimes(1)
    expect(h.authorizeContinuation.mock.calls[0]?.[0]).toMatchObject({
      ...request,
      response: toolResponse
    })
    expect(h.applyContinuation).toHaveBeenCalledTimes(1)
    expect(h.server.modelRequestId).toBe(NEXT_MODEL_REQUEST_ID)

    const result = resultOf(response)
    expect(result.isError).toBe(false)
    expect(result.structuredContent).toEqual({ data: { sections: ['one'] } })
    expect(result.content).toEqual([
      {
        type: 'text',
        text: JSON.stringify({ data: { sections: ['one'] } })
      }
    ])
    await tick()
    expect(
      messages(h.output).some((message) => message.method === 'notifications/tools/list_changed')
    ).toBe(false)
  })

  it('returns typed tool errors as tool results and still authorizes continuation', async () => {
    const toolResponse = failureResponse()
    const h = createHarness({ onToolRequest: async () => toolResponse })
    await initialize(h)

    const response = await callTool(h, 'read_outline', {})

    expect(resultOf(response).isError).toBe(true)
    expect(resultOf(response).structuredContent).toEqual({
      error: toolResponse.ok === true ? undefined : toolResponse.error
    })
    expect(h.authorizeContinuation).toHaveBeenCalledTimes(1)
    expect(h.applyContinuation).toHaveBeenCalledTimes(1)
  })

  it('uses the parent tool-call ID factory with the JSON-RPC request ID', async () => {
    const factory = vi.fn((requestId: number | string) => `call-${String(requestId)}`)
    const h = createHarness({ toolCallIdFactory: factory })
    await initialize(h)
    const id = nextId('factory')

    await callTool(h, 'read_outline', {}, id)

    expect(factory).toHaveBeenCalledWith(id)
    const request = h.onToolRequest.mock.calls[0]?.[0] as AcpToolRequest
    expect(request.toolCallId).toBe(`call-${id}`)
  })

  it('applies authorized tools and model request IDs to later calls', async () => {
    const handler = vi.fn(
      async (request: AcpToolRequest): Promise<AcpToolResponse> =>
        successResponse({ toolName: request.toolName, data: { tool: request.toolName } })
    )
    const h = createHarness({
      tools: [READ_OUTLINE],
      onToolRequest: handler,
      authorizeContinuation: async () =>
        continuation({ tools: [SEARCH_MANUSCRIPT], modelRequestId: NEXT_MODEL_REQUEST_ID })
    })
    await initialize(h)

    const first = await callTool(h, 'read_outline', {})
    expect(resultOf(first).isError).toBe(false)
    expect(h.server.authorizedTools).toEqual([SEARCH_MANUSCRIPT])
    await waitFor(() =>
      messages(h.output).some((message) => message.method === 'notifications/tools/list_changed')
    )

    const listed = await listTools(h)
    expect(resultOf(listed).tools).toEqual([
      {
        name: SEARCH_MANUSCRIPT.name,
        description: SEARCH_MANUSCRIPT.description,
        inputSchema: SEARCH_MANUSCRIPT.parameters
      }
    ])

    await callTool(h, 'search_manuscript', { query: 'draft' })
    const secondRequest = handler.mock.calls[1]?.[0] as AcpToolRequest
    expect(secondRequest.modelRequestId).toBe(NEXT_MODEL_REQUEST_ID)
  })

  it('rejects unknown tools and malformed arguments before Main execution', async () => {
    const h = createHarness()
    await initialize(h)

    const unknown = await callTool(h, 'not_a_tool', {})
    expect(errorOf(unknown)).toMatchObject({ code: -32602, message: 'Unknown tool' })

    const malformed = await callTool(h, 'read_outline', [] as unknown as Record<string, unknown>)
    expect(errorOf(malformed)).toMatchObject({
      code: -32602,
      message: 'Tool arguments must be an object'
    })

    expect(h.onToolRequest).not.toHaveBeenCalled()
  })

  it('treats omitted tool arguments as an empty object', async () => {
    const h = createHarness()
    await initialize(h)

    const response = await callTool(h, 'read_outline')
    expect(errorOf(response)).toBeUndefined()
    const request = h.onToolRequest.mock.calls[0]?.[0] as AcpToolRequest
    expect(request.args).toEqual({})
  })

  it('bounds tool arguments before Main execution', async () => {
    const h = createHarness()
    await initialize(h)

    const response = await callTool(h, 'read_outline', {
      text: 'x'.repeat(AGENT_TOOL_ARGUMENT_BYTES + 1)
    })

    expect(errorOf(response)).toMatchObject({
      code: -32602,
      message: 'Tool arguments exceed the size limit',
      data: { maxBytes: AGENT_TOOL_ARGUMENT_BYTES }
    })
    expect(h.onToolRequest).not.toHaveBeenCalled()
  })

  it('bounds oversized and non-serializable tool results', async () => {
    const oversized = createHarness({
      onToolRequest: async () =>
        successResponse({ data: { text: 'x'.repeat(AGENT_TOOL_RESULT_BYTES + 1) } })
    })
    await initialize(oversized)
    const first = await callTool(oversized, 'read_outline', {})
    expect(errorOf(first)).toMatchObject({
      code: -32603,
      message: 'MCP tool result exceeds the size limit',
      data: { maxBytes: AGENT_TOOL_RESULT_BYTES }
    })
    expect(oversized.authorizeContinuation).not.toHaveBeenCalled()

    const nonSerializable = createHarness({
      onToolRequest: async () => successResponse({ data: { count: 1n } })
    })
    await initialize(nonSerializable)
    const second = await callTool(nonSerializable, 'read_outline', {})
    expect(errorOf(second)).toMatchObject({
      code: -32603,
      message: 'MCP tool result could not be encoded'
    })
    expect(nonSerializable.authorizeContinuation).not.toHaveBeenCalled()
  })

  it('truncates the JSON text copy while preserving structured content', async () => {
    const original = 'x'.repeat(MCP_TOOL_RESULT_TEXT_BYTES + 100)
    const h = createHarness({
      onToolRequest: async () => successResponse({ data: { text: original } })
    })
    await initialize(h)

    const response = await callTool(h, 'read_outline', {})
    const content = resultOf(response).content as Array<{ type: string; text: string }>
    const text = content[0]?.text ?? ''
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(MCP_TOOL_RESULT_TEXT_BYTES)
    const bounded = JSON.parse(text) as {
      truncated: boolean
      originalBytes: number
      preview: string
    }
    expect(bounded.truncated).toBe(true)
    expect(bounded.originalBytes).toBeGreaterThan(MCP_TOOL_RESULT_TEXT_BYTES)
    expect(bounded.preview.length).toBeGreaterThan(0)
    const structured = resultOf(response).structuredContent as {
      data: { text: string }
    }
    expect(structured.data.text).toBe(original)
  })

  it('logs and reports handler failures without leaking the error message', async () => {
    const boom = new Error('handler exploded')
    const h = createHarness({
      onToolRequest: async () => {
        throw boom
      }
    })
    await initialize(h)

    const response = await callTool(h, 'read_outline', {})

    expect(errorOf(response)).toMatchObject({
      code: -32603,
      message: 'MCP tool handler failed'
    })
    expect(h.logger.error.mock.calls.some((call) => call[0]?.err === boom)).toBe(true)
    expect(h.authorizeContinuation).not.toHaveBeenCalled()
  })

  it('fails closed when Main hooks are unavailable', async () => {
    const input = new PassThrough()
    const output = new FakeWritable()
    const logger = createLogger()
    const onToolRequest = vi.fn(async () => successResponse())
    const built = buildServer({
      input,
      output,
      tools: [READ_OUTLINE],
      logger: logger as unknown as AcpTurnLogger,
      onToolRequest
    })
    await initialize(built)

    const response = await callTool(built, 'read_outline', {})

    expect(errorOf(response)).toMatchObject({
      code: -32603,
      message: 'MCP continuation hooks are unavailable'
    })
    expect(onToolRequest).not.toHaveBeenCalled()
  })
})

describe('MCP stdio cancellation and review', () => {
  it('cancels an in-flight tool call without writing a response', async () => {
    const pending = deferred<AcpToolResponse>()
    let toolSignal: AbortSignal | undefined
    const h = createHarness({
      onToolRequest: async (_request, signal) => {
        toolSignal = signal
        return pending.promise
      }
    })
    await initialize(h)
    const id = nextId('tool')

    sendToolCall(h, 'read_outline', {}, id)
    await waitFor(() => toolSignal !== undefined)

    sendLine(h.input, {
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: id, reason: 'user stopped' }
    })
    await waitFor(() => toolSignal?.aborted === true)
    pending.resolve(successResponse())
    await tick()
    await tick()

    expect(responsesFor(h.output, id)).toHaveLength(0)
    expect(h.authorizeContinuation).not.toHaveBeenCalled()
    expect(h.server.closed).toBe(false)

    const ping = await request(h, 'ping')
    expect(resultOf(ping.response)).toEqual({})
  })

  it('ignores malformed and unknown cancellation notifications', async () => {
    const h = createHarness()
    await initialize(h)
    const before = messages(h.output).length

    sendLine(h.input, {
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: {}
    })
    sendLine(h.input, {
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: { nested: true } }
    })
    sendLine(h.input, {
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 'not-active' }
    })
    await tick()
    await tick()

    expect(messages(h.output)).toHaveLength(before)
    const ping = await request(h, 'ping')
    expect(resultOf(ping.response)).toEqual({})
  })

  it('pauses for review and blocks later tool calls', async () => {
    const h = createHarness({
      onToolRequest: async () =>
        successResponse({
          data: { continuation: 'pause_for_review', proposalId: 'proposal-1' }
        })
    })
    await initialize(h)

    const response = await callTool(h, 'read_outline', {})

    expect(errorOf(response)).toMatchObject({
      code: -32800,
      message: 'Cancelled',
      data: { reason: 'pause_for_review' }
    })
    expect(h.server.pausedForReview).toBe(true)
    expect(h.authorizeContinuation).not.toHaveBeenCalled()
    await waitFor(() => h.onReviewPause.mock.calls.length === 1)
    expect(h.onReviewPause.mock.calls[0]?.[0]).toMatchObject({
      toolName: 'read_outline',
      args: {}
    })

    const blocked = await callTool(h, 'read_outline', {})
    expect(errorOf(blocked)).toMatchObject({
      code: -32800,
      data: { reason: 'pause_for_review' }
    })
    expect(h.onToolRequest).toHaveBeenCalledTimes(1)
  })

  it('aborts other in-flight calls when one pauses for review', async () => {
    const pending = deferred<AcpToolResponse>()
    let pendingSignal: AbortSignal | undefined
    const h = createHarness({
      tools: [READ_OUTLINE, SEARCH_MANUSCRIPT],
      onToolRequest: async (request, signal) => {
        if (request.toolName === 'read_outline') {
          pendingSignal = signal
          return pending.promise
        }
        return successResponse({
          toolName: 'search_manuscript',
          data: { continuation: 'pause_for_review' }
        })
      }
    })
    await initialize(h)
    const pendingId = nextId('pending')

    sendToolCall(h, 'read_outline', {}, pendingId)
    await waitFor(() => pendingSignal !== undefined)

    const pause = await callTool(h, 'search_manuscript', { query: 'x' })
    expect(errorOf(pause).code).toBe(-32800)
    await waitFor(() => pendingSignal?.aborted === true)

    pending.resolve(successResponse())
    await tick()
    await tick()
    expect(responsesFor(h.output, pendingId)).toHaveLength(0)
  })
})

describe('MCP stdio shutdown and bounds', () => {
  it('closes on input end and aborts active work', async () => {
    const pending = deferred<AcpToolResponse>()
    let toolSignal: AbortSignal | undefined
    const h = createHarness({
      onToolRequest: async (_request, signal) => {
        toolSignal = signal
        return pending.promise
      }
    })
    await initialize(h)
    sendToolCall(h, 'read_outline', {})
    await waitFor(() => toolSignal !== undefined)

    h.input.end()
    await waitFor(() => h.server.closed)
    await h.server.close()

    expect(toolSignal?.aborted).toBe(true)
    pending.resolve(successResponse())
    await tick()
  })

  it('closes when the output write fails', async () => {
    const input = new PassThrough()
    const output = new FakeWritable(false)
    const logger = createLogger()
    const built = buildServer({
      input,
      output,
      tools: [READ_OUTLINE],
      logger: logger as unknown as AcpTurnLogger
    })

    sendLine(input, {
      jsonrpc: '2.0',
      id: 'init',
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1' }
      }
    })
    await waitFor(() => output.pendingWrites === 1)
    output.flushNext(new Error('write failed'))

    await waitFor(() => built.server.closed)
    expect(logger.error.mock.calls.some((call) => call[0]?.event === 'mcp.stdio.write_error')).toBe(
      true
    )
  })

  it('closes on an oversized input line', async () => {
    const h = createHarness({
      limits: { maxLineBytes: 64, maxBufferedInputBytes: 128 }
    })

    h.input.write('x'.repeat(200))

    await waitFor(() => h.server.closed)
    expect(
      h.logger.error.mock.calls.some((call) => call[0]?.event === 'mcp.stdio.input_line_too_large')
    ).toBe(true)
  })

  it('reports a bounded error when a response exceeds the output limit', async () => {
    const h = createHarness({
      tools: [
        {
          name: 'read_outline',
          description: 'x'.repeat(4_096),
          parameters: { type: 'object' }
        }
      ],
      limits: { maxOutputLineBytes: 512 }
    })
    await initialize(h)

    const response = await listTools(h)

    expect(errorOf(response)).toMatchObject({
      code: -32603,
      message: 'MCP response exceeds the size limit',
      data: { maxBytes: 512 }
    })
  })

  it('limits concurrent requests and duplicate active request IDs', async () => {
    const pending = deferred<AcpToolResponse>()
    const h = createHarness({
      limits: { maxOutstandingRequests: 1 },
      onToolRequest: async () => pending.promise
    })
    await initialize(h)
    const firstId = nextId('first')

    sendToolCall(h, 'read_outline', {}, firstId)
    await waitFor(() => h.onToolRequest.mock.calls.length === 1)

    const overflow = await request(h, 'ping')
    expect(errorOf(overflow.response)).toMatchObject({
      code: -32603,
      message: 'Too many concurrent requests',
      data: { maxOutstanding: 1 }
    })

    const duplicate = await callTool(h, 'read_outline', {}, firstId)
    expect(errorOf(duplicate)).toMatchObject({
      code: -32600,
      message: 'Duplicate active request id'
    })

    pending.resolve(successResponse())
    await waitFor(() => responsesFor(h.output, firstId).some((message) => 'result' in message))
  })

  it('closes when the parent signal aborts', async () => {
    const controller = new AbortController()
    const pending = deferred<AcpToolResponse>()
    let toolSignal: AbortSignal | undefined
    const h = createHarness({
      signal: controller.signal,
      onToolRequest: async (_request, signal) => {
        toolSignal = signal
        return pending.promise
      }
    })
    await initialize(h)
    sendToolCall(h, 'read_outline', {})
    await waitFor(() => toolSignal !== undefined)

    controller.abort()
    await waitFor(() => h.server.closed)
    await h.server.close()

    expect(toolSignal?.aborted).toBe(true)
    pending.resolve(successResponse())
    await tick()
  })

  it('does not start after the binding is closed', async () => {
    const h = createHarness()
    await h.server.close()
    expect(() => h.server.start()).toThrow('MCP stdio binding closed')
  })
})

describe('MCP stdio construction', () => {
  function construct(tools: readonly AcpModelToolSpec[]): McpStdioServer {
    return new McpStdioServer({
      input: new PassThrough(),
      output: new FakeWritable(),
      tools,
      logger: createLogger() as unknown as AcpTurnLogger
    })
  }

  it('rejects duplicate and malformed tool specs', () => {
    expect(() => construct([READ_OUTLINE, READ_OUTLINE])).toThrow(
      'MCP stdio tool name is duplicated'
    )
    expect(() =>
      construct([{ name: '', description: 'x', parameters: { type: 'object' } }])
    ).toThrow('MCP stdio tool name is invalid')
    expect(() =>
      construct([
        {
          name: 'x',
          description: 'x',
          parameters: [] as unknown as Record<string, unknown>
        }
      ])
    ).toThrow('MCP stdio tool parameters must be an object')
  })

  it('starts closed when the parent signal is already aborted', () => {
    const controller = new AbortController()
    controller.abort()
    const server = new McpStdioServer({
      input: new PassThrough(),
      output: new FakeWritable(),
      tools: [READ_OUTLINE],
      logger: createLogger() as unknown as AcpTurnLogger,
      signal: controller.signal
    })
    expect(server.closed).toBe(true)
    expect(() => server.start()).toThrow('MCP stdio binding closed')
  })

  it('rejects invalid limit values', () => {
    expect(
      () =>
        new McpStdioServer({
          input: new PassThrough(),
          output: new FakeWritable(),
          tools: [READ_OUTLINE],
          logger: createLogger() as unknown as AcpTurnLogger,
          limits: { maxLineBytes: 0 }
        })
    ).toThrow('MCP stdio limit maxLineBytes must be a positive safe integer')
    expect(
      () =>
        new McpStdioServer({
          input: new PassThrough(),
          output: new FakeWritable(),
          tools: [READ_OUTLINE],
          logger: createLogger() as unknown as AcpTurnLogger,
          limits: { maxLineBytes: 128, maxBufferedInputBytes: 64 }
        })
    ).toThrow('MCP stdio maxBufferedInputBytes must be greater than or equal to maxLineBytes')
  })

  it('exposes the default outstanding-request bound', () => {
    expect(MCP_STDIO_MAX_OUTSTANDING_REQUESTS).toBe(16)
  })
})
