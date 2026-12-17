import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { AcpTurnError, type AcpTurnErrorCode } from './errors'
import { runAcpTurn, type AcpTurnDependencies, type AcpTurnProcess, type AcpTurnRpc } from './turn'
import type {
  AcpContinuationAuthorization,
  AcpModelToolSpec,
  AcpToolResponse,
  AcpTurnLogger,
  AcpTurnOptions
} from './types'

function logger(): AcpTurnLogger {
  return { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as AcpTurnLogger
}

function configSetup(currentValue = 'plan') {
  return {
    sessionId: 'session-1',
    configOptions: [
      {
        type: 'select',
        id: 'mode',
        name: 'Mode',
        category: 'mode',
        currentValue,
        options: [
          { value: 'build', name: 'Build' },
          { value: 'plan', name: 'Plan' }
        ]
      }
    ]
  }
}

function constrainedConfigSetup(currentValue = 'writellm-plan') {
  const setup = configSetup(currentValue)
  const mode = setup.configOptions[0]
  if (mode === undefined) throw new Error('Mode fixture is missing')
  mode.options = [
    { value: 'writellm-plan', name: 'WriteLLM Plan' },
    { value: 'writellm-write', name: 'WriteLLM Write' }
  ]
  return setup
}

type Responder = (method: string, params: unknown) => unknown | Promise<unknown>

class FakeRpc implements AcpTurnRpc {
  readonly requests: Array<{ method: string; params: unknown }> = []
  readonly notifications: Array<{ method: string; params: unknown }> = []
  started = false
  closed = false
  incomingRequest: (method: string, params: unknown) => Promise<unknown> = async (method) => {
    throw new Error(`No incoming request handler for ${method}`)
  }
  incomingNotification: (method: string, params: unknown) => void | Promise<void> = () => {}

  constructor(private readonly responder: Responder) {}

  start(): void {
    this.started = true
  }

  async request<T>(method: string, params?: unknown): Promise<T> {
    this.requests.push({ method, params })
    return (await this.responder(method, params)) as T
  }

  async notify(method: string, params?: unknown): Promise<void> {
    this.notifications.push({ method, params })
  }

  close(): void {
    this.closed = true
  }
}

function world(responder?: Responder, preferredModeIds: readonly string[] = ['plan']) {
  const rpc = new FakeRpc(
    responder ??
      (async (method) => {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: {
              loadSession: true,
              mcpCapabilities: { acp: false },
              sessionCapabilities: { systemPrompt: {} }
            }
          }
        }
        if (method === 'session/new' || method === 'session/load') return configSetup()
        if (method === 'session/prompt') return { stopReason: 'end_turn' }
        return {}
      })
  )
  const child: AcpTurnProcess & { stopped: boolean } = {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    exit: Promise.resolve({ code: 0, signal: null }),
    stopped: false,
    async stop() {
      this.stopped = true
    }
  }
  const dependencies: AcpTurnDependencies = {
    preferredModeIds,
    launch: () => child,
    connect: (options) => {
      rpc.incomingRequest = options.onRequest
      rpc.incomingNotification = options.onNotification
      return rpc
    },
    promptTimeoutMs: 100,
    cancelGraceMs: 30
  }
  return { rpc, child, dependencies }
}

function options(overrides: Partial<AcpTurnOptions> = {}): AcpTurnOptions {
  return {
    harnessId: 'opencode',
    cwd: '/main-owned-project',
    prompt: 'Rewrite the selected paragraph.',
    logger: logger(),
    ...overrides
  }
}

async function expectCode(promise: Promise<unknown>, code: AcpTurnErrorCode): Promise<void> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(AcpTurnError)
    expect((error as AcpTurnError).code).toBe(code)
    return
  }
  throw new Error(`Expected ${code}`)
}

