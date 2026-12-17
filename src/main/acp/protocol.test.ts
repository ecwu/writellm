import { describe, expect, it } from 'vitest'
import { AcpTurnError, type AcpTurnErrorCode } from './errors'
import {
  AcpUpdateNormalizer,
  assertCurrentModeSafe,
  parseInitializeResult,
  parsePromptResult,
  parseSessionSetup,
  parseSetConfigOptionsResult,
  selectSafeMode
} from './protocol'

function expectCode(callback: () => unknown, code: AcpTurnErrorCode): void {
  try {
    callback()
  } catch (error) {
    expect(error).toBeInstanceOf(AcpTurnError)
    expect((error as AcpTurnError).code).toBe(code)
    return
  }
  throw new Error(`Expected ${code}`)
}

const configSetup = {
  sessionId: 'session-1',
  configOptions: [
    {
      type: 'select',
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      currentValue: 'build',
      options: [
        { value: 'build', name: 'Build' },
        {
          group: 'safe',
          name: 'Safe',
          options: [{ value: 'plan', name: 'Plan' }]
        }
      ]
    }
  ]
}

function normalize(
  normalizer: AcpUpdateNormalizer,
  update: Record<string, unknown>,
  sessionId = 'session-1'
) {
  return normalizer.normalize({ sessionId, update }, sessionId)
}

describe('ACP v1 initialize negotiation', () => {
  it('reads prompt, session, MCP, and implementation capabilities', () => {
    expect(
      parseInitializeResult({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, audio: true, embeddedContext: true },
          mcpCapabilities: { http: true, sse: true, acp: true },
          sessionCapabilities: {
            resume: {},
            close: {},
            systemPrompt: { mode: { override: {} } }
          }
        },
        agentInfo: { name: 'fixture-agent', title: 'Fixture Agent', version: '1.2.3' },
        authMethods: []
      })
    ).toEqual({
      protocolVersion: 1,
      loadSession: true,
      systemPrompt: true,
      systemPromptOverride: true,
      resume: true,
      close: true,
      promptCapabilities: { image: true, audio: true, embeddedContext: true },
      mcpCapabilities: { stdio: true, http: true, sse: true, acp: true },
      mcpOverAcp: true,
      agentInfo: { name: 'fixture-agent', title: 'Fixture Agent', version: '1.2.3' }
    })
  })

  it('defaults omitted capabilities to unsupported and keeps stdio MCP as baseline', () => {
    expect(parseInitializeResult({ protocolVersion: 1 })).toEqual({
      protocolVersion: 1,
      loadSession: false,
      systemPrompt: false,
      systemPromptOverride: false,
      resume: false,
      close: false,
      promptCapabilities: { image: false, audio: false, embeddedContext: false },
      mcpCapabilities: { stdio: true, http: false, sse: false, acp: false },
      mcpOverAcp: false
    })
    expect(
      parseInitializeResult({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, mcpCapabilities: { acp: true } }
      })
    ).toMatchObject({
      loadSession: true,
      mcpOverAcp: true,
      mcpCapabilities: { stdio: true, acp: true }
    })
  })

  it('treats append system prompts as supported without advertising override', () => {
    expect(
      parseInitializeResult({
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { systemPrompt: {} } }
      })
    ).toMatchObject({ systemPrompt: true, systemPromptOverride: false })
    expect(
      parseInitializeResult({
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { systemPrompt: null } }
      })
    ).toMatchObject({ systemPrompt: false, systemPromptOverride: false })
  })

  it('accepts implementation metadata without optional fields', () => {
    expect(
      parseInitializeResult({
        protocolVersion: 1,
        agentInfo: { name: 'fixture-agent', title: null }
      }).agentInfo
    ).toEqual({ name: 'fixture-agent' })
  })

  it('rejects unsupported versions and malformed capability payloads', () => {
    expectCode(() => parseInitializeResult({ protocolVersion: 2 }), 'ACP_PROTOCOL_UNSUPPORTED')
    expectCode(() => parseInitializeResult({ protocolVersion: '1' }), 'ACP_PROTOCOL_ERROR')
    expectCode(
      () =>
        parseInitializeResult({
          protocolVersion: 1,
          agentCapabilities: { promptCapabilities: { image: 'yes' } }
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        parseInitializeResult({
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: true } }
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () => parseInitializeResult({ protocolVersion: 1, agentInfo: { title: 'No name' } }),
      'ACP_PROTOCOL_ERROR'
    )
  })
})

