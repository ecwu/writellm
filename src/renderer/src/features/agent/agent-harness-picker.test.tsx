import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { AcpHarness } from '../../../../shared/contracts/acp-harness'
import {
  AGENT_HARNESS_OPTIONS,
  AgentHarnessPicker,
  agentHarnessId,
  agentHarnessLabel,
  agentHarnessOptionStates,
  agentHarnessUnavailableReason,
  agentHarnessValue,
  isAgentHarnessAvailable,
  selectAgentHarness,
  type AgentHarnessAvailability
} from './agent-harness-picker'

describe('AgentHarnessPicker', () => {
  it('renders Pi as the selected default without status or design copy', () => {
    const html = renderToStaticMarkup(
      <AgentHarnessPicker value={{ type: 'pi' }} onValueChange={vi.fn()} />
    )

    expect(html).toContain('aria-label="Agent harness: Pi"')
    expect(html).toContain('data-testid="agent-harness-selector"')
    expect(html).toContain('>Pi</span>')
    expect(html).not.toContain('disabled=""')
    expect(html.toLowerCase()).not.toContain('experimental')
    expect(html.toLowerCase()).not.toContain('untested')
  })

  it('renders the selected ACP harness by its plain name', () => {
    const html = renderToStaticMarkup(
      <AgentHarnessPicker value={{ type: 'acp', agent: 'codex' }} onValueChange={vi.fn()} />
    )

    expect(html).toContain('aria-label="Agent harness: Codex"')
    expect(html).toContain('>Codex</span>')
  })

  it('disables the trigger when the picker is disabled', () => {
    const html = renderToStaticMarkup(
      <AgentHarnessPicker value={{ type: 'pi' }} onValueChange={vi.fn()} disabled />
    )

    expect(html).toContain('aria-label="Agent harness: Pi"')
    expect(html).toContain('disabled=""')
  })

  it.each([
    ['opencode', 'OpenCode'],
    ['codex', 'Codex']
  ] as const)('maps choosing %s to the shared ACP contract', (agent, label) => {
    const onValueChange = vi.fn()

    expect(selectAgentHarness(agent, onValueChange)).toBe(true)
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith({ type: 'acp', agent })
    expect(agentHarnessLabel({ type: 'acp', agent })).toBe(label)
    expect(agentHarnessId({ type: 'acp', agent })).toBe(agent)
  })

  it('round-trips the Pi default through the shared contract', () => {
    expect(agentHarnessValue('pi')).toEqual({ type: 'pi' })
    expect(agentHarnessId({ type: 'pi' })).toBe('pi')
    expect(agentHarnessLabel({ type: 'pi' })).toBe('Pi')
  })

  it('exposes one unique accessible name for every harness choice', () => {
    const labels = AGENT_HARNESS_OPTIONS.map((option) => option.label)

    expect(labels).toHaveLength(5)
    expect(labels.slice(0, 3)).toEqual(['Pi', 'OpenCode', 'Codex'])
    expect(new Set(labels).size).toBe(labels.length)
  })

  it('marks only the unavailable harness as disabled with its actionable reason', () => {
    const availability: AgentHarnessAvailability = {
      opencode: { available: false, reason: 'Not installed' },
      codex: { available: true }
    }
    const states = agentHarnessOptionStates({ type: 'pi' }, availability)

    expect(states.find((state) => state.id === 'pi')).toMatchObject({
      selected: true,
      disabled: false,
      reason: null
    })
    expect(states.find((state) => state.id === 'opencode')).toMatchObject({
      selected: false,
      disabled: true,
      reason: 'Not installed'
    })
    expect(states.find((state) => state.id === 'codex')).toMatchObject({
      selected: false,
      disabled: false,
      reason: null
    })
    expect(isAgentHarnessAvailable('opencode', availability)).toBe(false)
    expect(agentHarnessUnavailableReason('opencode', availability)).toBe('Not installed')
    expect(isAgentHarnessAvailable('codex', availability)).toBe(true)
    expect(agentHarnessUnavailableReason('codex', availability)).toBeNull()
  })

  it('does not emit a selection for an unavailable harness', () => {
    const onValueChange = vi.fn()
    const availability: AgentHarnessAvailability = {
      opencode: { available: false, reason: 'Sign in to OpenCode first' }
    }

    expect(selectAgentHarness('opencode', onValueChange, availability)).toBe(false)
    expect(onValueChange).not.toHaveBeenCalled()
  })

  it('keeps the picker on the current value when no availability is supplied', () => {
    const html = renderToStaticMarkup(
      <AgentHarnessPicker
        value={{ type: 'acp', agent: 'opencode' }}
        onValueChange={vi.fn()}
        availability={{ codex: { available: false, reason: 'Not installed' } }}
      />
    )

    expect(html).toContain('aria-label="Agent harness: OpenCode"')
    expect(html).toContain('>OpenCode</span>')
    expect(html).not.toContain('disabled=""')
  })
})

describe('AgentHarnessPicker contract mapping', () => {
  it('accepts a harness value without adding state to it', () => {
    const values: AcpHarness[] = [
      { type: 'pi' },
      { type: 'acp', agent: 'opencode' },
      { type: 'acp', agent: 'codex' }
    ]

    for (const value of values) {
      expect(Object.keys(value)).toEqual(value.type === 'pi' ? ['type'] : ['type', 'agent'])
      expect(agentHarnessValue(agentHarnessId(value))).toEqual(value)
    }
  })
})
