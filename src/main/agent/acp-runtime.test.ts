import { describe, expect, it, vi } from 'vitest'
import pino from 'pino'
import { AcpAgentSessionRuntime } from './acp-runtime'
import type { AcpContinuationAuthorization, AcpTurnOptions } from '../acp'
import type { AcpContextDelivery } from './acp-context'
import type { AgentRuntimeEvent } from '../../shared/contracts/agent'
import type { AgentSessionRunHandle, AgentSessionRunInput } from '../providers/gateways'
import { agentToolResponseSchema, type AgentToolRequest } from '../../shared/contracts/agent-tools'
import { submitChangeResultSchema } from '../../shared/contracts/agent-mutations'
import { AgentUserQuestionDeclinedError } from './session-run-errors'
import { config } from './session-service.test-support'

const projectSessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc621'
const agentSessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc622'
const agentRunId = '019c6a5c-8d34-7a8e-a602-3d37a52dc623'
const modelRequestId = '019c6a5c-8d34-7a8e-a602-3d37a52dc624'
const nextModelRequestId = '019c6a5c-8d34-7a8e-a602-3d37a52dc625'
const thirdModelRequestId = '019c6a5c-8d34-7a8e-a602-3d37a52dc62a'
const log = pino({ level: 'silent' })

function successfulToolResponse(request: AgentToolRequest, data: unknown) {
  return agentToolResponseSchema.parse({
    type: 'tool_response',
    schemaVersion: 2,
    requestId: request.requestId,
    projectSessionId: request.projectSessionId,
    agentSessionId: request.agentSessionId,
    agentRunId: request.agentRunId,
    toolCallId: request.toolCallId,
    modelRequestId: request.modelRequestId,
    toolName: request.toolName,
    ok: true,
    data
  })
}

function runtimeInput(
  runtime: AcpAgentSessionRuntime,
  onSessionId: (sessionId: string | null) => void,
  overrides: Partial<AgentSessionRunInput> = {}
): AgentSessionRunInput {
  return {
    projectSessionId,
    agentSessionId,
    agentRunId,
    modelRequestId,
    systemPrompt: 'Writing policy and captured editor context',
    history: [],
    prompt: 'Rewrite the opening',
    maxOutputTokens: 1_000,
    runtimeMessageBudgetTokens: 10_000,
    activeToolGroups: [],
    toolProfile: 'writing',
    interactionMode: 'write',
    acp: {
      agent: 'opencode',
      model: {
        method: 'config',
        model: { configId: 'model', value: 'opencode-go/deepseek-v4.1-flash' },
        effort: { configId: 'effort', value: 'high' }
      },
      onSessionId,
      runtime
    },
    ...overrides
  }
}

function acpConfig() {
  return { ...config, providerId: 'acp:opencode', presetId: 'acp:opencode', model: 'opencode' }
}

