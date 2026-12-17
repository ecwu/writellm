import { describe, expect, it } from 'vitest'
import type { AcpModelCatalog } from '../../../../shared/contracts/acp-harness'
import {
  acpCatalogForKey,
  acpModelCatalogReady,
  type AcpCatalogState
} from './use-agent-acp-model-catalog'

const catalog: AcpModelCatalog = {
  agent: 'opencode',
  method: 'config',
  models: [{ id: 'model-a', name: 'Model A' }],
  effortOptions: [{ id: 'high', name: 'High' }],
  current: {
    method: 'config',
    model: { configId: 'model', value: 'model-a' },
    effort: { configId: 'effort', value: 'high' }
  },
  selection: {
    method: 'config',
    model: { configId: 'model', value: 'model-a' },
    effort: { configId: 'effort', value: 'high' }
  },
  selectionStale: false
}

const state: AcpCatalogState = { key: 'session-a:opencode', catalog }

describe('ACP catalog conversation identity and readiness', () => {
  it('does not expose a same-agent catalog to a different conversation', () => {
    const next = acpCatalogForKey(state, 'session-b:opencode')
    expect(next).toBeNull()
    expect(
      acpModelCatalogReady({ catalog: next, loading: true, selectionPending: false, error: null })
    ).toBe(false)
  })

  it('blocks Send while discovery is pending or has failed', () => {
    const current = acpCatalogForKey(state, 'session-a:opencode')
    expect(current).toEqual(catalog)
    expect(
      acpModelCatalogReady({
        catalog: current,
        loading: true,
        selectionPending: false,
        error: null
      })
    ).toBe(false)
    expect(
      acpModelCatalogReady({
        catalog: current,
        loading: false,
        selectionPending: false,
        error: 'Discovery failed'
      })
    ).toBe(false)
  })

  it('allows only a fresh valid selection with no pending mutation', () => {
    const current = acpCatalogForKey(state, 'session-a:opencode')
    expect(
      acpModelCatalogReady({
        catalog: current,
        loading: false,
        selectionPending: false,
        error: null
      })
    ).toBe(true)
    expect(
      acpModelCatalogReady({
        catalog: current,
        loading: false,
        selectionPending: true,
        error: null
      })
    ).toBe(false)
    expect(
      acpModelCatalogReady({
        catalog: { ...catalog, selectionStale: true },
        loading: false,
        selectionPending: false,
        error: null
      })
    ).toBe(false)
  })
})
