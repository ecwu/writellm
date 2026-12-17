import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { AcpModelCatalog } from '../../../../shared/contracts/acp-harness'
import {
  acpEffortSelectionFor,
  acpModelPickerLabel,
  acpModelPickerTriggerLabel,
  acpModelSelectionFor,
  AgentAcpModelPicker,
  AgentAcpModelPickerPanel
} from './agent-acp-model-picker'

const configCatalog: AcpModelCatalog = {
  agent: 'opencode',
  method: 'config',
  models: [
    {
      id: 'opencode-go/deepseek-v4.1-flash',
      name: 'OpenCode Go / DeepSeek V4.1 Flash'
    },
    {
      id: 'openai/gpt-6.2-sol-fast',
      name: 'OpenAI / GPT-6.2 Sol Fast',
      description: 'Fast variant'
    },
    { id: 'openai/gpt-6.2-sol', name: 'OpenAI / GPT-6.2 Sol' }
  ],
  effortOptions: [
    { id: 'default', name: 'Default' },
    { id: 'max', name: 'Max' },
    { id: 'ultra', name: 'Ultra' }
  ],
  current: {
    method: 'config',
    model: { configId: 'model', value: 'openai/gpt-6.2-sol' },
    effort: { configId: 'effort', value: 'max' }
  },
  selection: {
    method: 'config',
    model: { configId: 'model', value: 'openai/gpt-6.2-sol-fast' },
    effort: { configId: 'effort', value: 'max' }
  },
  selectionStale: false
}

const legacyCatalog: AcpModelCatalog = {
  agent: 'codex',
  method: 'model',
  models: [
    { id: 'gpt-6.2-sol[low]', name: '6.2 Sol (low)' },
    { id: 'gpt-6.2-sol[max]', name: '6.2 Sol (max)' },
    { id: 'gpt-6.2-sol[ultra]', name: '6.2 Sol (ultra)' }
  ],
  effortOptions: [],
  current: { method: 'model', modelId: 'gpt-6.2-sol[low]' },
  selection: { method: 'model', modelId: 'gpt-6.2-sol[ultra]' },
  selectionStale: false
}

const staleCatalog: AcpModelCatalog = {
  ...configCatalog,
  selection: {
    method: 'config',
    model: { configId: 'model', value: 'removed-model' },
    effort: { configId: 'effort', value: 'removed-effort' }
  },
  selectionStale: true
}

function panelHtml(
  catalog: AcpModelCatalog | null,
  props: {
    loading?: boolean
    error?: string | null
  } = {}
): string {
  return renderToStaticMarkup(
    <AgentAcpModelPickerPanel
      catalog={catalog}
      loading={props.loading}
      error={props.error}
      onModelSelect={vi.fn()}
      onEffortSelect={vi.fn()}
      onRetry={vi.fn()}
    />
  )
}

function checkedCount(html: string): number {
  return (html.match(/data-checked="true"/g) ?? []).length
}

describe('AgentAcpModelPicker labels', () => {
  it('shows the native model name with config effort as a separate value', () => {
    expect(acpModelPickerLabel(configCatalog)).toBe('OpenAI / GPT-6.2 Sol Fast · Max')
    expect(acpModelPickerLabel(legacyCatalog)).toBe('6.2 Sol (ultra)')
    expect(acpModelPickerLabel(null)).toBe('Choose a model')
  })

  it('labels a stale selection as unavailable without substituting the first model', () => {
    expect(acpModelPickerLabel(staleCatalog)).toBe('removed-model · removed-effort (unavailable)')
  })

  it('reports loading and unavailable trigger states before a catalog exists', () => {
    expect(acpModelPickerTriggerLabel(null, true, null)).toBe('Loading models…')
    expect(acpModelPickerTriggerLabel(null, false, 'Adapter unavailable.')).toBe(
      'Models unavailable'
    )
  })
})

describe('AgentAcpModelPicker trigger', () => {
  it('renders the native config model and effort on the selector', () => {
    const html = renderToStaticMarkup(
      <AgentAcpModelPicker catalog={configCatalog} onSelect={vi.fn()} onRetry={vi.fn()} />
    )

    expect(html).toContain('data-testid="agent-acp-model-selector"')
    expect(html).toContain('OpenAI / GPT-6.2 Sol Fast · Max')
    expect(html).toContain('aria-label="ACP model and effort: OpenAI / GPT-6.2 Sol Fast · Max"')
  })

  it('keeps the full legacy variant name on the selector', () => {
    const html = renderToStaticMarkup(
      <AgentAcpModelPicker catalog={legacyCatalog} onSelect={vi.fn()} onRetry={vi.fn()} />
    )

    expect(html).toContain('6.2 Sol (ultra)')
    expect(html).not.toContain('·')
  })

  it('renders loading and unavailable selector states', () => {
    const loading = renderToStaticMarkup(
      <AgentAcpModelPicker catalog={null} loading onSelect={vi.fn()} onRetry={vi.fn()} />
    )
    const unavailable = renderToStaticMarkup(
      <AgentAcpModelPicker
        catalog={null}
        error='Adapter unavailable.'
        onSelect={vi.fn()}
        onRetry={vi.fn()}
      />
    )

    expect(loading).toContain('Loading models…')
    expect(loading).toContain('aria-busy="true"')
    expect(unavailable).toContain('Models unavailable')
  })
})