describe('ACP turn orchestration', () => {
  it('negotiates safe config mode and settles after events and cleanup', async () => {
    const { rpc, child, dependencies } = world(async (method) => {
      if (method === 'initialize') {
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            mcpCapabilities: { acp: false },
            sessionCapabilities: { systemPrompt: {} }
          }
        }
      }
      if (method === 'session/new') return configSetup('build')
      if (method === 'session/set_config_option') {
        return { configOptions: configSetup().configOptions }
      }
      if (method === 'session/prompt') {
        await rpc.incomingNotification('session/update', {
          sessionId: 'session-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Revised' }
          }
        })
        return { stopReason: 'end_turn' }
      }
      return {}
    })
    const events: unknown[] = []
    const result = await runAcpTurn(
      options({
        onEvent: (event) => {
          events.push(event)
        }
      }),
      dependencies
    )

    expect(result).toEqual({
      sessionId: 'session-1',
      stopReason: 'end_turn',
      transportMode: 'prompt-only'
    })
    expect(events).toEqual([{ type: 'text', text: 'Revised' }])
    expect(rpc.requests.map((request) => request.method)).toEqual([
      'initialize',
      'session/new',
      'session/set_config_option',
      'session/prompt'
    ])
    expect(rpc.requests[2]?.params).not.toHaveProperty('type')
    expect(rpc.closed).toBe(true)
    expect(child.stopped).toBe(true)
  })

  it('verifies the constrained Write profile before prompting a fresh session', async () => {
    let prompted = false
    const log = logger()
    const { rpc, dependencies } = world(
      async (method, params) => {
        if (method === 'initialize') return { protocolVersion: 1 }
        if (method === 'session/new') return constrainedConfigSetup('writellm-plan')
        if (method === 'session/set_config_option') {
          expect(params).toMatchObject({ configId: 'mode', value: 'writellm-write' })
          return { configOptions: constrainedConfigSetup('writellm-write').configOptions }
        }
        if (method === 'session/prompt') {
          prompted = true
          return { stopReason: 'end_turn' }
        }
        return {}
      },
      ['writellm-write']
    )

    await runAcpTurn(options({ interactionMode: 'write', logger: log }), dependencies)

    expect(prompted).toBe(true)
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'acp.turn.mode_verified',
        harnessId: 'opencode',
        interactionMode: 'write',
        nativeModeId: 'writellm-write',
        resumed: false
      }),
      'ACP interaction profile verified before prompt'
    )
    expect(rpc.requests.map((request) => request.method)).toEqual([
      'initialize',
      'session/new',
      'session/set_config_option',
      'session/prompt'
    ])
  })

  it('reselects and verifies Write after resuming a Plan session', async () => {
    let prompted = false
    const { rpc, dependencies } = world(
      async (method, params) => {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { resume: {} } }
          }
        }
        if (method === 'session/resume') {
          expect(params).toMatchObject({ sessionId: 'session-1' })
          return constrainedConfigSetup('writellm-plan')
        }
        if (method === 'session/set_config_option') {
          expect(params).toMatchObject({ configId: 'mode', value: 'writellm-write' })
          return { configOptions: constrainedConfigSetup('writellm-write').configOptions }
        }
        if (method === 'session/prompt') {
          prompted = true
          return { stopReason: 'end_turn' }
        }
        return {}
      },
      ['writellm-write']
    )

    const result = await runAcpTurn(
      options({ sessionId: 'session-1', interactionMode: 'write' }),
      dependencies
    )

    expect(result.sessionId).toBe('session-1')
    expect(prompted).toBe(true)
    expect(rpc.requests.map((request) => request.method)).toEqual([
      'initialize',
      'session/resume',
      'session/set_config_option',
      'session/prompt'
    ])
  })

  it('rejects an unconfirmed profile response without prompting', async () => {
    const { rpc, dependencies } = world(
      async (method) => {
        if (method === 'initialize') return { protocolVersion: 1 }
        if (method === 'session/new') return constrainedConfigSetup('writellm-plan')
        if (method === 'session/set_config_option') {
          return { configOptions: constrainedConfigSetup('writellm-plan').configOptions }
        }
        if (method === 'session/prompt') return { stopReason: 'end_turn' }
        return {}
      },
      ['writellm-write']
    )

    await expectCode(
      runAcpTurn(options({ interactionMode: 'write' }), dependencies),
      'ACP_SAFE_MODE_UNAVAILABLE'
    )
    expect(rpc.requests.map((request) => request.method)).toEqual([
      'initialize',
      'session/new',
      'session/set_config_option'
    ])
  })

  it('delivers the separate initial system prompt and suppresses load replay', async () => {
    const { rpc, dependencies } = world(async (method) => {
      if (method === 'initialize') {
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            mcpCapabilities: { acp: false },
            sessionCapabilities: { systemPrompt: {} }
          }
        }
      }
      if (method === 'session/load') {
        await rpc.incomingNotification('session/update', {
          sessionId: 'stored-session',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'historical' }
          }
        })
        return { ...configSetup(), sessionId: 'stored-session' }
      }
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
      return {}
    })
    const events: unknown[] = []
    await runAcpTurn(
      options({
        sessionId: 'stored-session',
        systemPrompt: 'Trusted writing rules',
        onEvent: (event) => {
          events.push(event)
        }
      }),
      dependencies
    )

    expect(events).toEqual([])
    const load = rpc.requests.find((request) => request.method === 'session/load')
    expect(load?.params).toMatchObject({
      sessionId: 'stored-session',
      systemPrompt: {
        mode: 'append',
        content: [{ type: 'text', text: 'Trusted writing rules' }]
      }
    })
  })

  it('uses prompt-only mode when MCP is unavailable and tools are optional', async () => {
    const { rpc, dependencies } = world()
    const onToolRequest = vi.fn()
    const result = await runAcpTurn(
      options({
        tools: [{ name: 'read_section', description: 'Read', parameters: { type: 'object' } }],
        onToolRequest,
        authorizeContinuation: vi.fn()
      }),
      dependencies
    )

    expect(result.transportMode).toBe('prompt-only')
    expect(onToolRequest).not.toHaveBeenCalled()
    expect(rpc.requests.find((request) => request.method === 'session/new')?.params).toMatchObject({
      mcpServers: []
    })
  })

  it('fails required-tool setup when MCP is unavailable and still cleans up', async () => {
    const { rpc, child, dependencies } = world()
    await expectCode(
      runAcpTurn(
        options({
          requireTools: true,
          tools: [{ name: 'read_section', description: 'Read', parameters: { type: 'object' } }],
          onToolRequest: vi.fn(),
          authorizeContinuation: vi.fn()
        }),
        dependencies
      ),
      'ACP_MCP_UNSUPPORTED'
    )

    expect(rpc.requests.map((request) => request.method)).toEqual(['initialize'])
    expect(rpc.closed).toBe(true)
    expect(child.stopped).toBe(true)
  })

  it('fails closed when the initial system prompt cannot be delivered', async () => {
    const { child, dependencies } = world(async (method) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      return {}
    })
    await expectCode(
      runAcpTurn(options({ systemPrompt: 'Required instructions' }), dependencies),
      'ACP_SYSTEM_PROMPT_UNSUPPORTED'
    )
    expect(child.stopped).toBe(true)
  })

  it('rejects permission escalation without executing a display event', async () => {
    const { rpc, dependencies } = world(async (method) => {
      if (method === 'initialize') {
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            mcpCapabilities: { acp: false },
            sessionCapabilities: { systemPrompt: {} }
          }
        }
      }
      if (method === 'session/new') return configSetup()
      if (method === 'session/prompt') {
        const response = await rpc.incomingRequest('session/request_permission', {
          sessionId: 'session-1',
          toolCall: { toolCallId: 'display-only', title: 'Edit' },
          options: [
            { optionId: 'allow', kind: 'allow_once' },
            { optionId: 'reject', kind: 'reject_once' }
          ]
        })
        expect(response).toEqual({ outcome: { outcome: 'selected', optionId: 'reject' } })
        return { stopReason: 'end_turn' }
      }
      return {}
    })
    await runAcpTurn(options(), dependencies)
  })

  it('advertises only form elicitation and returns an accepted typed answer', async () => {
    let clientCapabilities: unknown
    const onElicitation = vi.fn(async () => ({
      action: 'accept' as const,
      content: { answer: 'ok' }
    }))
    const { rpc, dependencies } = world(async (method, params) => {
      if (method === 'initialize') {
        clientCapabilities = (params as { clientCapabilities: unknown }).clientCapabilities
        return {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { systemPrompt: {} } }
        }
      }
      if (method === 'session/new') return configSetup()
      if (method === 'session/prompt') {
        const response = await rpc.incomingRequest('elicitation/create', {
          sessionId: 'session-1',
          mode: 'form',
          message: 'Provide one answer',
          requestedSchema: {
            type: 'object',
            properties: { answer: { type: 'string' } },
            required: ['answer']
          }
        })
        expect(response).toEqual({ action: 'accept', content: { answer: 'ok' } })
        return { stopReason: 'end_turn' }
      }
      return {}
    })

    await runAcpTurn(options({ onElicitation }), dependencies)

    expect(clientCapabilities).toMatchObject({ elicitation: { form: {} } })
    expect(clientCapabilities).not.toHaveProperty('elicitation.url')
    expect(onElicitation).toHaveBeenCalledOnce()
  })

  it('cancels the prompt and owns complete settlement cleanup', async () => {
    const { rpc, child, dependencies } = world(async (method) => {
      if (method === 'initialize') {
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            mcpCapabilities: { acp: false },
            sessionCapabilities: { systemPrompt: {} }
          }
        }
      }
      if (method === 'session/new') return configSetup()
      if (method === 'session/prompt') {
        return await new Promise((resolve) =>
          setTimeout(() => resolve({ stopReason: 'cancelled' }), 15)
        )
      }
      return {}
    })
    const controller = new AbortController()
    const completion = runAcpTurn(options({ signal: controller.signal }), dependencies)
    setTimeout(() => controller.abort(), 2)
    const result = await completion

    expect(result).toEqual({
      sessionId: 'session-1',
      stopReason: 'cancelled',
      transportMode: 'prompt-only'
    })
    expect(rpc.notifications).toContainEqual({
      method: 'session/cancel',
      params: { sessionId: 'session-1' }
    })
    expect(rpc.closed).toBe(true)
    expect(child.stopped).toBe(true)
  })

  it('rejects a session without a documented safe mode before prompting', async () => {
    const { rpc, child, dependencies } = world(async (method) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      if (method === 'session/new') return { sessionId: 'session-1' }
      return {}
    })
    await expectCode(runAcpTurn(options(), dependencies), 'ACP_SAFE_MODE_UNAVAILABLE')
    expect(rpc.requests.map((request) => request.method)).toEqual(['initialize', 'session/new'])
    expect(child.stopped).toBe(true)
  })

  it('stops a live child before awaiting its exit after a setup failure', async () => {
    let resolveExit!: (value: { code: number; signal: null }) => void
    const child: AcpTurnProcess & { stopped: boolean } = {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      exit: new Promise((resolve) => {
        resolveExit = resolve
      }),
      stopped: false,
      async stop() {
        this.stopped = true
        resolveExit({ code: 0, signal: null })
      }
    }
    const rpc = new FakeRpc(async (method) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      if (method === 'session/new') return { sessionId: 'session-1' }
      return {}
    })
    const dependencies: AcpTurnDependencies = {
      preferredModeIds: ['plan'],
      launch: () => child,
      connect: () => rpc
    }

    await expectCode(runAcpTurn(options(), dependencies), 'ACP_SAFE_MODE_UNAVAILABLE')
    expect(child.stopped).toBe(true)
    expect(rpc.closed).toBe(true)
  })

  it('declares the stdio MCP helper and closes its binding and host', async () => {
    const close = vi.fn(async () => {})
    const host = {
      declaration: {
        name: 'writellm',
        command: '/electron',
        args: ['/bundled-helper'],
        env: [{ name: 'WRITELLM_MCP_STDIO_TOKEN', value: 'secret' }]
      },
      ready: Promise.resolve(true),
      failure: undefined,
      closed: false,
      close
    }
    let declaration: unknown
    const { child, dependencies } = world(async (method, params) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      if (method === 'session/new') {
        declaration = (params as { mcpServers: unknown }).mcpServers
        return configSetup()
      }
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
      return {}
    })
    dependencies.createStdioHost = (options) => {
      options.onChannel({
        input: new PassThrough(),
        output: new PassThrough(),
        closed: Promise.resolve()
      })
      return host
    }

    const result = await runAcpTurn(
      options({
        tools: [toolSpec()],
        requireTools: true,
        onToolRequest: vi.fn(),
        authorizeContinuation: vi.fn()
      }),
      dependencies
    )

    expect(result.transportMode).toBe('mcp-stdio')
    expect(declaration).toEqual([host.declaration])
    expect(close).toHaveBeenCalledOnce()
    expect(child.stopped).toBe(true)
  })

  it('executes a typed stdio MCP call and authorizes its continuation', async () => {
    const tools = [toolSpec()]
    const response = toolResponse('continue')
    const onToolRequest = vi.fn(async () => response)
    const authorizeContinuation = vi.fn(
      async (): Promise<AcpContinuationAuthorization> => ({
        modelRequestId: 'model-2',
        systemPrompt: 'Rules',
        activeToolGroups: [],
        runtimeMessageBudgetTokens: 1_000,
        tools
      })
    )
    const close = vi.fn(async () => {})
    const host = {
      declaration: { name: 'writellm', command: '/electron', args: [], env: [] },
      ready: Promise.resolve(true),
      failure: undefined,
      closed: false,
      close
    }
    const input = new PassThrough()
    const output = new PassThrough()
    const responses: unknown[] = []
    const waiting: Array<(value: unknown) => void> = []
    let buffered = ''
    output.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8')
      while (buffered.includes('\n')) {
        const index = buffered.indexOf('\n')
        const value = JSON.parse(buffered.slice(0, index))
        buffered = buffered.slice(index + 1)
        const resolve = waiting.shift()
        if (resolve === undefined) responses.push(value)
        else resolve(value)
      }
    })
    const nextResponse = (): Promise<unknown> => {
      const value = responses.shift()
      if (value !== undefined) return Promise.resolve(value)
      return new Promise((resolve) => waiting.push(resolve))
    }
    const { dependencies } = world(async (method) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      if (method === 'session/new') return configSetup()
      if (method === 'session/prompt') {
        input.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-06-18',
              capabilities: {},
              clientInfo: { name: 'fixture', version: '1' }
            }
          })}\n`
        )
        expect(await nextResponse()).toMatchObject({
          id: 1,
          result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
        })
        input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
        input.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'read_section', arguments: {} }
          })}\n`
        )
        expect(await nextResponse()).toMatchObject({
          id: 2,
          result: { structuredContent: { data: response.ok === true ? response.data : undefined } }
        })
        return { stopReason: 'end_turn' }
      }
      return {}
    })
    dependencies.createStdioHost = (options) => {
      options.onChannel({ input, output, closed: Promise.resolve() })
      return host
    }

    const result = await runAcpTurn(
      options({
        continuationSystemPrompt: 'Rules',
        modelRequestId: 'model-1',
        runtimeMessageBudgetTokens: 1_000,
        tools,
        requireTools: true,
        onToolRequest,
        authorizeContinuation
      }),
      dependencies
    )

    expect(result.transportMode).toBe('mcp-stdio')
    expect(onToolRequest).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: 'read_section', modelRequestId: 'model-1' }),
      expect.any(AbortSignal)
    )
    expect(authorizeContinuation).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it('applies model then effort before prompting and revalidates safe mode', async () => {
    let nativeOptions = [
      ...configSetup().configOptions,
      {
        type: 'select',
        id: 'model',
        name: 'Model',
        category: 'model',
        currentValue: 'model-a',
        options: [
          { value: 'model-a', name: 'Model A' },
          { value: 'model-b', name: 'Model B' }
        ]
      },
      {
        type: 'select',
        id: 'effort',
        name: 'Reasoning',
        category: 'thought_level',
        currentValue: 'low',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' }
        ]
      }
    ]
    const { rpc, dependencies } = world(async (method, params) => {
      if (method === 'initialize') {
        return {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { systemPrompt: {} } }
        }
      }
      if (method === 'session/new') {
        await rpc.incomingNotification('session/update', {
          sessionId: 'session-1',
          update: { sessionUpdate: 'config_option_update', configOptions: nativeOptions }
        })
        return { sessionId: 'session-1', configOptions: nativeOptions }
      }
      if (method === 'session/set_config_option') {
        const assignment = params as { configId: string; value: string }
        nativeOptions = nativeOptions.map((option) =>
          option.id === assignment.configId ? { ...option, currentValue: assignment.value } : option
        )
        return { configOptions: nativeOptions }
      }
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
      return {}
    })

    await runAcpTurn(
      options({
        model: {
          method: 'config',
          model: { configId: 'model', value: 'model-b' },
          effort: { configId: 'effort', value: 'high' }
        }
      }),
      dependencies
    )

    expect(rpc.requests.map((request) => request.method)).toEqual([
      'initialize',
      'session/new',
      'session/set_config_option',
      'session/set_config_option',
      'session/prompt'
    ])
    expect(rpc.requests[2]?.params).toMatchObject({ configId: 'model', value: 'model-b' })
    expect(rpc.requests[3]?.params).toMatchObject({ configId: 'effort', value: 'high' })
  })

  it('rejects an externally changed model during the prompt', async () => {
    const nativeOptions = [
      ...configSetup().configOptions,
      {
        type: 'select',
        id: 'model',
        name: 'Model',
        category: 'model',
        currentValue: 'model-b',
        options: [
          { value: 'model-a', name: 'Model A' },
          { value: 'model-b', name: 'Model B' }
        ]
      }
    ]
    const { rpc, child, dependencies } = world(async (method) => {
      if (method === 'initialize') {
        return {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { systemPrompt: {} } }
        }
      }
      if (method === 'session/new') return { sessionId: 'session-1', configOptions: nativeOptions }
      if (method === 'session/prompt') {
        await rpc.incomingNotification('session/update', {
          sessionId: 'session-1',
          update: {
            sessionUpdate: 'config_option_update',
            configOptions: nativeOptions.map((option) =>
              option.id === 'model' ? { ...option, currentValue: 'model-a' } : option
            )
          }
        })
        return { stopReason: 'end_turn' }
      }
      return {}
    })

    await expectCode(
      runAcpTurn(
        options({
          model: { method: 'config', model: { configId: 'model', value: 'model-b' } }
        }),
        dependencies
      ),
      'ACP_MODEL_SELECTION_CHANGED'
    )
    expect(child.stopped).toBe(true)
  })

  it('serves exact MCP tools and applies an unchanged authorized continuation', async () => {
    const tools = [toolSpec()]
    const response = toolResponse('continue')
    const onToolRequest = vi.fn(async () => response)
    const authorization: AcpContinuationAuthorization = {
      modelRequestId: 'model-2',
      systemPrompt: 'Rules',
      activeToolGroups: [],
      runtimeMessageBudgetTokens: 1_000,
      tools
    }
    const authorizeContinuation = vi.fn(async () => authorization)
    let serverId = ''
    let listed: unknown
    const { rpc, child, dependencies } = world(async (method, params) => {
      if (method === 'initialize') return mcpInitialize()
      if (method === 'session/new') {
        serverId = sessionServerId(params)
        listed = await rpc.incomingRequest(
          'mcp/message',
          mcpEnvelope(serverId, 'list-1', 'tools/list', mcpMetadata())
        )
        return configSetup()
      }
      if (method === 'session/prompt') {
        const called = await rpc.incomingRequest(
          'mcp/message',
          mcpEnvelope(
            serverId,
            'call-1',
            'tools/call',
            {
              name: 'read_section',
              arguments: { sectionId: 'section-1' },
              ...mcpMetadata()
            },
            {
              sessionId: 'session-1',
              toolCallId: 'tool-1'
            }
          )
        )
        expect(called).toMatchObject({
          result: {
            resultType: 'complete',
            structuredContent: { data: response.ok === true ? response.data : undefined },
            isError: false
          }
        })
        return { stopReason: 'end_turn' }
      }
      return {}
    })
    const result = await runAcpTurn(
      options({
        systemPrompt: 'Rules',
        modelRequestId: 'model-1',
        runtimeMessageBudgetTokens: 1_000,
        activeToolGroups: [],
        tools,
        requireTools: true,
        onToolRequest,
        authorizeContinuation
      }),
      dependencies
    )

    expect(result.transportMode).toBe('mcp-over-acp')
    expect(listed).toMatchObject({
      result: {
        tools: [
          { name: 'read_section', description: 'Read section', inputSchema: tools[0]?.parameters }
        ]
      }
    })
    expect(onToolRequest).toHaveBeenCalledWith(
      {
        toolCallId: 'tool-1',
        toolName: 'read_section',
        args: { sectionId: 'section-1' },
        modelRequestId: 'model-1'
      },
      expect.any(AbortSignal)
    )
    expect(authorizeContinuation).toHaveBeenCalledWith(
      {
        toolCallId: 'tool-1',
        toolName: 'read_section',
        args: { sectionId: 'section-1' },
        modelRequestId: 'model-1',
        response
      },
      expect.any(AbortSignal)
    )
    expect(child.stopped).toBe(true)
  })

  it('does not report success for an unapplied continuation tool change', async () => {
    const tools = [toolSpec()]
    const authorizeContinuation = vi.fn(
      async (): Promise<AcpContinuationAuthorization> => ({
        modelRequestId: 'model-2',
        systemPrompt: 'Rules',
        activeToolGroups: [],
        runtimeMessageBudgetTokens: 1_000,
        tools: []
      })
    )
    let serverId = ''
    let toolError: unknown
    const { rpc, child, dependencies } = world(async (method, params) => {
      if (method === 'initialize') return mcpInitialize()
      if (method === 'session/new') {
        serverId = sessionServerId(params)
        return configSetup()
      }
      if (method === 'session/prompt') {
        try {
          await rpc.incomingRequest(
            'mcp/message',
            mcpEnvelope(
              serverId,
              'call-change',
              'tools/call',
              { name: 'read_section', arguments: {}, ...mcpMetadata() },
              { sessionId: 'session-1', toolCallId: 'change-tool' }
            )
          )
        } catch (error) {
          toolError = error
        }
        return { stopReason: 'end_turn' }
      }
      return {}
    })
    await expectCode(
      runAcpTurn(
        options({
          systemPrompt: 'Rules',
          runtimeMessageBudgetTokens: 1_000,
          tools,
          requireTools: true,
          onToolRequest: async () => toolResponse('continue'),
          authorizeContinuation
        }),
        dependencies
      ),
      'ACP_CONTINUATION_UNSUPPORTED'
    )

    expect(toolError).toMatchObject({ code: -33002 })
    expect(child.stopped).toBe(true)
  })

  it('stops after pause_for_review without another model call', async () => {
    const tools = [toolSpec()]
    const authorizeContinuation = vi.fn()
    let serverId = ''
    let promptCount = 0
    const { rpc, child, dependencies } = world(async (method, params) => {
      if (method === 'initialize') return mcpInitialize()
      if (method === 'session/new') {
        serverId = sessionServerId(params)
        return configSetup()
      }
      if (method === 'session/prompt') {
        promptCount += 1
        await rpc.incomingRequest(
          'mcp/message',
          mcpEnvelope(
            serverId,
            'call-review',
            'tools/call',
            {
              name: 'read_section',
              arguments: {},
              ...mcpMetadata()
            },
            {
              sessionId: 'session-1',
              toolCallId: 'review-tool'
            }
          )
        )
        return { stopReason: 'end_turn' }
      }
      return {}
    })
    const result = await runAcpTurn(
      options({
        systemPrompt: 'Rules',
        runtimeMessageBudgetTokens: 1_000,
        tools,
        requireTools: true,
        onToolRequest: async () => toolResponse('pause_for_review'),
        authorizeContinuation
      }),
      dependencies
    )

    expect(result).toEqual({
      sessionId: 'session-1',
      stopReason: 'cancelled',
      transportMode: 'mcp-over-acp'
    })
    expect(authorizeContinuation).not.toHaveBeenCalled()
    expect(promptCount).toBe(1)
    expect(rpc.closed).toBe(true)
    expect(child.stopped).toBe(true)
  })
  it('fails a required-tool turn after permission rejection instead of accepting tool prose', async () => {
    const tools = [toolSpec()]
    const onToolRequest = vi.fn()
    const authorizeContinuation = vi.fn()
    const { rpc, child, dependencies } = world(async (method, params) => {
      if (method === 'initialize') return mcpInitialize()
      if (method === 'session/new') {
        expect(sessionServerId(params)).toBeTruthy()
        return configSetup()
      }
      if (method === 'session/prompt') {
        const response = await rpc.incomingRequest('session/request_permission', {
          sessionId: 'session-1',
          toolCall: {
            toolCallId: 'display-tool',
            title: 'writellm: read_section',
            kind: 'execute'
          },
          options: [
            { optionId: 'allow', kind: 'allow_once' },
            { optionId: 'reject', kind: 'reject_once' }
          ]
        })
        expect(response).toEqual({ outcome: { outcome: 'selected', optionId: 'reject' } })
        return { stopReason: 'end_turn' }
      }
      return {}
    })
    await expectCode(
      runAcpTurn(
        options({
          systemPrompt: 'Rules',
          runtimeMessageBudgetTokens: 1_000,
          tools,
          requireTools: true,
          onToolRequest,
          authorizeContinuation
        }),
        dependencies
      ),
      'ACP_PERMISSION_DENIED'
    )

    expect(onToolRequest).not.toHaveBeenCalled()
    expect(authorizeContinuation).not.toHaveBeenCalled()
    expect(child.stopped).toBe(true)
  })
  it('stops instead of settling successfully after an event publication failure', async () => {
    const { rpc, child, dependencies } = world(async (method) => {
      if (method === 'initialize') return mcpInitialize()
      if (method === 'session/new') return configSetup()
      if (method === 'session/prompt') {
        await rpc.incomingNotification('session/update', {
          sessionId: 'session-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'unpublishable' }
          }
        })
        return { stopReason: 'end_turn' }
      }
      return {}
    })
    await expectCode(
      runAcpTurn(
        options({
          onEvent: () => {
            throw new Error('Publication failed')
          }
        }),
        dependencies
      ),
      'ACP_TRANSPORT_FAILED'
    )

    expect(rpc.closed).toBe(true)
    expect(child.stopped).toBe(true)
  })

  it('preserves the original spawn failure over a later stdio error', async () => {
    const spawnError = Object.assign(new Error('spawn codex-acp ENOENT'), { code: 'ENOENT' })
    const child: AcpTurnProcess & { stopped: boolean } = {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      exit: Promise.resolve({ code: null, signal: null, spawnError }),
      stopped: false,
      async stop() {
        this.stopped = true
      }
    }
    const rpc = new FakeRpc(async () => {
      throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
    })
    const dependencies: AcpTurnDependencies = {
      preferredModeIds: ['read-only'],
      launch: () => child,
      connect: () => rpc
    }

    try {
      await runAcpTurn(options({ harnessId: 'codex' }), dependencies)
      throw new Error('Expected launch failure')
    } catch (error) {
      expect(error).toBeInstanceOf(AcpTurnError)
      expect((error as AcpTurnError).code).toBe('ACP_LAUNCH_FAILED')
      expect((error as AcpTurnError).message).toContain('installation and PATH')
      expect((error as AcpTurnError).cause).toBe(spawnError)
    }
    expect(rpc.closed).toBe(true)
    expect(child.stopped).toBe(true)
  })
})

