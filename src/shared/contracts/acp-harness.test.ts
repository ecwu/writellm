import * as childProcess from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import {
  ACP_AGENT_LABELS,
  ACP_UNAVAILABLE_REASONS,
  DEFAULT_HARNESS_SELECTION,
  HARNESS_LABELS,
  acpAgentIdSchema,
  acpAgentStatusesSchema,
  acpHarnessStatusProjectionSchema,
  acpModelCatalogSchema,
  acpModelSelectionAvailable,
  acpModelSelectionsSchema,
  acpNativeModelCatalogSchema,
  buildHarnessPickerOptions,
  defaultHarnessSelection,
  deserializeHarnessSelection,
  harnessIdentity,
  harnessPickerOptionSchema,
  harnessPickerOptionsSchema,
  harnessSelectionFromIdentity,
  harnessSelectionLabel,
  harnessSelectionSchema,
  isHarnessSelection,
  parseHarnessIdentity,
  parseHarnessSelection,
  parsePersistedHarnessSelection,
  serializeHarnessSelection,
  snapshotAcpModelSelection,
  snapshotHarnessSelection,
  type AcpHarness,
  type AcpHarnessStatusProjection
} from './acp-harness'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    spawn: vi.fn(),
    exec: vi.fn(),
    execFile: vi.fn(),
    fork: vi.fn()
  }
})

const FORBIDDEN_STATUS_TEXT = /experimental|untested|not tested|beta|preview|coverage|coming soon/i

afterEach(() => {
  vi.clearAllMocks()
})

describe('ACP harness selection contracts', () => {
  it('defaults to Pi and supplies a fresh safe default', () => {
    expect(DEFAULT_HARNESS_SELECTION).toEqual({ type: 'pi' })
    expect(Object.isFrozen(DEFAULT_HARNESS_SELECTION)).toBe(true)
    expect(defaultHarnessSelection()).toEqual({ type: 'pi' })
    expect(defaultHarnessSelection()).not.toBe(DEFAULT_HARNESS_SELECTION)
    expect(parsePersistedHarnessSelection(undefined)).toEqual({ type: 'pi' })
    expect(parsePersistedHarnessSelection(null)).toEqual({ type: 'pi' })
  })

  it('round trips supported harnesses through parsing, JSON, and stable identities', () => {
    const selections: AcpHarness[] = [
      { type: 'pi' },
      { type: 'acp', agent: 'opencode' },
      { type: 'acp', agent: 'codex' }
    ]
    for (const selection of selections) {
      expect(harnessSelectionSchema.parse(selection)).toEqual(selection)
      expect(parseHarnessSelection(selection)).toEqual(selection)
      expect(deserializeHarnessSelection(serializeHarnessSelection(selection))).toEqual(selection)
      expect(harnessSelectionFromIdentity(harnessIdentity(selection))).toEqual(selection)
      expect(parseHarnessIdentity(harnessIdentity(selection))).toEqual(selection)
      expect(isHarnessSelection(selection)).toBe(true)
    }
    expect(serializeHarnessSelection({ type: 'acp', agent: 'codex' })).toBe(
      '{"type":"acp","agent":"codex"}'
    )
    expect(new Set(selections.map((selection) => harnessIdentity(selection))).size).toBe(
      selections.length
    )
  })

  it('rejects malformed present values instead of rewriting them', () => {
    const malformed: unknown[] = [
      null,
      undefined,
      '',
      'pi',
      '"pi"',
      0,
      {},
      { harness: 'pi' },
      { type: 'pi', agent: 'opencode' },
      { type: 'acp' },
      { type: 'acp', agent: null },
      { type: 'acp', agent: 'unknown' },
      { type: 'acp', agent: 'opencode', extra: true }
    ]
    for (const value of malformed) {
      expect(harnessSelectionSchema.safeParse(value).success).toBe(false)
      expect(isHarnessSelection(value)).toBe(false)
      expect(() => parseHarnessSelection(value)).toThrow(ZodError)
    }
    for (const value of malformed) {
      if (value === null || value === undefined) continue
      expect(() => parsePersistedHarnessSelection(value)).toThrow(ZodError)
    }
    for (const identity of ['', 'opencode', 'acp:', 'acp:unknown', 'acp:opencode:extra', 1, null]) {
      expect(() => parseHarnessIdentity(identity)).toThrow(ZodError)
    }
    expect(() => deserializeHarnessSelection('not json')).toThrow(SyntaxError)
    expect(() => deserializeHarnessSelection('{"type":"acp"}')).toThrow(ZodError)
  })

  it('snapshots a fresh immutable harness for one run', () => {
    const stored: AcpHarness = { type: 'acp', agent: 'codex' }
    const snapshot = snapshotHarnessSelection(stored)
    expect(snapshot).toEqual(stored)
    expect(snapshot).not.toBe(stored)
    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(snapshotHarnessSelection({ type: 'pi' })).toEqual({ type: 'pi' })
  })
})