describe('ACP v1 session setup', () => {
  it('selects a safe config mode from flat or grouped options', () => {
    const setup = parseSessionSetup(configSetup)
    expect(selectSafeMode(setup, ['read-only', 'plan'])).toEqual({
      method: 'config',
      configId: 'mode',
      currentValue: 'build',
      value: 'plan',
      needsChange: true
    })
    expectCode(
      () => assertCurrentModeSafe(setup, ['read-only', 'plan']),
      'ACP_SAFE_MODE_UNAVAILABLE'
    )
  })

  it('uses legacy modes only when no config mode is available', () => {
    const setup = parseSessionSetup({
      sessionId: 'session-1',
      modes: {
        currentModeId: 'read-only',
        availableModes: [
          { id: 'read-only', name: 'Read only' },
          { id: 'agent', name: 'Agent' }
        ]
      }
    })
    expect(selectSafeMode(setup, ['read-only', 'plan'])).toEqual({
      method: 'mode',
      currentValue: 'read-only',
      value: 'read-only',
      needsChange: false
    })
    expect(() => assertCurrentModeSafe(setup, ['read-only'])).not.toThrow()
  })

  it('parses boolean config options and configuration metadata', () => {
    const setup = parseSessionSetup({
      sessionId: 'session-1',
      configOptions: [
        {
          type: 'boolean',
          id: 'fast',
          name: 'Fast mode',
          description: 'Use the faster model',
          category: 'speed',
          currentValue: true
        }
      ]
    })
    expect(setup.configOptions?.[0]).toMatchObject({
      type: 'boolean',
      id: 'fast',
      currentValue: true,
      description: 'Use the faster model'
    })
  })

  it('preserves unknown config option variants instead of failing setup', () => {
    const setup = parseSessionSetup({
      sessionId: 'session-1',
      configOptions: [
        {
          type: 'number',
          id: 'temperature',
          name: 'Temperature',
          category: 'model_config',
          currentValue: 0.7
        },
        { ...configSetup.configOptions[0], currentValue: 'plan' }
      ]
    })
    expect(setup.configOptions?.[0]).toMatchObject({
      type: 'number',
      id: 'temperature',
      currentValue: 0.7
    })
    expect(selectSafeMode(setup, ['plan'])?.value).toBe('plan')
    expect(
      parseSetConfigOptionsResult({
        configOptions: [{ type: '_future', id: 'future', name: 'Future', value: true }]
      })[0]
    ).toMatchObject({ type: '_future', value: true })
  })

  it('still rejects malformed known config option variants', () => {
    expectCode(
      () =>
        parseSessionSetup({
          sessionId: 'session-1',
          configOptions: [{ type: 'select', id: 'mode', name: 'Mode', currentValue: 'build' }]
        }),
      'ACP_PROTOCOL_ERROR'
    )
  })

  it('parses optional models and available commands without dropping config options', () => {
    const setup = parseSessionSetup({
      sessionId: 'session-1',
      configOptions: configSetup.configOptions,
      models: {
        currentModelId: 'model-1',
        availableModels: [
          { modelId: 'model-1', name: 'Model One', description: null },
          { modelId: 'model-2', name: 'Model Two' }
        ]
      },
      availableCommands: [
        { name: 'plan', description: 'Draft a plan', input: { hint: 'task to plan' } },
        { name: 'review', description: 'Review the draft' }
      ]
    })
    expect(setup.models?.currentModelId).toBe('model-1')
    expect(setup.models?.availableModels).toHaveLength(2)
    expect(setup.availableCommands?.[0]?.input?.hint).toBe('task to plan')
    expect(setup.availableCommands?.[1]?.input).toBeUndefined()
    expect(selectSafeMode(setup, ['plan'])?.value).toBe('plan')
  })

  it('validates updated config options and resumed session identity', () => {
    expect(parseSessionSetup({ modes: null }, 'stored-id').sessionId).toBe('stored-id')
    expectCode(
      () => parseSessionSetup({ sessionId: 'other-id' }, 'stored-id'),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(() => parseSessionSetup({ modes: null }), 'ACP_PROTOCOL_ERROR')
    const updated = parseSetConfigOptionsResult({
      configOptions: [{ ...configSetup.configOptions[0], currentValue: 'plan' }]
    })
    expect(updated[0]?.currentValue).toBe('plan')
    expectCode(() => parseSetConfigOptionsResult({ configOptions: 'none' }), 'ACP_PROTOCOL_ERROR')
  })

  it('rejects malformed or oversized model and command metadata', () => {
    expectCode(
      () =>
        parseSessionSetup({
          sessionId: 'session-1',
          models: { currentModelId: 'model-1', availableModels: 'all' }
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        parseSessionSetup({
          sessionId: 'session-1',
          availableCommands: Array.from({ length: 1_025 }, (_, index) => ({
            name: `command-${index}`,
            description: 'Too many commands'
          }))
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        parseSessionSetup({
          sessionId: 'session-1',
          availableCommands: [{ name: 'plan', input: { hint: 'missing description' } }]
        }),
      'ACP_PROTOCOL_ERROR'
    )
  })
})

describe('ACP v1 prompt results', () => {
  it('accepts every standard stop reason and rejects an unknown result', () => {
    for (const stopReason of [
      'end_turn',
      'max_tokens',
      'max_turn_requests',
      'refusal',
      'cancelled'
    ]) {
      expect(parsePromptResult({ stopReason })).toEqual({ stopReason })
    }
    expectCode(() => parsePromptResult({ stopReason: 'done' }), 'ACP_PROTOCOL_ERROR')
  })
})

describe('ACP text and thought updates', () => {
  it('normalizes text and thought chunks with message identity', () => {
    const normalizer = new AcpUpdateNormalizer(['plan'])
    expect(
      normalize(normalizer, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'message-1',
        content: { type: 'text', text: 'Hello' }
      })
    ).toEqual({ type: 'text', text: 'Hello', messageId: 'message-1' })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'message-2',
        content: { type: 'text', text: 'Thinking' }
      })
    ).toEqual({ type: 'thought', text: 'Thinking', messageId: 'message-2' })
  })

  it('omits null message IDs and ignores non-text content', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expect(
      normalize(normalizer, {
        sessionUpdate: 'agent_message_chunk',
        messageId: null,
        content: { type: 'text', text: 'Hello' }
      })
    ).toEqual({ type: 'text', text: 'Hello' })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'image', mimeType: 'image/png', data: 'AAAA' }
      })
    ).toBeUndefined()
    expect(
      normalize(normalizer, {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: 'old' }
      })
    ).toBeUndefined()
  })

  it('rejects malformed or oversized text chunks and message IDs', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text' }
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'x'.repeat(1_048_577) }
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'agent_message_chunk',
          messageId: '',
          content: { type: 'text', text: 'Hello' }
        }),
      'ACP_PROTOCOL_ERROR'
    )
  })
})

