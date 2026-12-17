import { describe, expect, it, vi } from 'vitest'
import type { AgentRuntimeEvent } from '../../shared/contracts/agent'
import type { AgentToolRequest, AgentToolResponse } from '../../shared/contracts/agent-tools'
import type { ProviderConfig } from '../../shared/contracts/providers'
import type { AgentSessionRunHandle, AgentSessionRunInput } from '../providers/gateways'
import type { ProjectDatabase } from '../project/project-database'
import { AcpAgentSessionRuntime } from './acp-runtime'
import { AcpContextDelivery } from './acp-context'
import { ManuscriptService } from '../manuscript/manuscript-service'
import type { startAcpTurn, AcpTurnOptions } from '../acp'
import type {
  AcpAgentId,
  AcpModelSelection,
  AcpNativeModelCatalog
} from '../../shared/contracts/acp-harness'
import {
  createDatabase,
  createService,
  FakeAgentRuntime,
  log,
  proposalToolResult
} from './session-service.test-support'
import { pendingSkillSnapshot } from './session-event-utils'
import { imageFixture } from '../../workers/agent-image-fixtures.test-support'
import { processAgentImage } from '../../workers/agent-image-process'

class HarnessRoutingRuntime extends FakeAgentRuntime {
  override beginSessionRun(
    config: ProviderConfig,
    credential: string,
    input: AgentSessionRunInput,
    signal: AbortSignal,
    onEvent: (event: AgentRuntimeEvent) => void | Promise<void>,
    onToolRequest?: (request: AgentToolRequest, signal: AbortSignal) => Promise<AgentToolResponse>
  ): AgentSessionRunHandle {
    if (input.acp !== undefined) {
      return input.acp.runtime.beginSessionRun(
        config,
        credential,
        input,
        signal,
        onEvent,
        onToolRequest
      )
    }
    return super.beginSessionRun(config, credential, input, signal, onEvent, onToolRequest)
  }
}

function nativeCatalog(agent: AcpAgentId): Extract<AcpNativeModelCatalog, { method: 'config' }> {
  return {
    agent,
    method: 'config',
    models: [
      { id: `${agent}-writer`, name: `${agent} Writer` },
      { id: `${agent}-fast`, name: `${agent} Fast` }
    ],
    effortOptions: [
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' }
    ],
    current: {
      method: 'config',
      model: { configId: 'model', value: `${agent}-writer` },
      effort: { configId: 'effort', value: 'low' }
    }
  }
}

function acpService(
  database: ProjectDatabase,
  startTurn: typeof startAcpTurn,
  tools?: {
    execute: (input: {
      toolCallEventId: string
      agentRunId: string
      args: { sectionId: string; operations: unknown[] }
    }) => Promise<unknown>
  },
  overrides: Parameters<typeof createService>[3] = {}
) {
  const routing = new HarnessRoutingRuntime()
  const manuscript = new ManuscriptService({
    database,
    projectId: '019c6a5c-8d34-7a8e-a602-3d37a52dc421',
    log
  })
  const acpContext = new AcpContextDelivery({
    projectSessionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc422',
    manuscript,
    log
  })
  const acpRuntime = new AcpAgentSessionRuntime({
    projectRoot: '/project',
    context: acpContext,
    log,
    startTurn
  })
  const discover = vi.fn(
    async ({ agent, preferredModelValue }: { agent: AcpAgentId; preferredModelValue?: string }) => {
      const catalog = nativeCatalog(agent)
      if (
        preferredModelValue !== undefined &&
        catalog.models.some((model) => model.id === preferredModelValue)
      ) {
        return {
          ...catalog,
          current: {
            ...catalog.current,
            model: { configId: 'model', value: preferredModelValue }
          }
        }
      }
      return catalog
    }
  )
  const service = createService(database, routing, undefined, {
    acpRuntime,
    acpModels: { discover },
    acpContext,
    skillRouter: {
      route: async () => ({
        snapshot: { ...pendingSkillSnapshot(), routingStatus: 'not_needed' },
        prompt: { mode: 'auto', mandatory: '', references: [] },
        modelRequestId: null
      })
    },
    ...(tools === undefined ? {} : { tools: tools as never }),
    ...overrides
  })
  return { service, acpRuntime, discover, routing }
}

const editorContext = { activeSectionId: null, activeBlockId: null, selectedBlockIds: [] }

