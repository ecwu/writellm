import { describe, expect, it, vi } from 'vitest'
import type { AcpModelSelection } from '../../shared/contracts/acp-harness'
import { applyAcpModelSelection, assertAcpModelSelectionCurrent } from './model'
import type { AcpConfigOption } from './protocol'

function configOptions(modelValue = 'model-a', effortValue = 'low'): AcpConfigOption[] {
  return [
    {
      type: 'select',
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: modelValue,
      options: [
        { value: 'model-a', name: 'Model A' },
        { value: 'model-b', name: 'Model B' }
      ]
    },
    {
      type: 'select',
      id: 'effort',
      name: 'Reasoning',
      category: 'thought_level',
      currentValue: effortValue,
      options: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' }
      ]
    }
  ]
}

const selection: AcpModelSelection = {
  method: 'config',
  model: { configId: 'model', value: 'model-b' },
  effort: { configId: 'effort', value: 'high' }
}

describe('ACP immutable model selection', () => {
  it('sets model before effort and verifies the complete returned state', async () => {
    const request = vi.fn(async (method: string, params: unknown) => {
      if (method !== 'session/set_config_option') throw new Error(`Unexpected ${method}`)
      const value = params as { configId: string; value: string }
      if (value.configId === 'model') return { configOptions: configOptions('model-b', 'low') }
      return { configOptions: configOptions('model-b', 'high') }
    })

    const applied = await applyAcpModelSelection({
      harnessId: 'opencode',
      sessionId: 'session-1',
      selection,
      setup: { configOptions: configOptions() },
      request
    })

    expect(request.mock.calls.map((call) => call[1])).toEqual([
      { sessionId: 'session-1', configId: 'model', value: 'model-b' },
      { sessionId: 'session-1', configId: 'effort', value: 'high' }
    ])
    expect(applied.configOptions).toEqual(configOptions('model-b', 'high'))
    expect(() =>
      assertAcpModelSelectionCurrent(selection, { configOptions: applied.configOptions })
    ).not.toThrow()
  })

  it('revalidates effort choices returned after a model change', async () => {
    const request = vi.fn(async () => ({
      configOptions: [
        configOptions('model-b', 'low')[0],
        {
          ...configOptions('model-b', 'low')[1],
          options: [{ value: 'low', name: 'Low' }]
        }
      ] as AcpConfigOption[]
    }))

    await expect(
      applyAcpModelSelection({
        harnessId: 'opencode',
        sessionId: 'session-1',
        selection,
        setup: { configOptions: configOptions() },
        request
      })
    ).rejects.toMatchObject({ code: 'ACP_MODEL_SELECTION_UNAVAILABLE' })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('rejects an externally changed model or effort during a run', () => {
    expect(() =>
      assertAcpModelSelectionCurrent(selection, {
        configOptions: configOptions('model-a', 'high')
      })
    ).toThrow(expect.objectContaining({ code: 'ACP_MODEL_SELECTION_CHANGED' }))
    expect(() =>
      assertAcpModelSelectionCurrent(selection, {
        configOptions: configOptions('model-b', 'low')
      })
    ).toThrow(expect.objectContaining({ code: 'ACP_MODEL_SELECTION_CHANGED' }))
  })

  it('uses legacy set_model only for probed adapters and verifies availability', async () => {
    const models = {
      currentModelId: 'legacy-a',
      availableModels: [
        { modelId: 'legacy-a', name: 'Legacy A' },
        { modelId: 'legacy-b', name: 'Legacy B' }
      ]
    }
    const request = vi.fn(async () => ({ ...models, currentModelId: 'legacy-b' }))
    const legacySelection: AcpModelSelection = { method: 'model', modelId: 'legacy-b' }

    const applied = await applyAcpModelSelection({
      harnessId: 'codex',
      sessionId: 'session-1',
      selection: legacySelection,
      setup: { models },
      request
    })

    expect(request).toHaveBeenCalledWith('session/set_model', {
      sessionId: 'session-1',
      modelId: 'legacy-b'
    })
    expect(applied.models).toMatchObject({ currentModelId: 'legacy-b' })
    await expect(
      applyAcpModelSelection({
        harnessId: 'claude-code',
        sessionId: 'session-1',
        selection: legacySelection,
        setup: { models },
        request: vi.fn()
      })
    ).rejects.toMatchObject({ code: 'ACP_MODEL_SELECTION_UNAVAILABLE' })
  })

  it('fails an unverifiable empty legacy set_model response', async () => {
    const models = {
      currentModelId: 'legacy-a',
      availableModels: [
        { modelId: 'legacy-a', name: 'Legacy A' },
        { modelId: 'legacy-b', name: 'Legacy B' }
      ]
    }

    await expect(
      applyAcpModelSelection({
        harnessId: 'codex',
        sessionId: 'session-1',
        selection: { method: 'model', modelId: 'legacy-b' },
        setup: { models },
        request: vi.fn(async () => ({}))
      })
    ).rejects.toMatchObject({ code: 'ACP_MODEL_SELECTION_UNAVAILABLE' })
  })

  it('does not issue requests when the complete selection is already effective', async () => {
    const request = vi.fn()
    const applied = await applyAcpModelSelection({
      harnessId: 'opencode',
      sessionId: 'session-1',
      selection,
      setup: { configOptions: configOptions('model-b', 'high') },
      request
    })

    expect(request).not.toHaveBeenCalled()
    expect(applied.configOptions).toEqual(configOptions('model-b', 'high'))
  })
})
