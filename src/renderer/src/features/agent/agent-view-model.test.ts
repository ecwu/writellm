import { describe, expect, it } from 'vitest'
import type { AgentEventRecord, AgentRunRecord } from '../../../../shared/contracts/agent-ipc'
import type { MutationProposalRecord } from '../../../../shared/contracts/agent-mutations'
import {
  agentToolActivityLabel,
  citationDisplaysForToolResult,
  type AgentToolActivity
} from './agent-tool-presentation'
import {
  agentApplicationOutcomeText,
  aggregateAgentUsage,
  agentActivityDefaultOpen,
  agentReviewState,
  agentThinkingVisualState,
  agentTerminalDetail,
  agentTerminalLabel,
  agentTimelineScrollAnchorIndex,
  applyAgentTerminalEvent,
  buildWritingTaskChangeSet,
  formatAgentDuration,
  findLatestPrompt,
  findToolResult,
  isSectionProposalOutdated,
  latestAcpContextSnapshot,
  latestAgentContextSnapshot,
  mergeAgentEvents,
  protectTerminalAgentRuns,
  projectAgentPresentation,
  type AgentApplicationOutcome,
  writingSkillDegradationLabel
} from './agent-view-model'

const base = {
  agentSessionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc423',
  agentRunId: '019c6a5c-8d34-7a8e-a602-3d37a52dc424',
  modelRequestId: null,
  createdAt: '2026-07-21T00:00:00.000Z'
}

