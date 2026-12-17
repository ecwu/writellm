import { getEventListeners } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { AGENT_TOOL_ARGUMENT_BYTES } from '../../shared/contracts/agent-tools'
import {
  AcpMcpBindingError,
  AcpMcpBridge,
  MCP_MAX_OUTSTANDING_REQUESTS,
  MCP_OVER_ACP_PROTOCOL_VERSION,
  MCP_TOOL_RESULT_TEXT_BYTES,
  WRITELLM_MCP_SERVER_NAME,
  type AcpMcpBridgeOptions,
  type AcpMcpHandleResult,
  type AcpMcpInnerError,
  type AcpMcpOutcomeCarrier
} from './mcp-bridge'
import type {
  AcpContinuationAuthorization,
  AcpModelToolSpec,
  AcpToolRequest,
  AcpToolResponse,
  AcpTurnLogger
} from './types'

const SESSION_ID = 'session-1'
const MODEL_REQUEST_ID = '11111111-1111-4111-8111-111111111111'
const NEXT_MODEL_REQUEST_ID = '22222222-2222-4222-8222-222222222222'
const TOOL_CALL_ID = 'call-1'
const PROTOCOL_VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'
const CLIENT_CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities'
const CLIENT_INFO_KEY = 'io.modelcontextprotocol/clientInfo'

const ALPHA_TOOL: AcpModelToolSpec = {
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

const BETA_TOOL: AcpModelToolSpec = {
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

function createLogger(): TestLogger {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}

function createBridge(overrides: Partial<AcpMcpBridgeOptions> = {}): {
  bridge: AcpMcpBridge
  logger: TestLogger
} {
  const logger = createLogger()
  const bridge = new AcpMcpBridge({
    serverId: 'server-test-1',
    tools: [ALPHA_TOOL],
    modelRequestId: MODEL_REQUEST_ID,
    authorizeContinuation: async () => continuationAuthorization(),
    applyContinuation: async () => {},
    logger: logger as unknown as AcpTurnLogger,
    ...overrides
  })
  return { bridge, logger }
}

let requestSequence = 0
function nextRequestId(prefix = 'request'): string {
  requestSequence += 1
  return `${prefix}-${requestSequence}`
}

function requestMetadata(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [PROTOCOL_VERSION_KEY]: MCP_OVER_ACP_PROTOCOL_VERSION,
    [CLIENT_CAPABILITIES_KEY]: {},
    [CLIENT_INFO_KEY]: { name: 'test-client', version: '1' },
    ...overrides
  }
}

function envelope(
  bridge: AcpMcpBridge,
  method: string,
  params: unknown,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    serverId: bridge.serverId,
    requestId: nextRequestId(),
    method,
    params,
    ...extra
  }
}

function discoveryMessage(
  bridge: AcpMcpBridge,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return envelope(bridge, 'server/discover', { _meta: requestMetadata() }, extra)
}

function listMessage(
  bridge: AcpMcpBridge,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return envelope(bridge, 'tools/list', { _meta: requestMetadata() }, extra)
}

function toolCallParams(
  name: string,
  args: Record<string, unknown>,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return { name, arguments: args, _meta: requestMetadata(), ...extra }
}

function toolCallMessage(
  bridge: AcpMcpBridge,
  name: string,
  args: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  params: Record<string, unknown> = {}
): Record<string, unknown> {
  return envelope(bridge, 'tools/call', toolCallParams(name, args, params), {
    sessionId: SESSION_ID,
    toolCallId: TOOL_CALL_ID,
    ...extra
  })
}

function successResponse(overrides: Record<string, unknown> = {}): AcpToolResponse {
  return {
    type: 'tool_response',
    schemaVersion: 2,
    requestId: '33333333-3333-4333-8333-333333333333',
    projectSessionId: '44444444-4444-4444-8444-444444444444',
    agentSessionId: '55555555-5555-4555-8555-555555555555',
    agentRunId: '66666666-6666-4666-8666-666666666666',
    toolCallId: TOOL_CALL_ID,
    modelRequestId: MODEL_REQUEST_ID,
    ok: true,
    toolName: 'read_outline',
    data: {
      snapshotId: '77777777-7777-4777-8777-777777777777',
      outlineVersion: 1,
      sections: [],
      nextCursor: null,
      totalSections: 0
    },
    ...overrides
  } as unknown as AcpToolResponse
}

