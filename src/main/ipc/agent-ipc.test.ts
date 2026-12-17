import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../../shared/contracts/channels'
import type { MutationProposalRecord } from '../../shared/contracts/agent-mutations'
import { registerAgentIpc, type AgentIpcMain } from './agent-ipc'

const projectSessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc900'
const agentSessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc901'
const agentRunId = '019c6a5c-8d34-7a8e-a602-3d37a52dc902'
type ListedProposal = Pick<
  MutationProposalRecord,
  'proposalId' | 'agentSessionId' | 'agentRunId' | 'kind' | 'status' | 'rejectedReason'
>

describe('Agent session IPC', () => {
  it('selects one harness through the authorized session boundary', async () => {
    const value = harness()
    const updated = {
      ...value.sessions.listSessions()[0],
      harness: { type: 'acp', agent: 'opencode' } as const
    }
    value.sessions.setHarness.mockReturnValue(updated)
    await expect(
      value.invoke(IPC_CHANNELS.agentSetHarness, {
        projectSessionId,
        agentSessionId,
        harness: { type: 'acp', agent: 'opencode' }
      })
    ).resolves.toMatchObject({ harness: { type: 'acp', agent: 'opencode' } })
    expect(value.sessions.setHarness).toHaveBeenCalledExactlyOnceWith(agentSessionId, {
      type: 'acp',
      agent: 'opencode'
    })
    await expect(
      value.invoke(IPC_CHANNELS.agentSetHarness, {
        projectSessionId,
        agentSessionId,
        harness: { type: 'acp', agent: 'unknown' }
      })
    ).rejects.toThrow()
    await expect(
      value.invoke(IPC_CHANNELS.agentSetHarness, {
        projectSessionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc999',
        agentSessionId,
        harness: { type: 'pi' }
      })
    ).rejects.toThrow('stale')

    value.sessions.createSession.mockReturnValue(updated)
    await value.invoke(IPC_CHANNELS.agentCreateSession, {
      projectSessionId,
      harness: { type: 'acp', agent: 'opencode' }
    })
    expect(value.catalog.resolve).not.toHaveBeenCalled()
    expect(value.sessions.createSession).toHaveBeenCalledWith(
      'New conversation',
      undefined,
      null,
      'off',
      { type: 'acp', agent: 'opencode' }
    )
  })

  it('discovers and persists native ACP models through typed authorized endpoints', async () => {
    const value = harness()
    const selection = {
      method: 'config' as const,
      model: { configId: 'model', value: 'writer-fast' },
      effort: { configId: 'effort', value: 'high' }
    }
    const catalog = {
      agent: 'opencode' as const,
      method: 'config' as const,
      models: [{ id: 'writer-fast', name: 'Writer Fast' }],
      effortOptions: [{ id: 'high', name: 'High' }],
      current: selection,
      selection,
      selectionStale: false
    }
    value.sessions.getAcpModelCatalog.mockResolvedValue(catalog)
    value.sessions.setAcpModelSelection.mockResolvedValue({
      ...value.sessions.listSessions()[0],
      harness: { type: 'acp', agent: 'opencode' }
    })

    await expect(
      value.invoke(IPC_CHANNELS.agentAcpModelCatalog, { projectSessionId, agentSessionId })
    ).resolves.toEqual(catalog)
    expect(value.sessions.getAcpModelCatalog).toHaveBeenCalledExactlyOnceWith(agentSessionId)
    await expect(
      value.invoke(IPC_CHANNELS.agentSetAcpModelSelection, {
        projectSessionId,
        agentSessionId,
        selection
      })
    ).resolves.toMatchObject({ harness: { type: 'acp', agent: 'opencode' } })
    expect(value.sessions.setAcpModelSelection).toHaveBeenCalledExactlyOnceWith(
      agentSessionId,
      selection,
      expect.any(Function)
    )
    await expect(
      value.invoke(IPC_CHANNELS.agentSetAcpModelSelection, {
        projectSessionId,
        agentSessionId,
        selection: { ...selection, extra: true }
      })
    ).rejects.toThrow()
    await expect(
      value.invoke(IPC_CHANNELS.agentAcpModelCatalog, {
        projectSessionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc999',
        agentSessionId
      })
    ).rejects.toThrow('stale')
    value.registration.unregister()
    expect(value.ipc.removeHandler).toHaveBeenCalledWith(IPC_CHANNELS.agentAcpModelCatalog)
    expect(value.ipc.removeHandler).toHaveBeenCalledWith(IPC_CHANNELS.agentSetAcpModelSelection)
  })

  it('validates fork input, sender and revoked capabilities without provider preparation', async () => {
    const value = harness()
    const input = {
      projectSessionId,
      sourceSessionId: agentSessionId,
      targetEventId: '019c6a5c-8d34-7a8e-a602-3d37a52dc920',
      requestId: '019c6a5c-8d34-7a8e-a602-3d37a52dc921'
    }
    await expect(value.invoke(IPC_CHANNELS.agentForkConversation, input)).resolves.toMatchObject({
      agentSessionId
    })
    expect(value.sessions.forkConversation).toHaveBeenCalledWith(input)
    await expect(
      value.invoke(IPC_CHANNELS.agentForkConversation, { ...input, requestId: 'invalid' })
    ).rejects.toThrow()
    await expect(
      value.invoke(IPC_CHANNELS.agentForkConversation, {
        ...input,
        projectSessionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc999'
      })
    ).rejects.toThrow('stale')
    const unauthorized = {
      senderFrame: { url: 'https://attacker.invalid/' },
      sender: value.sender
    } as unknown as IpcMainInvokeEvent
    await expect(
      value.handlers.get(IPC_CHANNELS.agentForkConversation)?.(
        unauthorized as never,
        input as never
      )
    ).rejects.toThrow('Unauthorized IPC sender')
    expect(value.sessions.forkConversation).toHaveBeenCalledOnce()
    await expect(
      value.invoke(IPC_CHANNELS.agentGetSession, { projectSessionId, agentSessionId })
    ).resolves.toMatchObject({ agentSessionId })
  })

  it('validates edit input and revoked project capabilities before dispatch', async () => {
    const value = harness()
    const input = {
      projectSessionId,
      agentSessionId,
      targetEventId: '019c6a5c-8d34-7a8e-a602-3d37a52dc920',
      expectedThroughSequence: 3,
      content: 'Edited instruction',
      editorContext: { activeSectionId: null, activeBlockId: null, selectedBlockIds: [] }
    }
    await expect(value.invoke(IPC_CHANNELS.agentEditLastMessage, input)).resolves.toMatchObject({
      run: { agentRunId }
    })
    expect(value.sessions.editLastMessageAndRestart).toHaveBeenCalledWith(input)
    for (const content of ['', ' '.repeat(4), 'x'.repeat(262_145)]) {
      await expect(
        value.invoke(IPC_CHANNELS.agentEditLastMessage, { ...input, content })
      ).rejects.toThrow()
    }
    await expect(
      value.invoke(IPC_CHANNELS.agentEditLastMessage, {
        ...input,
        projectSessionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc999'
      })
    ).rejects.toThrow('stale')
    expect(value.sessions.editLastMessageAndRestart).toHaveBeenCalledOnce()
  })

  it('installs the session lease before querying replay and completes it explicitly', async () => {
    const value = harness()
    const page = await value.invoke(IPC_CHANNELS.agentSubscribeEvents, {
      projectSessionId,
      agentSessionId,
      subscriptionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc903',
      afterSequence: 0
    })
    expect(page).toMatchObject({ events: [], hasMore: false })
    expect(value.order).toEqual(['subscribe', 'replay'])
    await value.invoke(IPC_CHANNELS.agentCompleteReplay, {
      projectSessionId,
      agentSessionId,
      subscriptionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc903',
      afterSequence: 0
    })
    expect(value.broker.completeReplay).toHaveBeenCalledWith(11, expect.any(String))
  })

  it('installs project activity delivery before reading the live-run snapshot', async () => {
    const value = harness()
    const snapshot = await value.invoke(IPC_CHANNELS.agentSubscribeActivity, {
      projectSessionId,
      subscriptionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc904'
    })

    expect(snapshot).toMatchObject({ activeCount: 0, runs: [], compactions: [] })
    expect(value.order).toEqual(['subscribe-activity', 'activity-snapshot'])
    await value.invoke(IPC_CHANNELS.agentCompleteActivitySnapshot, {
      projectSessionId,
      subscriptionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc904'
    })
    expect(value.broker.completeActivitySnapshot).toHaveBeenCalledWith(11, expect.any(String))
  })

  it('validates editor scope and starts a new immutable run through Main authority', async () => {
    const value = harness()
    const result = await value.invoke(IPC_CHANNELS.agentStartRun, {
      projectSessionId,
      agentSessionId,
      prompt: 'Draft from this section.',
      scope: 'section',
      editorContext: {
        activeSectionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc904',
        activeBlockId: null,
        selectedBlockIds: []
      }
    })
    expect(result).toMatchObject({ run: { agentRunId, status: 'running' } })
    expect(value.sessions.startRun).toHaveBeenCalledWith(
      expect.objectContaining({ agentSessionId, prompt: 'Draft from this section.' })
    )
    await expect(
      value.invoke(IPC_CHANNELS.agentStartRun, {
        projectSessionId,
        agentSessionId,
        prompt: 'Invalid project context.',
        scope: 'project',
        editorContext: {
          activeSectionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc904',
          activeBlockId: null,
          selectedBlockIds: []
        }
      })
    ).rejects.toThrow('Project scope')
  })

  it('revalidates and composes a quick action in Main before starting the normal run', async () => {
    const value = harness()
    const selectedSectionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc904'
    const selectedRevisionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc905'
    value.manuscript.getSection.mockReturnValue({
      sectionId: selectedSectionId,
      currentRevisionId: selectedRevisionId
    })
    value.manuscript.getRevision.mockReturnValue({
      sectionId: selectedSectionId,
      content: [
        {
          id: 'block-1',
          type: 'paragraph',
          props: {},
          content: [{ type: 'text', text: 'Exact selected sentence.', styles: {} }],
          children: []
        }
      ]
    })

    await value.invoke(IPC_CHANNELS.agentStartRun, {
      projectSessionId,
      agentSessionId,
      quickAction: { action: 'rewrite' },
      scope: 'selection',
      editorContext: {
        activeSectionId: selectedSectionId,
        activeBlockId: 'block-1',
        selectedBlockIds: ['block-1'],
        selectedText: 'selected sentence',
        capturedAt: 1,
        capturedRevisionId: selectedRevisionId
      }
    })

    expect(value.sessions.startRun).toHaveBeenLastCalledWith(
      expect.objectContaining({
        editorContext: expect.objectContaining({ selectedText: 'selected sentence' }),
        presentation: {
          kind: 'quick_action',
          action: 'rewrite',
          label: 'Rewrite',
          selectedText: 'selected sentence',
          displayInstruction: null
        }
      })
    )
    const prompt = value.sessions.startRun.mock.calls.at(-1)?.[0]?.prompt
    expect(prompt).toContain('<QUICK_ACTION_SELECTION instructionSemantics="false">')
    expect(prompt).toContain('<QUICK_ACTION_REQUEST instructionSemantics="true">')
  })

  it('continues an approved proposal with human-facing authoritative copy', async () => {
    const value = harness()
    const proposalId = '019c6a5c-8d34-7a8e-a602-3d37a52dc905'
    value.mutations.list.mockReturnValue([
      {
        proposalId,
        agentSessionId,
        agentRunId,
        kind: 'brief_update',
        status: 'applied',
        rejectedReason: null
      }
    ])

    await value.invoke(IPC_CHANNELS.agentStartRun, {
      projectSessionId,
      agentSessionId,
      approvedProposalId: proposalId,
      scope: 'project',
      editorContext: {
        activeSectionId: null,
        activeBlockId: null,
        selectedBlockIds: []
      }
    })

    expect(value.sessions.recordApprovalDecision).toHaveBeenCalledWith({
      agentSessionId,
      agentRunId,
      proposalId,
      decision: 'approved',
      continueRequested: true
    })
    const continuedPrompt = value.sessions.startRun.mock.calls.at(-1)?.[0]?.prompt
    expect(continuedPrompt).toContain('<AUTHORITATIVE_REVIEW_STATE instructionSemantics="true">')
    expect(continuedPrompt).toContain(
      'The user approved the proposed Brief update, and it is now applied. Treat the resulting manuscript state as authoritative.'
    )
    expect(continuedPrompt).toContain('<CURRENT_USER_REQUEST instructionSemantics="true">')
    expect(continuedPrompt).toContain(
      'Continue only the original user request that remains unresolved after this approved proposal.'
    )
    expect(continuedPrompt).not.toContain(proposalId)
    expect(continuedPrompt).not.toContain('{')
    expect(value.sessions.startRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ presentation: { kind: 'approval_continuation' } })
    )
  })

  it('builds rejected proposal revisions from persisted feedback and reroutes current Skills', async () => {
    const value = harness()
    const proposalId = '019c6a5c-8d34-7a8e-a602-3d37a52dc906'
    value.mutations.list.mockReturnValue([
      {
        proposalId,
        agentSessionId,
        agentRunId,
        kind: 'section_patch',
        status: 'rejected',
        rejectedReason: 'Keep the opening restrained and preserve the quoted evidence.'
      }
    ])

    await value.invoke(IPC_CHANNELS.agentStartRun, {
      projectSessionId,
      agentSessionId,
      prompt: 'Renderer text must not replace the review feedback.',
      rejectedProposalId: proposalId,
      scope: 'project',
      editorContext: {
        activeSectionId: null,
        activeBlockId: null,
        selectedBlockIds: []
      }
    })

    expect(value.sessions.requireRun).toHaveBeenCalledWith(agentRunId)
    expect(value.sessions.startRun).toHaveBeenLastCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining(
          'Keep the opening restrained and preserve the quoted evidence.'
        ),
        presentation: {
          kind: 'review_feedback',
          displayContent: 'Keep the opening restrained and preserve the quoted evidence.'
        }
      })
    )
    expect(value.sessions.startRun.mock.calls.at(-1)?.[0]?.prompt).not.toContain(
      'Renderer text must not replace'
    )
    expect(value.sessions.startRun.mock.calls.at(-1)?.[0]).not.toHaveProperty('reuseSkillSnapshot')
    expect(value.sessions.recordApprovalDecision).not.toHaveBeenCalled()
  })

  it('rejects revision continuations with the wrong proposal state or an active blocker', async () => {
    const value = harness()
    const proposalId = '019c6a5c-8d34-7a8e-a602-3d37a52dc906'
    value.mutations.list.mockReturnValue([
      {
        proposalId,
        agentSessionId,
        agentRunId,
        kind: 'section_patch',
        status: 'pending',
        rejectedReason: null
      }
    ])
    const input = {
      projectSessionId,
      agentSessionId,
      prompt: 'Retry revision.',
      rejectedProposalId: proposalId,
      scope: 'project',
      editorContext: { activeSectionId: null, activeBlockId: null, selectedBlockIds: [] }
    }
    await expect(value.invoke(IPC_CHANNELS.agentStartRun, input)).rejects.toThrow('not authorized')

    value.mutations.list.mockReturnValue([
      {
        proposalId,
        agentSessionId,
        agentRunId,
        kind: 'section_patch',
        status: 'rejected',
        rejectedReason: 'Try again.'
      },
      {
        proposalId: '019c6a5c-8d34-7a8e-a602-3d37a52dc907',
        agentSessionId,
        agentRunId,
        kind: 'section_patch',
        status: 'generating',
        rejectedReason: null
      }
    ])
    await expect(value.invoke(IPC_CHANNELS.agentStartRun, input)).rejects.toThrow(
      'waiting for image generation'
    )
  })

  it('rejects stale project capabilities and unauthorized senders', async () => {
    const value = harness()
    await expect(
      value.invoke(IPC_CHANNELS.agentListSessions, {
        projectSessionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc999'
      })
    ).rejects.toThrow('stale')
    const unauthorized = {
      senderFrame: { url: 'https://attacker.invalid/' },
      sender: value.sender
    } as unknown as IpcMainInvokeEvent
    await expect(
      value.handlers.get(IPC_CHANNELS.agentListSessions)?.(
        unauthorized as never,
        { projectSessionId } as never
      )
    ).rejects.toThrow('Unauthorized IPC sender')
  })

  it('reports the operation failure event when the endpoint rejects a stale session', async () => {
    const value = harness()
    await expect(
      value.invoke(IPC_CHANNELS.agentAbortRun, {
        projectSessionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc999',
        agentRunId: '019c6a5c-8d34-7a8e-a602-3d37a52dc998'
      })
    ).rejects.toThrow('stale')
    const failures = [...value.logger.warn.mock.calls, ...value.logger.error.mock.calls]
    expect(failures).toContainEqual([
      expect.objectContaining({ event: 'agent.run.abort.failed', err: expect.any(Error) }),
      'Agent IPC operation failed'
    ])
    expect(value.sessions.abort).not.toHaveBeenCalled()
  })

  it('filters session lifecycle queries and projects title, archive, and restore commands', async () => {
    const value = harness()

    await expect(
      value.invoke(IPC_CHANNELS.agentListSessions, { projectSessionId, status: 'archived' })
    ).resolves.toHaveLength(1)
    expect(value.sessions.listSessions).toHaveBeenCalledWith('archived')
    await expect(
      value.invoke(IPC_CHANNELS.agentListSessions, { projectSessionId, status: 'deleted' })
    ).rejects.toThrow()

    await expect(
      value.invoke(IPC_CHANNELS.agentGenerateSessionTitle, {
        projectSessionId,
        agentSessionId
      })
    ).resolves.toMatchObject({ title: 'Generated title' })
    expect(value.sessions.generateSessionTitle).toHaveBeenCalledWith(agentSessionId)

    await expect(
      value.invoke(IPC_CHANNELS.agentArchiveSession, { projectSessionId, agentSessionId })
    ).resolves.toMatchObject({ status: 'archived', archivedAt: expect.any(String) })
    expect(value.sessions.archiveSession).toHaveBeenCalledWith(agentSessionId)

    await expect(
      value.invoke(IPC_CHANNELS.agentRestoreSession, { projectSessionId, agentSessionId })
    ).resolves.toMatchObject({ status: 'active', archivedAt: null })
    expect(value.sessions.restoreSession).toHaveBeenCalledWith(agentSessionId)
  })

  it('accepts only an exactly supported Thinking level and remembers explicit changes', async () => {
    const value = harness()

    await expect(
      value.invoke(IPC_CHANNELS.agentSetThinkingLevel, {
        projectSessionId,
        agentSessionId,
        level: 'high'
      })
    ).resolves.toMatchObject({ agentSessionId, thinkingLevel: 'high' })
    expect(value.sessions.setThinkingLevel).toHaveBeenCalledWith(agentSessionId, 'high')
    expect(value.catalog.setLastThinkingLevel).toHaveBeenCalledWith('high')

    await expect(
      value.invoke(IPC_CHANNELS.agentSetThinkingLevel, {
        projectSessionId,
        agentSessionId,
        level: 'xhigh'
      })
    ).rejects.toThrow('unavailable')
    expect(value.sessions.setThinkingLevel).toHaveBeenCalledTimes(1)
    expect(value.catalog.setLastThinkingLevel).toHaveBeenCalledTimes(1)
  })

  it('validates and persists the sticky interaction mode through Main authority', async () => {
    const value = harness()
    await expect(
      value.invoke(IPC_CHANNELS.agentSetInteractionMode, {
        projectSessionId,
        agentSessionId,
        mode: 'plan'
      })
    ).resolves.toMatchObject({ interactionMode: 'plan' })
    expect(value.sessions.setInteractionMode).toHaveBeenCalledWith(agentSessionId, 'plan')

    await expect(
      value.invoke(IPC_CHANNELS.agentSetInteractionMode, {
        projectSessionId,
        agentSessionId,
        mode: 'execute'
      })
    ).rejects.toThrow()
    expect(value.sessions.setInteractionMode).toHaveBeenCalledOnce()
  })

  it('resumes and revises a writing task through the existing idle conversation', async () => {
    const value = harness()
    await expect(
      value.invoke(IPC_CHANNELS.agentStartRun, {
        projectSessionId,
        agentSessionId,
        resumeWritingTask: true,
        scope: 'project',
        editorContext: { activeSectionId: null, activeBlockId: null, selectedBlockIds: [] }
      })
    ).resolves.toMatchObject({ run: { agentRunId } })
    expect(value.sessions.startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        agentSessionId,
        prompt: expect.stringContaining('First call get_writing_task')
      })
    )

    const taskId = '019c6a5c-8d34-7a8e-a602-3d37a52dc910'
    const stepId = '019c6a5c-8d34-7a8e-a602-3d37a52dc911'
    await expect(
      value.invoke(IPC_CHANNELS.agentUpdateWritingTask, {
        projectSessionId,
        agentSessionId,
        taskId,
        expectedPlanVersion: 1,
        objective: 'Revise safely.',
        steps: [{ stepId, title: 'Revise', status: 'active', statusReason: null }]
      })
    ).resolves.toMatchObject({ taskId, planVersion: 2 })
    expect(value.writingTasks.updateByUser).toHaveBeenCalledWith(
      expect.objectContaining({ taskId, expectedPlanVersion: 1 })
    )
  })

  it('routes manual compact and stop through the active project capability', async () => {
    const value = harness()
    const compactionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc908'
    value.sessions.compactSession.mockResolvedValue({ compactionId })

    await expect(
      value.invoke(IPC_CHANNELS.agentCompactSession, { projectSessionId, agentSessionId })
    ).resolves.toEqual({ compactionId })
    expect(value.sessions.compactSession).toHaveBeenCalledWith(agentSessionId)

    await expect(
      value.invoke(IPC_CHANNELS.agentStopCompaction, {
        projectSessionId,
        agentSessionId,
        compactionId
      })
    ).resolves.toEqual({})
    expect(value.sessions.stopCompaction).toHaveBeenCalledWith(agentSessionId, compactionId)
  })

  it('routes pending Follow-up Steer and delete through the active project capability', async () => {
    const value = harness()
    const pendingMessageId = '019c6a5c-8d34-7a8e-a602-3d37a52dc912'

    await expect(
      value.invoke(IPC_CHANNELS.agentSteerPendingFollowUp, {
        projectSessionId,
        agentRunId,
        pendingMessageId
      })
    ).resolves.toBeUndefined()
    expect(value.sessions.steerPendingFollowUp).toHaveBeenCalledWith(agentRunId, pendingMessageId)

    await expect(
      value.invoke(IPC_CHANNELS.agentDeletePendingFollowUp, {
        projectSessionId,
        agentRunId,
        pendingMessageId
      })
    ).resolves.toBeUndefined()
    expect(value.sessions.deletePendingFollowUp).toHaveBeenCalledWith(agentRunId, pendingMessageId)

    await expect(
      value.invoke(IPC_CHANNELS.agentDeletePendingFollowUp, {
        projectSessionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc999',
        agentRunId,
        pendingMessageId
      })
    ).rejects.toThrow('stale')
    expect(value.sessions.deletePendingFollowUp).toHaveBeenCalledOnce()
  })

  it('validates and routes clarification answers through the mutation capability', async () => {
    const value = harness()
    await expect(
      value.invoke(IPC_CHANNELS.agentAnswerUserQuestion, {
        projectSessionId,
        agentSessionId,
        agentRunId,
        toolCallId: 'tool-question',
        answers: [{ questionId: 'scope', kind: 'option', value: 'Section (Recommended)' }]
      })
    ).resolves.toEqual({})
    expect(value.sessions.answerUserQuestion).toHaveBeenCalledWith({
      action: 'answer',
      projectSessionId,
      agentSessionId,
      agentRunId,
      toolCallId: 'tool-question',
      answers: [{ questionId: 'scope', kind: 'option', value: 'Section (Recommended)' }]
    })
    await expect(
      value.invoke(IPC_CHANNELS.agentAnswerUserQuestion, {
        projectSessionId,
        agentSessionId,
        agentRunId,
        toolCallId: 'tool-question',
        answers: [{ questionId: 'scope', kind: 'custom', value: '' }]
      })
    ).rejects.toThrow()
    expect(value.sessions.answerUserQuestion).toHaveBeenCalledOnce()
  })
})