describe('ACP tool call updates', () => {
  it('normalizes display fields, bounded content, and locations', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expect(
      normalize(normalizer, {
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-1',
        title: 'Edit the draft',
        name: 'edit_draft',
        kind: 'edit',
        status: 'in_progress',
        content: [
          { type: 'content', content: { type: 'text', text: 'Changing paragraph 3' } },
          { type: 'diff', path: '/project/draft.md', oldText: null, newText: 'New text' },
          { type: 'terminal', terminalId: 'terminal-1' },
          { type: '_private_content', value: true }
        ],
        locations: [{ path: '/project/draft.md', line: 3 }, { path: '/project/notes.md' }]
      })
    ).toEqual({
      type: 'tool_call',
      toolCallId: 'tool-1',
      title: 'Edit the draft',
      name: 'edit_draft',
      kind: 'edit',
      status: 'in_progress',
      content: [
        { type: 'text', text: 'Changing paragraph 3' },
        { type: 'diff', path: '/project/draft.md', oldText: null, newText: 'New text' },
        { type: 'terminal', terminalId: 'terminal-1' }
      ],
      locations: [{ path: '/project/draft.md', line: 3 }, { path: '/project/notes.md' }]
    })
  })

  it('defaults pending status and omits absent optional fields', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expect(
      normalize(normalizer, {
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-1',
        title: 'Read context',
        name: null,
        kind: null
      })
    ).toEqual({
      type: 'tool_call',
      toolCallId: 'tool-1',
      title: 'Read context',
      status: 'pending'
    })
  })

  it('merges tool state and replaces content only when supplied', () => {
    const normalizer = new AcpUpdateNormalizer([])
    normalize(normalizer, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-1',
      title: 'Read context',
      name: 'read_context',
      kind: 'read',
      status: 'in_progress'
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-1',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'Done' } }]
      })
    ).toEqual({
      type: 'tool_call',
      toolCallId: 'tool-1',
      title: 'Read context',
      name: 'read_context',
      kind: 'read',
      status: 'completed',
      content: [{ type: 'text', text: 'Done' }]
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-1',
        title: 'Read final context'
      })
    ).toEqual({
      type: 'tool_call',
      toolCallId: 'tool-1',
      title: 'Read final context',
      name: 'read_context',
      kind: 'read',
      status: 'completed'
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-1',
        name: null,
        title: null,
        content: null,
        locations: null
      })
    ).toEqual({
      type: 'tool_call',
      toolCallId: 'tool-1',
      title: 'Read final context',
      name: 'read_context',
      kind: 'read',
      status: 'completed',
      content: [],
      locations: []
    })
  })

  it('ignores no-op and unseen tool updates without failing the turn', () => {
    const normalizer = new AcpUpdateNormalizer([])
    normalize(normalizer, { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Read' })
    expect(
      normalize(normalizer, { sessionUpdate: 'tool_call_update', toolCallId: 'tool-1' })
    ).toBeUndefined()
    expect(
      normalize(normalizer, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'missing',
        status: 'failed'
      })
    ).toBeUndefined()
  })

  it('accepts empty tool titles from real harnesses', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expect(
      normalize(normalizer, {
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-1',
        title: ''
      })
    ).toEqual({ type: 'tool_call', toolCallId: 'tool-1', title: '', status: 'pending' })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-1',
        title: ''
      })
    ).toEqual({ type: 'tool_call', toolCallId: 'tool-1', title: '', status: 'pending' })
  })

  it('requires the subagents capability for session references in tool content', () => {
    const unadvertised = new AcpUpdateNormalizer([])
    expectCode(
      () =>
        normalize(unadvertised, {
          sessionUpdate: 'tool_call',
          toolCallId: 'tool-1',
          title: 'Wait for child',
          content: [{ type: 'session', sessionId: 'child-1' }]
        }),
      'ACP_PROTOCOL_ERROR'
    )
    const advertised = new AcpUpdateNormalizer([], { subagents: true })
    expect(
      normalize(advertised, {
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-1',
        title: 'Wait for child',
        content: [{ type: 'session', sessionId: 'child-1' }]
      })
    ).toMatchObject({ content: [{ type: 'session', sessionId: 'child-1' }] })
  })

  it('rejects malformed content, locations, and tool call identity', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'tool_call',
          toolCallId: 'tool-1',
          title: 'Bad diff',
          content: [{ type: 'diff', path: '/project/draft.md' }]
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'tool_call',
          toolCallId: 'tool-1',
          title: 'Bad location',
          locations: [{ path: '/project/draft.md', line: 0 }]
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () => normalize(normalizer, { sessionUpdate: 'tool_call', toolCallId: 'tool-1' }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'tool_call',
          toolCallId: 'tool-1',
          title: 'Too many locations',
          locations: Array.from({ length: 65 }, (_, index) => ({ path: `/p/${index}` }))
        }),
      'ACP_PROTOCOL_ERROR'
    )
  })
})

