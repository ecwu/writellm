import pino from 'pino'
import { describe, expect, it, vi } from 'vitest'
import type { discoverAcpModelCatalog } from '../acp'
import type { AcpNativeModelCatalog } from '../../shared/contracts/acp-harness'
import { AcpModelCatalogService } from './acp-model-catalog'

const log = pino({ level: 'silent' })
const workingDirectoryId = '019c6a5c-8d34-7a8e-a602-3d37a52dc621'

function nativeCatalog(agent: 'opencode' | 'codex' = 'opencode'): AcpNativeModelCatalog {
  return {
    agent,
    method: 'config',
    models: [{ id: 'writer', name: 'Writer' }],
    effortOptions: [{ id: 'high', name: 'High' }],
    current: {
      method: 'config',
      model: { configId: 'model', value: 'writer' },
      effort: { configId: 'effort', value: 'high' }
    }
  }
}

describe('AcpModelCatalogService', () => {
  it('returns only validated capabilities for the selected harness', async () => {
    const discoverNative = vi.fn(async () => nativeCatalog())
    const service = new AcpModelCatalogService({ log, discoverNative })

    await expect(
      service.discover({ agent: 'opencode', workingDirectoryId, sessionId: 'native-1' })
    ).resolves.toEqual(nativeCatalog())
    expect(discoverNative).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        harnessId: 'opencode',
        cwd: expect.stringContaining(workingDirectoryId),
        sessionId: 'native-1'
      })
    )
  })

  it('rejects mismatched or invalid native capabilities', async () => {
    const service = new AcpModelCatalogService({
      log,
      discoverNative: (async () => nativeCatalog('codex')) as typeof discoverAcpModelCatalog
    })
    await expect(service.discover({ agent: 'opencode', workingDirectoryId })).rejects.toThrow(
      'harness mismatch'
    )

    const invalid = new AcpModelCatalogService({
      log,
      discoverNative: (async () => ({
        ...nativeCatalog(),
        models: []
      })) as typeof discoverAcpModelCatalog
    })
    await expect(invalid.discover({ agent: 'opencode', workingDirectoryId })).rejects.toThrow()
  })

  it('deduplicates only concurrent identical discovery requests', async () => {
    const deferred = Promise.withResolvers<AcpNativeModelCatalog>()
    const discoverNative = vi.fn(() => deferred.promise) as typeof discoverAcpModelCatalog
    const service = new AcpModelCatalogService({ log, discoverNative })

    const first = service.discover({ agent: 'opencode', workingDirectoryId, sessionId: 'native-1' })
    const second = service.discover({
      agent: 'opencode',
      workingDirectoryId,
      sessionId: 'native-1'
    })
    expect(first).toBe(second)
    await vi.waitFor(() => expect(discoverNative).toHaveBeenCalledOnce())
    deferred.resolve(nativeCatalog())
    await expect(first).resolves.toEqual(nativeCatalog())
    await service.discover({ agent: 'opencode', workingDirectoryId, sessionId: 'native-1' })
    expect(discoverNative).toHaveBeenCalledTimes(2)
  })

  it('aborts prompt-free discovery with the project lifetime', async () => {
    let observedSignal: AbortSignal | undefined
    const discoverNative = vi.fn(async ({ signal }) => {
      observedSignal = signal
      return await new Promise<AcpNativeModelCatalog>((resolve) => {
        signal?.addEventListener('abort', () => resolve(nativeCatalog()), { once: true })
      })
    }) as typeof discoverAcpModelCatalog
    const service = new AcpModelCatalogService({ log, discoverNative })
    const discovery = service.discover({ agent: 'opencode', workingDirectoryId })
    await vi.waitFor(() => expect(discoverNative).toHaveBeenCalledOnce())

    await service.close()
    await expect(discovery).resolves.toEqual(nativeCatalog())
    expect(observedSignal?.aborted).toBe(true)
    await expect(service.discover({ agent: 'opencode', workingDirectoryId })).rejects.toThrow(
      'closed'
    )
  })
})