describe('Agent renderer view model', () => {
  it('renders inherited replies as forkable read-only history without copying usage or live tool state', () => {
    const inheritedFrom = { agentSessionId: base.agentSessionId, agentEventId: 'original-event' }
    const message = { ...assistantRecord(2, 'Inherited answer'), inheritedFrom, forkable: true }
    const tool = { ...toolCallRecord(1, 'old-pending', 'submit_section_change'), inheritedFrom }
    const presentation = projectAgentPresentation({ events: [tool, message] })
    expect(presentation.timeline).toHaveLength(1)
    expect(presentation.timeline[0]).toMatchObject({
      role: 'assistant',
      eventId: message.agentEventId,
      forkable: true
    })
    expect(presentation.tools).toEqual([])
    expect(presentation.historicalDiagnostics).toEqual([tool])
    expect(presentation.providerMetadata).toBeNull()
    expect(aggregateAgentUsage([message])).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      retryCount: 0,
      skillRouteRequests: 0
    })
  })

  it('maps typed Agent work to the bounded thinking-orb states', () => {
    const searching = timelineFor([
      toolCallRecord(1, 'search', 'search_knowledge', { query: 'evidence' })
    ])
    expect(
      agentThinkingVisualState({
        currentVisual: searching[0]?.type === 'activity' ? searching[0].tools[0].visual : 'working',
        workflowState: 'running',
        choosingSkill: false,
        hasStreamingRun: false
      })
    ).toBe('searching')
    expect(
      agentThinkingVisualState({
        currentVisual: searching[0]?.type === 'activity' ? searching[0].tools[0].visual : 'working',
        workflowState: 'running',
        choosingSkill: false,
        hasStreamingRun: true
      })
    ).toBe('composing')
    expect(
      agentThinkingVisualState({
        currentVisual: 'working',
        workflowState: 'generating',
        choosingSkill: false,
        hasStreamingRun: false
      })
    ).toBe('shaping')
  })

  it('de-duplicates replay/live overlap by durable sequence', () => {
    const event = record(2, 'run_completed', { status: 'completed' })
    expect(mergeAgentEvents([event], event)).toHaveLength(1)
    expect(
      mergeAgentEvents([event], record(1, 'run_completed', {})).map((item) => item.sequence)
    ).toEqual([1, 2])
  })

  it('never lets a stale running snapshot overwrite durable terminal truth', () => {
    const running = runRecord('running')
    const terminalEvent = recordAt(
      2,
      'run_interrupted',
      { status: 'interrupted', code: 'user_stopped' },
      '2026-07-21T00:00:05.000Z'
    )
    const interrupted = applyAgentTerminalEvent([running], terminalEvent)

    expect(interrupted[0]).toMatchObject({
      status: 'interrupted',
      errorCode: 'user_stopped',
      completedAt: terminalEvent.createdAt
    })
    expect(protectTerminalAgentRuns(interrupted, [running], new Set([base.agentRunId]))[0]).toEqual(
      interrupted[0]
    )
    expect(protectTerminalAgentRuns([], [running], new Set([base.agentRunId]))).toEqual([])
  })

  it('keeps a newly started running row when an older listRuns response arrives late', () => {
    const current = {
      ...runRecord('running'),
      agentRunId: '019c6a5c-8d34-7a8e-a602-3d37a52dc425',
      startedAt: '2026-07-21T00:00:10.000Z',
      updatedAt: '2026-07-21T00:00:10.000Z'
    }
    const older = runRecord('running')

    expect(protectTerminalAgentRuns([current], [older], new Set())).toEqual([current])
  })

  it('correlates tool results and keeps retry prompts visible', () => {
    const events = [
      record(1, 'user_message', { content: 'Draft.', delivery: 'prompt', timestamp: 1 }),
      record(2, 'tool_result', {
        toolCallId: 'tool-1',
        toolName: 'get_writing_context',
        isError: false,
        result: {},
        error: null,
        citationIds: [],
        knowledgeItemIds: [],
        parseRevisionIds: [],
        timestamp: 2
      })
    ]
    expect(findLatestPrompt(events)).toBe('Draft.')
    expect(findToolResult(events, 'tool-1')).toMatchObject({ isError: false })
  })

  it('projects new and historical preflight failures with safe fallbacks', () => {
    const timeline = timelineFor([
      record(1, 'tool_preflight_failed', {
        requestedToolName: 'submit_section_change',
        diagnostic: {
          code: 'invalid_arguments',
          message: 'Expected operations; received a missing field.',
          paths: ['/operations'],
          details: {
            schemaVersion: 1,
            stage: 'tool.preflight',
            name: 'ZodError',
            message: 'Expected operations; received a missing field.',
            code: 'invalid_arguments',
            causes: [
              {
                name: 'ZodIssue',
                message: 'Required field operations is missing.'
              }
            ],
            stack: 'ZodError: Expected operations; received a missing field.\n at preflight.ts:1:1'
          }
        },
        durationMs: 7
      }),
      record(2, 'tool_preflight_failed', {
        requestedToolName: 'submit_outline_change'
      })
    ])

    expect(timeline).toEqual([
      {
        type: 'notice',
        kind: 'preflight',
        runId: base.agentRunId,
        defaultOpen: false,
        id: '019c6a5c-8d34-7a8e-a602-000000000001',
        failure: {
          toolName: 'submit_section_change',
          code: 'invalid_arguments',
          message: 'Expected operations; received a missing field.',
          details: {
            schemaVersion: 1,
            stage: 'tool.preflight',
            name: 'ZodError',
            message: 'Expected operations; received a missing field.',
            code: 'invalid_arguments',
            causes: [
              {
                name: 'ZodIssue',
                message: 'Required field operations is missing.'
              }
            ],
            stack: 'ZodError: Expected operations; received a missing field.\n at preflight.ts:1:1'
          },
          paths: ['/operations'],
          durationMs: 7
        }
      },
      {
        type: 'notice',
        kind: 'preflight',
        runId: base.agentRunId,
        defaultOpen: false,
        id: '019c6a5c-8d34-7a8e-a602-000000000002',
        failure: {
          toolName: 'submit_outline_change',
          code: 'preparation_failed',
          message:
            'Tool preparation failed before Main dispatch. Open Details for the historical diagnostic.',
          paths: [],
          durationMs: 0
        }
      }
    ])
  })

  it('hides synthesized approval prompts and presents only original review feedback', () => {
    const events = [
      record(1, 'approval_decision', {
        schemaVersion: 2,
        proposalId: '019c6a5c-8d34-7a8e-a602-3d37a52dc426',
        decision: 'rejected',
        continueRequested: true,
        actor: 'user',
        timestamp: 1
      }),
      record(2, 'user_message', {
        content: 'The user approved the proposal. Continue from the authoritative manuscript.',
        delivery: 'prompt',
        timestamp: 1,
        presentation: { kind: 'approval_continuation' }
      }),
      record(3, 'user_message', {
        content: 'The user rejected the section update. Address this feedback: quieter opening.',
        delivery: 'prompt',
        timestamp: 2,
        presentation: {
          kind: 'review_feedback',
          displayContent: 'Use a quieter opening.'
        }
      })
    ]
    const timeline = timelineFor(events)

    expect(timeline).toMatchObject([
      {
        type: 'message',
        role: 'user',
        payload: {
          content: 'Use a quieter opening.',
          presentation: { kind: 'review_feedback' }
        }
      }
    ])
    expect(findLatestPrompt(events)).toBe('Use a quieter opening.')
  })

  it('keeps a quick action selection visible without exposing its Main-owned prompt', () => {
    const event = record(1, 'user_message', {
      content: '<QUICK_ACTION_SELECTION>internal composed prompt',
      delivery: 'prompt',
      timestamp: 1,
      presentation: {
        kind: 'quick_action',
        action: 'rewrite',
        label: 'Rewrite',
        selectedText: 'The exact selected sentence.',
        displayInstruction: null
      }
    })
    const timeline = timelineFor([event])

    expect(timeline).toMatchObject([
      {
        type: 'message',
        role: 'user',
        payload: {
          presentation: {
            kind: 'quick_action',
            label: 'Rewrite',
            selectedText: 'The exact selected sentence.'
          }
        }
      }
    ])
    expect(findLatestPrompt([event])).toBe('The exact selected sentence.')
  })

  it('aggregates bounded usage and retries without provider secrets', () => {
    const events = [
      record(1, 'assistant_message', {
        content: 'Done.',
        stopReason: 'stop',
        provider: 'openai-compatible',
        model: 'writer',
        metadata: {
          usage: {
            inputTokens: 12,
            outputTokens: 4,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            estimatedCostUsdMicros: null
          },
          responseIds: [],
          retryCount: 2,
          providerModelId: 'writer-resolved'
        },
        timestamp: 1,
        interrupted: false
      })
    ]
    expect(aggregateAgentUsage(events)).toEqual({
      inputTokens: 12,
      outputTokens: 4,
      retryCount: 2,
      skillRouteRequests: 0
    })
  })

  it('pairs the latest context usage with its originating matching model run', () => {
    const run = {
      ...runRecord('completed'),
      providerPresetId: 'writer-preset',
      modelLimits: {
        ...runRecord('completed').modelLimits,
        contextWindowTokens: 258_000
      }
    }
    const event = assistantRecord(1, 'Done.')
    event.payload = {
      ...event.payload,
      metadata: {
        ...(event.payload.metadata as Record<string, unknown>),
        contextTokensUsed: 115_000,
        contextTokensEstimated: false
      }
    }

    expect(
      latestAgentContextSnapshot([event], [run], {
        presetId: 'writer-preset',
        modelId: 'writer'
      })
    ).toMatchObject({
      agentRunId: base.agentRunId,
      used: 115_000,
      estimated: false,
      contextWindowTokens: 258_000,
      percent: (115_000 / 258_000) * 100
    })
  })

  it('hides missing-run and stale-model context usage instead of reusing another limit', () => {
    const currentRun = { ...runRecord('completed'), providerPresetId: 'current-preset' }
    const event = assistantRecord(1, 'Done.')

    expect(
      latestAgentContextSnapshot([event], [], {
        presetId: 'current-preset',
        modelId: 'writer'
      })
    ).toBeNull()
    expect(
      latestAgentContextSnapshot([event], [currentRun], {
        presetId: 'other-preset',
        modelId: 'writer'
      })
    ).toBeNull()
    expect(
      latestAgentContextSnapshot([event], [currentRun], {
        presetId: 'current-preset',
        modelId: 'other-model'
      })
    ).toBeNull()
  })

  it('uses provider input plus cache reads when explicit context usage is unavailable', () => {
    const run = { ...runRecord('completed'), providerPresetId: 'writer-preset' }
    const event = assistantRecord(1, 'Done.')
    event.payload = {
      ...event.payload,
      metadata: {
        ...(event.payload.metadata as Record<string, unknown>),
        usage: {
          inputTokens: 12_000,
          outputTokens: 4,
          cacheReadTokens: 3_000,
          cacheWriteTokens: 0,
          estimatedCostUsdMicros: null
        }
      }
    }

    expect(
      latestAgentContextSnapshot([event], [run], {
        presetId: 'writer-preset',
        modelId: 'writer'
      })
    ).toMatchObject({ used: 15_000, estimated: false })
  })

  it('surfaces cumulative ACP context usage only from the latest matching run', () => {
    const olderRun = acpRunRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc430', {
      updatedAt: '2026-07-21T00:00:01.000Z'
    })
    const currentRun = acpRunRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc431', {
      updatedAt: '2026-07-21T00:00:02.000Z'
    })
    const events = [
      acpProgressRecord(1, olderRun.agentRunId, { kind: 'usage', used: 20_000, size: 64_000 }),
      acpProgressRecord(2, currentRun.agentRunId, {
        kind: 'usage',
        used: 53_000,
        size: 200_000,
        cost: { amount: 0.42, currency: 'USD' }
      })
    ]

    expect(
      latestAcpContextSnapshot(events, [olderRun, currentRun], {
        harness: { type: 'acp', agent: 'opencode' },
        selection: { method: 'model', modelId: 'native-model' }
      })
    ).toEqual({
      agentRunId: currentRun.agentRunId,
      used: 53_000,
      estimated: false,
      contextWindowTokens: 200_000,
      percent: 26.5,
      cost: { amount: 0.42, currency: 'USD' }
    })
  })

  it('hides inherited, older, and mismatched ACP usage instead of borrowing a context window', () => {
    const currentRun = acpRunRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc432', {
      updatedAt: '2026-07-21T00:00:02.000Z'
    })
    const olderRun = acpRunRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc433', {
      updatedAt: '2026-07-21T00:00:01.000Z'
    })
    const usage = { kind: 'usage', used: 53_000, size: 200_000 }

    expect(
      latestAcpContextSnapshot(
        [
          acpProgressRecord(1, currentRun.agentRunId, usage, {
            inheritedFrom: {
              agentSessionId: base.agentSessionId,
              agentEventId: '019c6a5c-8d34-7a8e-a602-000000000001'
            }
          })
        ],
        [currentRun],
        { harness: { type: 'acp', agent: 'opencode' }, selection: null }
      )
    ).toBeNull()
    expect(
      latestAcpContextSnapshot(
        [acpProgressRecord(1, olderRun.agentRunId, usage)],
        [currentRun, olderRun],
        { harness: { type: 'acp', agent: 'opencode' }, selection: null }
      )
    ).toBeNull()
    expect(
      latestAcpContextSnapshot([acpProgressRecord(1, currentRun.agentRunId, usage)], [currentRun], {
        harness: { type: 'acp', agent: 'codex' },
        selection: null
      })
    ).toBeNull()
    expect(
      latestAcpContextSnapshot([acpProgressRecord(1, currentRun.agentRunId, usage)], [currentRun], {
        harness: { type: 'acp', agent: 'opencode' },
        selection: { method: 'model', modelId: 'other-model' }
      })
    ).toBeNull()
    expect(
      latestAcpContextSnapshot([acpProgressRecord(1, currentRun.agentRunId, usage)], [currentRun], {
        harness: { type: 'acp', agent: 'opencode' },
        selection: null,
        selectionStale: true
      })
    ).toBeNull()
    expect(
      latestAcpContextSnapshot(
        [acpProgressRecord(1, currentRun.agentRunId, { kind: 'usage', used: 5, size: 0 })],
        [currentRun],
        { harness: { type: 'acp', agent: 'opencode' }, selection: null }
      )
    ).toBeNull()
    expect(
      latestAcpContextSnapshot(
        [],
        [currentRun, { ...runRecord('completed'), updatedAt: '2026-07-21T00:00:03.000Z' }],
        {
          harness: { type: 'acp', agent: 'opencode' },
          selection: null
        }
      )
    ).toBeNull()
  })

  it('preserves an optional ACP cost in its native currency', () => {
    const run = acpRunRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc434')

    const snapshot = latestAcpContextSnapshot(
      [
        acpProgressRecord(1, run.agentRunId, {
          kind: 'usage',
          used: 1_000,
          size: 8_000,
          cost: { amount: 98.7654321, currency: 'EUR' }
        })
      ],
      [run],
      { harness: { type: 'acp', agent: 'opencode' }, selection: null }
    )

    expect(snapshot?.cost).toEqual({ amount: 98.7654321, currency: 'EUR' })
    expect(snapshot).toMatchObject({ contextWindowTokens: 8_000, percent: 12.5 })
  })

  it('keeps Pi context usage on Pi assistant metadata instead of ACP usage events', () => {
    const piRun = { ...runRecord('completed'), providerPresetId: 'writer-preset' }
    const event = assistantRecord(1, 'Done.')
    event.payload = {
      ...event.payload,
      metadata: {
        ...(event.payload.metadata as Record<string, unknown>),
        contextTokensUsed: 115_000,
        contextTokensEstimated: false
      }
    }
    const acpUsage = acpProgressRecord(1, base.agentRunId, {
      kind: 'usage',
      used: 1_000,
      size: 2_000
    })

    expect(
      latestAgentContextSnapshot([event, acpUsage], [piRun], {
        presetId: 'writer-preset',
        modelId: 'writer'
      })
    ).toMatchObject({
      agentRunId: base.agentRunId,
      used: 115_000,
      contextWindowTokens: 131_072
    })
    expect(
      latestAgentContextSnapshot([acpUsage], [piRun], {
        presetId: 'writer-preset',
        modelId: 'writer'
      })
    ).toBeNull()
  })

  it('includes bounded historical SkillRouter usage without double-counting Agent messages', () => {
    const run = {
      ...runRecord('completed'),
      skillRouteUsage: {
        inputTokens: 7,
        outputTokens: 1,
        cacheReadTokens: 2,
        cacheWriteTokens: 0,
        estimatedCostUsdMicros: 10,
        retryCount: 1
      }
    }

    expect(aggregateAgentUsage([assistantRecord(1, 'Done.')], [run])).toEqual({
      inputTokens: 19,
      outputTokens: 5,
      retryCount: 1,
      skillRouteRequests: 1
    })
  })

  it('projects durable approval decisions into the visible timeline', () => {
    const proposalId = '019c6a5c-8d34-7a8e-a602-3d37a52dc426'
    const timeline = timelineFor([
      record(1, 'approval_decision', {
        schemaVersion: 2,
        proposalId,
        decision: 'approved',
        continueRequested: false,
        actor: 'user',
        timestamp: 1
      }),
      record(2, 'approval_decision', {
        schemaVersion: 2,
        proposalId,
        decision: 'approved',
        continueRequested: true,
        actor: 'user',
        timestamp: 2
      })
    ])

    expect(timeline).toEqual([
      {
        type: 'notice',
        kind: 'approval',
        runId: base.agentRunId,
        defaultOpen: false,
        id: '019c6a5c-8d34-7a8e-a602-000000000002',
        payload: expect.objectContaining({ decision: 'approved', continueRequested: true })
      }
    ])
  })

  it('labels search citations with source titles and page indexes', () => {
    const citationId = `citation-${'a'.repeat(40)}`
    const result = findToolResult(
      [
        record(1, 'tool_result', {
          toolCallId: 'tool-search',
          toolName: 'search_knowledge',
          isError: false,
          result: {
            mode: 'hybrid',
            rerankStatus: 'disabled',
            hits: [
              {
                citationId,
                knowledgeItemId: '019c6a5c-8d34-7a8e-a602-3d37a52dc425',
                parseRevisionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc426',
                chunkId: `chunk-${'b'.repeat(40)}`,
                title: 'Attention Is All You Need.pdf',
                snippet: 'Transformer evidence',
                page: 0,
                headingPath: ['Introduction'],
                sourceBlockIds: ['block-1']
              }
            ]
          },
          error: null,
          citationIds: [citationId],
          knowledgeItemIds: ['019c6a5c-8d34-7a8e-a602-3d37a52dc425'],
          parseRevisionIds: ['019c6a5c-8d34-7a8e-a602-3d37a52dc426'],
          timestamp: 2
        })
      ],
      'tool-search'
    )

    expect(result).not.toBeNull()
    if (result === null) throw new Error('Expected a correlated tool result')
    expect(citationDisplaysForToolResult(result)).toEqual([
      {
        citationId,
        title: 'Attention Is All You Need.pdf',
        page: 0
      }
    ])
  })

  it('groups reverse-completing tools between visible assistant narratives', () => {
    const citationId = `citation-${'c'.repeat(40)}`
    const events = [
      assistantRecord(1, 'I will read the section and search the knowledge base.'),
      toolCallRecord(2, 'read-section', 'read_section'),
      assistantRecord(3, '', 'toolUse'),
      toolCallRecord(4, 'search', 'search_knowledge'),
      toolResultRecord(5, 'search', 'search_knowledge', {
        citationIds: [citationId],
        result: {
          mode: 'hybrid',
          rerankStatus: 'disabled',
          hits: [
            {
              citationId,
              knowledgeItemId: '019c6a5c-8d34-7a8e-a602-3d37a52dc425',
              parseRevisionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc426',
              chunkId: `chunk-${'d'.repeat(40)}`,
              title: 'Source paper.pdf',
              snippet: 'Evidence',
              page: 2,
              headingPath: [],
              sourceBlockIds: ['source-block']
            }
          ]
        }
      }),
      toolResultRecord(6, 'read-section', 'read_section', { citationIds: [citationId] }),
      assistantRecord(7, 'Here is the grounded answer.')
    ]

    const timeline = timelineFor(events)
    expect(timeline.map((item) => item.type)).toEqual(['message', 'activity', 'message'])
    expect(timeline[1]).toMatchObject({
      type: 'activity',
      status: 'complete',
      summary: 'Read 1 section, searching sources',
      failedCount: 0,
      citations: [{ citationId, title: 'Source paper.pdf', page: 2 }]
    })
  })

  it('names the live activity and its individual steps without exposing raw tool names', () => {
    const timeline = timelineFor([
      toolCallRecord(1, 'read', 'read_section'),
      toolResultRecord(2, 'read', 'read_section'),
      assistantRecord(3, 'The section establishes the baseline. I will now check the sources.'),
      toolCallRecord(4, 'search', 'search_knowledge')
    ])
    const activities = timeline.filter((item) => item.type === 'activity')

    expect(activities.at(-1)?.tools.at(-1)?.label).toBe('Searching sources')
    expect(activities).toHaveLength(2)
    const read = activities[0]?.tools[0]
    const search = activities[1]?.tools[0]
    if (read === undefined || search === undefined) throw new Error('Expected activity steps')
    expect(agentToolActivityLabel(read)).toBe('Read a section')
    expect(agentToolActivityLabel(search)).toBe('Searching sources')
  })

  it('reveals the authoritative section title only for a completed successful read', () => {
    const completed = timelineFor([
      toolCallRecord(1, 'read', 'read_section', {
        sectionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc427',
        view: 'summary'
      }),
      toolResultRecord(2, 'read', 'read_section', {
        result: readSectionResult('Evidence Maturity')
      })
    ])
    const activity = completed[0]
    if (activity?.type !== 'activity') throw new Error('Expected completed activity')

    expect(agentToolActivityLabel(activity.tools[0] as AgentToolActivity)).toBe(
      'Read · Evidence Maturity'
    )
    expect(agentToolActivityLabel(activity.tools[0] as AgentToolActivity)).not.toContain('019c6a5c')
  })

  it('keeps completed activity collapsed by default while attention states start expanded', () => {
    expect(agentActivityDefaultOpen('complete')).toBe(false)
    expect(agentActivityDefaultOpen('running')).toBe(true)
    expect(agentActivityDefaultOpen('partial')).toBe(true)
    expect(agentActivityDefaultOpen('error')).toBe(true)
    expect(agentActivityDefaultOpen('stopped')).toBe(true)
  })

  it('deduplicates native ACP tool updates against authoritative typed activity', () => {
    const run = acpRunRecord(base.agentRunId)
    const events = [
      acpProgressRecord(1, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'native-read',
        title: 'writellm_read_outline',
        name: 'writellm_read_outline',
        status: 'pending'
      }),
      toolCallRecord(2, 'typed-read', 'read_outline'),
      acpProgressRecord(3, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'native-read',
        title: 'writellm_read_outline',
        name: 'writellm_read_outline',
        status: 'in_progress'
      }),
      toolResultRecord(4, 'typed-read', 'read_outline'),
      acpProgressRecord(5, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'native-read',
        title: 'writellm_read_outline',
        name: 'writellm_read_outline',
        status: 'failed'
      }),
      assistantRecord(6, 'The authoritative read completed.')
    ]

    const presentation = projectAgentPresentation({ events, runs: [run] })
    expect(presentation.timeline).toHaveLength(2)
    expect(presentation.timeline[0]).toMatchObject({
      type: 'activity',
      status: 'complete',
      defaultOpen: false,
      tools: [{ call: { toolCallId: 'typed-read' }, status: 'complete' }],
      nativeTools: []
    })
    expect(presentation.historicalDiagnostics.map((event) => event.sequence)).toEqual([5])
  })

  it('pairs repeated same-name ACP tools one-for-one with durable calls', () => {
    const run = acpRunRecord(base.agentRunId)
    const native = (sequence: number, toolCallId: string, status: string) =>
      acpProgressRecord(sequence, base.agentRunId, {
        kind: 'tool',
        toolCallId,
        title: 'writellm_read_section',
        name: 'writellm_read_section',
        status
      })
    const events = [
      native(1, 'native-one', 'pending'),
      native(2, 'native-two', 'pending'),
      toolCallRecord(3, 'typed-one', 'read_section'),
      toolCallRecord(4, 'typed-two', 'read_section'),
      toolResultRecord(5, 'typed-one', 'read_section'),
      toolResultRecord(6, 'typed-two', 'read_section'),
      native(7, 'native-one', 'failed'),
      native(8, 'native-two', 'completed')
    ]

    const presentation = projectAgentPresentation({ events, runs: [run] })
    expect(presentation.timeline).toHaveLength(1)
    expect(presentation.timeline[0]).toMatchObject({
      type: 'activity',
      status: 'complete',
      tools: [{}, {}],
      nativeTools: []
    })
  })

  it('does not let an early failure consume a same-name sibling success', () => {
    const run = acpRunRecord(base.agentRunId)
    const native = (sequence: number, toolCallId: string, status: string) =>
      acpProgressRecord(sequence, base.agentRunId, {
        kind: 'tool',
        toolCallId,
        title: 'writellm_read_section',
        name: 'writellm_read_section',
        status
      })
    const events = [
      native(1, 'pre-dispatch-failure', 'pending'),
      native(2, 'successful-sibling', 'pending'),
      toolCallRecord(3, 'durable-success', 'read_section'),
      toolResultRecord(4, 'durable-success', 'read_section'),
      native(5, 'pre-dispatch-failure', 'failed'),
      native(6, 'successful-sibling', 'completed')
    ]

    const presentation = projectAgentPresentation({ events, runs: [run] })
    expect(presentation.timeline).toHaveLength(1)
    expect(presentation.timeline[0]).toMatchObject({
      type: 'activity',
      status: 'partial',
      failedCount: 1,
      tools: [{ call: { toolCallId: 'durable-success' }, status: 'complete' }],
      nativeTools: [{ toolCallId: 'pre-dispatch-failure', status: 'failed' }]
    })
  })

  it('deduplicates an exact native and durable tool-call ID before sequence fallback', () => {
    const run = acpRunRecord(base.agentRunId)
    const events = [
      toolCallRecord(1, 'shared-call-id', 'read_section'),
      toolResultRecord(2, 'shared-call-id', 'read_section'),
      acpProgressRecord(3, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'shared-call-id',
        title: 'writellm_read_section',
        name: 'writellm_read_section',
        status: 'completed'
      })
    ]

    const presentation = projectAgentPresentation({ events, runs: [run] })
    expect(presentation.timeline[0]).toMatchObject({
      type: 'activity',
      status: 'complete',
      tools: [{ call: { toolCallId: 'shared-call-id' } }],
      nativeTools: []
    })
  })

  it('keeps an unmatched native WriteLLM failure visible as display-only activity', () => {
    const run = acpRunRecord(base.agentRunId)
    const events = [
      acpProgressRecord(1, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'native-only',
        title: 'writellm_read_section',
        name: 'writellm_read_section',
        status: 'pending'
      }),
      acpProgressRecord(2, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'native-only',
        title: 'writellm_read_section',
        name: 'writellm_read_section',
        status: 'failed'
      })
    ]

    const presentation = projectAgentPresentation({ events, runs: [run] })
    expect(presentation.timeline[0]).toMatchObject({
      type: 'activity',
      status: 'error',
      defaultOpen: true,
      failedCount: 1,
      tools: [],
      nativeTools: [
        {
          toolCallId: 'native-only',
          label: 'Read section',
          status: 'failed',
          typedToolName: 'read_section'
        }
      ]
    })
  })

  it('does not equate native submit completion with proposal application', () => {
    const run = acpRunRecord(base.agentRunId)
    const pending = proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc426', null, 'pending')
    const events = [
      acpProgressRecord(1, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'native-submit',
        title: 'writellm_submit_section_change',
        name: 'writellm_submit_section_change',
        status: 'pending'
      }),
      toolCallRecord(2, 'proposal-chain', 'submit_section_change'),
      toolResultRecord(3, 'proposal-chain', 'submit_section_change'),
      acpProgressRecord(4, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'native-submit',
        title: 'writellm_submit_section_change',
        name: 'writellm_submit_section_change',
        status: 'completed'
      })
    ]

    const presentation = projectAgentPresentation({ events, runs: [run], proposals: [pending] })
    expect(presentation.timeline).toHaveLength(1)
    expect(presentation.timeline[0]).toMatchObject({
      type: 'change',
      pending: true,
      defaultOpen: true,
      proposal: { proposalId: pending.proposalId, status: 'pending' }
    })
  })

  it('keeps an applied proposal settled and collapsed without a duplicate native submit row', () => {
    const run = acpRunRecord(base.agentRunId)
    const applied = proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc426', null, 'applied')
    const events = [
      acpProgressRecord(1, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'native-submit',
        title: 'writellm_submit_section_change',
        name: 'writellm_submit_section_change',
        status: 'pending'
      }),
      toolCallRecord(2, 'proposal-chain', 'submit_section_change'),
      toolResultRecord(3, 'proposal-chain', 'submit_section_change'),
      acpProgressRecord(4, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'native-submit',
        title: 'writellm_submit_section_change',
        name: 'writellm_submit_section_change',
        status: 'completed'
      })
    ]

    const presentation = projectAgentPresentation({ events, runs: [run], proposals: [applied] })
    expect(presentation.timeline).toHaveLength(1)
    expect(presentation.timeline[0]).toMatchObject({
      type: 'change',
      pending: false,
      defaultOpen: false,
      proposal: { proposalId: applied.proposalId, status: 'applied' }
    })
  })

  it('suppresses an in-flight native submit after its durable proposal settles', () => {
    const run = acpRunRecord(base.agentRunId)
    const applied = {
      ...proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc426', null, 'applied'),
      agentToolCallId: 'mcp-call-1'
    }
    const events = [
      acpProgressRecord(1, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'native-submit-pending',
        title: 'writellm_submit_section_change',
        name: 'writellm_submit_section_change',
        status: 'pending'
      }),
      toolCallRecord(2, 'mcp-call-1', 'submit_section_change'),
      toolResultRecord(3, 'mcp-call-1', 'submit_section_change')
    ]

    const presentation = projectAgentPresentation({ events, runs: [run], proposals: [applied] })
    expect(presentation.timeline).toHaveLength(1)
    expect(presentation.timeline[0]).toMatchObject({
      type: 'change',
      pending: false,
      defaultOpen: false,
      proposal: { status: 'applied' }
    })
  })

  it('looks proposals up by run and tool call when ACP IDs repeat across turns', () => {
    const firstRunId = '019c6a5c-8d34-7a8e-a602-3d37a52dc440'
    const secondRunId = '019c6a5c-8d34-7a8e-a602-3d37a52dc441'
    const first = proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc426', null, 'applied')
    const second = proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc427', null, 'pending')
    const firstProposal = {
      ...first,
      agentRunId: firstRunId,
      agentToolCallId: 'mcp-call-1',
      payload: {
        ...first.payload,
        preview: { ...first.payload.preview, summary: 'First turn applied' }
      }
    }
    const secondProposal = {
      ...second,
      agentRunId: secondRunId,
      agentToolCallId: 'mcp-call-1',
      payload: {
        ...second.payload,
        preview: { ...second.payload.preview, summary: 'Second turn pending' }
      }
    }
    const events = [
      { ...toolCallRecord(1, 'mcp-call-1', 'submit_section_change'), agentRunId: firstRunId },
      { ...toolResultRecord(2, 'mcp-call-1', 'submit_section_change'), agentRunId: firstRunId },
      { ...toolCallRecord(3, 'mcp-call-1', 'submit_section_change'), agentRunId: secondRunId },
      { ...toolResultRecord(4, 'mcp-call-1', 'submit_section_change'), agentRunId: secondRunId }
    ]

    const presentation = projectAgentPresentation({
      events,
      runs: [acpRunRecord(firstRunId), acpRunRecord(secondRunId)],
      proposals: [firstProposal, secondProposal]
    })
    expect(presentation.timeline).toMatchObject([
      {
        type: 'change',
        runId: firstRunId,
        pending: false,
        defaultOpen: false,
        summary: 'First turn applied',
        proposal: { status: 'applied' }
      },
      {
        type: 'change',
        runId: secondRunId,
        pending: true,
        defaultOpen: true,
        summary: 'Second turn pending',
        proposal: { status: 'pending' }
      }
    ])
  })

  it('places native plans, notices, and compaction in their run timeline without usage rows', () => {
    const run = acpRunRecord(base.agentRunId)
    const events = [
      acpProgressRecord(1, base.agentRunId, {
        kind: 'plan',
        planId: 'plan-1',
        operation: 'replace',
        entries: [{ content: 'Inspect the draft', status: 'in_progress' }]
      }),
      acpProgressRecord(2, base.agentRunId, { kind: 'usage', used: 10, size: 100 }),
      acpProgressRecord(3, base.agentRunId, {
        kind: 'notice',
        severity: 'warning',
        title: 'Harness warning'
      }),
      acpProgressRecord(4, base.agentRunId, {
        kind: 'compaction',
        compactionId: 'compact-1',
        status: 'completed',
        summary: 'Earlier harness context summarized.'
      })
    ]

    const presentation = projectAgentPresentation({ events, runs: [run] })
    expect(presentation.timeline).toMatchObject([
      { type: 'notice', kind: 'harness', runId: base.agentRunId, payload: { kind: 'plan' } },
      { type: 'notice', kind: 'harness', runId: base.agentRunId, payload: { kind: 'notice' } },
      {
        type: 'compaction',
        state: 'harness',
        runId: base.agentRunId,
        payload: { kind: 'compaction', status: 'completed' }
      }
    ])
    expect(presentation.timeline.some((item) => item.runId !== base.agentRunId)).toBe(false)
  })

  it('does not hide an early native failure behind a later same-name durable success', () => {
    const run = acpRunRecord(base.agentRunId)
    const events = [
      acpProgressRecord(1, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'failed-before-dispatch',
        title: 'writellm_read_section',
        name: 'writellm_read_section',
        status: 'failed'
      }),
      toolCallRecord(2, 'later-success', 'read_section'),
      toolResultRecord(3, 'later-success', 'read_section'),
      acpProgressRecord(4, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'completed-native',
        title: 'writellm_read_section',
        name: 'writellm_read_section',
        status: 'completed'
      })
    ]

    const presentation = projectAgentPresentation({ events, runs: [run] })
    expect(presentation.timeline).toHaveLength(1)
    expect(presentation.timeline[0]).toMatchObject({
      type: 'activity',
      status: 'partial',
      failedCount: 1,
      tools: [{ call: { toolCallId: 'later-success' }, status: 'complete' }],
      nativeTools: [{ toolCallId: 'failed-before-dispatch', status: 'failed' }]
    })
  })

  it('keeps plan position and identity stable while projecting the latest entries', () => {
    const run = acpRunRecord(base.agentRunId)
    const events = [
      acpProgressRecord(1, base.agentRunId, {
        kind: 'plan',
        planId: 'plan-stable',
        operation: 'replace',
        entries: [{ content: 'Inspect', status: 'in_progress' }]
      }),
      assistantRecord(2, 'Narrative between plan updates.'),
      acpProgressRecord(3, base.agentRunId, {
        kind: 'plan',
        planId: 'plan-stable',
        operation: 'update',
        entries: [
          { content: 'Inspect', status: 'completed' },
          { content: 'Draft', status: 'in_progress' }
        ]
      })
    ]

    const presentation = projectAgentPresentation({ events, runs: [run] })
    expect(presentation.timeline.map((item) => item.type)).toEqual(['notice', 'message'])
    expect(presentation.timeline[0]).toMatchObject({
      kind: 'harness',
      id: `acp-plan-${base.agentRunId}-plan-stable`,
      payload: { kind: 'plan', entries: [{}, {}] }
    })
  })

  it('projects ask_user as a dedicated question record and hides its duplicate answer event', () => {
    const timeline = timelineFor([
      toolCallRecord(1, 'tool-question', 'ask_user', {
        questions: [
          {
            id: 'scope',
            header: 'Scope',
            question: 'Which scope should be used?',
            options: [
              { label: 'Section (Recommended)', description: 'Limit the revision.' },
              { label: 'Document', description: 'Revise the full manuscript.' }
            ]
          }
        ]
      }),
      record(2, 'user_message', {
        content: 'Trusted clarification decision',
        delivery: 'clarification',
        timestamp: 2,
        presentation: { kind: 'clarification_answer', toolCallId: 'tool-question' }
      }),
      toolResultRecord(3, 'tool-question', 'ask_user', {
        result: {
          answers: [{ questionId: 'scope', kind: 'option', value: 'Section (Recommended)' }]
        }
      })
    ])

    expect(timeline).toHaveLength(1)
    expect(timeline[0]).toMatchObject({
      type: 'question',
      tool: {
        call: { toolName: 'ask_user' },
        result: {
          result: {
            answers: [{ questionId: 'scope', kind: 'option', value: 'Section (Recommended)' }]
          }
        }
      }
    })
  })

  it('keeps an unanswered clarification as stopped, non-actionable history after interruption', () => {
    const timeline = timelineFor([
      toolCallRecord(1, 'tool-question', 'ask_user', {
        questions: [
          {
            id: 'scope',
            header: 'Scope',
            question: 'Which scope should be used?',
            options: [
              { label: 'Section (Recommended)', description: 'Limit the revision.' },
              { label: 'Document', description: 'Revise the full manuscript.' }
            ]
          }
        ]
      }),
      record(2, 'run_interrupted', { status: 'interrupted', code: 'process_restarted' })
    ])

    expect(timeline[0]).toMatchObject({
      type: 'question',
      tool: { result: null, stopped: true }
    })
    expect(timeline.some((item) => item.type === 'message' && item.role === 'user')).toBe(false)
  })

  it('names visible Writing Skill entrypoint and reference activity from safe projections', () => {
    const timeline = timelineFor([
      toolCallRecord(1, 'skill-entry', 'read_writing_skill', {
        uri: `writellm://skills/nature-writing/${'a'.repeat(40)}/SKILL.md`
      }),
      toolResultRecord(2, 'skill-entry', 'read_writing_skill', {
        result: {
          skillId: 'nature-writing',
          displayName: 'Nature Writing',
          relativePath: 'SKILL.md'
        }
      }),
      toolCallRecord(3, 'skill-ref', 'read_writing_skill', {
        uri: `writellm://skills/nature-writing/${'a'.repeat(40)}/references/method.md`
      }),
      toolResultRecord(4, 'skill-ref', 'read_writing_skill', {
        result: {
          skillId: 'nature-writing',
          displayName: 'Nature Writing',
          relativePath: 'references/method.md'
        }
      })
    ])
    const activity = timeline[0]
    expect(activity).toMatchObject({
      type: 'activity',
      summary: 'Loaded Nature Writing · 1 reference file'
    })
    if (activity?.type !== 'activity') throw new Error('Expected Writing Skill activity')
    expect(activity.tools.map(agentToolActivityLabel)).toEqual([
      'Loaded Nature Writing · SKILL.md',
      'Read Nature Writing · references/method.md'
    ])
  })

  it('shows the safe Writing Skill display name while an Auto entrypoint is loading', () => {
    const timeline = timelineFor([
      toolCallRecord(1, 'skill-entry', 'read_writing_skill', {
        uri: `writellm://skills/github%3Aopaque/${'a'.repeat(40)}/SKILL.md`,
        displayName: 'Nature Writing'
      })
    ])
    const activity = timeline[0]
    expect(activity).toMatchObject({ type: 'activity', summary: 'Loading Nature Writing' })
    if (activity?.type !== 'activity') throw new Error('Expected Writing Skill activity')
    expect(agentToolActivityLabel(activity.tools[0] as AgentToolActivity)).toBe(
      'Loading Nature Writing'
    )
  })

  it('distinguishes a partial failure from a wholly failed activity group', () => {
    const events = [
      assistantRecord(1, 'I will inspect the draft.'),
      toolCallRecord(2, 'read-one', 'read_section'),
      toolCallRecord(3, 'proposal', 'submit_section_change'),
      toolResultRecord(4, 'proposal', 'submit_section_change'),
      toolCallRecord(5, 'read-two', 'read_section'),
      toolCallRecord(6, 'search', 'search_knowledge'),
      toolResultRecord(7, 'read-two', 'read_section'),
      toolResultRecord(8, 'search', 'search_knowledge', {
        isError: true,
        error: { code: 'search_failed', message: 'Search failed safely.' },
        result: null
      }),
      assistantRecord(9, 'I need another approach.')
    ]

    const timeline = timelineFor(events)
    expect(timeline.map((item) => item.type)).toEqual([
      'message',
      'activity',
      'change',
      'activity',
      'message'
    ])
    expect(timeline[1]).toMatchObject({ type: 'activity', status: 'running' })
    expect(timeline[2]).toMatchObject({ type: 'change', proposal: null })
    expect(timeline[3]).toMatchObject({
      type: 'activity',
      status: 'partial',
      failedCount: 1
    })

    const failed = timelineFor([
      toolCallRecord(1, 'read-one', 'read_section'),
      toolCallRecord(2, 'read-two', 'read_section'),
      toolResultRecord(3, 'read-one', 'read_section', {
        isError: true,
        error: { code: 'not_found', message: 'Section was not found.' },
        result: null
      }),
      toolResultRecord(4, 'read-two', 'read_section', {
        isError: true,
        error: { code: 'not_found', message: 'Section was not found.' },
        result: null
      })
    ])
    expect(failed[0]).toMatchObject({
      type: 'activity',
      status: 'error',
      failedCount: 2
    })
  })

  it('derives change disclosure, conflicts, and undo availability only from proposal truth', () => {
    const events = [
      toolCallRecord(1, 'proposal-chain', 'submit_section_change'),
      toolResultRecord(2, 'proposal-chain', 'submit_section_change')
    ]
    const pending = proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc430', null, 'pending')
    const project = (proposal: MutationProposalRecord) =>
      projectAgentPresentation({
        events,
        proposals: [proposal],
        currentRevisionIds: { '019c6a5c-8d34-7a8e-a602-3d37a52dc432': 'newer-revision' }
      }).timeline[0]
    expect(project(pending)).toMatchObject({
      type: 'change',
      pending: true,
      outdated: true,
      defaultOpen: true,
      canUndo: false,
      failureMessage: null
    })
    expect(project({ ...pending, status: 'applied' })).toMatchObject({
      pending: false,
      defaultOpen: false,
      canUndo: true
    })
    expect(project({ ...pending, status: 'undone' })).toMatchObject({
      pending: false,
      defaultOpen: false,
      canUndo: false
    })
    expect(
      project({ ...pending, status: 'conflicted', rejectedReason: 'The target block changed.' })
    ).toMatchObject({
      defaultOpen: false,
      failureMessage: 'This proposal conflicts with the latest section. The target block changed.'
    })
    expect(
      project({ ...pending, status: 'failed', rejectedReason: 'Image generation timed out.' })
    ).toMatchObject({
      defaultOpen: false,
      failureMessage: 'Image generation timed out.'
    })
  })

  it('projects only the latest leaf of a refreshed proposal chain', () => {
    const events = [
      toolCallRecord(1, 'proposal-chain', 'submit_section_change'),
      toolResultRecord(2, 'proposal-chain', 'submit_section_change')
    ]
    const original = proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc430', null, 'superseded')
    const refreshed = proposalRecord(
      '019c6a5c-8d34-7a8e-a602-3d37a52dc431',
      original.proposalId,
      'pending'
    )

    expect(timelineFor(events, [original, refreshed])).toMatchObject([
      { type: 'change', proposal: { proposalId: refreshed.proposalId } }
    ])
    if (refreshed.payload.kind !== 'section_patch') throw new Error('Expected section proposal')
    expect(
      isSectionProposalOutdated(refreshed, {
        [refreshed.payload.mutation.sectionId]: '019c6a5c-8d34-7a8e-a602-3d37a52dc499'
      })
    ).toBe(true)
    expect(
      isSectionProposalOutdated(refreshed, {
        [refreshed.payload.mutation.sectionId]: refreshed.payload.mutation.baseRevisionId
      })
    ).toBe(false)
  })

  it('derives an exact task change set across refreshes, plan steps, and concurrent tasks', () => {
    const taskId = '019c6a5c-8d34-7a8e-a602-3d37a52dc440'
    const stepId = '019c6a5c-8d34-7a8e-a602-3d37a52dc441'
    const original = {
      ...proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc442', null, 'superseded'),
      writingTaskId: taskId,
      writingTaskStepId: stepId
    }
    const refreshed = {
      ...proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc443', original.proposalId, 'pending'),
      writingTaskId: taskId,
      writingTaskStepId: stepId,
      createdAt: '2026-07-21T00:00:01.000Z'
    }
    const unrelated = {
      ...proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc444', null, 'applied'),
      writingTaskId: '019c6a5c-8d34-7a8e-a602-3d37a52dc445'
    }
    if (refreshed.payload.kind !== 'section_patch') throw new Error('Expected section proposal')
    const sectionId = refreshed.payload.mutation.sectionId
    const changeSet = buildWritingTaskChangeSet({
      taskId,
      proposals: [unrelated, refreshed, original],
      currentRevisionIds: {
        [sectionId]: '019c6a5c-8d34-7a8e-a602-3d37a52dc499'
      },
      sectionTitles: { [sectionId]: 'Introduction' },
      stepTitles: { [stepId]: 'Revise the introduction' }
    })

    expect(changeSet).toMatchObject({
      proposalCount: 2,
      staleCount: 1,
      statusCounts: { pending: 1, superseded: 1 },
      groups: [
        {
          label: 'Introduction',
          entries: [
            {
              proposal: { proposalId: original.proposalId },
              stale: false,
              reviewProposalId: refreshed.proposalId,
              stepTitle: 'Revise the introduction'
            },
            {
              proposal: { proposalId: refreshed.proposalId },
              stale: true,
              reviewProposalId: refreshed.proposalId,
              stepTitle: 'Revise the introduction'
            }
          ]
        }
      ]
    })
  })

  it('reconstructs frozen run and tool durations and marks unresolved tools stopped', () => {
    const runId = base.agentRunId
    const startTimestamp = Date.parse('2026-07-21T00:00:00.000Z')
    const events = [
      recordAt(
        1,
        'user_message',
        {
          content: 'Stop after the read.',
          delivery: 'prompt',
          timestamp: startTimestamp
        },
        '2026-07-21T00:00:00.000Z'
      ),
      recordAt(
        2,
        'tool_call',
        {
          toolCallId: 'tool-complete',
          toolName: 'read_section',
          args: {},
          timestamp: startTimestamp + 2_000
        },
        '2026-07-21T00:00:01.000Z'
      ),
      recordAt(
        3,
        'tool_result',
        {
          toolCallId: 'tool-complete',
          toolName: 'read_section',
          isError: false,
          result: {},
          error: null,
          citationIds: [],
          knowledgeItemIds: [],
          parseRevisionIds: [],
          timestamp: startTimestamp + 3_500
        },
        '2026-07-21T00:00:02.500Z'
      ),
      recordAt(
        4,
        'tool_call',
        {
          toolCallId: 'tool-stopped',
          toolName: 'search_knowledge',
          args: {},
          timestamp: startTimestamp + 4_000
        },
        '2026-07-21T00:00:03.000Z'
      ),
      recordAt(
        5,
        'run_interrupted',
        { status: 'interrupted', code: 'user_stopped' },
        '2026-07-21T00:00:05.000Z'
      )
    ]
    const run = {
      agentRunId: runId,
      agentSessionId: base.agentSessionId,
      status: 'interrupted',
      providerId: 'openai-compatible',
      modelId: 'writer',
      providerPresetId: null,
      providerLabel: 'openai-compatible',
      modelLabel: 'writer',
      api: 'openai-completions',
      approvalMode: 'manual',
      interactionMode: 'write',
      thinkingLevel: 'off',
      harness: { type: 'pi' },
      modelLimits: {
        contextWindowTokens: 131_072,
        inputLimitTokens: null,
        outputLimitTokens: null,
        source: 'legacy_fallback',
        catalogModelKey: null,
        resolvedAt: null
      },
      editorContext: { activeSectionId: null, activeBlockId: null, selectedBlockIds: [] },
      skillSnapshot: legacySkillSnapshot(),
      skillRouteUsage: null,
      errorCode: 'user_stopped',
      errorDetails: null,
      writingTaskId: null,
      writingTaskStepId: null,
      startedAt: '2026-07-21T00:00:00.000Z',
      completedAt: '2026-07-21T00:00:05.000Z',
      updatedAt: '2026-07-21T00:00:05.000Z'
    } satisfies AgentRunRecord

    const timeline = timelineFor(events, [], [run], Date.parse('2026-07-21T00:00:09.000Z'))
    const activity = timeline.find((item) => item.type === 'activity')
    expect(activity).toMatchObject({ type: 'activity', status: 'stopped' })
    if (activity?.type !== 'activity') throw new Error('Expected an activity')
    expect(activity.tools.map((tool) => tool.durationMs)).toEqual([1_500, 1_000])
    const terminal = timeline.find((item) => item.type === 'notice' && item.kind === 'terminal')
    expect(terminal).toMatchObject({
      type: 'notice',
      kind: 'terminal',
      terminal: { code: 'user_stopped', durationMs: 5_000 }
    })
    expect(formatAgentDuration(68_000)).toBe('1m 08s')
  })

  it('renders current and historical manual-review pauses without hiding genuine failures', () => {
    const current = timelineFor([
      record(1, 'run_completed', {
        status: 'completed',
        outcome: 'awaiting_review',
        proposalId: '019c6a5c-8d34-7a8e-a602-3d37a52dc430'
      })
    ])
    expect(current).toEqual([])

    const historical = timelineFor([
      toolResultRecord(1, 'proposal', 'submit_brief_change', {
        result: {
          proposal: {
            proposalId: '019c6a5c-8d34-7a8e-a602-3d37a52dc430',
            kind: 'brief_update',
            status: 'pending'
          },
          application: { status: 'not_applied' },
          continuation: 'pause_for_review',
          warnings: []
        }
      }),
      record(2, 'run_interrupted', { status: 'failed', code: 'agent_run_failed' })
    ])
    expect(historical).toEqual([])

    const failed = timelineFor([
      record(1, 'run_interrupted', { status: 'failed', code: 'provider_timeout' })
    ])
    expect(failed[0]).toMatchObject({
      type: 'notice',
      kind: 'terminal',
      terminal: { status: 'failed', outcome: 'finished', code: 'provider_timeout' }
    })

    const retriesExhausted = timelineFor([
      record(1, 'run_interrupted', { status: 'failed', code: 'provider_retries_exhausted' })
    ])
    expect(retriesExhausted[0]).toMatchObject({
      type: 'notice',
      kind: 'terminal',
      terminal: {
        status: 'failed',
        outcome: 'finished',
        code: 'provider_retries_exhausted'
      }
    })
  })

  it('projects concrete v2 interruption diagnostics from the event or run record', () => {
    const eventDiagnostic = {
      schemaVersion: 1 as const,
      stage: 'provider.request',
      name: 'ProviderError',
      message: 'The provider returned a useful diagnostic.',
      code: 'provider_timeout',
      httpStatus: 504,
      causes: [
        {
          name: 'TimeoutError',
          message: 'The upstream request timed out.'
        }
      ],
      stack: 'ProviderError: The provider returned a useful diagnostic.'
    }
    const runDiagnostic = {
      ...eventDiagnostic,
      message: 'The persisted run diagnostic survived event replay.'
    }
    const event = recordAt(
      1,
      'run_interrupted',
      {
        schemaVersion: 2,
        status: 'failed',
        code: 'provider_timeout',
        diagnostic: eventDiagnostic
      },
      '2026-07-21T00:00:05.000Z'
    )
    const run = {
      ...runRecord('failed'),
      errorCode: 'provider_timeout',
      errorDetails: runDiagnostic,
      completedAt: '2026-07-21T00:00:05.000Z',
      updatedAt: '2026-07-21T00:00:05.000Z'
    }

    const fromEvent = timelineFor([event], [], [run], Date.parse(event.createdAt))[0]
    expect(fromEvent).toMatchObject({
      type: 'notice',
      kind: 'terminal',
      terminal: {
        status: 'failed',
        code: 'provider_timeout',
        diagnostic: eventDiagnostic
      }
    })

    const fromRun = timelineFor(
      [
        recordAt(
          1,
          'run_interrupted',
          {
            schemaVersion: 2,
            status: 'failed',
            code: 'provider_timeout'
          },
          event.createdAt
        )
      ],
      [],
      [run],
      Date.parse(event.createdAt)
    )[0]
    expect(fromRun).toMatchObject({
      type: 'notice',
      kind: 'terminal',
      terminal: { diagnostic: runDiagnostic }
    })
  })

  it('anchors the pending proposal and resolves its historical review state after a decision', () => {
    const proposalId = '019c6a5c-8d34-7a8e-a602-3d37a52dc435'
    const pending = proposalRecord(proposalId, null, 'pending')
    const events = [
      toolCallRecord(1, 'proposal-chain', 'submit_section_change'),
      toolResultRecord(2, 'proposal-chain', 'submit_section_change'),
      record(3, 'run_completed', {
        status: 'completed',
        outcome: 'awaiting_review',
        proposalId
      })
    ]
    const timeline = timelineFor(events, [pending])

    expect(timeline[agentTimelineScrollAnchorIndex(timeline)]).toMatchObject({
      type: 'change',
      proposal: { proposalId, status: 'pending' }
    })
    expect(agentReviewState(base.agentRunId, [pending])).toBe('waiting')
    expect(agentReviewState(base.agentRunId, [{ ...pending, status: 'applied' }])).toBe('approved')
    expect(agentReviewState(base.agentRunId, [{ ...pending, status: 'rejected' }])).toBe('rejected')
  })

  it('replaces a settled compaction start with checkpoint detail without inventing a run', () => {
    const compactionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc499'
    const timeline = timelineFor([
      {
        ...record(1, 'compaction_started', {
          schemaVersion: 2,
          compactionId,
          trigger: 'manual',
          phase: 'planning',
          timestamp: 1
        }),
        agentRunId: null,
        modelRequestId: null
      },
      {
        ...record(2, 'compaction_summary', {
          schemaVersion: 3,
          handoffMode: 'bounded_conversation_memory',
          compactionId,
          trigger: 'manual',
          stepIndex: 1,
          finalStep: true,
          previousCheckpointEventId: null,
          coveredFromSequence: 1,
          coveredThroughSequence: 10,
          summary: 'Objective\nPreserve the thesis.',
          proposalOutcomes: [],
          approvalDecisions: [],
          citationIds: [],
          toolOutcomes: [],
          estimatedTokensBefore: 12_000,
          estimatedTokensAfter: 4_000,
          checkpointTokens: 2_000,
          tailTokens: 2_000,
          postCompactionBudgetTokens: 32_000,
          checkpointBudgetTokens: 12_000,
          recentTailBudgetTokens: 20_000,
          timestamp: 2
        }),
        agentRunId: null
      },
      {
        ...record(3, 'compaction_failed', {
          schemaVersion: 2,
          compactionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc500',
          trigger: 'auto_threshold',
          code: 'compaction_failed',
          retryable: true,
          aborted: false,
          timestamp: 3
        }),
        agentRunId: null,
        modelRequestId: null
      }
    ])

    expect(timeline.map((item) => item.type)).toEqual(['compaction', 'compaction'])
    expect(timeline[0]).toMatchObject({
      type: 'compaction',
      state: 'complete',
      payload: {
        trigger: 'manual',
        coveredFromSequence: 1,
        coveredThroughSequence: 10,
        estimatedTokensBefore: 12_000,
        estimatedTokensAfter: 4_000
      }
    })
  })

  it('keeps historical rolling compaction pending until its terminal outcome', () => {
    const compactionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc499'
    const started = {
      ...record(1, 'compaction_started', {
        schemaVersion: 2,
        compactionId,
        trigger: 'auto_threshold',
        phase: 'planning',
        timestamp: 1
      }),
      modelRequestId: null
    }
    const firstStep = {
      ...record(2, 'compaction_summary', {
        schemaVersion: 3,
        handoffMode: 'bounded_conversation_memory',
        compactionId,
        trigger: 'auto_threshold',
        stepIndex: 1,
        finalStep: false,
        previousCheckpointEventId: null,
        coveredFromSequence: 1,
        coveredThroughSequence: 10,
        summary: 'First rolling checkpoint.',
        proposalOutcomes: [],
        approvalDecisions: [],
        citationIds: [],
        toolOutcomes: [],
        estimatedTokensBefore: 100,
        estimatedTokensAfter: 80,
        checkpointTokens: 20,
        tailTokens: 60,
        postCompactionBudgetTokens: 32_000,
        checkpointBudgetTokens: 12_000,
        recentTailBudgetTokens: 20_000,
        timestamp: 2
      }),
      modelRequestId: null
    }

    expect(timelineFor([started, firstStep])).toMatchObject([
      { type: 'compaction', state: 'running' }
    ])

    const failed = {
      ...record(3, 'compaction_failed', {
        schemaVersion: 2,
        compactionId,
        trigger: 'auto_threshold',
        code: 'compaction_failed',
        retryable: true,
        aborted: false,
        timestamp: 3
      }),
      modelRequestId: null
    }
    expect(timelineFor([started, firstStep, failed])).toMatchObject([
      { type: 'compaction', state: 'error' }
    ])
  })

  it('hides a compaction failure after a later successful checkpoint recovers the conversation', () => {
    const failedCompactionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc500'
    const successfulCompactionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc501'
    const timeline = timelineFor([
      {
        ...record(1, 'compaction_failed', {
          schemaVersion: 2,
          compactionId: failedCompactionId,
          trigger: 'auto_threshold',
          code: 'compaction_failed',
          retryable: true,
          aborted: false,
          timestamp: 1
        }),
        agentRunId: null,
        modelRequestId: null
      },
      {
        ...record(2, 'compaction_summary', {
          schemaVersion: 3,
          handoffMode: 'bounded_conversation_memory',
          compactionId: successfulCompactionId,
          trigger: 'auto_threshold',
          stepIndex: 1,
          finalStep: true,
          previousCheckpointEventId: null,
          coveredFromSequence: 1,
          coveredThroughSequence: 10,
          summary: 'Recovered checkpoint.',
          proposalOutcomes: [],
          approvalDecisions: [],
          citationIds: [],
          toolOutcomes: [],
          estimatedTokensBefore: 100,
          estimatedTokensAfter: 20,
          checkpointTokens: 10,
          tailTokens: 10,
          postCompactionBudgetTokens: 32_000,
          checkpointBudgetTokens: 12_000,
          recentTailBudgetTokens: 20_000,
          timestamp: 2
        }),
        agentRunId: null,
        modelRequestId: null
      }
    ])

    expect(timeline.map((item) => item.type)).toEqual(['compaction'])
  })

  it('labels every Main-emitted terminal code instead of falling back to interrupted', () => {
    expect(agentTerminalLabel('provider_timeout')).toBe('Provider request timed out')
    expect(agentTerminalLabel('provider_retries_exhausted')).toBe(
      'Provider request failed after 5 attempts'
    )
    expect(agentTerminalLabel('user_stopped')).toBe('Stopped by user')
    expect(agentTerminalLabel('project_closed')).toBe('Interrupted because project closed')
    expect(agentTerminalLabel('process_restarted')).toBe('Interrupted because the app restarted')
    expect(agentTerminalLabel('skill_route_failed')).toBe('Writing skill routing failed')
    expect(agentTerminalLabel('skill_prompt_budget_exceeded')).toBe(
      'Writing skill exceeds the prompt budget'
    )
    expect(agentTerminalLabel('skill_mention_ambiguous')).toBe('Writing skill name is ambiguous')
    expect(agentTerminalLabel('skill_mention_unavailable')).toBe(
      'Requested writing skill is unavailable'
    )
    expect(agentTerminalLabel('skill_mention_limit')).toBe('Too many writing skills were requested')
    expect(agentTerminalLabel('skill_request_unfulfilled')).toBe(
      'Requested writing skill was not loaded'
    )
    expect(agentTerminalLabel('compaction_failed')).toBe('Session compaction failed')
    expect(agentTerminalLabel('compaction_required')).toBe(
      'Conversation could not be compacted safely'
    )
    expect(agentTerminalLabel('compaction_run_too_large')).toBe(
      'A conversation run is too large to summarize safely'
    )
    expect(agentTerminalLabel('continuation_lost')).toBe(
      'Tool continuation could not be resumed safely'
    )
    expect(agentTerminalLabel('model_request_start_failed')).toBe(
      'Model request could not be started'
    )
    expect(agentTerminalLabel('agent_context_failed')).toBe('Agent context could not be built')
    expect(agentTerminalLabel('current_turn_too_large')).toBe(
      'The request is too large for this model context'
    )
    expect(agentTerminalLabel('context_overflow')).toBe('The model context limit was exceeded')
    expect(agentTerminalLabel('context_overflow_after_activity')).toBe(
      'The model context limit was exceeded after work began'
    )
    expect(agentTerminalLabel('tool_batch_context_exhausted')).toBe(
      'Reading context was too large to continue safely'
    )
    expect(agentTerminalLabel('run_failed')).toBe('Run failed')
    expect(agentTerminalLabel('run_interrupted')).toBe('Run interrupted')
    expect(agentTerminalLabel('unknown_code')).toBe('Run interrupted')
    expect(agentTerminalDetail('tool_batch_context_exhausted')).toBe(
      'WriteLLM continued with a smaller read. Earlier confirmed changes remain; the remaining content was not force-edited. Continue with one section or a smaller range.'
    )
    expect(agentTerminalDetail('compaction_required')).toBe(
      'WriteLLM stopped before dropping an earlier user requirement. Retry Compact, choose a larger-context model, or continue in a new conversation with the requirements you still need.'
    )
    expect(agentTerminalDetail('compaction_run_too_large')).toBe(
      'One complete run exceeds the safe summary limit. Original history was preserved; start a new conversation and carry forward the requirements you still need.'
    )
    expect(agentTerminalDetail('continuation_lost')).toBe(
      'WriteLLM stopped instead of marking an authorized but unconsumed model request complete.'
    )
    expect(agentTerminalDetail('context_overflow')).toBeNull()
  })

  it('shows a non-terminal warning only for degraded explicit Skill injection', () => {
    const degraded = {
      ...runRecord('completed'),
      skillSnapshot: {
        ...runRecord('completed').skillSnapshot,
        mode: 'explicit' as const,
        routingStatus: 'degraded' as const,
        safeError: 'skill_dependency_cycle'
      }
    }
    expect(writingSkillDegradationLabel(degraded)).toBe(
      'Writing Skill injection was skipped because its dependency graph contains a cycle. The Agent continued without it.'
    )
    expect(
      writingSkillDegradationLabel({
        ...degraded,
        skillSnapshot: { ...degraded.skillSnapshot, routingStatus: 'selected' }
      })
    ).toBeNull()
    expect(writingSkillDegradationLabel(runRecord('completed'))).toBeNull()
  })
})