describe('ACP plan updates', () => {
  it('normalizes the baseline checklist', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expect(
      normalize(normalizer, {
        sessionUpdate: 'plan',
        entries: [{ content: 'Draft response', priority: 'high', status: 'pending' }]
      })
    ).toEqual({
      type: 'plan',
      entries: [{ content: 'Draft response', priority: 'high', status: 'pending' }]
    })
  })

  it('rejects identified plans unless the client advertised the plan capability', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'plan_update',
          plan: { type: 'items', planId: 'plan-1', entries: [] }
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () => normalize(normalizer, { sessionUpdate: 'plan_removed', planId: 'plan-1' }),
      'ACP_PROTOCOL_ERROR'
    )
  })

  it('normalizes items, markdown, and removal when advertised', () => {
    const normalizer = new AcpUpdateNormalizer([], { plan: true })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'plan_update',
        plan: {
          type: 'items',
          planId: 'plan-1',
          entries: [{ content: 'Draft', priority: 'medium', status: 'in_progress' }]
        }
      })
    ).toEqual({
      type: 'plan_update',
      plan: {
        type: 'items',
        planId: 'plan-1',
        entries: [{ content: 'Draft', priority: 'medium', status: 'in_progress' }]
      }
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'plan_update',
        plan: {
          type: 'markdown',
          planId: 'plan-2',
          content: '## Steps\n- [ ] Draft',
          path: '/project/PLAN.md'
        }
      })
    ).toEqual({
      type: 'plan_update',
      plan: {
        type: 'markdown',
        planId: 'plan-2',
        content: '## Steps\n- [ ] Draft',
        path: '/project/PLAN.md'
      }
    })
    expect(normalize(normalizer, { sessionUpdate: 'plan_removed', planId: 'plan-1' })).toEqual({
      type: 'plan_removed',
      planId: 'plan-1'
    })
    expect(
      normalize(normalizer, { sessionUpdate: 'plan_removed', planId: 'plan-1' })
    ).toBeUndefined()
  })

  it('rejects unknown plan variants and malformed entries', () => {
    const normalizer = new AcpUpdateNormalizer([], { plan: true })
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'plan_update',
          plan: { type: '_future', planId: 'plan-1' }
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'plan',
          entries: [{ content: 'Missing priority', status: 'pending' }]
        }),
      'ACP_PROTOCOL_ERROR'
    )
  })
})