function failureResponse(): AcpToolResponse {
  return successResponse({
    ok: false,
    error: {
      code: 'unavailable',
      category: 'transient',
      message: 'Try again later.'
    }
  })
}

function pauseResponse(): AcpToolResponse {
  return successResponse({
    toolName: 'submit_section_change',
    data: {
      continuation: 'pause_for_review'
    }
  })
}

function continuationAuthorization(
  overrides: Partial<AcpContinuationAuthorization> = {}
): AcpContinuationAuthorization {
  return {
    modelRequestId: NEXT_MODEL_REQUEST_ID,
    systemPrompt: 'Continue the writing task.',
    activeToolGroups: ['manuscript'],
    tools: [BETA_TOOL],
    ...overrides
  }
}

function resultOf(carrier: AcpMcpOutcomeCarrier): Record<string, unknown> {
  if (!('result' in carrier)) throw new Error('Expected an MCP result carrier')
  return carrier.result
}

function errorOf(carrier: AcpMcpOutcomeCarrier): AcpMcpInnerError {
  if (!('error' in carrier)) throw new Error('Expected an MCP error carrier')
  return carrier.error
}

async function expectBindingRejection(
  promise: Promise<unknown>,
  code: number
): Promise<AcpMcpBindingError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(AcpMcpBindingError)
    expect((error as AcpMcpBindingError).code).toBe(code)
    return error as AcpMcpBindingError
  }
  throw new Error(`Expected binding rejection with code ${code}`)
}

function expectCompleted(
  handled: AcpMcpHandleResult,
  response: AcpToolResponse
): Record<string, unknown> {
  const result = resultOf(handled.carrier)
  const projected = response.ok === true ? { data: response.data } : { error: response.error }
  expect(result).toMatchObject({
    resultType: 'complete',
    structuredContent: projected,
    isError: response.ok === false
  })
  expect(result.structuredContent).toEqual(projected)
  const content = result.content as Array<{ type: string; text: string }>
  expect(content).toHaveLength(1)
  expect(content[0]?.type).toBe('text')
  return result
}

describe('ACP MCP bridge declaration', () => {
  it('declares the fixed writellm name with a cryptographic per-turn server ID', () => {
    const first = createBridge({ serverId: undefined }).bridge
    const second = createBridge({ serverId: undefined }).bridge

    expect(first.declaration).toEqual({
      type: 'acp',
      name: WRITELLM_MCP_SERVER_NAME,
      serverId: first.serverId
    })
    expect(first.declaration.name).toBe('writellm')
    expect(first.serverId).toMatch(/^[A-Za-z0-9_-]{43}$/u)
    expect(second.serverId).not.toBe(first.serverId)
  })

  it('uses a parent supplied server ID exactly', () => {
    const { bridge } = createBridge({ serverId: 'parent-server-id' })
    expect(bridge.declaration).toEqual({
      type: 'acp',
      name: 'writellm',
      serverId: 'parent-server-id'
    })
  })
})

describe('ACP MCP discovery and listing', () => {
  it('returns the exact server/discover result without a session', async () => {
    const { bridge } = createBridge()
    const handled = await bridge.handleRequest(discoveryMessage(bridge), undefined)

    expect(handled.carrier).toEqual({
      result: {
        resultType: 'complete',
        supportedVersions: [MCP_OVER_ACP_PROTOCOL_VERSION],
        capabilities: { tools: {} },
        _meta: {
          'io.modelcontextprotocol/serverInfo': {
            name: 'writellm',
            version: '1'
          }
        },
        ttlMs: 0,
        cacheScope: 'private'
      }
    })
  })

  it('returns exact tool descriptors with parameters as inputSchema', async () => {
    const parameters = {
      type: 'object',
      properties: {
        query: { type: 'string' }
      },
      required: ['query']
    }
    const descriptor = {
      name: 'search_manuscript',
      description: 'Search the manuscript.',
      parameters,
      title: 'ignored title',
      kind: 'ignored kind'
    } as unknown as AcpModelToolSpec
    const { bridge } = createBridge({ tools: [descriptor] })

    const handled = await bridge.handleRequest(listMessage(bridge), undefined)
    const result = resultOf(handled.carrier)
    expect(result).toEqual({
      resultType: 'complete',
      tools: [
        {
          name: 'search_manuscript',
          description: 'Search the manuscript.',
          inputSchema: parameters
        }
      ],
      ttlMs: 0,
      cacheScope: 'private'
    })
    const tools = result.tools as Array<Record<string, unknown>>
    expect(tools[0]?.inputSchema).toBe(parameters)
    expect(Object.keys(tools[0] ?? {})).toEqual(['name', 'description', 'inputSchema'])
  })

  it('accepts discovery and listing attributed to the active session', async () => {
    const { bridge } = createBridge()
    const discovered = await bridge.handleRequest(
      discoveryMessage(bridge, { sessionId: SESSION_ID }),
      SESSION_ID
    )
    expect(resultOf(discovered.carrier).resultType).toBe('complete')

    const listed = await bridge.handleRequest(
      listMessage(bridge, { sessionId: SESSION_ID }),
      SESSION_ID
    )
    expect(resultOf(listed.carrier).tools).toEqual([
      {
        name: 'read_outline',
        description: 'Read the manuscript outline.',
        inputSchema: ALPHA_TOOL.parameters
      }
    ])
  })
})