describe('ACP native model selections', () => {
  const configSelection = {
    method: 'config' as const,
    model: { configId: 'model', value: 'opencode-go/deepseek-v4.1-flash' },
    effort: { configId: 'effort', value: 'max' }
  }
  const configCatalog = {
    agent: 'opencode' as const,
    method: 'config' as const,
    models: [
      { id: 'opencode-go/deepseek-v4.1-flash', name: 'OpenCode Go / DeepSeek V4.1 Flash' },
      { id: 'openai/gpt-6.2-sol-fast', name: 'OpenAI / GPT-6.2 Sol Fast' }
    ],
    effortOptions: [
      { id: 'default', name: 'Default' },
      { id: 'max', name: 'Max' }
    ],
    current: configSelection
  }

  it('preserves distinct config model and effort IDs without Pi Thinking mapping', () => {
    const parsed = acpNativeModelCatalogSchema.parse(configCatalog)
    expect(parsed.current).toEqual(configSelection)
    expect(acpModelSelectionAvailable(parsed, configSelection)).toBe(true)
    expect(
      acpModelSelectionAvailable(parsed, {
        ...configSelection,
        effort: { configId: 'effort', value: 'ultra' }
      })
    ).toBe(false)
    expect(snapshotAcpModelSelection(configSelection)).toEqual(configSelection)
    expect(Object.isFrozen(snapshotAcpModelSelection(configSelection))).toBe(true)
    expect(
      acpNativeModelCatalogSchema.safeParse({
        ...configCatalog,
        models: [{ id: 'x'.repeat(201), name: 'Too long' }]
      }).success
    ).toBe(false)
  })

  it('keeps legacy model effort variants as complete opaque model IDs', () => {
    const selection = { method: 'model' as const, modelId: 'gpt-6.2-sol[ultra]' }
    const catalog = acpNativeModelCatalogSchema.parse({
      agent: 'codex',
      method: 'model',
      models: [
        { id: 'gpt-6.2-sol[low]', name: '6.2 Sol (low)' },
        { id: selection.modelId, name: '6.2 Sol (ultra)' }
      ],
      effortOptions: [],
      current: selection
    })
    expect(catalog.current).toEqual(selection)
    expect(acpModelSelectionAvailable(catalog, selection)).toBe(true)
    expect(acpModelSelectionAvailable(catalog, { method: 'model', modelId: 'gpt-6.2-sol' })).toBe(
      false
    )
  })

  it('retains choices independently by harness and exposes stale selections without fallback', () => {
    const legacy = { method: 'model' as const, modelId: 'gpt-6.2-astra[medium]' }
    expect(acpModelSelectionsSchema.parse({ opencode: configSelection, codex: legacy })).toEqual({
      opencode: configSelection,
      codex: legacy
    })
    const stale = { ...configSelection, model: { configId: 'model', value: 'removed-model' } }
    const projected = acpModelCatalogSchema.parse({
      ...configCatalog,
      selection: stale,
      selectionStale: true
    })
    expect(projected.selection).toEqual(stale)
    expect(projected.current).toEqual(configSelection)
    expect(acpModelSelectionAvailable(projected, stale)).toBe(false)
    expect(() =>
      acpModelCatalogSchema.parse({ ...configCatalog, selection: stale, selectionStale: false })
    ).toThrow(ZodError)
  })
})