describe('ACP usage, commands, and session info updates', () => {
  it('normalizes context usage and optional cost', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expect(
      normalize(normalizer, {
        sessionUpdate: 'usage_update',
        used: 53_000,
        size: 200_000,
        cost: { amount: 0.045, currency: 'USD' }
      })
    ).toEqual({
      type: 'usage',
      used: 53_000,
      size: 200_000,
      cost: { amount: 0.045, currency: 'USD' }
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'usage_update',
        used: 1,
        size: 2,
        cost: null
      })
    ).toEqual({ type: 'usage', used: 1, size: 2 })
  })

  it('rejects malformed usage values', () => {
    const normalizer = new AcpUpdateNormalizer([])
    for (const update of [
      { sessionUpdate: 'usage_update', used: -1, size: 2 },
      { sessionUpdate: 'usage_update', used: 1.5, size: 2 },
      { sessionUpdate: 'usage_update', used: 1 },
      { sessionUpdate: 'usage_update', used: 1, size: 2, cost: { amount: 1 } }
    ]) {
      expectCode(() => normalize(normalizer, update), 'ACP_PROTOCOL_ERROR')
    }
  })

  it('normalizes available slash commands and empty resets', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expect(
      normalize(normalizer, {
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          { name: 'plan', description: 'Plan the work', input: { hint: 'task' } },
          { name: 'review', description: 'Review the draft' }
        ]
      })
    ).toEqual({
      type: 'available_commands',
      commands: [
        { name: 'plan', description: 'Plan the work', input: { hint: 'task' } },
        { name: 'review', description: 'Review the draft' }
      ]
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'available_commands_update',
        availableCommands: []
      })
    ).toEqual({ type: 'available_commands', commands: [] })
  })

  it('rejects malformed or oversized command lists', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: 'plan' }]
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'available_commands_update',
          availableCommands: Array.from({ length: 1_025 }, (_, index) => ({
            name: `command-${index}`,
            description: 'Too many commands'
          }))
        }),
      'ACP_PROTOCOL_ERROR'
    )
  })

  it('normalizes session metadata and preserves clear operations', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expect(
      normalize(normalizer, {
        sessionUpdate: 'session_info_update',
        title: 'Chapter 3 rewrite',
        updatedAt: '2026-12-08T12:00:00Z'
      })
    ).toEqual({
      type: 'session_info',
      title: 'Chapter 3 rewrite',
      updatedAt: '2026-12-08T12:00:00Z'
    })
    expect(normalize(normalizer, { sessionUpdate: 'session_info_update', title: null })).toEqual({
      type: 'session_info',
      title: null
    })
    expect(normalize(normalizer, { sessionUpdate: 'session_info_update' })).toBeUndefined()
    expectCode(
      () =>
        normalize(normalizer, { sessionUpdate: 'session_info_update', title: { text: 'nope' } }),
      'ACP_PROTOCOL_ERROR'
    )
  })
})

