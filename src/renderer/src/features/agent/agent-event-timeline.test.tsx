import { presentAgentTool } from './agent-tool-presentation'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type {
  AgentApplicationOutcome,
  AgentNativeToolPresentation,
  AgentPreflightFailure,
  AgentTimelineItem,
  AgentToolActivity
} from './agent-view-model'
import {
  ActivityGroup,
  AgentDiagnosticDetails,
  ApplicationOutcomeMessage,
  CompactionFailureMessage,
  PreflightFailureMessage,
  ToolActivityRow
} from './agent-event-timeline'

const preflightMessage = 'Expected operations; received a missing field.'

const preflightDiagnostic = {
  schemaVersion: 1 as const,
  stage: 'tool.preflight',
  name: 'ZodError',
  message: preflightMessage,
  code: 'invalid_arguments',
  causes: [
    {
      name: 'ZodIssue',
      message: 'Required field operations is missing.'
    }
  ],
  stack: 'ZodError: Expected operations; received a missing field.\n    at preflight.ts:12:3'
}

const failure: AgentPreflightFailure = {
  toolName: 'submit_section_change',
  code: 'invalid_arguments',
  message: preflightMessage,
  details: preflightDiagnostic,
  paths: ['/operations/1', '/operations/1/type'],
  durationMs: 0
}

describe('PreflightFailureMessage', () => {
  it('shows the concrete preflight message in the collapsed marker', () => {
    const html = renderToStaticMarkup(<PreflightFailureMessage failure={failure} />)

    expect(html).toContain(failure.message)
    expect(html).toContain('data-state="closed"')
    expect(html).not.toContain('Tool execution failed')
    expect(html).not.toContain('Show diagnostic details')
    expect(html).not.toContain('/operations/1/type')
  })

  it('expands the bounded diagnostic with cause and stack details', () => {
    const html = renderToStaticMarkup(<PreflightFailureMessage failure={failure} defaultOpen />)

    expect(html).toContain('data-state="open"')
    expect(html).toContain(failure.toolName)
    expect(html).toContain(failure.code)
    expect(html).toContain(failure.message)
    expect(html).toContain('Show diagnostic details')
    expect(html).toContain(preflightDiagnostic.stage)
    expect(html).toContain(preflightDiagnostic.causes[0].message)
    expect(html).toContain(preflightDiagnostic.stack)
    expect(html).toContain('/operations/1/type')
    expect(html).toContain('Failed before dispatch · 0s')
  })
})

const compactionDiagnostic = {
  schemaVersion: 1 as const,
  stage: 'compaction.summary',
  name: 'ProviderError',
  message: 'The summary provider returned HTTP 503.',
  code: 'provider_unavailable',
  httpStatus: 503,
  causes: [{ name: 'HttpError', message: 'Service unavailable.' }],
  stack: 'ProviderError: The summary provider returned HTTP 503.\n    at compact.ts:18:5'
}

const compactionPayload = {
  schemaVersion: 2 as const,
  compactionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc501',
  trigger: 'manual' as const,
  code: 'compaction_failed',
  retryable: true,
  aborted: false,
  diagnostic: compactionDiagnostic,
  timestamp: 1
}
const legacyCompactionPayload = {
  schemaVersion: compactionPayload.schemaVersion,
  compactionId: compactionPayload.compactionId,
  trigger: compactionPayload.trigger,
  code: compactionPayload.code,
  retryable: compactionPayload.retryable,
  aborted: compactionPayload.aborted,
  timestamp: compactionPayload.timestamp
}

describe('CompactionFailureMessage', () => {
  it('shows the concrete diagnostic and keeps its details expandable', () => {
    const html = renderToStaticMarkup(
      <CompactionFailureMessage payload={compactionPayload} onNew={() => undefined} />
    )

    expect(html).toContain(compactionDiagnostic.message)
    expect(html).toContain('original history preserved')
    expect(html).toContain('Show diagnostic details')
    expect(html).toContain('data-testid="agent-diagnostic-details"')
  })

  it('keeps the historical fallback for payloads without a diagnostic', () => {
    const html = renderToStaticMarkup(
      <CompactionFailureMessage payload={legacyCompactionPayload} onNew={() => undefined} />
    )

    expect(html).toContain('Conversation summary failed')
    expect(html).not.toContain('Show diagnostic details')
    expect(html).not.toContain(compactionDiagnostic.message)
  })
})

const diagnostic = {
  schemaVersion: 1 as const,
  stage: 'provider.request',
  name: 'ProviderError',
  message: 'The provider returned a concrete diagnostic.',
  code: 'provider_timeout',
  httpStatus: 504,
  causes: [
    {
      name: 'TimeoutError',
      message: 'The upstream request timed out.'
    }
  ],
  stack: 'ProviderError: The provider returned a concrete diagnostic.'
}

