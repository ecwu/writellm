import type { Logger } from 'pino'
import { discoverAcpModelCatalog } from '../acp'
import { prepareAcpWorkingDirectory } from '../acp/workdir'
import {
  acpNativeModelCatalogSchema,
  type AcpAgentId,
  type AcpNativeModelCatalog
} from '../../shared/contracts/acp-harness'

export interface AcpModelDiscoveryRequest {
  agent: AcpAgentId
  /** Agent conversation UUID whose Main-owned isolated cwd is shared with the turn. */
  workingDirectoryId: string
  /** Apply this advertised model before reading its dependent effort options. */
  preferredModelValue?: string
  sessionId?: string
  signal?: AbortSignal
}

export interface AcpModelDiscovery {
  discover(request: AcpModelDiscoveryRequest): Promise<AcpNativeModelCatalog>
}

interface AcpModelCatalogServiceOptions {
  workRoot?: string
  log: Pick<Logger, 'info' | 'warn' | 'error'>
  discoverNative?: typeof discoverAcpModelCatalog
}

/** Main-owned, prompt-free native model discovery with project-lifetime cancellation. */
export class AcpModelCatalogService implements AcpModelDiscovery {
  readonly #discoverNative: typeof discoverAcpModelCatalog
  readonly #controllers = new Set<AbortController>()
  readonly #operations = new Set<Promise<AcpNativeModelCatalog>>()
  readonly #inFlight = new Map<string, Promise<AcpNativeModelCatalog>>()
  #closed = false

  constructor(private readonly options: AcpModelCatalogServiceOptions) {
    this.#discoverNative = options.discoverNative ?? discoverAcpModelCatalog
  }

  discover(request: AcpModelDiscoveryRequest): Promise<AcpNativeModelCatalog> {
    if (this.#closed) return Promise.reject(new Error('ACP model discovery is closed'))
    if (request.signal?.aborted) {
      return Promise.reject(
        new Error('ACP model discovery was cancelled', { cause: request.signal.reason })
      )
    }
    if (request.signal !== undefined) return this.#start(request)
    const key = `${request.agent}:${request.workingDirectoryId}:${request.preferredModelValue ?? ''}:${request.sessionId ?? ''}`
    const existing = this.#inFlight.get(key)
    if (existing !== undefined) return existing
    const operation = this.#start(request).finally(() => {
      if (this.#inFlight.get(key) === operation) this.#inFlight.delete(key)
    })
    this.#inFlight.set(key, operation)
    return operation
  }

  #start(request: AcpModelDiscoveryRequest): Promise<AcpNativeModelCatalog> {
    const controller = new AbortController()
    const forwardAbort = (): void => controller.abort(request.signal?.reason)
    request.signal?.addEventListener('abort', forwardAbort, { once: true })
    this.#controllers.add(controller)
    const operation = (async (): Promise<AcpNativeModelCatalog> => {
      const cwd = await prepareAcpWorkingDirectory(
        request.workingDirectoryId,
        this.options.workRoot
      )
      const native = await this.#discoverNative({
        harnessId: request.agent,
        cwd,
        ...(request.preferredModelValue === undefined
          ? {}
          : { preferredModelValue: request.preferredModelValue }),
        ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
        signal: controller.signal,
        logger: this.options.log
      })
      const parsed = acpNativeModelCatalogSchema.parse(native)
      if (parsed.agent !== request.agent) throw new Error('ACP model catalog harness mismatch')
      return parsed
    })()
    this.#operations.add(operation)
    return operation.finally(() => {
      request.signal?.removeEventListener('abort', forwardAbort)
      this.#controllers.delete(controller)
      this.#operations.delete(operation)
    })
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    const cancellation = new Error('Project is closing')
    for (const controller of this.#controllers) controller.abort(cancellation)
    const outcomes = await Promise.allSettled([...this.#operations])
    for (const outcome of outcomes) {
      if (outcome.status === 'fulfilled') continue
      this.options.log.warn(
        { event: 'agent.acp_model_discovery.close_failed', err: outcome.reason },
        'ACP model discovery ended during project close'
      )
    }
    this.#controllers.clear()
    this.#operations.clear()
    this.#inFlight.clear()
  }
}