describe('ACP MCP request metadata', () => {
  it.each([
    ['missing metadata', {}],
    ['missing protocol version', { _meta: { ...requestMetadata() } }],
    ['non-string protocol version', { _meta: requestMetadata({ [PROTOCOL_VERSION_KEY]: 7 }) }],
    ['missing client capabilities', { _meta: { ...requestMetadata() } }],
    ['invalid client capabilities', { _meta: requestMetadata({ [CLIENT_CAPABILITIES_KEY]: [] }) }],
    ['missing client info', { _meta: { ...requestMetadata() } }],
    ['invalid metadata object', { _meta: [] }],
    [
      'incomplete client info',
      { _meta: requestMetadata({ [CLIENT_INFO_KEY]: { name: 'test-client' } }) }
    ]
  ])('returns an inner invalid-params carrier for %s', async (label, params) => {
    const { bridge } = createBridge()
    const cleanParams = { ...(params as Record<string, unknown>) }
    if (label === 'missing protocol version') {
      const meta = { ...(cleanParams._meta as Record<string, unknown>) }
      delete meta[PROTOCOL_VERSION_KEY]
      cleanParams._meta = meta
    }
    if (label === 'missing client capabilities') {
      const meta = { ...(cleanParams._meta as Record<string, unknown>) }
      delete meta[CLIENT_CAPABILITIES_KEY]
      cleanParams._meta = meta
    }
    if (label === 'missing client info') {
      const meta = { ...(cleanParams._meta as Record<string, unknown>) }
      delete meta[CLIENT_INFO_KEY]
      cleanParams._meta = meta
    }

    const handled = await bridge.handleRequest(
      envelope(bridge, 'tools/list', cleanParams),
      undefined
    )
    expect(errorOf(handled.carrier).code).toBe(-32602)
  })

  it('returns UnsupportedProtocolVersion inside the MCP carrier', async () => {
    const { bridge } = createBridge()
    const handled = await bridge.handleRequest(
      envelope(bridge, 'server/discover', {
        _meta: requestMetadata({ [PROTOCOL_VERSION_KEY]: '2025-11-25' })
      }),
      undefined
    )

    expect(handled.carrier).toEqual({
      error: {
        code: -32022,
        message: 'Unsupported protocol version',
        data: {
          supported: [MCP_OVER_ACP_PROTOCOL_VERSION],
          requested: '2025-11-25'
        }
      }
    })
  })

  it('returns an inner method-not-found carrier for unsupported MCP methods', async () => {
    const { bridge } = createBridge()
    const handled = await bridge.handleRequest(
      envelope(bridge, 'tools/unknown', { _meta: requestMetadata() }),
      undefined
    )
    expect(handled.carrier).toEqual({
      error: {
        code: -32601,
        message: 'Method not found',
        data: { method: 'tools/unknown' }
      }
    })
  })
})