describe('Agent application outcomes', () => {
  const sectionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc432'
  const sectionTitles = { [sectionId]: 'Untitled Section' }

  it('only synthesizes a result when a durable proposal exists', () => {
    const presentation = projectAgentPresentation({
      events: [assistantRecord(1, 'Just an answer.')]
    })
    expect(presentation.applicationOutcome).toBeNull()
  })

  it('explains a tool-only pending proposal with attributable review wording', () => {
    const pending = proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc426', null, 'pending')
    const presentation = projectAgentPresentation({
      events: [
        toolCallRecord(1, 'proposal-chain', 'submit_section_change'),
        toolResultRecord(2, 'proposal-chain', 'submit_section_change')
      ],
      proposals: [pending]
    })

    expect(
      presentation.timeline.some((item) => item.type === 'message' && item.role === 'assistant')
    ).toBe(false)
    expect(presentation.applicationOutcome).toMatchObject({
      kind: 'awaiting_review',
      proposalIds: [pending.proposalId],
      savedCount: 0
    })
    const outcome = presentation.applicationOutcome
    if (outcome === null) throw new Error('Expected an application outcome')
    const text = agentApplicationOutcomeText(outcome, sectionTitles)
    expect(text.message).toContain('WriteLLM')
    expect(text.message).toContain('Untitled Section')
    expect(text.message).toMatch(/waiting for your review/i)
    expect(text.message).toContain('nothing has been saved')
    expect(text.remainingAction).toContain('Review the proposal')
  })

  it('reports a saved change after review and keeps authentic assistant text intact', () => {
    const pending = proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc426', null, 'pending')
    const applied = {
      ...pending,
      status: 'applied' as const,
      appliedRevisionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc499'
    }
    const events = [
      assistantRecord(1, 'I prepared a paragraph for review.'),
      toolCallRecord(2, 'proposal-chain', 'submit_section_change'),
      toolResultRecord(3, 'proposal-chain', 'submit_section_change'),
      assistantRecord(4, 'The draft is ready for your review.')
    ]

    const pendingPresentation = projectAgentPresentation({ events, proposals: [pending] })
    const pendingOutcome = pendingPresentation.applicationOutcome
    if (pendingOutcome === null) throw new Error('Expected a pending outcome')
    expect(pendingOutcome.kind).toBe('awaiting_review')
    expect(
      pendingPresentation.timeline
        .filter((item) => item.type === 'message' && item.role === 'assistant')
        .map((item) => (item.type === 'message' ? item.payload.content : ''))
    ).toEqual(['I prepared a paragraph for review.', 'The draft is ready for your review.'])

    const appliedPresentation = projectAgentPresentation({ events, proposals: [applied] })
    const appliedOutcome = appliedPresentation.applicationOutcome
    if (appliedOutcome === null) throw new Error('Expected an applied outcome')
    expect(appliedOutcome.kind).toBe('applied')
    expect(appliedOutcome.savedCount).toBe(1)
    expect(agentApplicationOutcomeText(appliedOutcome, sectionTitles)).toEqual({
      message: 'WriteLLM saved the reviewed change to section “Untitled Section”.',
      remainingAction: 'No further action is needed.'
    })
    expect(appliedPresentation.applicationOutcome).toEqual(
      projectAgentPresentation({ events, proposals: [applied] }).applicationOutcome
    )
  })

  it.each([
    ['pending', 'awaiting_review'],
    ['generating', 'generating'],
    ['applied', 'applied'],
    ['approved', 'applied'],
    ['satisfied', 'no_change'],
    ['rejected', 'rejected'],
    ['failed', 'failed'],
    ['conflicted', 'conflict'],
    ['undone', 'undone'],
    ['superseded', 'superseded']
  ] as const)(
    'derives %s from durable proposal status without inventing success',
    (status, kind) => {
      const presentation = projectAgentPresentation({
        events: [],
        proposals: [
          {
            ...proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc426', null, 'pending'),
            status
          }
        ]
      })
      expect(presentation.applicationOutcome).toMatchObject({ kind })
      const outcome = presentation.applicationOutcome
      if (outcome === null) throw new Error('Expected an application outcome')
      const text = agentApplicationOutcomeText(outcome, sectionTitles)
      expect(text.message).toContain('WriteLLM')
      expect(text.message).toContain('Untitled Section')
      if (kind === 'awaiting_review') {
        expect(text.message).toMatch(/waiting for your review/i)
        expect(text.message).toContain('nothing has been saved')
      } else if (kind === 'generating') {
        expect(text.message).toContain('generating an image')
      } else if (kind === 'applied') {
        expect(text.message).toContain('saved the reviewed change')
      } else if (kind === 'no_change') {
        expect(text.message).toContain('nothing new was saved')
      } else if (kind === 'undone') {
        expect(text.message).toContain('reverted')
      } else if (kind === 'superseded') {
        expect(text.message).toContain('replaced by a newer proposal')
      } else {
        expect(text.message).toContain('nothing was saved')
      }
    }
  )

  it('names a created section from the durable outline preview before it exists', () => {
    const outline = {
      ...proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc426', null, 'pending'),
      kind: 'outline_patch' as const,
      payload: {
        schemaVersion: 1 as const,
        kind: 'outline_patch' as const,
        mutation: {
          schemaVersion: 1 as const,
          manuscriptId: '019c6a5c-8d34-7a8e-a602-3d37a52dc499',
          baseOutlineVersion: 1,
          operations: [],
          citationIds: []
        },
        preview: {
          summary: 'Add a section',
          affectedSectionIds: [],
          beforeText: '',
          afterText: '',
          beforeTextTruncated: false,
          afterTextTruncated: false,
          citedSources: [],
          presentation: {
            schemaVersion: 1 as const,
            kind: 'outline_operations' as const,
            operations: [
              {
                type: 'create' as const,
                section: {
                  sectionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc488',
                  title: 'ACP Connection',
                  location: { parentSectionId: null, parentTitle: null, position: 0 },
                  objective: { text: null, truncated: false },
                  status: 'planned' as const
                }
              }
            ]
          }
        },
        provenance: {
          modelRequestId: '019c6a5c-8d34-7a8e-a602-3d37a52dc434',
          citedSources: []
        }
      }
    } satisfies MutationProposalRecord
    const outcome = projectAgentPresentation({
      events: [],
      proposals: [outline]
    }).applicationOutcome
    if (outcome === null) throw new Error('Expected an application outcome')
    const text = agentApplicationOutcomeText(outcome, {})
    expect(text.message).toContain('the new section “ACP Connection”')
    expect(text.message).toMatch(/waiting for your review/i)
  })

  it('does not repeat a created section whose body was saved in the same run', () => {
    const outcome: AgentApplicationOutcome = {
      kind: 'applied',
      scopes: [
        { kind: 'outline', title: 'ACP Connection', created: true },
        { kind: 'section', sectionId, title: null }
      ],
      proposalIds: ['019c6a5c-8d34-7a8e-a602-3d37a52dc426', '019c6a5c-8d34-7a8e-a602-3d37a52dc427'],
      savedCount: 2,
      unappliedCount: 0
    }
    const text = agentApplicationOutcomeText(outcome, {
      [sectionId]: 'ACP Connection'
    })
    expect(text.message).toBe('WriteLLM saved the reviewed change to section “ACP Connection”.')
    expect(text.message.match(/ACP Connection/gu)).toHaveLength(1)
  })

  it('projects identical Pi and ACP narrative phases and durable outcomes', () => {
    const pending = proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc426', null, 'pending')
    const piEvents = [
      assistantRecord(1, 'I will inspect the outline.'),
      toolCallRecord(2, 'read-outline', 'read_outline'),
      toolResultRecord(3, 'read-outline', 'read_outline'),
      assistantRecord(4, 'The proposal is ready for review.'),
      toolCallRecord(5, 'proposal-chain', 'submit_section_change'),
      toolResultRecord(6, 'proposal-chain', 'submit_section_change'),
      assistantRecord(7, 'Review the proposed paragraph when ready.')
    ]
    const acpEvents = [
      assistantRecord(1, 'I will inspect the outline.'),
      acpProgressRecord(2, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'read-outline',
        title: 'writellm_read_outline',
        name: 'writellm_read_outline',
        status: 'pending'
      }),
      toolCallRecord(3, 'read-outline', 'read_outline'),
      toolResultRecord(4, 'read-outline', 'read_outline'),
      acpProgressRecord(5, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'read-outline',
        title: 'writellm_read_outline',
        name: 'writellm_read_outline',
        status: 'completed'
      }),
      assistantRecord(6, 'The proposal is ready for review.'),
      acpProgressRecord(7, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'proposal-chain',
        title: 'writellm_submit_section_change',
        name: 'writellm_submit_section_change',
        status: 'pending'
      }),
      toolCallRecord(8, 'proposal-chain', 'submit_section_change'),
      toolResultRecord(9, 'proposal-chain', 'submit_section_change'),
      acpProgressRecord(10, base.agentRunId, {
        kind: 'tool',
        toolCallId: 'proposal-chain',
        title: 'writellm_submit_section_change',
        name: 'writellm_submit_section_change',
        status: 'completed'
      }),
      assistantRecord(11, 'Review the proposed paragraph when ready.')
    ]
    const pi = projectAgentPresentation({
      events: piEvents,
      runs: [runRecord('completed')],
      proposals: [pending]
    })
    const acp = projectAgentPresentation({
      events: acpEvents,
      runs: [acpRunRecord(base.agentRunId)],
      proposals: [pending]
    })
    const simplify = (presentation: ReturnType<typeof projectAgentPresentation>) =>
      presentation.timeline.map((item) => {
        if (item.type === 'message') return `${item.type}:${item.role}:${item.payload.content}`
        if (item.type === 'activity') {
          return `${item.type}:${item.summary}:${item.defaultOpen ? 'open' : 'closed'}`
        }
        if (item.type === 'change') {
          return `${item.type}:${item.proposal?.status ?? 'missing'}:${item.defaultOpen ? 'open' : 'closed'}`
        }
        return item.type
      })
    expect(simplify(acp)).toEqual(simplify(pi))
    expect(simplify(pi)).toEqual([
      'message:assistant:I will inspect the outline.',
      'activity:Reading the manuscript:closed',
      'message:assistant:The proposal is ready for review.',
      'change:pending:open',
      'message:assistant:Review the proposed paragraph when ready.'
    ])
    expect(acp.applicationOutcome).toEqual(pi.applicationOutcome)
  })

  it('uses the latest proposal run so an older applied change cannot mask new review', () => {
    const older = {
      ...proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc426', null, 'applied'),
      agentRunId: '019c6a5c-8d34-7a8e-a602-3d37a52dc440'
    }
    const newer = {
      ...proposalRecord('019c6a5c-8d34-7a8e-a602-3d37a52dc427', null, 'pending'),
      agentRunId: '019c6a5c-8d34-7a8e-a602-3d37a52dc441',
      createdAt: '2026-07-21T00:00:01.000Z'
    }
    const outcome = projectAgentPresentation({
      events: [],
      proposals: [newer, older]
    }).applicationOutcome
    expect(outcome).toMatchObject({
      kind: 'awaiting_review',
      proposalIds: [newer.proposalId]
    })
  })
})