function toolSpec(): AcpModelToolSpec {
  return {
    name: 'read_section',
    description: 'Read section',
    parameters: { type: 'object', properties: {}, additionalProperties: false }
  }
}

function toolResponse(continuation: 'continue' | 'pause_for_review'): AcpToolResponse {
  return {
    type: 'tool_response',
    schemaVersion: 2,
    requestId: '33333333-3333-4333-8333-333333333333',
    projectSessionId: '44444444-4444-4444-8444-444444444444',
    agentSessionId: '55555555-5555-4555-8555-555555555555',
    agentRunId: '66666666-6666-4666-8666-666666666666',
    toolCallId: 'tool-1',
    modelRequestId: 'model-1',
    ok: true,
    toolName: 'read_section',
    data: { continuation, value: 'exact-result' }
  } as unknown as AcpToolResponse
}

function mcpInitialize() {
  return {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      mcpCapabilities: { acp: true },
      sessionCapabilities: { systemPrompt: {} }
    }
  }
}

function mcpMetadata() {
  return {
    _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientCapabilities': {},
      'io.modelcontextprotocol/clientInfo': { name: 'fake-agent', version: '1' }
    }
  }
}

function sessionServerId(params: unknown): string {
  const serverId = (params as { mcpServers: Array<{ serverId?: string }> }).mcpServers[0]?.serverId
  if (serverId === undefined) throw new Error('Missing MCP server declaration')
  return serverId
}

function mcpEnvelope(
  serverId: string,
  requestId: string,
  method: string,
  params: Record<string, unknown>,
  attribution: { sessionId?: string; toolCallId?: string } = {}
) {
  return { serverId, requestId, method, params, ...attribution }
}
