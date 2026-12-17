import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AgentEventRecord, AgentRunRecord } from '../../../../shared/contracts/agent-ipc'
import { acpProgressPayloadSchema } from '../../../../shared/contracts/acp-progress'
import { AcpProgressItem, latestAcpCommands } from './agent-acp-progress'
import { buildSlashCommands } from './agent-panel-logic'

let sequence = 0
function progress(
  payload: Record<string, unknown>,
  runId = '11111111-1111-4111-8111-111111111111'
): AgentEventRecord {
  sequence += 1
  return {
    agentEventId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(sequence).padStart(12, '0')}`,
    agentSessionId: '22222222-2222-4222-8222-222222222222',
    agentRunId: runId,
    sequence,
    type: 'acp_progress',
    payload: { schemaVersion: 1, timestamp: 1, ...payload },
    modelRequestId: '33333333-3333-4333-8333-333333333333',
    createdAt: '2026-12-08T00:00:00.000Z'
  }
}

function run(harness: 'pi' | 'acp', id: string): AgentRunRecord {
  return {
    agentRunId: id,
    harness: harness === 'pi' ? { type: 'pi' } : { type: 'acp', agent: 'opencode' },
    startedAt: '2026-12-08T00:00:00.000Z',
    updatedAt: '2026-12-08T00:00:00.000Z'
  } as AgentRunRecord
}

function renderProgress(events: AgentEventRecord[]): string {
  return renderToStaticMarkup(
    events.map((event) => (
      <AcpProgressItem
        key={event.agentEventId}
        item={{ event, payload: acpProgressPayloadSchema.parse(event.payload) }}
      />
    ))
  )
}

describe('ACP progress presentation', () => {
  it('renders native plans, compaction, thoughts and notices without raw tool or usage rows', () => {
    const events = [
      progress({
        kind: 'plan',
        operation: 'replace',
        entries: [{ content: 'Inspect the section', status: 'in_progress', priority: 'high' }]
      }),
      progress({ kind: 'tool', toolCallId: 'call-1', title: 'Read section', status: 'completed' }),
      progress({ kind: 'usage', used: 53_000, size: 200_000 }),
      progress({
        kind: 'compaction',
        compactionId: 'compact-1',
        status: 'completed',
        summary: 'Retained the writing brief.'
      }),
      progress({ kind: 'thought', messageId: 'message-1', text: 'Reasoning ' }),
      progress({ kind: 'thought', messageId: 'message-1', text: 'continued' }),
      progress({ kind: 'notice', severity: 'warning', title: 'Tool unavailable' })
    ]

    const html = renderProgress(events)

    expect(html).toContain('Inspect the section')
    expect(html).not.toContain('Read section')
    expect(html).not.toContain('context tokens')
    expect(html).not.toContain('acp-usage')
    expect(html).not.toContain('Retained the writing brief.')
    expect(html).toContain('Harness reasoning')
    expect(html).not.toContain('Reasoning continued')
    expect(html).toContain('Tool unavailable')
    expect(html).not.toContain('rawInput')
    expect(html).not.toContain('rawOutput')
  })

  it('collapses completed plans and compaction behind keyboard-accessible triggers', () => {
    const html = renderProgress([
      progress({
        kind: 'plan',
        planId: 'plan-complete',
        operation: 'replace',
        entries: [{ content: 'Finished step', status: 'completed' }]
      }),
      progress({
        kind: 'compaction',
        compactionId: 'compact-complete',
        status: 'completed',
        summary: 'Hidden completed summary.'
      })
    ])

    expect(html).toContain('Harness plan · 1 step')
    expect(html).toContain('Harness compaction · completed')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('Finished step')
    expect(html).not.toContain('Hidden completed summary.')
  })

  it('never renders or reserves space for a standalone usage item', () => {
    const usageOnly = [progress({ kind: 'usage', used: 12_000, size: 64_000 })]

    expect(renderProgress(usageOnly)).toBe('')

    const html = renderProgress([
      ...usageOnly,
      progress({ kind: 'notice', severity: 'info', title: 'Harness ready' })
    ])
    expect(html).toContain('Harness ready')
    expect(html).not.toContain('12,000')
    expect(html).not.toContain('64,000')
    expect(html).not.toContain('context tokens')
  })

  it('accepts commands only from the latest ACP run', () => {
    const currentRun = '11111111-1111-4111-8111-111111111111'
    const previousRun = '44444444-4444-4444-8444-444444444444'
    const commands = progress({
      kind: 'commands',
      commands: [{ name: 'compact', description: 'Compact this session' }]
    })
    const older = progress(
      { kind: 'commands', commands: [{ name: 'stale', description: 'Old command' }] },
      previousRun
    )
    const events = [older, commands]

    expect(latestAcpCommands(events, [run('acp', currentRun)])).toEqual([
      { name: 'compact', description: 'Compact this session' }
    ])
    expect(latestAcpCommands(events, [run('pi', currentRun)])).toEqual([])
    expect(latestAcpCommands([older], [run('acp', currentRun)])).toEqual([])
  })

  it('builds native commands without implying Pi compaction', () => {
    const commands = buildSlashCommands({
      selectionAvailable: false,
      sectionAvailable: true,
      scopePreference: 'section',
      canCompact: true,
      nativeCommands: [
        { name: 'compact', description: 'Native compaction', input: { hint: 'goal' } }
      ]
    })

    expect(commands.some((command) => command.action.kind === 'compact')).toBe(false)
    expect(commands.at(-1)).toMatchObject({
      group: 'Harness',
      label: '/compact',
      action: { kind: 'acp', command: 'compact' }
    })
  })
})