function assistantRecord(
  sequence: number,
  content: string,
  stopReason: 'stop' | 'toolUse' = 'stop'
): AgentEventRecord {
  return record(sequence, 'assistant_message', {
    content,
    stopReason,
    provider: 'openai-compatible',
    model: 'writer',
    metadata: {
      usage: {
        inputTokens: 12,
        outputTokens: 4,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        estimatedCostUsdMicros: null
      },
      responseIds: [],
      retryCount: 0,
      providerModelId: 'writer-resolved'
    },
    timestamp: sequence,
    interrupted: false
  })
}

function toolCallRecord(
  sequence: number,
  toolCallId: string,
  toolName: string,
  args: Record<string, unknown> = {}
): AgentEventRecord {
  return record(sequence, 'tool_call', { toolCallId, toolName, args, timestamp: sequence })
}

function toolResultRecord(
  sequence: number,
  toolCallId: string,
  toolName: string,
  overrides: Record<string, unknown> = {}
): AgentEventRecord {
  return record(sequence, 'tool_result', {
    toolCallId,
    toolName,
    isError: false,
    result: {},
    error: null,
    citationIds: [],
    knowledgeItemIds: [],
    parseRevisionIds: [],
    timestamp: sequence,
    ...overrides
  })
}

function readSectionResult(title: string): Record<string, unknown> {
  return {
    section: {
      sectionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc427',
      parentSectionId: null,
      position: 0,
      level: 1,
      title,
      objective: null,
      status: 'drafting',
      currentRevisionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc428',
      wordCount: 120,
      characterCount: 840
    },
    revisionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc428',
    blocks: [],
    canonicalBlock: null,
    canonicalFragment: null,
    fragmentOffset: null,
    nextFragmentOffset: null,
    table: null,
    missingBlockIds: [],
    nextCursor: null,
    totalBlocks: 0
  }
}