describe('ACP capability-gated updates', () => {
  it('rejects every unadvertised optional update', () => {
    const normalizer = new AcpUpdateNormalizer([])
    for (const update of [
      {
        sessionUpdate: 'notice',
        severity: 'info',
        title: 'Heads up'
      },
      {
        sessionUpdate: 'compaction_update',
        compactionId: 'compaction-1',
        status: 'in_progress'
      },
      {
        sessionUpdate: 'compaction_summary_chunk',
        compactionId: 'compaction-1',
        content: { type: 'text', text: 'Summary' }
      },
      { sessionUpdate: 'subagent_update', sessionId: 'child-1' },
      { sessionUpdate: 'session_message', messageId: 'message-1' },
      {
        sessionUpdate: 'session_message_chunk',
        messageId: 'message-1',
        content: { type: 'text', text: 'Hello' }
      }
    ]) {
      expectCode(() => normalize(normalizer, update), 'ACP_PROTOCOL_ERROR')
    }
  })

  it('normalizes notices when advertised', () => {
    const normalizer = new AcpUpdateNormalizer([], { notices: true })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'notice',
        severity: 'warning',
        title: 'MCP server unavailable',
        description: 'Continuing without it.'
      })
    ).toEqual({
      type: 'notice',
      severity: 'warning',
      title: 'MCP server unavailable',
      description: 'Continuing without it.'
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'notice',
        severity: '_future_severity',
        title: 'Future notice'
      })
    ).toEqual({
      type: 'notice',
      severity: '_future_severity',
      title: 'Future notice'
    })
    expectCode(
      () => normalize(normalizer, { sessionUpdate: 'notice', severity: 'info', title: '' }),
      'ACP_PROTOCOL_ERROR'
    )
  })

  it('normalizes compaction updates, summaries, and summary chunks when advertised', () => {
    const normalizer = new AcpUpdateNormalizer([], { compaction: true })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'compaction_update',
        compactionId: 'compaction-1',
        status: 'completed',
        summary: [{ type: 'text', text: 'Retained context' }]
      })
    ).toEqual({
      type: 'compaction',
      compactionId: 'compaction-1',
      status: 'completed',
      summary: [{ type: 'text', text: 'Retained context' }]
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'compaction_update',
        compactionId: 'compaction-1',
        status: 'failed',
        summary: null,
        error: 'Provider failed'
      })
    ).toEqual({
      type: 'compaction',
      compactionId: 'compaction-1',
      status: 'failed',
      summary: null,
      error: 'Provider failed'
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'compaction_update',
        compactionId: 'compaction-1',
        status: '_future_status'
      })
    ).toEqual({
      type: 'compaction',
      compactionId: 'compaction-1',
      status: '_future_status'
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'compaction_summary_chunk',
        compactionId: 'compaction-1',
        content: { type: 'text', text: 'More summary' }
      })
    ).toEqual({
      type: 'compaction_summary',
      compactionId: 'compaction-1',
      content: { type: 'text', text: 'More summary' }
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'compaction_summary_chunk',
        compactionId: 'compaction-1',
        content: { type: 'image', mimeType: 'image/png', data: 'AAAA' }
      })
    ).toBeUndefined()
  })

  it('rejects malformed compaction payloads when advertised', () => {
    const normalizer = new AcpUpdateNormalizer([], { compaction: true })
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'compaction_update',
          compactionId: 'compaction-1'
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'compaction_summary_chunk',
          compactionId: 'compaction-1'
        }),
      'ACP_PROTOCOL_ERROR'
    )
  })

  it('normalizes subagent announcements and session-directed messages when advertised', () => {
    const normalizer = new AcpUpdateNormalizer([], { subagents: true })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'subagent_update',
        sessionId: 'child-1',
        title: 'Research child',
        description: 'Checks sources',
        cwd: '/project',
        state: { state: 'running', stopReason: null }
      })
    ).toEqual({
      type: 'subagent',
      sessionId: 'child-1',
      title: 'Research child',
      description: 'Checks sources',
      cwd: '/project',
      state: { state: 'running', stopReason: null }
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'subagent_update',
        sessionId: 'child-1',
        state: null
      })
    ).toEqual({ type: 'subagent', sessionId: 'child-1', state: null })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'session_message',
        messageId: 'message-1',
        senderSessionId: 'session-1',
        recipientSessionId: 'child-1',
        senderMessageId: 'message-2',
        content: [{ type: 'text', text: 'Please investigate ' }]
      })
    ).toEqual({
      type: 'session_message',
      messageId: 'message-1',
      senderSessionId: 'session-1',
      recipientSessionId: 'child-1',
      senderMessageId: 'message-2',
      content: [{ type: 'text', text: 'Please investigate ' }]
    })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'session_message',
        messageId: 'message-1',
        content: null
      })
    ).toEqual({ type: 'session_message', messageId: 'message-1', content: null })
    expect(
      normalize(normalizer, {
        sessionUpdate: 'session_message_chunk',
        messageId: 'message-1',
        content: { type: 'text', text: 'sources.' }
      })
    ).toEqual({
      type: 'session_message_chunk',
      messageId: 'message-1',
      content: { type: 'text', text: 'sources.' }
    })
  })

  it('rejects malformed subagent and session message payloads when advertised', () => {
    const normalizer = new AcpUpdateNormalizer([], { subagents: true })
    expectCode(
      () => normalize(normalizer, { sessionUpdate: 'subagent_update' }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'subagent_update',
          sessionId: 'child-1',
          state: { state: '' }
        }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () => normalize(normalizer, { sessionUpdate: 'session_message' }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'session_message_chunk',
          messageId: 'message-1'
        }),
      'ACP_PROTOCOL_ERROR'
    )
  })
})

