import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import {
  runAcpModelDiscovery,
  type AcpModelDiscoveryDependencies,
  type AcpModelDiscoveryOptions
} from './discovery'
import { AcpTurnError } from './errors'
import type { AcpTurnProcess, AcpTurnRpc } from './turn'
import type { AcpTurnLogger } from './types'

type Responder = (method: string, params: unknown) => unknown | Promise<unknown>

class FakeRpc implements AcpTurnRpc {
  readonly requests: Array<{ method: string; params: unknown }> = []
  readonly notifications: Array<{ method: string; params: unknown }> = []
  closed = false

  constructor(private readonly responder: Responder) {}
  start(): void {}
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

function logger(): AcpTurnLogger {
  return { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as AcpTurnLogger
}

function options(overrides: Partial<AcpModelDiscoveryOptions> = {}): AcpModelDiscoveryOptions {
  return {
    harnessId: 'opencode',
    cwd: '/main-owned-project',
    logger: logger(),
    ...overrides
  }
}

function world(responder: Responder, deferExitUntilStop = false) {
  const rpc = new FakeRpc(responder)
  let resolveExit: ((value: { code: number; signal: null }) => void) | undefined
  const child: AcpTurnProcess & { stopped: boolean } = {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    exit: deferExitUntilStop
      ? new Promise((resolve) => {
          resolveExit = resolve
        })
      : Promise.resolve({ code: 0, signal: null }),
    stopped: false,
    async stop() {
      this.stopped = true
      resolveExit?.({ code: 0, signal: null })
    }
  }
  const dependencies: AcpModelDiscoveryDependencies = {
    launch: () => child,
    connect: () => rpc,
    initializeTimeoutMs: 50,
    sessionTimeoutMs: 50
  }
  return { rpc, child, dependencies }
}

const configSetup = {
  sessionId: 'native-session',
  configOptions: [
    {
      type: 'select',
      id: 'model-selector',
      name: 'Model',
      category: 'model',
      currentValue: 'model-b',
      options: [
        { value: 'model-a', name: 'Model A' },
        { value: 'model-b', name: 'Model B', description: 'Selected model' }
      ]
    },
    {
      type: 'select',
      id: 'effort-selector',
      name: 'Reasoning',
      category: 'thought_level',
      currentValue: 'high',
      options: [
        {
          group: 'levels',
          name: 'Levels',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'high', name: 'High' }
          ]
        }
      ]
    }
  ]
}

describe('ACP native model discovery', () => {
  it('prefers config model and effort options without prompting', async () => {
    const { rpc, child, dependencies } = world(async (method) => {
      if (method === 'initialize') {
        return { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } }
      }
      if (method === 'session/new') return configSetup
      if (method === 'session/close') return {}
      throw new Error(`Unexpected ${method}`)
    })

    const catalog = await runAcpModelDiscovery(options(), dependencies)

    expect(catalog).toEqual({
      agent: 'opencode',
      method: 'config',
      models: [
        { id: 'model-a', name: 'Model A' },
        { id: 'model-b', name: 'Model B', description: 'Selected model' }
      ],
      effortOptions: [
        { id: 'low', name: 'Low' },
        { id: 'high', name: 'High' }
      ],
      current: {
        method: 'config',
        model: { configId: 'model-selector', value: 'model-b' },
        effort: { configId: 'effort-selector', value: 'high' }
      }
    })
    expect(rpc.requests.map((request) => request.method)).toEqual([
      'initialize',
      'session/new',
      'session/close'
    ])
    expect(rpc.closed).toBe(true)
    expect(child.stopped).toBe(true)
  })

  it('selects the saved model before deriving its different effort options', async () => {
    const initial = configSetup.configOptions.map((option) =>
      option.id === 'model-selector' ? { ...option, currentValue: 'model-a' } : option
    )
    const { rpc, dependencies } = world(async (method, params) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      if (method === 'session/new') return { sessionId: 'native-session', configOptions: initial }
      if (method === 'session/set_config_option') {
        expect(params).toMatchObject({ configId: 'model-selector', value: 'model-b' })
        return {
          configOptions: [
            { ...initial[0], currentValue: 'model-b' },
            {
              ...initial[1],
              currentValue: 'medium',
              options: [
                { value: 'medium', name: 'Medium' },
                { value: 'max', name: 'Maximum' }
              ]
            }
          ]
        }
      }
      throw new Error(`Unexpected ${method}`)
    })

    const catalog = await runAcpModelDiscovery(
      options({ preferredModelValue: 'model-b' }),
      dependencies
    )

    expect(catalog.method).toBe('config')
    expect(catalog.current).toMatchObject({
      model: { value: 'model-b' },
      effort: { value: 'medium' }
    })
    expect(catalog.effortOptions).toEqual([
      { id: 'medium', name: 'Medium' },
      { id: 'max', name: 'Maximum' }
    ])
    expect(rpc.requests.map((request) => request.method)).toEqual([
      'initialize',
      'session/new',
      'session/set_config_option'
    ])
  })

  it('uses adapter-advertised legacy models and resume without replaying history', async () => {
    const { rpc, dependencies } = world(async (method) => {
      if (method === 'initialize') {
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: false,
            sessionCapabilities: { resume: {}, close: {} }
          }
        }
      }
      if (method === 'session/resume') {
        return {
          models: {
            currentModelId: 'legacy-b',
            availableModels: [
              { modelId: 'legacy-a', name: 'Legacy A' },
              { modelId: 'legacy-b', name: 'Legacy B' }
            ]
          }
        }
      }
      throw new Error(`Unexpected ${method}`)
    })

    const catalog = await runAcpModelDiscovery(
      options({ harnessId: 'codex', sessionId: 'stored-native-session' }),
      dependencies
    )

    expect(catalog.method).toBe('model')
    expect(catalog.current).toEqual({ method: 'model', modelId: 'legacy-b' })
    expect(catalog.models).toHaveLength(2)
    expect(rpc.requests.map((request) => request.method)).toEqual(['initialize', 'session/resume'])
  })

  it('preserves a stale native current value for picker recovery', async () => {
    const { dependencies } = world(async (method) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      if (method === 'session/new') {
        const model = configSetup.configOptions[0]
        return {
          sessionId: 'native-session',
          configOptions: [{ ...model, currentValue: 'removed-model' }, configSetup.configOptions[1]]
        }
      }
      throw new Error(`Unexpected ${method}`)
    })

    const catalog = await runAcpModelDiscovery(options(), dependencies)
    expect(catalog.current).toMatchObject({
      model: { configId: 'model-selector', value: 'removed-model' }
    })
  })

  it('fails closed without a model catalog and stops before awaiting exit', async () => {
    const { child, dependencies } = world(async (method) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      if (method === 'session/new') return { sessionId: 'native-session' }
      throw new Error(`Unexpected ${method}`)
    }, true)

    const completion = runAcpModelDiscovery(options(), dependencies)
    await expect(completion).rejects.toMatchObject({
      name: 'AcpTurnError',
      code: 'ACP_MODEL_UNAVAILABLE'
    })
    expect(child.stopped).toBe(true)
  })

  it('rejects an unavailable stored native session before setup', async () => {
    const { rpc, dependencies } = world(async (method) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      throw new Error(`Unexpected ${method}`)
    })

    const completion = runAcpModelDiscovery(options({ sessionId: 'missing' }), dependencies)
    await expect(completion).rejects.toBeInstanceOf(AcpTurnError)
    await expect(completion).rejects.toMatchObject({ code: 'ACP_SESSION_UNAVAILABLE' })
    expect(rpc.requests.map((request) => request.method)).toEqual(['initialize'])
  })
})