function record(
  sequence: number,
  type: AgentEventRecord['type'],
  payload: Record<string, unknown>
): AgentEventRecord {
  return recordAt(sequence, type, payload, base.createdAt)
}

function recordAt(
  sequence: number,
  type: AgentEventRecord['type'],
  payload: Record<string, unknown>,
  createdAt: string
): AgentEventRecord {
  return {
    ...base,
    agentEventId: `019c6a5c-8d34-7a8e-a602-${String(sequence).padStart(12, '0')}`,
    sequence,
    type,
    payload,
    createdAt
  }
}

function proposalRecord(
  proposalId: string,
  replacesProposalId: string | null,
  status: MutationProposalRecord['status']
): MutationProposalRecord {
  const terminal = status !== 'pending'
  return {
    proposalId,
    agentSessionId: base.agentSessionId,
    agentRunId: base.agentRunId,
    agentToolCallId: 'proposal-chain',
    kind: 'section_patch',
    payload: {
      schemaVersion: 1,
      kind: 'section_patch',
      mutation: {
        schemaVersion: 1,
        sectionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc432',
        baseRevisionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc433',
        operations: [
          {
            type: 'updateBlock',
            blockId: 'target',
            update: { content: [{ type: 'text', text: 'After', styles: {} }] }
          }
        ],
        citationIds: []
      },
      preview: {
        summary: 'Update target',
        affectedSectionIds: ['019c6a5c-8d34-7a8e-a602-3d37a52dc432'],
        beforeText: 'Before',
        afterText: 'After',
        beforeTextTruncated: false,
        afterTextTruncated: false,
        citedSources: []
      },
      provenance: {
        modelRequestId: '019c6a5c-8d34-7a8e-a602-3d37a52dc434',
        citedSources: []
      }
    },
    status,
    decisionAt: terminal ? base.createdAt : null,
    appliedRevisionId: null,
    appliedBriefVersion: null,
    appliedOutlineVersion: null,
    undoRevisionId: null,
    replacesProposalId,
    rejectedReason: terminal ? 'Replaced by refreshed proposal' : null,
    writingTaskId: null,
    writingTaskStepId: null,
    createdAt: base.createdAt,
    updatedAt: base.createdAt
  }
}