const failedTool: AgentToolActivity = {
  eventId: '019c6a5c-8d34-7a8e-a602-3d37a52dc501',
  runId: null,
  call: {
    toolCallId: 'tool-diagnostic',
    toolName: 'read_section',
    contractVersion: 1,
    args: {},
    timestamp: 1
  },
  result: {
    toolCallId: 'tool-diagnostic',
    toolName: 'read_section',
    contractVersion: 1,
    isError: true,
    result: null,
    error: {
      code: 'internal',
      category: 'internal',
      message: diagnostic.message,
      details: diagnostic
    },
    citationIds: [],
    knowledgeItemIds: [],
    parseRevisionIds: [],
    timestamp: 2
  },
  durationMs: 1,
  stopped: false
}

const nativeFailure: AgentNativeToolPresentation = {
  eventId: 'native-event',
  latestEventId: 'native-result',
  runId: 'run-1',
  toolCallId: 'native-1',
  label: 'Read section',
  typedToolName: 'read_section',
  status: 'failed',
  statusLabel: 'Harness reported failed',
  startTimestamp: 1,
  durationMs: 1
}

function activityItem(
  tool: AgentNativeToolPresentation,
  defaultOpen: boolean
): Extract<AgentTimelineItem, { type: 'activity' }> {
  return {
    type: 'activity',
    id: 'activity-native',
    runId: 'run-1',
    tools: [],
    nativeTools: [tool],
    status: tool.status === 'failed' ? 'error' : 'complete',
    summary: 'Harness activity',
    failedCount: tool.status === 'failed' ? 1 : 0,
    citations: [],
    durationMs: 1,
    defaultOpen
  }
}

describe('Native activity groups', () => {
  it('counts native-only failures in the visible badge and exposes a keyboard trigger', () => {
    const html = renderToStaticMarkup(<ActivityGroup item={activityItem(nativeFailure, true)} />)

    expect(html).toContain('1 of 1 failed')
    expect(html).toContain('<button')
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('data-testid="agent-native-activity-step-native-1"')
  })

  it('marks an unmatched native submit report as not applied', () => {
    const html = renderToStaticMarkup(
      <ActivityGroup
        item={activityItem(
          {
            ...nativeFailure,
            label: 'Submit section change',
            typedToolName: 'submit_section_change',
            status: 'completed',
            statusLabel: 'Harness reported complete'
          },
          true
        )}
      />
    )

    expect(html).toContain('not an applied change')
  })
})

describe('Application outcome', () => {
  const outcome: AgentApplicationOutcome = {
    kind: 'awaiting_review',
    scopes: [
      {
        kind: 'section',
        sectionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc432',
        title: null
      }
    ],
    proposalIds: ['019c6a5c-8d34-7a8e-a602-3d37a52dc426'],
    savedCount: 0,
    unappliedCount: 0
  }

  it('renders attributable pending wording with the resolved section title', () => {
    const html = renderToStaticMarkup(
      <ApplicationOutcomeMessage
        outcome={outcome}
        sectionTitles={{ '019c6a5c-8d34-7a8e-a602-3d37a52dc432': 'Untitled Section' }}
      />
    )

    expect(html).toContain('data-testid="agent-application-outcome"')
    expect(html).toContain('WriteLLM')
    expect(html).toContain('Untitled Section')
    expect(html).toContain('waiting for your review')
    expect(html).toContain('nothing has been saved')
    expect(html).toContain('Review the proposal')
  })

  it('renders a saved result instead of a success badge', () => {
    const html = renderToStaticMarkup(
      <ApplicationOutcomeMessage
        outcome={{ ...outcome, kind: 'applied', savedCount: 1 }}
        sectionTitles={{ '019c6a5c-8d34-7a8e-a602-3d37a52dc432': 'Untitled Section' }}
      />
    )

    expect(html).toContain('WriteLLM saved the reviewed change')
    expect(html).toContain('No further action is needed.')
    expect(html).not.toContain('waiting for your review')
    expect(html).toContain('data-outcome="applied"')
  })
})

describe('Agent diagnostics', () => {
  it('keeps the concrete tool message visible and makes safe details expandable', () => {
    const html = renderToStaticMarkup(<ToolActivityRow tool={presentAgentTool(failedTool)} />)

    expect(html).toContain(diagnostic.message)
    expect(html).toContain('Show diagnostic details')
    expect(html).toContain('data-state="closed"')
    expect(html).not.toContain('at most 1 retry')
  })

  it('renders stage, code, causes, status, and redacted stack when expanded', () => {
    const html = renderToStaticMarkup(
      <AgentDiagnosticDetails diagnostic={diagnostic} defaultOpen />
    )

    expect(html).toContain('data-state="open"')
    expect(html).toContain('provider.request')
    expect(html).toContain('provider_timeout')
    expect(html).toContain('>504<')
    expect(html).toContain('TimeoutError: The upstream request timed out.')
    expect(html).toContain(diagnostic.stack)
  })
})