describe('ACP update extensibility and safety', () => {
  it('ignores custom extension updates and unrelated config updates', () => {
    const normalizer = new AcpUpdateNormalizer(['plan'])
    for (const update of [
      { sessionUpdate: '_private_extension', value: true },
      {
        sessionUpdate: 'config_option_update',
        configOptions: [{ type: 'boolean', id: 'fast', name: 'Fast', currentValue: true }]
      },
      {
        sessionUpdate: 'config_option_update',
        configOptions: [
          { type: 'number', id: 'temperature', name: 'Temperature', currentValue: 0.7 }
        ]
      }
    ]) {
      expect(normalize(normalizer, update)).toBeUndefined()
    }
  })

  it('accepts later mode updates when a profile has no mode requirement', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expect(
      normalize(normalizer, { sessionUpdate: 'current_mode_update', currentModeId: 'build' })
    ).toBeUndefined()
    expect(
      normalize(normalizer, {
        sessionUpdate: 'config_option_update',
        configOptions: [
          {
            type: 'select',
            id: 'mode',
            name: 'Mode',
            currentValue: 'build',
            options: [{ value: 'build', name: 'Build' }]
          }
        ]
      })
    ).toBeUndefined()
  })

  it('validates mode payloads even when no safe mode is required', () => {
    const normalizer = new AcpUpdateNormalizer([])
    expectCode(
      () => normalize(normalizer, { sessionUpdate: 'current_mode_update' }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () => normalize(normalizer, { sessionUpdate: 'config_option_update', configOptions: 'none' }),
      'ACP_PROTOCOL_ERROR'
    )
  })

  it('fails closed for stale sessions, unsafe modes, unknown updates, and unadvertised children', () => {
    const normalizer = new AcpUpdateNormalizer(['plan'])
    expectCode(
      () =>
        normalizer.normalize(
          {
            sessionId: 'other',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'wrong' }
            }
          },
          'session-1'
        ),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'current_mode_update',
          currentModeId: 'build'
        }),
      'ACP_SAFE_MODE_UNAVAILABLE'
    )
    expectCode(
      () =>
        normalize(normalizer, {
          sessionUpdate: 'config_option_update',
          configOptions: [
            {
              type: 'select',
              id: 'mode',
              name: 'Mode',
              currentValue: 'build',
              options: [{ value: 'build', name: 'Build' }]
            }
          ]
        }),
      'ACP_SAFE_MODE_UNAVAILABLE'
    )
    expectCode(
      () => normalize(normalizer, { sessionUpdate: 'future_standard_update', value: true }),
      'ACP_PROTOCOL_ERROR'
    )
    expectCode(
      () => normalize(normalizer, { sessionUpdate: 'subagent_update', sessionId: 'child-1' }),
      'ACP_PROTOCOL_ERROR'
    )
  })
})