function acpProgressRecord(
  sequence: number,
  runId: string,
  payload: Record<string, unknown>,
  overrides: Partial<AgentEventRecord> = {}
): AgentEventRecord {
  return {
    ...record(sequence, 'acp_progress', { schemaVersion: 1, timestamp: 1, ...payload }),
    agentRunId: runId,
    ...overrides
  }
}

function acpRunRecord(agentRunId: string, overrides: Partial<AgentRunRecord> = {}): AgentRunRecord {
  return {
    ...runRecord('completed'),
    agentRunId,
    providerId: 'acp:opencode',
    providerPresetId: 'acp:opencode',
    modelId: 'native-model',
    api: 'acp',
    harness: { type: 'acp', agent: 'opencode' },
    acpModel: { method: 'model', modelId: 'native-model' },
    ...overrides
  }
}

function runRecord(status: AgentRunRecord['status']): AgentRunRecord {
  return {
    agentRunId: base.agentRunId,
    agentSessionId: base.agentSessionId,
    status,
    providerId: 'openai-compatible',
    modelId: 'writer',
    providerPresetId: null,
    providerLabel: 'openai-compatible',
    modelLabel: 'writer',
    api: 'openai-completions',
    approvalMode: 'manual',
    interactionMode: 'write',
    thinkingLevel: 'off',
    harness: { type: 'pi' },
    modelLimits: {
      contextWindowTokens: 131_072,
      inputLimitTokens: null,
      outputLimitTokens: null,
      source: 'legacy_fallback',
      catalogModelKey: null,
      resolvedAt: null
    },
    editorContext: { activeSectionId: null, activeBlockId: null, selectedBlockIds: [] },
    skillSnapshot: legacySkillSnapshot(),
    skillRouteUsage: null,
    errorCode: null,
    errorDetails: null,
    writingTaskId: null,
    writingTaskStepId: null,
    startedAt: base.createdAt,
    completedAt: null,
    updatedAt: base.createdAt
  }
}