describe('ACP MCP tool calls', () => {
  it('passes the exact arguments and returns a complete structured result', async () => {
    const args = { limit: 12 }
    const response = successResponse()
    const onToolRequest = vi.fn(
      async (request: AcpToolRequest, _signal: AbortSignal): Promise<AcpToolResponse> => {
        expect(request).toEqual({
          toolCallId: TOOL_CALL_ID,
          toolName: 'read_outline',
          args,
          modelRequestId: MODEL_REQUEST_ID
        })
        expect(request.args).toBe(args)
        return response
      }
    )
    const { bridge } = createBridge({ onToolRequest })

    const handled = await bridge.handleRequest(
      toolCallMessage(bridge, 'read_outline', args),
      SESSION_ID
    )
    const result = expectCompleted(handled, response)
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([
      {
        type: 'text',
        text: JSON.stringify({ data: response.ok === true ? response.data : undefined })
      }
    ])
    const serialized = JSON.stringify(handled)
    expect(serialized).not.toContain('WritingSnapshot')
    expect(serialized).not.toContain('toolCallEventId')
    expect(onToolRequest).toHaveBeenCalledTimes(1)
  })

  it('marks a failed AgentToolResponse as isError without changing structuredContent', async () => {
    const response = failureResponse()
    const { bridge } = createBridge({ onToolRequest: async () => response })

    const handled = await bridge.handleRequest(
      toolCallMessage(bridge, 'read_outline', {}),
      SESSION_ID
    )
    const result = expectCompleted(handled, response)
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toEqual({
      error: response.ok === false ? response.error : undefined
    })
  })

  it('bounds the JSON text copy while keeping the full structured content', async () => {
    const response = successResponse({ data: { value: 'x'.repeat(100_000) } })
    const { bridge } = createBridge({ onToolRequest: async () => response })

    const handled = await bridge.handleRequest(
      toolCallMessage(bridge, 'read_outline', {}),
      SESSION_ID
    )
    const result = expectCompleted(handled, response)
    const content = result.content as Array<{ type: string; text: string }>
    expect(Buffer.byteLength(content[0]?.text ?? '', 'utf8')).toBeLessThanOrEqual(
      MCP_TOOL_RESULT_TEXT_BYTES
    )
    const parsed = JSON.parse(content[0]?.text ?? '') as {
      truncated: boolean
      originalBytes: number
      preview: string
    }
    expect(parsed.truncated).toBe(true)
    expect(parsed.originalBytes).toBeGreaterThan(MCP_TOOL_RESULT_TEXT_BYTES)
    expect(parsed.preview.length).toBeGreaterThan(0)
  })

  it('rejects unknown tools and invalid or missing sessions before running tools', async () => {
    const onToolRequest = vi.fn(async () => successResponse())
    const { bridge } = createBridge({ onToolRequest })

    const unknown = await bridge.handleRequest(
      toolCallMessage(bridge, 'missing_tool', {}),
      SESSION_ID
    )
    expect(unknown.carrier).toEqual({
      error: {
        code: -32602,
        message: 'Unknown tool',
        data: { name: 'missing_tool' }
      }
    })

    await expectBindingRejection(
      bridge.handleRequest(
        toolCallMessage(bridge, 'read_outline', {}, { sessionId: 'other-session' }),
        SESSION_ID
      ),
      -32602
    )
    await expectBindingRejection(
      bridge.handleRequest(
        envelope(bridge, 'tools/call', toolCallParams('read_outline', {}), {
          toolCallId: TOOL_CALL_ID
        }),
        SESSION_ID
      ),
      -32602
    )

    expect(onToolRequest).not.toHaveBeenCalled()
  })

  it('derives bounded correlation when the draft toolCallId is omitted', async () => {
    const response = successResponse()
    const onToolRequest = vi.fn(async () => response)
    const { bridge } = createBridge({ onToolRequest })

    const handled = await bridge.handleRequest(
      envelope(bridge, 'tools/call', toolCallParams('read_outline', {}), {
        sessionId: SESSION_ID
      }),
      SESSION_ID
    )

    expectCompleted(handled, response)
    expect(onToolRequest).toHaveBeenCalledWith(
      expect.objectContaining({ toolCallId: expect.stringMatching(/^mcp-[a-f0-9]{64}$/u) }),
      expect.any(AbortSignal)
    )
  })

  it('rejects oversized arguments and oversized results', async () => {
    const onToolRequest = vi.fn(async () => successResponse())
    const { bridge } = createBridge({ onToolRequest })

    const oversizedArgs = toolCallMessage(bridge, 'read_outline', {
      value: 'x'.repeat(AGENT_TOOL_ARGUMENT_BYTES)
    })
    await expectBindingRejection(bridge.handleRequest(oversizedArgs, SESSION_ID), -33000)
    expect(onToolRequest).not.toHaveBeenCalled()

    const oversizedResponse = successResponse({ data: { value: 'x'.repeat(300_000) } })
    const second = createBridge({ onToolRequest: async () => oversizedResponse })
    await expectBindingRejection(
      second.bridge.handleRequest(toolCallMessage(second.bridge, 'read_outline', {}), SESSION_ID),
      -33000
    )
  })

  it('rejects invalid envelopes with outer binding errors', async () => {
    const { bridge } = createBridge()

    await expectBindingRejection(
      bridge.handleRequest({ ...discoveryMessage(bridge), serverId: 'another-server' }, undefined),
      -33001
    )
    await expectBindingRejection(
      bridge.handleRequest(
        {
          serverId: bridge.serverId,
          method: 'server/discover',
          params: { _meta: requestMetadata() }
        },
        undefined
      ),
      -32602
    )
    await expectBindingRejection(
      bridge.handleRequest({ ...discoveryMessage(bridge), method: '' }, undefined),
      -32602
    )
    await expectBindingRejection(
      bridge.handleRequest({ ...discoveryMessage(bridge), params: [] }, undefined),
      -32602
    )
    await expectBindingRejection(
      bridge.handleRequest(
        {
          ...discoveryMessage(bridge),
          method: 'tools/call',
          params: toolCallParams('read_outline', {})
        },
        undefined
      ),
      -32602
    )
  })

  it('rejects a backend code of -32000 as an outer binding failure, not ACP auth', async () => {
    const failure = Object.assign(new Error('backend failed'), { code: -32000 })
    const secretArgument = 'never-log-this-argument'
    const { bridge, logger } = createBridge({
      onToolRequest: async () => {
        throw failure
      }
    })

    const error = await expectBindingRejection(
      bridge.handleRequest(
        toolCallMessage(bridge, 'read_outline', { secret: secretArgument }),
        SESSION_ID
      ),
      -33002
    )
    expect(error.cause).toBe(failure)
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: failure }),
      expect.any(String)
    )
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(secretArgument)
  })
})