describe('AgentSessionService ACP harness', () => {
  it('keeps Pi as the default and persists an immutable ACP run and native session', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'ACP response' })
      return {
        sessionId: 'native-complete',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const { service } = acpService(database, startTurn)
    const session = service.createSession('Harness selection')
    expect(session.harness).toEqual({ type: 'pi' })

    const selected = service.setHarness(session.agentSessionId, {
      type: 'acp',
      agent: 'opencode'
    })
    expect(selected.harness).toEqual({ type: 'acp', agent: 'opencode' })
    const started = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Use the selected harness',
      editorContext
    })
    await started.completion

    expect(service.requireRun(started.agentRunId)).toMatchObject({
      status: 'completed',
      harness: { type: 'acp', agent: 'opencode' },
      providerId: 'acp:opencode',
      api: 'acp'
    })
    expect(service.listEvents(session.agentSessionId)).toContainEqual(
      expect.objectContaining({
        type: 'assistant_message',
        payload: expect.objectContaining({ content: 'ACP response', provider: 'acp:opencode' })
      })
    )
    expect(
      database.immediate((native) =>
        native
          .prepare('SELECT acp_session_id FROM agent_sessions WHERE agent_session_id = ?')
          .pluck()
          .get(session.agentSessionId)
      )
    ).toBe('native-complete')
    expect(startTurn).toHaveBeenCalledExactlyOnceWith(
      expect.not.objectContaining({ sessionId: expect.anything() })
    )
    database.close()
  })

  it('uses the current interaction mode and persisted native session on a Plan to Write turn', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: `${options.interactionMode} response` })
      return {
        sessionId: 'native-plan-to-write',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const { service } = acpService(database, startTurn)
    const session = service.createSession('ACP Plan to Write', undefined, undefined, undefined, {
      type: 'acp',
      agent: 'opencode'
    })
    service.setInteractionMode(session.agentSessionId, 'plan')
    const planned = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Plan the new section',
      editorContext
    })
    await planned.completion

    service.setInteractionMode(session.agentSessionId, 'write')
    const written = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Write the new section',
      editorContext
    })
    await written.completion

    expect(startTurn).toHaveBeenCalledTimes(2)
    expect(startTurn.mock.calls[0]?.[0]).toMatchObject({ interactionMode: 'plan' })
    expect(startTurn.mock.calls[0]?.[0]).not.toHaveProperty('sessionId')
    expect(startTurn.mock.calls[1]?.[0]).toMatchObject({
      interactionMode: 'write',
      sessionId: 'native-plan-to-write'
    })
    expect(service.requireRun(planned.agentRunId).interactionMode).toBe('plan')
    expect(service.requireRun(written.agentRunId).interactionMode).toBe('write')
    database.close()
  })

  it('preserves ACP harness identity across conversation forks without resuming the native session', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'Forkable response' })
      return {
        sessionId: 'native-parent',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const { service } = acpService(database, startTurn)
    const session = service.createSession('ACP fork', undefined, undefined, undefined, {
      type: 'acp',
      agent: 'codex'
    })
    const started = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Create a forkable response',
      editorContext
    })
    await started.completion
    const target = service
      .listEvents(session.agentSessionId)
      .find((event) => event.type === 'assistant_message')
    if (target === undefined) throw new Error('Missing fork target')
    const fork = service.forkConversation({
      sourceSessionId: session.agentSessionId,
      targetEventId: target.agentEventId,
      requestId: '019c6a5c-8d34-7a8e-a602-3d37a52dc630'
    })

    expect(fork.harness).toEqual({ type: 'acp', agent: 'codex' })
    expect(
      database.immediate((native) =>
        native
          .prepare('SELECT acp_session_id FROM agent_sessions WHERE agent_session_id = ?')
          .pluck()
          .get(fork.agentSessionId)
      )
    ).toBeNull()
    database.close()
  })

  it('rejects active switching, interrupts on stop, and clears the native session on a later switch', async () => {
    const database = await createDatabase()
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
              sessionId: 'native-stop',
              stopReason: 'cancelled',
              transportMode: 'prompt-only'
            }),
          { once: true }
        )
      })
    })
    const { service } = acpService(database, startTurn)
    const session = service.createSession('Stop ACP', undefined, undefined, undefined, {
      type: 'acp',
      agent: 'opencode'
    })
    const started = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Stop this turn',
      editorContext
    })
    await vi.waitFor(() => expect(startTurn).toHaveBeenCalledOnce())
    expect(() =>
      service.setHarness(session.agentSessionId, { type: 'acp', agent: 'codex' })
    ).toThrow('Agent run must finish before changing the harness')

    await service.abort(started.agentRunId)
    await started.completion
    expect(service.requireRun(started.agentRunId).status).toBe('interrupted')
    const switched = service.setHarness(session.agentSessionId, { type: 'acp', agent: 'codex' })
    expect(switched.harness).toEqual({ type: 'acp', agent: 'codex' })
    expect(
      database.immediate((native) =>
        native
          .prepare('SELECT acp_session_id FROM agent_sessions WHERE agent_session_id = ?')
          .pluck()
          .get(session.agentSessionId)
      )
    ).toBeNull()
    database.close()
  })

  it('routes structured ACP tools through the existing durable proposal review path', async () => {
    const database = await createDatabase()
    const proposalId = '019c6a5c-8d34-7a8e-a602-3d37a52dc491'
    const execute = vi.fn(async (input: { toolCallEventId: string; agentRunId: string }) => {
      const now = new Date().toISOString()
      database.immediate((native) => {
        native
          .prepare(
            `INSERT INTO mutation_proposals (
                 mutation_proposal_id, agent_session_id, agent_run_id, tool_call_event_id,
                 agent_tool_call_id, kind, payload_json, base_revision_id,
                 base_brief_version, base_outline_version, status, decision_at,
                 applied_revision_id, applied_brief_version, applied_outline_version,
                 undo_revision_id, replaces_proposal_id, rejected_reason, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, 'brief_update', ?, NULL, 1, NULL, 'pending', NULL,
                         NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)`
          )
          .run(
            proposalId,
            session.agentSessionId,
            input.agentRunId,
            input.toolCallEventId,
            'proposal-tool-call',
            JSON.stringify({ schemaVersion: 1, kind: 'brief_update' }),
            now,
            now
          )
      })
      return proposalToolResult('brief_update')
    })
    const continuation = vi.fn()
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      const activationRequest = {
        toolCallId: 'activate-brief',
        toolName: 'activate_tool_groups',
        args: { groups: ['brief'] }
      }
      const activation = await options.onToolRequest?.(
        activationRequest,
        new AbortController().signal
      )
      if (activation === undefined) throw new Error('Missing activation response')
      await options.authorizeContinuation?.(
        { ...activationRequest, response: activation },
        new AbortController().signal
      )
      continuation()
      const proposalRequest = {
        toolCallId: 'proposal-tool-call',
        toolName: 'submit_brief_change',
        args: { changes: { title: 'Revised title' }, citationIds: [] }
      }
      const proposal = await options.onToolRequest?.(proposalRequest, new AbortController().signal)
      if (proposal === undefined) throw new Error('Missing proposal response')
      await options.authorizeContinuation?.(
        { ...proposalRequest, response: proposal },
        new AbortController().signal
      )
      throw new Error('Review pause must not authorize another model call')
    })
    const { service } = acpService(database, startTurn, { execute })
    const session = service.createSession('ACP proposal', 'manual', undefined, undefined, {
      type: 'acp',
      agent: 'opencode'
    })
    const started = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Propose a brief change',
      editorContext
    })
    await started.completion

    expect(continuation).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledOnce()
    expect(service.requireRun(started.agentRunId)).toMatchObject({
      status: 'completed',
      harness: { type: 'acp', agent: 'opencode' }
    })
    expect(service.listEvents(session.agentSessionId).at(-1)).toMatchObject({
      type: 'run_completed',
      payload: { outcome: 'awaiting_review', proposalId, proposalKind: 'brief_update' }
    })
    expect(service.listEvents(session.agentSessionId)).toContainEqual(
      expect.objectContaining({
        type: 'tool_call',
        payload: expect.objectContaining({ toolCallId: 'proposal-tool-call' })
      })
    )
    expect(
      database.immediate((native) =>
        native
          .prepare('SELECT status FROM mutation_proposals WHERE mutation_proposal_id = ?')
          .pluck()
          .get(proposalId)
      )
    ).toBe('pending')
    await expect(
      service.startRun({
        agentSessionId: session.agentSessionId,
        prompt: 'Bypass review',
        editorContext
      })
    ).rejects.toThrow('waiting for review')
    database.close()
  })

  it('persists native model and effort per harness and snapshots them on the run', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'Selected model response' })
      return {
        sessionId: 'native-selected-model',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const { service, discover } = acpService(database, startTurn)
    const session = service.createSession('ACP model selection', 'manual', undefined, undefined, {
      type: 'acp',
      agent: 'opencode'
    })
    const selection: AcpModelSelection = {
      method: 'config',
      model: { configId: 'model', value: 'opencode-fast' },
      effort: { configId: 'effort', value: 'high' }
    }

    await expect(service.getAcpModelCatalog(session.agentSessionId)).resolves.toMatchObject({
      selection: {
        model: { value: 'opencode-writer' },
        effort: { value: 'low' }
      },
      selectionStale: false
    })
    await service.setAcpModelSelection(session.agentSessionId, selection)
    await expect(
      service.setAcpModelSelection(
        session.agentSessionId,
        {
          method: 'config',
          model: { configId: 'model', value: 'opencode-writer' },
          effort: { configId: 'effort', value: 'low' }
        },
        () => {
          throw new Error('Project session revoked')
        }
      )
    ).rejects.toThrow('Project session revoked')
    await expect(service.getAcpModelCatalog(session.agentSessionId)).resolves.toMatchObject({
      selection
    })
    service.setHarness(session.agentSessionId, { type: 'pi' })
    service.setHarness(session.agentSessionId, { type: 'acp', agent: 'codex' })
    await expect(service.getAcpModelCatalog(session.agentSessionId)).resolves.toMatchObject({
      agent: 'codex',
      selection: { model: { value: 'codex-writer' } }
    })
    service.setHarness(session.agentSessionId, { type: 'acp', agent: 'opencode' })
    await expect(service.getAcpModelCatalog(session.agentSessionId)).resolves.toMatchObject({
      selection,
      selectionStale: false
    })

    const started = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Use the selected native model',
      editorContext
    })
    await started.completion
    expect(service.requireRun(started.agentRunId)).toMatchObject({
      status: 'completed',
      modelId: 'opencode-fast',
      modelLabel: 'opencode Fast · High',
      acpModel: selection
    })
    expect(startTurn).toHaveBeenCalledWith(expect.objectContaining({ model: selection }))
    expect(discover).toHaveBeenCalled()
    database.close()
  })

  it('validates effort against the selected model rather than the native current model', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'Model-specific effort response' })
      return {
        sessionId: 'native-model-specific-effort',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const { service, discover } = acpService(database, startTurn)
    const session = service.createSession('ACP model-specific effort', 'manual', null, 'off', {
      type: 'acp',
      agent: 'codex'
    })
    let allowUltra = true
    discover.mockImplementation(async ({ preferredModelValue }) => {
      const base = nativeCatalog('codex')
      const model = preferredModelValue ?? 'codex-writer'
      const efforts =
        model === 'codex-writer'
          ? [
              { id: 'low', name: 'Low' },
              { id: 'medium', name: 'Medium' }
            ]
          : allowUltra
            ? [
                { id: 'high', name: 'High' },
                { id: 'ultra', name: 'Ultra' }
              ]
            : [{ id: 'high', name: 'High' }]
      return {
        ...base,
        effortOptions: efforts,
        current: {
          method: 'config',
          model: { configId: 'model', value: model },
          effort: { configId: 'effort', value: efforts[0]?.id ?? 'high' }
        }
      }
    })

    await expect(
      service.setAcpModelSelection(session.agentSessionId, {
        method: 'config',
        model: { configId: 'model', value: 'codex-fast' },
        effort: { configId: 'effort', value: 'medium' }
      })
    ).rejects.toThrow('no longer advertised')
    const selection: AcpModelSelection = {
      method: 'config',
      model: { configId: 'model', value: 'codex-fast' },
      effort: { configId: 'effort', value: 'ultra' }
    }
    await service.setAcpModelSelection(session.agentSessionId, selection)
    const started = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Use the effort advertised for this model',
      editorContext
    })
    await started.completion
    expect(service.requireRun(started.agentRunId)).toMatchObject({
      status: 'completed',
      acpModel: selection
    })

    allowUltra = false
    await expect(service.getAcpModelCatalog(session.agentSessionId)).resolves.toMatchObject({
      selection,
      selectionStale: true
    })
    await expect(
      service.startRun({
        agentSessionId: session.agentSessionId,
        prompt: 'Do not substitute the current model effort',
        editorContext
      })
    ).rejects.toThrow('no longer advertised')
    expect(startTurn).toHaveBeenCalledOnce()
    expect(service.listRuns(session.agentSessionId)).toHaveLength(1)
    database.close()
  })

  it('recovers a cross-method stored selection without breaking the catalog', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async () => {
      throw new Error('No run is needed for this catalog regression')
    })
    const { service } = acpService(database, startTurn as typeof startAcpTurn)
    const session = service.createSession('ACP method upgrade', 'manual', null, 'off', {
      type: 'acp',
      agent: 'codex'
    })
    database.immediate((native) => {
      native
        .prepare(
          'UPDATE agent_sessions SET acp_model_selections_json = ? WHERE agent_session_id = ?'
        )
        .run(
          JSON.stringify({ codex: { method: 'model', modelId: 'codex-legacy[high]' } }),
          session.agentSessionId
        )
    })

    await expect(service.getAcpModelCatalog(session.agentSessionId)).resolves.toMatchObject({
      selection: nativeCatalog('codex').current,
      selectionStale: true
    })
    const replacement: AcpModelSelection = {
      method: 'config',
      model: { configId: 'model', value: 'codex-fast' },
      effort: { configId: 'effort', value: 'high' }
    }
    await service.setAcpModelSelection(session.agentSessionId, replacement)
    await expect(service.getAcpModelCatalog(session.agentSessionId)).resolves.toMatchObject({
      selection: replacement,
      selectionStale: false
    })
    database.close()
  })

  it('does not persist an unadvertised native current model during run adoption', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async () => {
      throw new Error('An invalid native current model must never reach the transport')
    })
    const { service, discover } = acpService(database, startTurn as typeof startAcpTurn)
    const session = service.createSession('ACP stale native current', 'manual', null, 'off', {
      type: 'acp',
      agent: 'opencode'
    })
    const removed = {
      method: 'config',
      model: { configId: 'model', value: 'removed-native-model' },
      effort: { configId: 'effort', value: 'low' }
    } as const satisfies AcpModelSelection
    discover.mockResolvedValue({ ...nativeCatalog('opencode'), current: removed })

    await expect(service.getAcpModelCatalog(session.agentSessionId)).resolves.toMatchObject({
      selection: removed,
      selectionStale: true
    })
    await expect(
      service.startRun({
        agentSessionId: session.agentSessionId,
        prompt: 'Do not adopt or run the removed model',
        editorContext
      })
    ).rejects.toThrow('Choose another model')
    expect(service.listRuns(session.agentSessionId)).toEqual([])
    expect(
      database.immediate((native) =>
        native
          .prepare(
            'SELECT acp_model_selections_json FROM agent_sessions WHERE agent_session_id = ?'
          )
          .pluck()
          .get(session.agentSessionId)
      )
    ).toBe('{}')
    database.close()
  })

  it('allows text-only ACP turns after a Pi conversation used an image', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'Text-only ACP response' })
      return {
        sessionId: 'native-after-image',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const { service } = acpService(database, startTurn)
    const session = service.createSession('Pi image then ACP')
    const bytes = imageFixture()
    const image = await service.attachments.store(
      session.agentSessionId,
      'history.png',
      bytes,
      'image/png',
      processAgentImage(bytes, 'image/png')
    )
    const piRun = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Inspect this image with Pi',
      attachmentIds: [image.attachment_id],
      editorContext
    })
    const persistedPiRun = service.requireRun(piRun.agentRunId)
    expect(
      persistedPiRun.status,
      persistedPiRun.errorDetails?.message ?? persistedPiRun.errorCode ?? 'missing error code'
    ).toBe('running')
    await service.abort(piRun.agentRunId)
    await piRun.completion

    service.setHarness(session.agentSessionId, { type: 'acp', agent: 'opencode' })
    const started = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Continue with text only',
      editorContext
    })
    await started.completion

    expect(service.requireRun(started.agentRunId)).toMatchObject({
      status: 'completed',
      harness: { type: 'acp', agent: 'opencode' }
    })
    expect(startTurn).toHaveBeenCalledOnce()
    database.close()
  })

  it('keeps Pi model and Thinking state isolated from ACP selection', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async () => {
      throw new Error('No run is needed for this selection regression')
    })
    const { service } = acpService(database, startTurn as typeof startAcpTurn)
    const session = service.createSession('ACP Pi isolation', 'manual', null, 'off', {
      type: 'acp',
      agent: 'opencode'
    })
    await service.setAcpModelSelection(session.agentSessionId, {
      method: 'config',
      model: { configId: 'model', value: 'opencode-fast' },
      effort: { configId: 'effort', value: 'high' }
    })

    expect(service.getSession(session.agentSessionId)).toMatchObject({
      modelSelection: null,
      thinkingLevel: 'off'
    })
    expect(() =>
      service.setModelSelection(session.agentSessionId, {
        presetId: 'custom:fixture',
        modelId: 'writer'
      })
    ).toThrow('Switch to Pi')
    expect(() => service.setThinkingLevel(session.agentSessionId, 'high')).toThrow('Switch to Pi')
    service.setHarness(session.agentSessionId, { type: 'pi' })
    expect(() =>
      service.setModelSelection(session.agentSessionId, {
        presetId: 'custom:fixture',
        modelId: 'writer'
      })
    ).not.toThrow()
    expect(service.getSession(session.agentSessionId)).toMatchObject({
      modelSelection: { presetId: 'custom:fixture', modelId: 'writer' },
      thinkingLevel: 'off'
    })
    database.close()
  })

  it('keeps per-harness preferences on forks without inheriting the native session', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'text', text: 'Fork source' })
      return {
        sessionId: 'native-fork-source',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const { service } = acpService(database, startTurn)
    const session = service.createSession('ACP model fork', 'manual', undefined, undefined, {
      type: 'acp',
      agent: 'codex'
    })
    const selection: AcpModelSelection = {
      method: 'config',
      model: { configId: 'model', value: 'codex-fast' },
      effort: { configId: 'effort', value: 'high' }
    }
    await service.setAcpModelSelection(session.agentSessionId, selection)
    const started = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Create a fork',
      editorContext
    })
    await started.completion
    const target = service
      .listEvents(session.agentSessionId)
      .find((event) => event.type === 'assistant_message')
    if (target === undefined) throw new Error('Missing fork target')
    const fork = service.forkConversation({
      sourceSessionId: session.agentSessionId,
      targetEventId: target.agentEventId,
      requestId: '019c6a5c-8d34-7a8e-a602-3d37a52dc631'
    })

    await expect(service.getAcpModelCatalog(fork.agentSessionId)).resolves.toMatchObject({
      selection,
      selectionStale: false
    })
    expect(
      database.immediate((native) =>
        native
          .prepare('SELECT acp_session_id FROM agent_sessions WHERE agent_session_id = ?')
          .pluck()
          .get(fork.agentSessionId)
      )
    ).toBeNull()
    database.close()
  })

  it('marks removed capabilities stale and blocks the run without a durable fallback', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async () => {
      throw new Error('A stale selection must never reach the transport')
    })
    const { service, discover } = acpService(database, startTurn as typeof startAcpTurn)
    const session = service.createSession('ACP stale model', 'manual', undefined, undefined, {
      type: 'acp',
      agent: 'opencode'
    })
    const selection: AcpModelSelection = {
      method: 'config',
      model: { configId: 'model', value: 'opencode-fast' },
      effort: { configId: 'effort', value: 'high' }
    }
    await service.setAcpModelSelection(session.agentSessionId, selection)
    await expect(
      service.setAcpModelSelection(session.agentSessionId, {
        ...selection,
        model: { configId: 'mode', value: 'plan' }
      })
    ).rejects.toThrow('no longer advertised')
    discover.mockResolvedValue({
      ...nativeCatalog('opencode'),
      models: [{ id: 'opencode-writer', name: 'opencode Writer' }]
    })

    await expect(service.getAcpModelCatalog(session.agentSessionId)).resolves.toMatchObject({
      selection,
      selectionStale: true,
      current: { model: { value: 'opencode-writer' } }
    })
    await expect(
      service.startRun({
        agentSessionId: session.agentSessionId,
        prompt: 'This must not run with a substituted model',
        editorContext
      })
    ).rejects.toThrow('no longer advertised')
    expect(service.listRuns(session.agentSessionId)).toEqual([])
    expect(startTurn).not.toHaveBeenCalled()
    await expect(service.setAcpModelSelection(session.agentSessionId, selection)).rejects.toThrow(
      'no longer advertised'
    )
    database.close()
  })

  it.each(['opencode', 'codex'] as const)(
    'creates a reviewed quick-action draft through the %s prompt-only fallback',
    async (agent) => {
      const database = await createDatabase()
      const manuscript = new ManuscriptService({
        database,
        projectId: '019c6a5c-8d34-7a8e-a602-3d37a52dc421',
        log
      })
      const section = manuscript.assemble().sections[0]
      if (section === undefined) throw new Error('Missing fixture section')
      const base = manuscript.getRevision(section.revision.sectionRevisionId)
      const revised = manuscript.appendRevision({
        sectionId: section.section.sectionId,
        baseRevisionId: base.sectionRevisionId,
        baseContentHash: base.contentHash,
        source: 'manual',
        content: [
          {
            id: 'quick-block',
            type: 'paragraph',
            props: {
              backgroundColor: 'default',
              textColor: 'default',
              textAlignment: 'left'
            },
            content: [{ type: 'text', text: 'Before selected after', styles: {} }],
            children: []
          }
        ]
      })
      const execute = vi.fn(
        async (input: {
          toolCallEventId: string
          agentRunId: string
          args: { sectionId: string; operations: unknown[] }
        }) => {
          const now = new Date().toISOString()
          database.immediate((native) => {
            native
              .prepare(
                `INSERT INTO mutation_proposals (
                     mutation_proposal_id, agent_session_id, agent_run_id, tool_call_event_id,
                     agent_tool_call_id, kind, payload_json, base_revision_id,
                     base_brief_version, base_outline_version, status, decision_at,
                     applied_revision_id, applied_brief_version, applied_outline_version,
                     undo_revision_id, replaces_proposal_id, rejected_reason, created_at, updated_at
                   ) VALUES (?, ?, ?, ?, ?, 'section_patch', ?, ?, NULL, NULL, 'pending', NULL,
                             NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)`
              )
              .run(
                '019c6a5c-8d34-7a8e-a602-3d37a52dc491',
                session.agentSessionId,
                input.agentRunId,
                input.toolCallEventId,
                'app-owned-quick-action',
                JSON.stringify({ schemaVersion: 1, kind: 'section_patch' }),
                revised.sectionRevisionId,
                now,
                now
              )
          })
          return proposalToolResult('section_patch')
        }
      )
      const startTurn = vi.fn(async (options: AcpTurnOptions) => {
        await options.onEvent?.({ type: 'text', text: 'replacement' })
        return {
          sessionId: `native-${agent}-quick`,
          stopReason: 'end_turn',
          transportMode: 'prompt-only'
        } as const
      })
      const { service } = acpService(database, startTurn, { execute })
      const session = service.createSession('Quick action', 'manual', undefined, undefined, {
        type: 'acp',
        agent
      })
      const started = await service.startRun({
        agentSessionId: session.agentSessionId,
        prompt: 'Rewrite the selected text',
        presentation: {
          kind: 'quick_action',
          action: 'rewrite',
          label: 'Rewrite',
          selectedText: 'selected',
          displayInstruction: null
        },
        editorContext: {
          activeSectionId: section.section.sectionId,
          activeBlockId: 'quick-block',
          selectedBlockIds: ['quick-block'],
          selectedText: 'selected',
          capturedRevisionId: revised.sectionRevisionId
        }
      })
      await started.completion

      const quickActionRun = service.requireRun(started.agentRunId)
      expect(
        quickActionRun.status,
        quickActionRun.errorDetails?.message ?? quickActionRun.errorCode ?? 'missing error code'
      ).toBe('completed')
      expect(execute).toHaveBeenCalledOnce()
      const call = execute.mock.calls[0]?.[0]
      expect(call?.args.sectionId).toBe(section.section.sectionId)
      expect(call?.args.operations).toEqual([
        expect.objectContaining({
          type: 'replaceBlockText',
          target: expect.objectContaining({ blockId: 'quick-block' }),
          text: 'Before replacement after'
        })
      ])
      expect(service.listEvents(session.agentSessionId).at(-1)).toMatchObject({
        type: 'run_completed',
        payload: {
          outcome: 'awaiting_review',
          proposalId: '019c6a5c-8d34-7a8e-a602-3d37a52dc491',
          proposalKind: 'section_patch'
        }
      })
      expect(service.listEvents(session.agentSessionId)).toContainEqual(
        expect.objectContaining({
          type: 'tool_call',
          payload: expect.objectContaining({ toolName: 'submit_section_change' })
        })
      )
      expect(
        database.immediate((native) =>
          native
            .prepare('SELECT acp_session_id FROM agent_sessions WHERE agent_session_id = ?')
            .pluck()
            .get(session.agentSessionId)
        )
      ).toBeNull()
      database.close()
    }
  )

  it('uses the Follow-up prompt for its first ACP tool continuation', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      if (startTurn.mock.calls.length === 1) {
        const active = service.projectActivitySnapshot().runs.at(-1)
        if (active === undefined) throw new Error('The initial ACP run is missing')
        await service.followUp(active.agentRunId, 'Follow up with a different writing request')
        await options.onEvent?.({ type: 'text', text: 'Initial response' })
        return {
          sessionId: 'native-follow-up-prompt',
          stopReason: 'end_turn',
          transportMode: 'mcp-stdio'
        } as const
      }

      const response = await options.onToolRequest?.(
        {
          toolCallId: 'follow-up-read',
          toolName: 'activate_tool_groups',
          args: { groups: ['brief'] },
          modelRequestId: options.modelRequestId
        },
        new AbortController().signal
      )
      if (response === undefined) throw new Error('Missing Follow-up tool response')
      const authorization = await options.authorizeContinuation?.(
        {
          toolCallId: 'follow-up-read',
          toolName: 'activate_tool_groups',
          args: { groups: ['brief'] },
          response
        },
        new AbortController().signal
      )
      expect(authorization?.systemPrompt).toBe(options.continuationSystemPrompt)
      await options.onEvent?.({ type: 'text', text: 'Follow-up response' })
      return {
        sessionId: 'native-follow-up-prompt',
        stopReason: 'end_turn',
        transportMode: 'mcp-stdio'
      } as const
    })
    const { service } = acpService(database, startTurn)
    const session = service.createSession('ACP Follow-up prompt', 'manual', null, 'off', {
      type: 'acp',
      agent: 'opencode'
    })
    const started = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Start with the original writing request',
      editorContext
    })

    await started.completion
    expect(startTurn).toHaveBeenCalledTimes(2)
    expect(startTurn.mock.calls[1]?.[0].continuationSystemPrompt).not.toBe(
      startTurn.mock.calls[0]?.[0].continuationSystemPrompt
    )
    expect(service.requireRun(started.agentRunId).status).toBe('completed')
    database.close()
  })

  it('persists bounded native progress without persisting raw thought', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      await options.onEvent?.({ type: 'thought', text: 'Hidden reasoning' })
      await options.onEvent?.({ type: 'usage', used: 100, size: 1_000 })
      await options.onEvent?.({
        type: 'available_commands',
        commands: [{ name: 'compact', description: 'Compact this session' }]
      })
      await options.onEvent?.({
        type: 'tool_call',
        toolCallId: 'native-tool-1',
        title: 'Read evidence',
        status: 'completed'
      })
      return {
        sessionId: 'native-progress-events',
        stopReason: 'end_turn',
        transportMode: 'mcp-stdio'
      } as const
    })
    const { service } = acpService(database, startTurn)
    const session = service.createSession('ACP progress', 'manual', null, 'off', {
      type: 'acp',
      agent: 'codex'
    })
    const started = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Report native progress',
      editorContext
    })
    await started.completion

    const progress = service
      .listEvents(session.agentSessionId)
      .filter((event) => event.type === 'acp_progress')
    expect(progress).toHaveLength(3)
    expect(progress.map((event) => event.payload.kind)).toEqual(['usage', 'commands', 'tool'])
    expect(JSON.stringify(progress)).not.toContain('Hidden reasoning')
    expect(JSON.stringify(progress)).not.toContain('rawInput')
    database.close()
  })

  it('uses the shared Main Writing Skill preparation for ACP', async () => {
    const database = await createDatabase()
    const route = vi.fn(async () => ({
      snapshot: { ...pendingSkillSnapshot(), routingStatus: 'available' as const },
      prompt: {
        mode: 'auto' as const,
        mandatory: '<skill name="fixture">SHARED_SKILL_RULE</skill>',
        references: []
      },
      modelRequestId: null
    }))
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      expect(options.continuationSystemPrompt).toContain('SHARED_SKILL_RULE')
      return {
        sessionId: 'native-skill',
        stopReason: 'end_turn',
        transportMode: 'mcp-stdio'
      } as const
    })
    const { service } = acpService(database, startTurn, undefined, {
      skillRouter: { route }
    })
    const session = service.createSession('ACP skills', 'manual', null, 'off', {
      type: 'acp',
      agent: 'opencode'
    })
    const started = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Apply the writing skill',
      editorContext
    })
    await started.completion

    expect(route).toHaveBeenCalledOnce()
    expect(service.requireRun(started.agentRunId).skillSnapshot).toMatchObject({
      mode: 'auto',
      routingStatus: 'not_needed'
    })
    database.close()
  })

  it('never invokes Pi automatic compaction for ACP history', async () => {
    const database = await createDatabase()
    const summarizeHistory = vi.fn(async () => {
      throw new Error('Pi summarizer must not run for ACP')
    })
    const startTurn = vi.fn(async () => ({
      sessionId: 'native-large-history',
      stopReason: 'end_turn' as const,
      transportMode: 'prompt-only' as const
    }))
    const { service } = acpService(database, startTurn, undefined, { summarizeHistory })
    const session = service.createSession('ACP large history', 'manual', null, 'off', {
      type: 'acp',
      agent: 'opencode'
    })

    for (let index = 0; index < 6; index += 1) {
      const started = await service.startRun({
        agentSessionId: session.agentSessionId,
        prompt: `${index}:${'x'.repeat(240_000)}`,
        editorContext
      })
      await started.completion
      expect(service.requireRun(started.agentRunId).status).toBe('completed')
    }
    expect(summarizeHistory).not.toHaveBeenCalled()
    database.close()
  })

  it('records a form decline without fabricating a tool result', async () => {
    const database = await createDatabase()
    const startTurn = vi.fn(async (options: AcpTurnOptions) => {
      const elicitation = options.onElicitation?.(
        {
          sessionId: 'native-decline-service',
          toolCallId: null,
          message: 'Provide one answer',
          properties: [
            { name: 'answer', questionId: 'q1', required: true, type: 'string', choices: [] }
          ],
          questions: [{ id: 'q1', header: 'Answer', question: 'Provide one answer', options: [] }]
        },
        options.signal ?? new AbortController().signal
      )
      if (elicitation === undefined) throw new Error('Missing elicitation handler')
      await vi.waitFor(() => {
        expect(service.projectActivitySnapshot().runs[0]?.pendingQuestion).not.toBeNull()
      })
      const active = service.projectActivitySnapshot().runs[0]
      const pending = active?.pendingQuestion
      if (active === undefined || pending == null) throw new Error('Missing pending clarification')
      await service.answerUserQuestion({
        agentSessionId: session.agentSessionId,
        agentRunId: active.agentRunId,
        toolCallId: pending.toolCallId,
        answers: [],
        action: 'decline'
      })
      expect(await elicitation).toEqual({ action: 'decline' })
      return {
        sessionId: 'native-decline-service',
        stopReason: 'end_turn',
        transportMode: 'prompt-only'
      } as const
    })
    const { service } = acpService(database, startTurn)
    const session = service.createSession('ACP decline', 'manual', null, 'off', {
      type: 'acp',
      agent: 'codex'
    })
    const started = await service.startRun({
      agentSessionId: session.agentSessionId,
      prompt: 'Ask for a decision',
      editorContext
    })
    await started.completion

    const events = service.listEvents(session.agentSessionId)
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'user_message',
        payload: expect.objectContaining({
          delivery: 'clarification',
          content: expect.stringContaining('declined')
        })
      })
    )
    expect(events.some((event) => event.type === 'tool_result')).toBe(false)
    database.close()
  })
})