function legacySkillSnapshot(): AgentRunRecord['skillSnapshot'] {
  return {
    schemaVersion: 4,
    mode: 'none',
    routingStatus: 'legacy',
    requestedSkills: [],
    skills: [],
    dependencies: [],
    resources: [],
    safeError: null
  }
}

function timelineFor(
  events: AgentEventRecord[],
  proposals: MutationProposalRecord[] = [],
  runs: AgentRunRecord[] = [],
  now?: number
) {
  return projectAgentPresentation({ events, proposals, runs, now }).timeline
}

describe('Unified Agent presentation', () => {
  it.each([
    'activate_tool_groups',
    'get_writing_task',
    'create_writing_task',
    'update_writing_task'
  ])('keeps %s in the live header and Details, promoting only failure or interruption', (name) => {
    const call = toolCallRecord(1, 'internal', name)
    const live = projectAgentPresentation({ events: [call], activeRunId: base.agentRunId })
    expect(live.timeline).toEqual([])
    expect(live.currentActivity).toBe(live.tools[0].label)
    expect(live.tools[0].status).toBe('running')
    const done = projectAgentPresentation({ events: [call, toolResultRecord(2, 'internal', name)] })
    expect(done.timeline).toEqual([])
    expect(done.tools).toHaveLength(1)
    expect(done.tools[0].status).toBe('complete')
    const failed = projectAgentPresentation({
      events: [
        call,
        toolResultRecord(2, 'internal', name, {
          isError: true,
          result: null,
          error: { code: 'internal', category: 'internal', message: 'The plan version changed.' }
        })
      ]
    })
    expect(failed.timeline).toMatchObject([
      {
        type: 'notice',
        kind: 'tool',
        defaultOpen: false,
        tool: { status: 'error', result: { error: { message: 'The plan version changed.' } } }
      }
    ])
    const stopped = projectAgentPresentation({
      events: [call, record(2, 'run_interrupted', { code: 'user_stopped' })]
    })
    expect(stopped.timeline[0]).toMatchObject({
      type: 'notice',
      kind: 'tool',
      tool: { status: 'stopped' }
    })
  })

  it('keeps adjacent runs separate and correlates reused tool IDs within their run', () => {
    const first = toolCallRecord(1, 'same-id', 'read_section')
    const second = { ...toolCallRecord(2, 'same-id', 'read_section'), agentRunId: 'another-run' }
    const result = {
      ...toolResultRecord(3, 'same-id', 'read_section', {
        result: readSectionResult('Second run title')
      }),
      agentRunId: second.agentRunId
    }
    const presentation = projectAgentPresentation({
      events: [result, second, first, first],
      now: 10
    })
    expect(presentation.timeline).toHaveLength(2)
    expect(presentation.tools).toHaveLength(2)
    expect(presentation.tools[0].result).toBeNull()
    expect(presentation.tools[1].label).toBe('Read · Second run title')
    expect(presentation.timeline.map((item) => item.runId)).toEqual([
      first.agentRunId,
      second.agentRunId
    ])
  })

  it('uses the parallel wall-clock span and changes default disclosure without changing identity', () => {
    const first = toolCallRecord(1, 'first', 'read_section')
    const second = toolCallRecord(2, 'second', 'read_outline')
    const live = projectAgentPresentation({ events: [first, second], now: 10 })
    const done = projectAgentPresentation({
      events: [
        first,
        second,
        toolResultRecord(3, 'second', 'read_outline', { timestamp: 7 }),
        toolResultRecord(4, 'first', 'read_section', { timestamp: 9 })
      ]
    })
    expect(live.timeline[0]).toMatchObject({ type: 'activity', defaultOpen: true })
    expect(done.timeline[0]).toMatchObject({
      id: live.timeline[0].id,
      defaultOpen: false,
      durationMs: 8
    })
    expect(done.tools.map((tool) => tool.durationMs)).toEqual([8, 5])
  })

  it('shares message identity across live settlement and displays run duration only once', () => {
    const first = assistantRecord(1, 'A progress update.')
    const live = projectAgentPresentation({
      events: [first],
      streaming: { [base.agentRunId]: 'Final answer.' }
    })
    const done = projectAgentPresentation({
      events: [
        first,
        assistantRecord(2, 'Final answer.'),
        recordAt(3, 'run_completed', { status: 'completed' }, '2026-07-21T00:00:05.000Z')
      ],
      runs: [runRecord('completed')]
    })
    expect(live.timeline.at(-1)).toMatchObject({
      type: 'message',
      role: 'assistant',
      streaming: true
    })
    expect(done.timeline.at(-1)?.id).toBe(live.timeline.at(-1)?.id)
    expect(done.timeline.filter((item) => item.runDurationMs !== undefined)).toHaveLength(1)
    expect(done.timeline).toHaveLength(2)
    expect(done.timeline.at(-1)).toMatchObject({ streaming: false })
  })

  it('does not duplicate a streamed answer that a history reload already persisted', () => {
    const first = assistantRecord(1, 'A progress update.')
    const reloaded = projectAgentPresentation({
      events: [first, assistantRecord(2, 'Final answer.')],
      streaming: { [base.agentRunId]: 'Final answer.' }
    })
    expect(
      reloaded.timeline.filter(
        (item) => item.type === 'message' && item.payload.content === 'Final answer.'
      )
    ).toHaveLength(1)
    const nextMessage = projectAgentPresentation({
      events: [first, assistantRecord(2, 'Final answer.')],
      streaming: { [base.agentRunId]: 'A follow-up message.' }
    })
    expect(nextMessage.timeline.at(-1)).toMatchObject({ streaming: true })
  })

  it('leaves a live question in the answer dock and stops an unresolved change without a spinner', () => {
    const live = projectAgentPresentation({
      events: [toolCallRecord(1, 'question', 'ask_user')],
      activeRunId: base.agentRunId
    })
    expect(live.timeline).toEqual([])
    expect(live.currentActivity).toBe('Waiting for your answer')
    const stopped = projectAgentPresentation({
      events: [
        toolCallRecord(1, 'change', 'submit_section_change'),
        record(2, 'run_interrupted', { code: 'user_stopped' })
      ]
    })
    expect(stopped.timeline[0]).toMatchObject({
      type: 'change',
      summary: 'Proposal preparation stopped',
      tool: { status: 'stopped' }
    })
  })

  it('retains malformed historical content in Details without projecting it as a valid message', () => {
    const event = record(1, 'assistant_message', { content: 'Legacy malformed record' })
    const presentation = projectAgentPresentation({ events: [event] })
    expect(presentation.timeline).toEqual([])
    expect(presentation.historicalDiagnostics).toEqual([event])
  })
})