describe('ACP MCP continuation handling', () => {
  it('runs authorize and apply before returning the result and only then updates state', async () => {
    const events: string[] = []
    const args = { message: 'hello' }
    const response = successResponse()
    const requests: AcpToolRequest[] = []
    let authorizedRequest:
      | Parameters<NonNullable<AcpMcpBridgeOptions['authorizeContinuation']>>[0]
      | undefined
    const onToolRequest = vi.fn(async (request: AcpToolRequest): Promise<AcpToolResponse> => {
      events.push('tool')
      requests.push(request)
      return response
    })
    const { bridge } = createBridge({
      onToolRequest,
      authorizeContinuation: async (request) => {
        events.push('authorize')
        authorizedRequest = request
        return continuationAuthorization()
      },
      applyContinuation: async (authorization) => {
        events.push('apply')
        expect(authorization.modelRequestId).toBe(NEXT_MODEL_REQUEST_ID)
      }
    })

    const handled = await bridge.handleRequest(
      toolCallMessage(bridge, 'read_outline', args),
      SESSION_ID
    )
    events.push('result')

    expect(events).toEqual(['tool', 'authorize', 'apply', 'result'])
    expect(requests[0]?.args).toBe(args)
    expect(authorizedRequest?.response).toBe(response)
    expect(authorizedRequest?.args).toBe(args)
    expect(handled.pauseForReview).toBeUndefined()
    expectCompleted(handled, response)
    expect(bridge.modelRequestId).toBe(NEXT_MODEL_REQUEST_ID)
    expect(bridge.authorizedTools).toEqual([BETA_TOOL])

    const listed = await bridge.handleRequest(listMessage(bridge), undefined)
    const tools = resultOf(listed.carrier).tools as Array<Record<string, unknown>>
    expect(tools.map((tool) => tool.name)).toEqual(['search_manuscript'])

    const secondRequest = vi.fn(
      async (_request: AcpToolRequest): Promise<AcpToolResponse> => successResponse()
    )
    const second = createBridge({
      tools: bridge.authorizedTools,
      modelRequestId: bridge.modelRequestId,
      onToolRequest: secondRequest,
      authorizeContinuation: async () => continuationAuthorization(),
      applyContinuation: async () => {}
    })
    await second.bridge.handleRequest(
      toolCallMessage(second.bridge, 'search_manuscript', { query: 'evidence' }),
      SESSION_ID
    )
    expect(secondRequest.mock.calls[0]?.[0]).toMatchObject({
      toolName: 'search_manuscript',
      modelRequestId: NEXT_MODEL_REQUEST_ID
    })
  })

  it('does not update tools or the model request when apply rejects', async () => {
    const failure = new Error('apply rejected')
    const { bridge, logger } = createBridge({
      onToolRequest: async () => successResponse(),
      authorizeContinuation: async () => continuationAuthorization(),
      applyContinuation: async () => {
        throw failure
      }
    })

    const error = await expectBindingRejection(
      bridge.handleRequest(toolCallMessage(bridge, 'read_outline', {}), SESSION_ID),
      -33002
    )
    expect(error.cause).toBe(failure)
    expect(bridge.modelRequestId).toBe(MODEL_REQUEST_ID)
    expect(bridge.authorizedTools).toEqual([ALPHA_TOOL])
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: failure }),
      expect.any(String)
    )
  })

  it('rejects a completed tool call when continuation hooks are absent', async () => {
    const { bridge } = createBridge({
      onToolRequest: async () => successResponse(),
      authorizeContinuation: undefined,
      applyContinuation: undefined
    })

    const error = await expectBindingRejection(
      bridge.handleRequest(toolCallMessage(bridge, 'read_outline', {}), SESSION_ID),
      -33002
    )
    expect(error.message).toContain('continuation')
  })

  it('pauses for review without authorizing or applying a continuation', async () => {
    const authorizeContinuation = vi.fn(async () => continuationAuthorization())
    const applyContinuation = vi.fn(async () => {})
    const { bridge } = createBridge({
      onToolRequest: async () => pauseResponse(),
      authorizeContinuation,
      applyContinuation
    })

    const handled = await bridge.handleRequest(
      toolCallMessage(bridge, 'read_outline', {}),
      SESSION_ID
    )

    expect(handled).toEqual({
      carrier: {
        error: {
          code: -32800,
          message: 'Cancelled',
          data: { reason: 'pause_for_review' }
        }
      },
      pauseForReview: true
    })
    expect(authorizeContinuation).not.toHaveBeenCalled()
    expect(applyContinuation).not.toHaveBeenCalled()
    expect(bridge.modelRequestId).toBe(MODEL_REQUEST_ID)
    expect(bridge.authorizedTools).toEqual([ALPHA_TOOL])

    const bare = createBridge({
      onToolRequest: async () => pauseResponse(),
      authorizeContinuation: undefined,
      applyContinuation: undefined
    })
    const bareHandled = await bare.bridge.handleRequest(
      toolCallMessage(bare.bridge, 'read_outline', {}),
      SESSION_ID
    )
    expect(bareHandled.pauseForReview).toBe(true)
  })
})