describe('AgentAcpModelPickerPanel', () => {
  it('renders native models before a prompt and every independent effort option', () => {
    const html = panelHtml(configCatalog)

    expect(html).toContain('data-testid="agent-acp-model-picker"')
    expect(html).toContain('placeholder="Search models…"')
    expect(html).toContain('OpenCode Go / DeepSeek V4.1 Flash')
    expect(html).toContain('OpenAI / GPT-6.2 Sol Fast')
    expect(html).toContain('OpenAI / GPT-6.2 Sol')
    expect(html).toContain('Fast variant')
    expect(html).toContain('data-testid="agent-acp-effort-options"')
    expect(html).toContain('Default')
    expect(html).toContain('Max')
    expect(html).toContain('Ultra')
    expect(checkedCount(html)).toBe(2)
  })

  it('keeps fast variants distinct instead of flattening model names', () => {
    const html = panelHtml(configCatalog)

    expect(html).toContain('data-model-id="openai/gpt-6.2-sol-fast"')
    expect(html).toContain('data-model-id="openai/gpt-6.2-sol"')
  })

  it('shows stale selections as unavailable without checking a fallback model', () => {
    const html = panelHtml(staleCatalog)

    expect(html).toContain('data-testid="agent-acp-selection-stale"')
    expect(html).toContain('Saved selection is unavailable.')
    expect(checkedCount(html)).toBe(0)
  })

  it('renders legacy full model variants with no effort column', () => {
    const html = panelHtml(legacyCatalog)

    expect(html).toContain('6.2 Sol (low)')
    expect(html).toContain('6.2 Sol (max)')
    expect(html).toContain('6.2 Sol (ultra)')
    expect(html).not.toContain('data-testid="agent-acp-effort-options"')
    expect(html).not.toContain('>Effort<')
    expect(checkedCount(html)).toBe(1)
  })

  it('renders loading, error, and retry states', () => {
    const loading = panelHtml(null, { loading: true })
    const error = panelHtml(null, { error: 'Adapter unavailable.' })
    const refreshing = panelHtml(configCatalog, { loading: true })

    expect(loading).toContain('Loading models…')
    expect(error).toContain('role="alert"')
    expect(error).toContain('Adapter unavailable.')
    expect(error).toContain('data-testid="agent-acp-model-retry"')
    expect(refreshing).toContain('Refreshing models…')
  })
})

describe('ACP model selection helpers', () => {
  it('keeps the selected config effort when choosing a model', () => {
    expect(acpModelSelectionFor(configCatalog, configCatalog.models[2])).toEqual({
      method: 'config',
      model: { configId: 'model', value: 'openai/gpt-6.2-sol' },
      effort: { configId: 'effort', value: 'max' }
    })
  })

  it('keeps the selected model when choosing an effort', () => {
    expect(acpEffortSelectionFor(configCatalog, configCatalog.effortOptions[2])).toEqual({
      method: 'config',
      model: { configId: 'model', value: 'openai/gpt-6.2-sol-fast' },
      effort: { configId: 'effort', value: 'ultra' }
    })
  })

  it('carries the exact legacy model ID and offers no effort assignment', () => {
    expect(acpModelSelectionFor(legacyCatalog, legacyCatalog.models[1])).toEqual({
      method: 'model',
      modelId: 'gpt-6.2-sol[max]'
    })
    expect(acpEffortSelectionFor(legacyCatalog, legacyCatalog.models[2])).toBeNull()
  })

  it('recovers a stale effort with the advertised current effort when choosing a model', () => {
    expect(acpModelSelectionFor(staleCatalog, configCatalog.models[0])).toEqual({
      method: 'config',
      model: { configId: 'model', value: 'opencode-go/deepseek-v4.1-flash' },
      effort: { configId: 'effort', value: 'max' }
    })
  })

  it('recovers a stale model with the advertised current model when choosing an effort', () => {
    expect(acpEffortSelectionFor(staleCatalog, configCatalog.effortOptions[0])).toEqual({
      method: 'config',
      model: { configId: 'model', value: 'openai/gpt-6.2-sol' },
      effort: { configId: 'effort', value: 'default' }
    })
  })
})