describe('ACP harness labels and availability projections', () => {
  it('uses stable plain names without status or test annotations', () => {
    expect(Object.keys(ACP_AGENT_LABELS)).toHaveLength(acpAgentIdSchema.options.length)
    expect(HARNESS_LABELS.pi).toBe('Pi')
    expect(ACP_AGENT_LABELS.opencode).toBe('OpenCode')
    expect(ACP_AGENT_LABELS.codex).toBe('Codex')
    for (const label of [HARNESS_LABELS.pi, ACP_AGENT_LABELS.opencode, ACP_AGENT_LABELS.codex]) {
      expect(label.length).toBeGreaterThan(0)
      expect(label.length).toBeLessThanOrEqual(64)
      expect(label).not.toMatch(FORBIDDEN_STATUS_TEXT)
    }
    expect(harnessSelectionLabel({ type: 'pi' })).toBe('Pi')
    expect(harnessSelectionLabel({ type: 'acp', agent: 'opencode' })).toBe('OpenCode')
    expect(harnessSelectionLabel({ type: 'acp', agent: 'codex' })).toBe('Codex')
  })

  it('accepts only bounded, actionable availability states', () => {
    expect(
      acpAgentStatusesSchema.parse([
        { agent: 'opencode', availability: { status: 'available' } },
        { agent: 'codex', availability: { status: 'unavailable', reason: 'not_installed' } }
      ])
    ).toHaveLength(2)
    for (const reason of ACP_UNAVAILABLE_REASONS) {
      expect(
        acpAgentStatusesSchema.safeParse([
          { agent: 'opencode', availability: { status: 'unavailable', reason } }
        ]).success
      ).toBe(true)
    }

    const duplicate = [
      { agent: 'opencode', availability: { status: 'available' } },
      { agent: 'opencode', availability: { status: 'available' } }
    ]
    const overflow = Array.from({ length: 5 }, () => ({
      agent: 'opencode' as const,
      availability: { status: 'available' as const }
    }))
    const invalid = [
      [{ agent: 'opencode', availability: { status: 'available', reason: 'not_installed' } }],
      [{ agent: 'opencode', availability: { status: 'unavailable' } }],
      [{ agent: 'opencode', availability: { status: 'unavailable', reason: 'unknown' } }],
      duplicate,
      overflow
    ]
    for (const value of invalid) {
      expect(acpAgentStatusesSchema.safeParse(value).success).toBe(false)
    }
  })

  it('rejects incomplete or duplicate ACP status projections', () => {
    const twoAgents: AcpHarnessStatusProjection = {
      agents: [
        { agent: 'opencode', availability: { status: 'available' } },
        { agent: 'codex', availability: { status: 'available' } }
      ]
    }
    expect(acpHarnessStatusProjectionSchema.safeParse({ agents: [] }).success).toBe(false)
    expect(acpHarnessStatusProjectionSchema.safeParse(twoAgents).success).toBe(false)
    expect(
      acpHarnessStatusProjectionSchema.safeParse({
        agents: [twoAgents.agents[0], twoAgents.agents[0], twoAgents.agents[1], twoAgents.agents[1]]
      }).success
    ).toBe(false)
  })

  it('requires a complete projection before building picker options', () => {
    const incomplete: AcpHarnessStatusProjection = {
      agents: [
        { agent: 'opencode', availability: { status: 'available' } },
        { agent: 'codex', availability: { status: 'available' } }
      ]
    }
    expect(() => buildHarnessPickerOptions(incomplete)).toThrow(ZodError)
  })

  it('bounds picker labels and keeps Pi available', () => {
    const piOption = {
      selection: { type: 'pi' as const },
      label: 'Pi',
      availability: { status: 'available' as const }
    }
    const openCodeOption = {
      selection: { type: 'acp' as const, agent: 'opencode' as const },
      label: 'OpenCode',
      availability: { status: 'available' as const }
    }
    expect(harnessPickerOptionSchema.safeParse(piOption).success).toBe(true)
    expect(harnessPickerOptionSchema.safeParse(openCodeOption).success).toBe(true)
    expect(
      harnessPickerOptionSchema.safeParse({ ...piOption, label: 'x'.repeat(65) }).success
    ).toBe(false)
    expect(
      harnessPickerOptionSchema.safeParse({ ...piOption, label: 'Pi (untested)' }).success
    ).toBe(false)
    expect(
      harnessPickerOptionSchema.safeParse({
        ...piOption,
        availability: { status: 'unavailable', reason: 'not_installed' }
      }).success
    ).toBe(false)
    expect(harnessPickerOptionsSchema.safeParse([piOption, openCodeOption]).success).toBe(false)
  })

  it('does not launch provider processes while resolving selections and statuses', () => {
    expect(childProcess.spawn).not.toHaveBeenCalled()
    expect(childProcess.exec).not.toHaveBeenCalled()
    expect(childProcess.execFile).not.toHaveBeenCalled()
    expect(childProcess.fork).not.toHaveBeenCalled()

    const selections: AcpHarness[] = [
      { type: 'pi' },
      { type: 'acp', agent: 'opencode' },
      { type: 'acp', agent: 'codex' }
    ]
    for (const selection of selections) {
      parseHarnessSelection(selection)
      parsePersistedHarnessSelection(selection)
      snapshotHarnessSelection(selection)
      harnessSelectionLabel(selection)
      harnessIdentity(selection)
      serializeHarnessSelection(selection)
    }
    acpAgentStatusesSchema.parse([
      { agent: 'opencode', availability: { status: 'available' } },
      { agent: 'codex', availability: { status: 'unavailable', reason: 'not_installed' } }
    ])

    expect(childProcess.spawn).not.toHaveBeenCalled()
    expect(childProcess.exec).not.toHaveBeenCalled()
    expect(childProcess.execFile).not.toHaveBeenCalled()
    expect(childProcess.fork).not.toHaveBeenCalled()
  })
})