describe('ACP MCP request lifetime', () => {
  it('rejects a duplicate active request ID and allows reuse after completion', async () => {
    let startHandler!: () => void
    const started = new Promise<void>((resolve) => {
      startHandler = resolve
    })
    let releaseHandler!: (response: AcpToolResponse) => void
    const response = new Promise<AcpToolResponse>((resolve) => {
      releaseHandler = resolve
    })
    const { bridge } = createBridge({
      onToolRequest: async () => {
        startHandler()
        return await response
      },
      authorizeContinuation: async () =>
        continuationAuthorization({
          tools: [ALPHA_TOOL],
          modelRequestId: MODEL_REQUEST_ID
        })
    })
    const request = toolCallMessage(bridge, 'read_outline', {})

    const first = bridge.handleRequest(request, SESSION_ID)
    await started
    await expectBindingRejection(
      bridge.handleRequest(
        {
          ...toolCallMessage(bridge, 'read_outline', {}),
          requestId: request.requestId
        },
        SESSION_ID
      ),
      -32602
    )

    releaseHandler(successResponse())
    await first

    const repeated = await bridge.handleRequest({ ...request, toolCallId: 'call-2' }, SESSION_ID)
    expect(resultOf(repeated.carrier).resultType).toBe('complete')
  })

  it('bounds outstanding calls at the documented maximum', async () => {
    const resolvers: Array<(response: AcpToolResponse) => void> = []
    const onToolRequest = vi.fn(
      () =>
        new Promise<AcpToolResponse>((resolve) => {
          resolvers.push(resolve)
        })
    )
    const { bridge } = createBridge({ onToolRequest })

    const calls = Array.from({ length: MCP_MAX_OUTSTANDING_REQUESTS }, (_, index) =>
      bridge.handleRequest(
        toolCallMessage(
          bridge,
          'read_outline',
          {},
          { requestId: `capacity-${index}`, toolCallId: `call-${index}` }
        ),
        SESSION_ID
      )
    )
    expect(onToolRequest).toHaveBeenCalledTimes(MCP_MAX_OUTSTANDING_REQUESTS)
    await expectBindingRejection(
      bridge.handleRequest(
        toolCallMessage(
          bridge,
          'read_outline',
          {},
          { requestId: 'capacity-overflow', toolCallId: 'call-overflow' }
        ),
        SESSION_ID
      ),
      -33000
    )

    for (const resolve of resolvers) resolve(successResponse())
    await Promise.all(calls)

    const admittedPromise = bridge.handleRequest(
      toolCallMessage(
        bridge,
        'search_manuscript',
        { query: 'capacity' },
        { requestId: 'capacity-after-release', toolCallId: 'call-after-release' }
      ),
      SESSION_ID
    )
    const admittedResolver = resolvers[MCP_MAX_OUTSTANDING_REQUESTS]
    expect(admittedResolver).toBeDefined()
    admittedResolver?.(successResponse())
    const admitted = await admittedPromise
    expect(resultOf(admitted.carrier).resultType).toBe('complete')
  })

  it('aborts pending work from the parent signal and joins it on close', async () => {
    const parent = new AbortController()
    let handlerSignal: AbortSignal | undefined
    let startHandler!: () => void
    const started = new Promise<void>((resolve) => {
      startHandler = resolve
    })
    let releaseHandler!: (response: AcpToolResponse) => void
    const handler = new Promise<AcpToolResponse>((resolve) => {
      releaseHandler = resolve
    })
    const { bridge, logger } = createBridge({
      signal: parent.signal,
      onToolRequest: async (_request, signal) => {
        handlerSignal = signal
        startHandler()
        return await handler
      }
    })

    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(1)
    const call = bridge.handleRequest(toolCallMessage(bridge, 'read_outline', {}), SESSION_ID)
    await started

    parent.abort()
    expect(handlerSignal?.aborted).toBe(true)
    await expectBindingRejection(call, -32800)
    expect(bridge.closed).toBe(true)

    let closed = false
    const closing = bridge.close().then(() => {
      closed = true
    })
    await Promise.resolve()
    expect(closed).toBe(false)
    releaseHandler(successResponse())
    await closing
    expect(closed).toBe(true)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acp.mcp.request_failed_after_cancellation' }),
      expect.any(String)
    )
    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(0)
    await expectBindingRejection(bridge.handleRequest(discoveryMessage(bridge), undefined), -32800)
  })

  it('rejects new work on close and waits for pending handlers', async () => {
    let startHandler!: () => void
    const started = new Promise<void>((resolve) => {
      startHandler = resolve
    })
    let releaseHandler!: (response: AcpToolResponse) => void
    const handler = new Promise<AcpToolResponse>((resolve) => {
      releaseHandler = resolve
    })
    const { bridge } = createBridge({
      onToolRequest: async () => {
        startHandler()
        return await handler
      }
    })
    const call = bridge.handleRequest(toolCallMessage(bridge, 'read_outline', {}), SESSION_ID)
    await started

    let closed = false
    const closing = bridge.close().then(() => {
      closed = true
    })
    await expectBindingRejection(bridge.handleRequest(discoveryMessage(bridge), undefined), -33001)
    await expectBindingRejection(call, -32800)
    await Promise.resolve()
    expect(closed).toBe(false)

    releaseHandler(successResponse())
    await closing
    expect(closed).toBe(true)
  })

  it('joins work when a handler closes the bridge while starting', async () => {
    let bridgeRef: AcpMcpBridge | undefined
    let handlerSettled = false
    let closePromise: Promise<void> | undefined
    let closeSettled = false
    const { bridge } = createBridge({
      onToolRequest: async () => {
        const closing = bridgeRef?.close()
        if (closing !== undefined) {
          closePromise = closing.then(() => {
            closeSettled = true
          })
        }
        await new Promise<void>((resolve) => setImmediate(resolve))
        handlerSettled = true
        return successResponse()
      }
    })
    bridgeRef = bridge

    const call = bridge.handleRequest(toolCallMessage(bridge, 'read_outline', {}), SESSION_ID)
    await expectBindingRejection(call, -32800)
    expect(closePromise).toBeDefined()
    await Promise.resolve()
    expect(closeSettled).toBe(false)

    await closePromise
    expect(handlerSettled).toBe(true)
    expect(closeSettled).toBe(true)
  })
})