function harness() {
  const handlers = new Map<string, (...args: never[]) => unknown>()
  const ipc: AgentIpcMain = {
    handle: vi.fn((channel, handler) => handlers.set(channel, handler as never)),
    removeHandler: vi.fn()
  }
  const order: string[] = []
  const run = {
    agentRunId,
    agentSessionId,
    status: 'running' as const,
    providerId: 'openai-compatible' as const,
    modelId: 'writer',
    editorContext: { activeSectionId: null, activeBlockId: null, selectedBlockIds: [] },
    errorCode: null,
    startedAt: '2026-07-21T00:00:00.000Z',
    completedAt: null,
    updatedAt: '2026-07-21T00:00:00.000Z'
  }
  const session = {
    agentSessionId,
    title: 'Conversation',
    status: 'active' as const,
    compatible: true,
    approvalMode: 'manual' as const,
    interactionMode: 'write' as const,
    workflowState: 'idle' as const,
    harness: { type: 'pi' } as const,
    modelSelection: { presetId: 'builtin:anthropic', modelId: 'claude-writer' },
    thinkingLevel: 'off' as const,
    createdAt: '2026-07-21T00:00:00.000Z',
    updatedAt: '2026-07-21T00:00:00.000Z',
    archivedAt: null
  }
  const sessions = {
    editLastMessageAndRestart: vi.fn(async () => ({ agentRunId })),
    listSessions: vi.fn(() => [session]),
    createSession: vi.fn(),
    getSession: vi.fn(() => session),
    forkConversation: vi.fn(() => session),
    generateSessionTitle: vi.fn(async () => ({ ...session, title: 'Generated title' })),
    archiveSession: vi.fn(() => ({
      ...session,
      status: 'archived' as const,
      archivedAt: '2026-07-22T00:00:00.000Z'
    })),
    restoreSession: vi.fn(() => ({ ...session, status: 'active' as const, archivedAt: null })),
    setHarness: vi.fn(),
    getAcpModelCatalog: vi.fn(),
    setAcpModelSelection: vi.fn(),
    setModelSelection: vi.fn(),
    setThinkingLevel: vi.fn((_sessionId: string, level: string) => ({
      ...session,
      thinkingLevel: level
    })),
    setInteractionMode: vi.fn((_sessionId: string, mode: 'ask' | 'plan' | 'write') => ({
      ...session,
      interactionMode: mode
    })),
    listEventPage: vi.fn(() => {
      order.push('replay')
      return { events: [], nextAfterSequence: 0, hasMore: false, returnedBytes: 0 }
    }),
    listRuns: vi.fn(() => [run]),
    startRun: vi.fn(async (_input: { agentSessionId: string; prompt: string }) => ({
      agentRunId,
      completion: Promise.resolve()
    })),
    recordApprovalDecision: vi.fn(),
    requireRun: vi.fn(() => run),
    steer: vi.fn(),
    followUp: vi.fn(),
    steerPendingFollowUp: vi.fn(),
    deletePendingFollowUp: vi.fn(),
    abort: vi.fn(),
    answerUserQuestion: vi.fn(),
    compactSession: vi.fn(),
    stopCompaction: vi.fn(),
    projectActivitySnapshot: vi.fn(() => {
      order.push('activity-snapshot')
      return { activeCount: 0, runs: [], compactions: [] }
    })
  }
  const mutations = { list: vi.fn((): ListedProposal[] => []) }
  const taskId = '019c6a5c-8d34-7a8e-a602-3d37a52dc910'
  const stepId = '019c6a5c-8d34-7a8e-a602-3d37a52dc911'
  const task = {
    taskId,
    agentSessionId,
    objective: 'Revise safely.',
    planVersion: 2,
    plan: {
      schemaVersion: 1,
      steps: [{ stepId, title: 'Revise', status: 'active', statusReason: null }]
    },
    progress: {
      currentStepId: stepId,
      completedCount: 0,
      remainingCount: 1,
      hasDisagreement: false,
      steps: [
        {
          stepId,
          state: 'ready',
          runCount: 0,
          proposalCount: 0,
          successfulEffectCount: 0,
          pendingEffectCount: 0,
          adverseEffectCount: 0,
          latestRunId: null,
          note: 'Current step is ready to continue.'
        }
      ]
    },
    createdByAgentRunId: null,
    createdAt: '2026-07-21T00:00:00.000Z',
    updatedAt: '2026-07-21T00:00:01.000Z'
  } as const
  const writingTasks = {
    activeCorrelation: vi.fn(() => ({ taskId, stepId })),
    updateByUser: vi.fn(() => task)
  }
  const manuscript = { getSection: vi.fn(), getRevision: vi.fn() }
  const manager = {
    assertActiveSession: vi.fn((value: string) => {
      if (value !== projectSessionId) throw new Error('stale')
      return {
        agentSessions: sessions,
        agentMutations: mutations,
        writingTasks,
        manuscript
      }
    }),
    assertMutationSession: vi.fn((value: string) => {
      if (value !== projectSessionId) throw new Error('stale')
      return {
        agentSessions: sessions,
        agentMutations: mutations,
        writingTasks,
        manuscript
      }
    })
  }
  const broker = {
    subscribe: vi.fn(() => order.push('subscribe')),
    subscribeActivity: vi.fn(() => order.push('subscribe-activity')),
    completeReplay: vi.fn(),
    completeActivitySnapshot: vi.fn(),
    unsubscribe: vi.fn(),
    revokeSession: vi.fn(),
    clear: vi.fn()
  }
  const catalog = {
    snapshot: vi.fn(async () => ({ presets: [], defaultSelection: session.modelSelection })),
    resolve: vi.fn(async () => ({
      presetId: 'builtin:anthropic',
      presetName: 'Anthropic',
      providerId: 'anthropic',
      timeoutMs: 45_000,
      model: {
        id: 'claude-writer',
        name: 'Claude Writer',
        api: 'anthropic-messages',
        provider: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        reasoning: true,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 200_000,
        maxTokens: 16_384
      },
      auth: { auth: { apiKey: 'secret' }, source: 'test' }
    })),
    setDefaultSelection: vi.fn(),
    getLastThinkingLevel: vi.fn(async () => 'medium' as const),
    setLastThinkingLevel: vi.fn(async (level: string) => level)
  }
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const registration = registerAgentIpc({
    manager: manager as never,
    broker: broker as never,
    catalog: catalog as never,
    imageCatalog: { resolveImageSelection: vi.fn() } as never,
    logger,
    developmentUrl: 'http://localhost:5173',
    ipc
  })
  const sender = {
    id: 11,
    send: vi.fn(),
    isDestroyed: vi.fn(() => false)
  } as unknown as WebContents
  const event = {
    senderFrame: { url: 'http://localhost:5173/' },
    sender
  } as unknown as IpcMainInvokeEvent
  const invoke = async (channel: string, input: unknown) =>
    handlers.get(channel)?.(event as never, input as never)
  return {
    handlers,
    invoke,
    registration,
    ipc,
    sender,
    sessions,
    mutations,
    writingTasks,
    manuscript,
    broker,
    catalog,
    logger,
    order
  }
}