describe('AcpAgentSessionRuntime', () => {
  it('streams a prompt-only turn and persists the settled native session', async () => {
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'Revised opening' })
      return {
        sessionId: 'native-1',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const onSessionId = vi.fn()
    const events: AgentRuntimeEvent[] = []
    const handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, onSessionId),
      new AbortController().signal,
      async (event) => {
        events.push(event)
      }
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(startTurn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        harnessId: 'opencode',
        cwd: expect.stringContaining(agentSessionId),
        interactionMode: 'write',
        requireTools: true
      })
    )
    const turn = startTurn.mock.calls[0]?.[0]
    expect(turn?.systemPrompt).toBeUndefined()
    expect(turn?.prompt).toContain('WRITELLM_SYSTEM_CONTEXT')
    expect(turn?.prompt).toContain('Writing policy and captured editor context')
    expect(turn?.prompt).toContain('Rewrite the opening')
    expect(onSessionId).toHaveBeenCalledExactlyOnceWith('native-1')
    expect(events.map((event) => event.type)).toEqual([
      'assistant_delta',
      'assistant_message',
      'model_call_finished'
    ])
    expect(events[1]).toMatchObject({
      type: 'assistant_message',
      message: { content: 'Revised opening', provider: 'acp:opencode', stopReason: 'stop' }
    })
  })

  it('passes a resumed Plan run snapshot and its read-only tool profile to the ACP turn', async () => {
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      expect(options.interactionMode).toBe('plan')
      expect(options.sessionId).toBe('native-plan')
      expect(options.tools?.some((tool) => tool.name === 'submit_section_change')).toBe(false)
      return {
        sessionId: 'native-plan',
        stopReason: 'end_turn' as const,
        transportMode: 'mcp-stdio' as const
      }
    })
    const runtime = new AcpAgentSessionRuntime({
      projectRoot: '/project',
      log,
      startTurn
    })
    const onSessionId = vi.fn()
    const base = runtimeInput(runtime, onSessionId)
    if (base.acp === undefined) throw new Error('ACP fixture is missing')
    const handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, onSessionId, {
        interactionMode: 'plan',
        acp: { ...base.acp, sessionId: 'native-plan' }
      }),
      new AbortController().signal,
      vi.fn()
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(startTurn).toHaveBeenCalledOnce()
    expect(onSessionId).toHaveBeenCalledExactlyOnceWith('native-plan')
  })

  it('advertises V2 fragment tools to a capable ACP harness and pauses for review', async () => {
    const args = {
      format: 'v2',
      sectionId: agentRunId,
      baseRevisionId: modelRequestId,
      operations: [{ type: 'insertFragment', source: 'Opening.', anchor: null, placement: 'start' }]
    }
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      expect(options.requireTools).toBe(true)
      expect(
        options.tools?.find(({ name }) => name === 'submit_section_change')?.parameters
      ).toMatchObject({
        properties: { format: { const: 'v2' } },
        required: expect.arrayContaining(['baseRevisionId'])
      })
      await options.onToolRequest?.(
        { toolCallId: 'v2-draft', toolName: 'submit_section_change', args, modelRequestId },
        new AbortController().signal
      )
      return { sessionId: 'native-v2', stopReason: 'end_turn', transportMode: 'mcp-stdio' } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const onTool = vi.fn(async (request: AgentToolRequest) =>
      successfulToolResponse(request, {
        proposal: { proposalId: nextModelRequestId, kind: 'section_patch', status: 'pending' },
        application: { status: 'not_applied' },
        continuation: 'pause_for_review',
        warnings: []
      })
    )
    const handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, vi.fn(), { manuscriptFormat: 'v2', activeToolGroups: ['section'] }),
      new AbortController().signal,
      vi.fn(),
      onTool
    )
    await expect(handle.completion).resolves.toEqual({ outcome: 'awaiting_review' })
    expect(onTool.mock.calls[0]?.[0]).toMatchObject({ toolName: 'submit_section_change', args })
  })

  it('closes each model call before Main authorizes a structured tool continuation', async () => {
    let authorized: unknown
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'Before tool' })
      const toolRequest = {
        toolCallId: 'call-1',
        toolName: 'activate_tool_groups',
        args: { groups: ['brief'] },
        modelRequestId
      }
      const response = await options.onToolRequest?.(toolRequest, new AbortController().signal)
      if (response === undefined) throw new Error('Missing tool response')
      authorized = await options.authorizeContinuation?.(
        { ...toolRequest, response },
        new AbortController().signal
      )
      await options.onEvent?.({ type: 'text', text: 'After tool' })
      return {
        sessionId: 'native-2',
        stopReason: 'end_turn',
        transportMode: 'mcp-over-acp'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const events: AgentRuntimeEvent[] = []
    let handle!: AgentSessionRunHandle
    handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, vi.fn()),
      new AbortController().signal,
      async (event) => {
        events.push(event)
        if (event.type === 'model_call_requested') {
          handle.authorizeModelCall({
            projectSessionId,
            agentSessionId,
            agentRunId,
            continuationId: event.continuationId,
            modelRequestId: nextModelRequestId,
            systemPrompt: 'Writing policy and captured editor context',
            interactionMode: 'write',
            activeToolGroups: [],
            runtimeMessageBudgetTokens: 10_000
          })
        }
      },
      async (request) => {
        expect(request).toMatchObject({
          toolCallId: 'call-1',
          modelRequestId,
          toolName: 'activate_tool_groups'
        })
        return successfulToolResponse(request, {
          activated: ['brief'],
          alreadyActive: [],
          activeGroups: ['brief']
        })
      }
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(authorized).toMatchObject({
      modelRequestId: nextModelRequestId,
      systemPrompt: 'Writing policy and captured editor context'
    })
    expect(events.map((event) => event.type)).toEqual([
      'assistant_delta',
      'assistant_message',
      'model_call_finished',
      'model_call_requested',
      'assistant_delta',
      'assistant_message',
      'model_call_finished'
    ])
    expect(events[1]).toMatchObject({
      type: 'assistant_message',
      modelRequestId,
      message: { content: 'Before tool', stopReason: 'toolUse' }
    })
    expect(events[2]).toMatchObject({ type: 'model_call_finished', modelRequestId })
    expect(events[5]).toMatchObject({
      type: 'assistant_message',
      modelRequestId: nextModelRequestId,
      message: { content: 'After tool' }
    })
    expect(events[6]).toMatchObject({
      type: 'model_call_finished',
      modelRequestId: nextModelRequestId
    })
  })

  it('settles authentic stage narrative before the tool activity it introduces', async () => {
    let handle!: AgentSessionRunHandle
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'I will read the outline.' })
      await options.onEvent?.({
        type: 'thought',
        text: 'Internal reasoning must never become assistant prose.'
      })
      await options.onEvent?.({
        type: 'tool_call',
        toolCallId: 'narrative-read',
        title: 'writellm_activate_tool_groups',
        status: 'pending'
      })
      const toolRequest = {
        toolCallId: 'narrative-read',
        toolName: 'activate_tool_groups',
        args: { groups: ['brief'] },
        modelRequestId
      }
      const response = await options.onToolRequest?.(toolRequest, new AbortController().signal)
      if (response === undefined) throw new Error('Missing tool response')
      await options.authorizeContinuation?.(
        { ...toolRequest, response },
        new AbortController().signal
      )
      await options.onEvent?.({ type: 'text', text: 'The outline has two sections.' })
      return {
        sessionId: 'native-narrative',
        stopReason: 'end_turn',
        transportMode: 'mcp-stdio'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const events: AgentRuntimeEvent[] = []
    handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, vi.fn()),
      new AbortController().signal,
      async (event) => {
        events.push(event)
        if (event.type === 'model_call_requested') {
          handle.authorizeModelCall({
            projectSessionId,
            agentSessionId,
            agentRunId,
            continuationId: event.continuationId,
            modelRequestId: nextModelRequestId,
            systemPrompt: 'Writing policy and captured editor context',
            interactionMode: 'write',
            activeToolGroups: [],
            runtimeMessageBudgetTokens: 10_000
          })
        }
      },
      async (request) =>
        successfulToolResponse(request, {
          activated: ['brief'],
          alreadyActive: [],
          activeGroups: ['brief']
        })
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(events.map((event) => event.type)).toEqual([
      'assistant_delta',
      'assistant_message',
      'acp_progress',
      'model_call_finished',
      'model_call_requested',
      'assistant_delta',
      'assistant_message',
      'model_call_finished'
    ])
    const messages = events.filter((event) => event.type === 'assistant_message')
    expect(messages.map((event) => event.message.content)).toEqual([
      'I will read the outline.',
      'The outline has two sections.'
    ])
    expect(messages[0]).toMatchObject({
      modelRequestId,
      message: { content: 'I will read the outline.', stopReason: 'toolUse' }
    })
    expect(messages[1]).toMatchObject({
      modelRequestId: nextModelRequestId,
      message: { content: 'The outline has two sections.', stopReason: 'stop' }
    })
    expect(events[0]).toEqual({ type: 'assistant_delta', delta: 'I will read the outline.' })
    expect(events[2]).toMatchObject({
      type: 'acp_progress',
      payload: { kind: 'tool', toolCallId: 'narrative-read' }
    })
    // The thought stays out of presentation and never becomes assistant prose.
    expect(JSON.stringify(events)).not.toContain(
      'Internal reasoning must never become assistant prose.'
    )
  })

  it('preserves narrative that follows a proposal tool call before the review pause', async () => {
    let handle!: AgentSessionRunHandle
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'I will prepare a reviewable change.' })
      await options.onEvent?.({
        type: 'tool_call',
        toolCallId: 'review-read',
        title: 'writellm_activate_tool_groups',
        status: 'pending'
      })
      const readRequest = {
        toolCallId: 'review-read',
        toolName: 'activate_tool_groups',
        args: { groups: ['brief'] },
        modelRequestId
      }
      const readResponse = await options.onToolRequest?.(readRequest, new AbortController().signal)
      if (readResponse === undefined) throw new Error('Missing read tool response')
      await options.authorizeContinuation?.(
        { ...readRequest, response: readResponse },
        new AbortController().signal
      )
      await options.onEvent?.({
        type: 'text',
        text: 'The proposed change is ready for your review.'
      })
      await options.onEvent?.({
        type: 'tool_call',
        toolCallId: 'review-submit',
        title: 'writellm_submit_brief_change',
        status: 'pending'
      })
      const toolRequest = {
        toolCallId: 'review-submit',
        toolName: 'submit_brief_change',
        args: { changes: { title: 'Revised title' }, citationIds: [] }
      }
      await options.onToolRequest?.(toolRequest, new AbortController().signal)
      return {
        sessionId: 'native-review-text',
        stopReason: 'cancelled',
        transportMode: 'mcp-stdio'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const onSessionId = vi.fn()
    const events: AgentRuntimeEvent[] = []
    handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, onSessionId),
      new AbortController().signal,
      async (event) => {
        events.push(event)
        if (event.type === 'model_call_requested') {
          handle.authorizeModelCall({
            projectSessionId,
            agentSessionId,
            agentRunId,
            continuationId: event.continuationId,
            modelRequestId: nextModelRequestId,
            systemPrompt: 'Writing policy and captured editor context',
            interactionMode: 'write',
            activeToolGroups: [],
            runtimeMessageBudgetTokens: 10_000
          })
        }
      },
      async (request) => {
        if (request.toolName === 'activate_tool_groups') {
          return successfulToolResponse(request, {
            activated: ['brief'],
            alreadyActive: [],
            activeGroups: ['brief']
          })
        }
        return successfulToolResponse(
          request,
          submitChangeResultSchema.parse({
            proposal: {
              proposalId: '019c6a5c-8d34-7a8e-a602-3d37a52dc492',
              kind: 'brief_update',
              status: 'pending'
            },
            application: { status: 'not_applied' },
            continuation: 'pause_for_review',
            warnings: []
          })
        )
      }
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'awaiting_review' })
    const messages = events.filter((event) => event.type === 'assistant_message')
    expect(messages.map((event) => event.message.content)).toEqual([
      'I will prepare a reviewable change.',
      'The proposed change is ready for your review.'
    ])
    expect(messages[0]).toMatchObject({
      modelRequestId,
      message: { stopReason: 'toolUse' }
    })
    expect(messages[1]).toMatchObject({
      modelRequestId: nextModelRequestId,
      message: { stopReason: 'toolUse' }
    })
    const toolProgress = events.filter(
      (event) => event.type === 'acp_progress' && event.payload.kind === 'tool'
    )
    expect(
      toolProgress.map((event) => (event as { payload: { toolCallId: string } }).payload.toolCallId)
    ).toEqual(['review-read', 'review-submit'])
    const firstProgressIndex = events.indexOf(toolProgress[0] as AgentRuntimeEvent)
    const secondProgressIndex = events.indexOf(toolProgress[1] as AgentRuntimeEvent)
    expect(events.indexOf(messages[0] as AgentRuntimeEvent)).toBeLessThan(firstProgressIndex)
    expect(events.indexOf(messages[1] as AgentRuntimeEvent)).toBeGreaterThan(firstProgressIndex)
    expect(events.indexOf(messages[1] as AgentRuntimeEvent)).toBeLessThan(secondProgressIndex)
    expect(onSessionId).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('does not invent an assistant message for a tool-only turn', async () => {
    let handle!: AgentSessionRunHandle
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({
        type: 'tool_call',
        toolCallId: 'tool-only-read',
        title: 'writellm_activate_tool_groups',
        status: 'pending'
      })
      const toolRequest = {
        toolCallId: 'tool-only-read',
        toolName: 'activate_tool_groups',
        args: { groups: ['brief'] },
        modelRequestId
      }
      const response = await options.onToolRequest?.(toolRequest, new AbortController().signal)
      if (response === undefined) throw new Error('Missing tool response')
      await options.authorizeContinuation?.(
        { ...toolRequest, response },
        new AbortController().signal
      )
      return {
        sessionId: 'native-tool-only',
        stopReason: 'end_turn',
        transportMode: 'mcp-stdio'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const events: AgentRuntimeEvent[] = []
    handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, vi.fn()),
      new AbortController().signal,
      async (event) => {
        events.push(event)
        if (event.type === 'model_call_requested') {
          handle.authorizeModelCall({
            projectSessionId,
            agentSessionId,
            agentRunId,
            continuationId: event.continuationId,
            modelRequestId: nextModelRequestId,
            systemPrompt: 'Writing policy and captured editor context',
            interactionMode: 'write',
            activeToolGroups: [],
            runtimeMessageBudgetTokens: 10_000
          })
        }
      },
      async (request) =>
        successfulToolResponse(request, {
          activated: ['brief'],
          alreadyActive: [],
          activeGroups: ['brief']
        })
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(events.filter((event) => event.type === 'assistant_message')).toEqual([])
    expect(events.filter((event) => event.type === 'assistant_delta')).toEqual([])
  })

  it('coalesces parallel tool continuations for one model request', async () => {
    const authorizations: AcpContinuationAuthorization[] = []
    let continuationRequests = 0
    let handle!: AgentSessionRunHandle
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'Before tools' })
      const firstTool = {
        toolCallId: 'parallel-1',
        toolName: 'activate_tool_groups',
        args: { groups: ['brief'] }
      }
      const secondTool = {
        toolCallId: 'parallel-2',
        toolName: 'activate_tool_groups',
        args: { groups: ['brief'] }
      }
      const [firstResponse, secondResponse] = await Promise.all([
        options.onToolRequest?.({ ...firstTool, modelRequestId }, new AbortController().signal),
        options.onToolRequest?.({ ...secondTool, modelRequestId }, new AbortController().signal)
      ])
      if (firstResponse === undefined || secondResponse === undefined) {
        throw new Error('Missing tool responses')
      }
      const settled = await Promise.all([
        options.authorizeContinuation?.(
          { ...firstTool, response: firstResponse },
          new AbortController().signal
        ),
        options.authorizeContinuation?.(
          { ...secondTool, response: secondResponse },
          new AbortController().signal
        )
      ])
      for (const authorization of settled) {
        if (authorization === undefined) throw new Error('Missing continuation authorization')
        authorizations.push(authorization)
      }
      await options.onEvent?.({ type: 'text', text: 'After tools' })
      return {
        sessionId: 'native-parallel',
        stopReason: 'end_turn',
        transportMode: 'mcp-stdio'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const events: AgentRuntimeEvent[] = []
    const narrativeAndToolOrder: string[] = []
    handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, vi.fn()),
      new AbortController().signal,
      async (event) => {
        events.push(event)
        if (event.type === 'assistant_message') {
          narrativeAndToolOrder.push(`assistant:${event.message.content}`)
        }
        if (event.type === 'model_call_requested') {
          continuationRequests += 1
          handle.authorizeModelCall({
            projectSessionId,
            agentSessionId,
            agentRunId,
            continuationId: event.continuationId,
            modelRequestId: nextModelRequestId,
            systemPrompt: 'Writing policy and captured editor context',
            interactionMode: 'write',
            activeToolGroups: [],
            runtimeMessageBudgetTokens: 10_000
          })
        }
      },
      async (request) => {
        narrativeAndToolOrder.push(`tool:${request.toolCallId}`)
        return successfulToolResponse(request, {
          activated: ['brief'],
          alreadyActive: [],
          activeGroups: ['brief']
        })
      }
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(narrativeAndToolOrder[0]).toBe('assistant:Before tools')
    expect(narrativeAndToolOrder.slice(1, 3).sort()).toEqual(['tool:parallel-1', 'tool:parallel-2'])
    expect(continuationRequests).toBe(1)
    expect(authorizations).toHaveLength(2)
    expect(authorizations[0]).toBe(authorizations[1])
    expect(authorizations[0]?.modelRequestId).toBe(nextModelRequestId)
    expect(events.map((event) => event.type)).toEqual([
      'assistant_delta',
      'assistant_message',
      'model_call_finished',
      'model_call_requested',
      'assistant_delta',
      'assistant_message',
      'model_call_finished'
    ])
    expect(
      events.filter(
        (event) => event.type === 'model_call_finished' && event.modelRequestId === modelRequestId
      )
    ).toHaveLength(1)
    expect(
      events.filter(
        (event) => event.type === 'assistant_message' && event.modelRequestId === modelRequestId
      )
    ).toHaveLength(1)
  })

  it('authorizes the next batch and reuses a settled authorization for a late parallel result', async () => {
    const authorizations: AcpContinuationAuthorization[] = []
    const authorizedModelRequestIds: string[] = []
    let handle!: AgentSessionRunHandle
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'First response' })
      const firstTool = {
        toolCallId: 'sequential-1',
        toolName: 'activate_tool_groups',
        args: { groups: ['brief'] }
      }
      const firstResponse = await options.onToolRequest?.(
        { ...firstTool, modelRequestId },
        new AbortController().signal
      )
      if (firstResponse === undefined) throw new Error('Missing tool response')
      const firstAuthorization = await options.authorizeContinuation?.(
        { ...firstTool, response: firstResponse },
        new AbortController().signal
      )
      if (firstAuthorization === undefined) throw new Error('Missing continuation authorization')
      authorizations.push(firstAuthorization)
      const lateResponse = await options.onToolRequest?.(
        { ...firstTool, toolCallId: 'late-parallel', modelRequestId },
        new AbortController().signal
      )
      if (lateResponse === undefined) throw new Error('Missing late parallel tool response')
      const lateAuthorization = await options.authorizeContinuation?.(
        { ...firstTool, response: lateResponse },
        new AbortController().signal
      )
      expect(lateAuthorization).toBe(firstAuthorization)

      await options.onEvent?.({ type: 'text', text: 'Second response' })
      const secondTool = {
        toolCallId: 'sequential-2',
        toolName: 'activate_tool_groups',
        args: { groups: ['brief'] }
      }
      const secondResponse = await options.onToolRequest?.(
        { ...secondTool, modelRequestId: nextModelRequestId },
        new AbortController().signal
      )
      if (secondResponse === undefined) throw new Error('Missing tool response')
      const secondAuthorization = await options.authorizeContinuation?.(
        { ...secondTool, response: secondResponse },
        new AbortController().signal
      )
      if (secondAuthorization === undefined) throw new Error('Missing continuation authorization')
      authorizations.push(secondAuthorization)

      await options.onEvent?.({ type: 'text', text: 'Final response' })
      return {
        sessionId: 'native-sequential',
        stopReason: 'end_turn',
        transportMode: 'mcp-stdio'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const events: AgentRuntimeEvent[] = []
    handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, vi.fn()),
      new AbortController().signal,
      async (event) => {
        events.push(event)
        if (event.type === 'model_call_requested') {
          const modelRequestId =
            authorizedModelRequestIds.length === 0 ? nextModelRequestId : thirdModelRequestId
          authorizedModelRequestIds.push(modelRequestId)
          handle.authorizeModelCall({
            projectSessionId,
            agentSessionId,
            agentRunId,
            continuationId: event.continuationId,
            modelRequestId,
            systemPrompt: 'Writing policy and captured editor context',
            interactionMode: 'write',
            activeToolGroups: [],
            runtimeMessageBudgetTokens: 10_000
          })
        }
      },
      async (request) =>
        successfulToolResponse(request, {
          activated: ['brief'],
          alreadyActive: [],
          activeGroups: ['brief']
        })
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(authorizedModelRequestIds).toEqual([nextModelRequestId, thirdModelRequestId])
    expect(authorizations.map((authorization) => authorization.modelRequestId)).toEqual([
      nextModelRequestId,
      thirdModelRequestId
    ])
    const finished = events.filter((event) => event.type === 'model_call_finished')
    expect(finished.map((event) => event.modelRequestId)).toEqual([
      modelRequestId,
      nextModelRequestId,
      thirdModelRequestId
    ])
    expect(events.filter((event) => event.type === 'model_call_requested')).toHaveLength(2)
  })

  it('carries the authorized budget and tool groups into the next native turn', async () => {
    let handle!: AgentSessionRunHandle
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      if (startTurn.mock.calls.length === 1) {
        const response = await options.onToolRequest?.(
          {
            toolCallId: 'budget-tool',
            toolName: 'activate_tool_groups',
            args: { groups: ['brief'] },
            modelRequestId
          },
          new AbortController().signal
        )
        if (response === undefined) throw new Error('Missing budget tool response')
        const authorization = await options.authorizeContinuation?.(
          {
            toolCallId: 'budget-tool',
            toolName: 'activate_tool_groups',
            args: { groups: ['brief'] },
            response
          },
          new AbortController().signal
        )
        expect(authorization).toMatchObject({
          modelRequestId: nextModelRequestId,
          runtimeMessageBudgetTokens: 12_000,
          activeToolGroups: ['brief']
        })
        handle.followUp({
          projectSessionId,
          agentSessionId,
          agentRunId,
          modelRequestId: thirdModelRequestId,
          pendingMessageId: '019c6a5c-8d34-7a8e-a602-3d37a52dc62b',
          content: 'Continue after the authorized budget change',
          timestamp: 2,
          systemPrompt: 'Follow-up writing context'
        })
        await options.onEvent?.({ type: 'text', text: 'First response' })
      } else {
        expect(options).toMatchObject({
          runtimeMessageBudgetTokens: 12_000,
          activeToolGroups: ['brief'],
          modelRequestId: thirdModelRequestId,
          continuationSystemPrompt: 'Follow-up writing context'
        })
        await options.onEvent?.({ type: 'text', text: 'Follow-up response' })
      }
      return {
        sessionId: 'native-budget-change',
        stopReason: 'end_turn',
        transportMode: 'mcp-stdio'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, vi.fn()),
      new AbortController().signal,
      async (event) => {
        if (event.type === 'model_call_requested') {
          handle.authorizeModelCall({
            projectSessionId,
            agentSessionId,
            agentRunId,
            continuationId: event.continuationId,
            modelRequestId: nextModelRequestId,
            systemPrompt: 'Writing policy and captured editor context',
            interactionMode: 'write',
            activeToolGroups: ['brief'],
            runtimeMessageBudgetTokens: 12_000
          })
        }
        if (event.type === 'follow_up_consumption_requested') {
          handle.authorizeFollowUpConsumption({
            projectSessionId,
            agentSessionId,
            agentRunId,
            consumptionId: event.consumptionId,
            pendingMessageId: event.pendingMessageId,
            modelRequestId: event.modelRequestId
          })
        }
      },
      async (request) =>
        successfulToolResponse(request, {
          activated: ['brief'],
          alreadyActive: [],
          activeGroups: ['brief']
        })
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(startTurn).toHaveBeenCalledTimes(2)
  })

  it('settles a reviewed proposal without another model call or native-session resume', async () => {
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      const toolRequest = {
        toolCallId: 'proposal-1',
        toolName: 'submit_brief_change',
        args: { changes: { title: 'Revised title' }, citationIds: [] }
      }
      const response = await options.onToolRequest?.(toolRequest, new AbortController().signal)
      if (response === undefined) throw new Error('Missing tool response')
      await expect(
        options.authorizeContinuation?.({ ...toolRequest, response }, new AbortController().signal)
      ).rejects.toThrow('ACP writing proposal requires review')
      return {
        sessionId: 'native-review',
        stopReason: 'end_turn',
        transportMode: 'mcp-over-acp'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const onSessionId = vi.fn()
    const handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, onSessionId),
      new AbortController().signal,
      async () => undefined,
      async (request) =>
        successfulToolResponse(
          request,
          submitChangeResultSchema.parse({
            proposal: {
              proposalId: '019c6a5c-8d34-7a8e-a602-3d37a52dc491',
              kind: 'brief_update',
              status: 'pending'
            },
            application: { status: 'not_applied' },
            continuation: 'pause_for_review',
            warnings: []
          })
        )
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'awaiting_review' })
    expect(onSessionId).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('cancels and revokes native sessions on close', async () => {
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      return await new Promise<{
        sessionId: string
        stopReason: 'cancelled'
        transportMode: 'prompt-only'
      }>((resolve) => {
        options.signal?.addEventListener(
          'abort',
          () =>
            resolve({
              sessionId: 'native-close',
              stopReason: 'cancelled',
              transportMode: 'prompt-only'
            }),
          { once: true }
        )
      })
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const onSessionId = vi.fn()
    const handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, onSessionId),
      new AbortController().signal,
      async () => undefined
    )
    const completion = expect(handle.completion).rejects.toThrow('Project is closing')

    await runtime.close()
    await completion
    expect(onSessionId).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('consumes an authorized Follow-up as the next native prompt', async () => {
    const pendingMessageId = '019c6a5c-8d34-7a8e-a602-3d37a52dc626'
    const followUp = {
      projectSessionId,
      agentSessionId,
      agentRunId,
      modelRequestId: nextModelRequestId,
      pendingMessageId,
      content: 'Follow with another paragraph',
      timestamp: 2,
      systemPrompt: 'Follow-up writing context'
    }
    let handle!: AgentSessionRunHandle
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      if (startTurn.mock.calls.length === 1) {
        handle.followUp(followUp)
        await options.onEvent?.({ type: 'text', text: 'First response' })
      } else {
        const response = await options.onToolRequest?.(
          {
            toolCallId: 'follow-up-tool',
            toolName: 'activate_tool_groups',
            args: { groups: ['brief'] },
            modelRequestId: nextModelRequestId
          },
          new AbortController().signal
        )
        if (response === undefined) throw new Error('Missing Follow-up tool response')
        const authorization = await options.authorizeContinuation?.(
          {
            toolCallId: 'follow-up-tool',
            toolName: 'activate_tool_groups',
            args: { groups: ['brief'] },
            response
          },
          new AbortController().signal
        )
        expect(authorization?.modelRequestId).toBe(thirdModelRequestId)
        await options.onEvent?.({ type: 'text', text: 'Follow-up response' })
      }
      return {
        sessionId: 'native-follow-up',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const onSessionId = vi.fn()
    const events: AgentRuntimeEvent[] = []
    handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, onSessionId),
      new AbortController().signal,
      async (event) => {
        events.push(event)
        if (event.type === 'follow_up_consumption_requested') {
          handle.authorizeFollowUpConsumption({
            projectSessionId,
            agentSessionId,
            agentRunId,
            consumptionId: event.consumptionId,
            pendingMessageId: event.pendingMessageId,
            modelRequestId: event.modelRequestId
          })
        }
        if (event.type === 'model_call_requested') {
          handle.authorizeModelCall({
            projectSessionId,
            agentSessionId,
            agentRunId,
            continuationId: event.continuationId,
            modelRequestId: thirdModelRequestId,
            systemPrompt: 'Follow-up writing context',
            interactionMode: 'write',
            activeToolGroups: ['brief'],
            runtimeMessageBudgetTokens: 10_000
          })
        }
      },
      async (request) =>
        successfulToolResponse(request, {
          activated: ['brief'],
          alreadyActive: [],
          activeGroups: ['brief']
        })
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(startTurn).toHaveBeenCalledTimes(2)
    expect(startTurn.mock.calls[1]?.[0]).toMatchObject({
      sessionId: 'native-follow-up',
      modelRequestId: nextModelRequestId,
      prompt: 'Follow with another paragraph'
    })
    expect('systemPrompt' in (startTurn.mock.calls[1]?.[0] ?? {})).toBe(false)
    expect(events.some((event) => event.type === 'follow_up_consumption_requested')).toBe(true)
    expect(onSessionId).toHaveBeenCalledExactlyOnceWith('native-follow-up')
  })

  it('resumes the same native session for an authorized Steer', async () => {
    const steering = {
      projectSessionId,
      agentSessionId,
      agentRunId,
      modelRequestId: nextModelRequestId,
      content: 'Use a more direct rewrite',
      timestamp: 2,
      systemPrompt: 'Steering writing context'
    }
    let handle!: AgentSessionRunHandle
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      if (startTurn.mock.calls.length === 1) {
        handle.steer(steering)
        return {
          sessionId: 'native-steer',
          stopReason: 'cancelled',
          transportMode: 'prompt-only'
        } as const
      }
      const response = await options.onToolRequest?.(
        {
          toolCallId: 'steering-tool',
          toolName: 'activate_tool_groups',
          args: { groups: ['brief'] },
          modelRequestId: nextModelRequestId
        },
        new AbortController().signal
      )
      if (response === undefined) throw new Error('Missing steering tool response')
      const authorization = await options.authorizeContinuation?.(
        {
          toolCallId: 'steering-tool',
          toolName: 'activate_tool_groups',
          args: { groups: ['brief'] },
          response
        },
        new AbortController().signal
      )
      expect(authorization?.modelRequestId).toBe(thirdModelRequestId)
      await options.onEvent?.({ type: 'text', text: 'Steered response' })
      return {
        sessionId: 'native-steer',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const onSessionId = vi.fn()
    handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, onSessionId),
      new AbortController().signal,
      async (event) => {
        if (event.type === 'model_call_requested') {
          handle.authorizeModelCall({
            projectSessionId,
            agentSessionId,
            agentRunId,
            continuationId: event.continuationId,
            modelRequestId: thirdModelRequestId,
            systemPrompt: 'Steering writing context',
            interactionMode: 'write',
            activeToolGroups: ['brief'],
            runtimeMessageBudgetTokens: 10_000
          })
        }
      },
      async (request) =>
        successfulToolResponse(request, {
          activated: ['brief'],
          alreadyActive: [],
          activeGroups: ['brief']
        })
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(startTurn).toHaveBeenCalledTimes(2)
    expect(startTurn.mock.calls[1]?.[0]).toMatchObject({
      sessionId: 'native-steer',
      modelRequestId: nextModelRequestId,
      prompt: 'Use a more direct rewrite'
    })
    expect(onSessionId).toHaveBeenCalledExactlyOnceWith('native-steer')
    expect(onSessionId).not.toHaveBeenCalledWith(null)
  })

  it('promotes a reserved Follow-up to Steer and deletes another without consumption', async () => {
    const pendingMessageId = '019c6a5c-8d34-7a8e-a602-3d37a52dc627'
    const actionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc628'
    const secondActionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc629'
    const followUp = {
      projectSessionId,
      agentSessionId,
      agentRunId,
      modelRequestId: nextModelRequestId,
      pendingMessageId,
      content: 'Promote this waiting message',
      timestamp: 2,
      systemPrompt: 'Waiting context'
    }
    let handle!: AgentSessionRunHandle
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      if (startTurn.mock.calls.length === 1) {
        handle.followUp(followUp)
        await handle.queueAction({
          operation: 'reserve_follow_up',
          projectSessionId,
          agentSessionId,
          agentRunId,
          actionId,
          pendingMessageId
        })
        await handle.queueAction({
          operation: 'commit_follow_up_steer',
          projectSessionId,
          agentSessionId,
          agentRunId,
          actionId: secondActionId,
          reservationId: actionId,
          modelRequestId: nextModelRequestId,
          systemPrompt: 'Promoted steering context'
        })
        handle.followUp(followUp)
        await handle.queueAction({
          operation: 'delete_follow_up',
          projectSessionId,
          agentSessionId,
          agentRunId,
          actionId: secondActionId,
          pendingMessageId
        })
        return {
          sessionId: 'native-promote',
          stopReason: 'cancelled',
          transportMode: 'prompt-only'
        } as const
      }
      await options.onEvent?.({ type: 'text', text: 'Promoted response' })
      return {
        sessionId: 'native-promote',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const events: AgentRuntimeEvent[] = []
    handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, vi.fn()),
      new AbortController().signal,
      async (event) => {
        events.push(event)
      }
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(startTurn).toHaveBeenCalledTimes(2)
    expect(startTurn.mock.calls[1]?.[0]).toMatchObject({
      prompt: 'Promote this waiting message',
      modelRequestId: nextModelRequestId
    })
    expect(events.some((event) => event.type === 'follow_up_consumption_requested')).toBe(false)
    expect(events.filter((event) => event.type === 'queue_action_completed')).toHaveLength(3)
  })

  it('maps bounded native progress and strips delivery-only context metadata', async () => {
    const deliver = vi.fn(() => ({
      capabilityId: 'capability-1',
      snapshotId: modelRequestId,
      observedAt: '2026-12-08T00:00:00.000Z',
      writingContext: { snapshotId: modelRequestId },
      bytes: 123
    }))
    const context = { deliver } as unknown as AcpContextDelivery
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      expect(options.embeddedContext).toEqual({
        capabilityId: 'capability-1',
        snapshotId: modelRequestId,
        observedAt: '2026-12-08T00:00:00.000Z',
        writingContext: { snapshotId: modelRequestId }
      })
      await options.onEvent?.({
        type: 'plan',
        entries: [{ content: 'Inspect evidence', status: 'in_progress', priority: 'high' }]
      })
      await options.onEvent?.({ type: 'usage', used: 100, size: 1_000 })
      await options.onEvent?.({
        type: 'available_commands',
        commands: [{ name: 'compact', description: 'Compact this session' }]
      })
      await options.onEvent?.({
        type: 'tool_call',
        toolCallId: 'tool-1',
        title: 'Read evidence',
        status: 'completed'
      })
      return {
        sessionId: 'native-progress',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({
      projectRoot: '/project',
      log,
      startTurn,
      context
    })
    const input = runtimeInput(runtime, vi.fn())
    if (input.acp !== undefined) input.acp.contextCapabilityId = 'capability-1'
    const events: AgentRuntimeEvent[] = []
    const handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      input,
      new AbortController().signal,
      async (event) => {
        events.push(event)
      }
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(events.filter((event) => event.type === 'acp_progress')).toHaveLength(4)
    expect(deliver).toHaveBeenCalledOnce()
  })

  it('accepts a typed form elicitation through the Main clarification tool', async () => {
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      const result = await options.onElicitation?.(
        {
          sessionId: 'native-elicitation',
          toolCallId: null,
          message: 'Provide one answer',
          properties: [
            { name: 'answer', questionId: 'q1', required: true, type: 'string', choices: [] }
          ],
          questions: [{ id: 'q1', header: 'Answer', question: 'Provide one answer', options: [] }]
        },
        new AbortController().signal
      )
      expect(result).toEqual({ action: 'accept', content: { answer: 'Approved text' } })
      return {
        sessionId: 'native-elicitation',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, vi.fn()),
      new AbortController().signal,
      async () => undefined,
      async (request) => {
        expect(request).toMatchObject({ toolName: 'ask_user' })
        return successfulToolResponse(request, {
          answers: [{ questionId: 'q1', kind: 'custom', value: 'Approved text' }]
        })
      }
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
  })

  it('bounds direct ACP ask_user headers before Main request validation', async () => {
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      const response = await options.onToolRequest?.(
        {
          toolCallId: 'direct-question',
          toolName: 'ask_user',
          args: {
            questions: [
              { id: 'q1', header: 'ACP subject', question: 'Choose ACP.', options: [] },
              {
                id: 'q2',
                header: 'Connection goals and implementation details',
                question: 'Choose the connection behavior.',
                options: []
              }
            ]
          },
          modelRequestId
        },
        new AbortController().signal
      )
      expect(response?.ok).toBe(true)
      return {
        sessionId: 'native-direct-question',
        stopReason: 'end_turn' as const,
        transportMode: 'mcp-stdio' as const
      }
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, vi.fn()),
      new AbortController().signal,
      async () => undefined,
      async (request) => {
        expect(request.toolName).toBe('ask_user')
        if (request.toolName !== 'ask_user') throw new Error('Unexpected tool')
        expect(request.args.questions[1]?.header.length).toBeLessThanOrEqual(12)
        expect(request.args.questions[1]?.question).toBe('Choose the connection behavior.')
        return successfulToolResponse(request, {
          answers: [{ questionId: 'q1', kind: 'custom', value: 'ACP' }]
        })
      }
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(startTurn).toHaveBeenCalledOnce()
  })

  it('creates a quick-action proposal before releasing its context capability', async () => {
    const sectionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc631'
    const revisionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc632'
    const block = {
      id: 'first',
      type: 'paragraph',
      props: {},
      content: [{ type: 'text', text: 'Before selected after', styles: {} }],
      children: []
    }
    const snapshot = {
      snapshotId: modelRequestId,
      observedAt: '2026-12-08T00:00:00.000Z',
      workspace: {
        sections: [
          {
            section: { sectionId, currentRevisionId: revisionId },
            revision: { sectionRevisionId: revisionId }
          }
        ]
      },
      sectionContents: new Map([[revisionId, [block]]]),
      editorContext: {
        activeSectionId: sectionId,
        activeBlockId: 'first',
        selectedBlockIds: ['first'],
        selectedText: 'selected',
        capturedRevisionId: revisionId
      }
    }
    const order: string[] = []
    const context = {
      deliver: vi.fn(() => ({
        capabilityId: 'quick-capability',
        snapshotId: modelRequestId,
        observedAt: '2026-12-08T00:00:00.000Z',
        writingContext: { snapshotId: modelRequestId },
        bytes: 123
      })),
      withSnapshot: vi.fn(async (input: { operation: (value: unknown) => unknown }) => {
        order.push('withSnapshot')
        return input.operation(snapshot)
      })
    } as unknown as AcpContextDelivery
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'replacement' })
      return {
        sessionId: 'native-quick-action',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({
      projectRoot: '/project',
      log,
      startTurn,
      context
    })
    const input = runtimeInput(runtime, vi.fn())
    if (input.acp !== undefined) {
      input.acp.contextCapabilityId = 'quick-capability'
      input.acp.quickAction = { action: 'rewrite', selectedText: 'selected' }
    }
    const handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      input,
      new AbortController().signal,
      async (event) => {
        if (event.type === 'model_call_finished') order.push('model_call_finished')
      },
      async (request) =>
        successfulToolResponse(
          request,
          submitChangeResultSchema.parse({
            proposal: {
              proposalId: '019c6a5c-8d34-7a8e-a602-3d37a52dc491',
              kind: 'section_patch',
              status: 'pending'
            },
            application: { status: 'not_applied' },
            continuation: 'continue',
            warnings: []
          })
        )
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
    expect(order).toEqual(['withSnapshot', 'model_call_finished'])
  })

  it('returns a normal decline when the user rejects a form elicitation', async () => {
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      const result = await options.onElicitation?.(
        {
          sessionId: 'native-decline',
          toolCallId: null,
          message: 'Provide one answer',
          properties: [
            { name: 'answer', questionId: 'q1', required: true, type: 'string', choices: [] }
          ],
          questions: [{ id: 'q1', header: 'Answer', question: 'Provide one answer', options: [] }]
        },
        new AbortController().signal
      )
      expect(result).toEqual({ action: 'decline' })
      return {
        sessionId: 'native-decline',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const runtime = new AcpAgentSessionRuntime({ projectRoot: '/project', log, startTurn })
    const handle = runtime.beginSessionRun(
      acpConfig(),
      '',
      runtimeInput(runtime, vi.fn()),
      new AbortController().signal,
      async () => undefined,
      async () => {
        throw new AgentUserQuestionDeclinedError()
      }
    )

    await expect(handle.completion).resolves.toEqual({ outcome: 'finished' })
  })
})
