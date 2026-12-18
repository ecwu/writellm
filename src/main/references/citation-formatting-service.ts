import { canonicalJson } from '../../shared/canonical-json'
import { createAbortError } from '../../shared/abort-error'
import { sha256 } from '../../shared/hash'
import { readFile } from 'node:fs/promises'
import type { Logger } from 'pino'
import type { CitationFormatterCluster } from '../../shared/contracts/citation-formatting'
import type { ManuscriptAssembly } from '../../shared/contracts/manuscript'
import {
  formattedReferenceSnapshotSchema,
  type FormattedReferenceSnapshot,
  type ReferenceItem
} from '../../shared/contracts/references'
import {
  collectManuscriptCitations,
  type ManuscriptReferenceOccurrence
} from '../../shared/readable-citation'
import type { ProjectContext } from '../project/project-context'
import { buildV2ReferenceIndex } from '../manuscript/tex-section-content'
import type { V2Section } from '../editor-v2/types'
import type { CitationFormatterClient } from './citation-formatter-client'

const CACHE_LIMIT = 32

export class CitationFormattingService {
  readonly #client: CitationFormatterClient
  readonly #log: Pick<Logger, 'info' | 'error'>
  readonly #cache = new Map<string, FormattedReferenceSnapshot>()
  readonly #active = new Map<string, AbortController>()

  constructor(options: {
    client: CitationFormatterClient
    log: Pick<Logger, 'info' | 'error'>
  }) {
    this.#client = options.client
    this.#log = options.log
  }

  async format(
    context: ProjectContext,
    capture?: { manuscript: ManuscriptAssembly; referenceItems: readonly ReferenceItem[] }
  ): Promise<FormattedReferenceSnapshot> {
    const v2 =
      !capture && context.manifest?.manuscriptFormat === 'v2'
        ? context.manuscript.captureV2AgentSnapshot()
        : undefined
    const occurrences = v2
      ? orderedV2Citations(v2.workspace.outlineVersion, v2.sections)
      : collectManuscriptCitations((capture?.manuscript ?? context.manuscript.assemble()).sections)
    const clusters = clustersFromOccurrences(occurrences)
    const referenceItems = capture?.referenceItems ?? context.references.list()
    const referenceByKey = new Map(
      referenceItems.map((reference) => [reference.citationKey, reference])
    )
    const completeClusters = clusters.filter((cluster) =>
      cluster.items.every((item) => referenceByKey.has(item.citationKey))
    )
    const citedKeys = new Set(
      completeClusters.flatMap((cluster) => cluster.items.map((item) => item.citationKey))
    )
    const references = [...citedKeys]
      .map((key) => referenceByKey.get(key))
      .filter((reference) => reference !== undefined)
      .sort((left, right) => left.citationKey.localeCompare(right.citationKey))
    const settings = context.references.formattingSettings()
    const customXml =
      settings.customStyleRelativePath === null
        ? undefined
        : await readFile(
            await context.filesystem.assertExistingRegularFile(settings.customStyleRelativePath),
            'utf8'
          )
    const snapshotHash = sha256(
      canonicalJson({
        styleId: settings.styleId,
        locale: settings.locale,
        items: references.map((reference) => reference.csl),
        clusters: completeClusters
      })
    )
    const cached = this.#cache.get(snapshotHash)
    if (cached !== undefined) {
      this.#cache.delete(snapshotHash)
      this.#cache.set(snapshotHash, cached)
      this.#log.info(
        {
          event: 'reference.formatter_cache.hit',
          projectId: context.manifest.projectId,
          snapshotHash
        },
        'Citation formatter cache hit'
      )
      return cached
    }

    this.#active.get(context.manifest.projectId)?.abort()
    const controller = new AbortController()
    this.#active.set(context.manifest.projectId, controller)
    await debounce(controller.signal)
    const startedAt = Date.now()
    try {
      const result = await this.#client.format(
        {
          projectSessionId: context.projectSessionId,
          snapshotHash,
          style: {
            styleId: settings.styleId,
            ...(customXml === undefined ? {} : { customXml })
          },
          locale: settings.locale,
          items: references.map((reference) => reference.csl),
          clusters: completeClusters.map(({ raw: _raw, ...cluster }) => cluster)
        },
        controller.signal
      )
      if (this.#active.get(context.manifest.projectId) !== controller) {
        throw createAbortError('Citation formatting was superseded')
      }
      const rawByClusterId = new Map(
        completeClusters.map((cluster) => [cluster.clusterId, cluster.raw])
      )
      const snapshot = formattedReferenceSnapshotSchema.parse({
        snapshotHash: result.snapshotHash,
        styleId: settings.styleId,
        locale: settings.locale,
        citations: result.citations.map((citation) => ({
          ...citation,
          raw: rawByClusterId.get(citation.clusterId)
        })),
        bibliography: result.bibliography
      })
      this.#cache.set(snapshotHash, snapshot)
      while (this.#cache.size > CACHE_LIMIT) {
        const oldest = this.#cache.keys().next().value
        if (oldest === undefined) break
        this.#cache.delete(oldest)
      }
      this.#log.info(
        {
          event: 'reference.formatter.completed',
          projectId: context.manifest.projectId,
          snapshotHash,
          citationCount: snapshot.citations.length,
          bibliographyEntryCount: snapshot.bibliography.length,
          durationMs: Date.now() - startedAt
        },
        'Citation snapshot formatted'
      )
      return snapshot
    } catch (err) {
      this.#log.error(
        {
          event: 'reference.formatter.failed',
          err,
          projectId: context.manifest.projectId,
          snapshotHash,
          durationMs: Date.now() - startedAt
        },
        'Citation snapshot formatting failed'
      )
      throw new Error('Citation formatting failed', { cause: err })
    } finally {
      if (this.#active.get(context.manifest.projectId) === controller) {
        this.#active.delete(context.manifest.projectId)
      }
    }
  }

  close(): void {
    for (const controller of this.#active.values()) controller.abort()
    this.#active.clear()
    this.#cache.clear()
  }
}

interface OrderedFormatterCluster extends CitationFormatterCluster {
  readonly raw: string
}

function orderedV2Citations(outlineVersion: number, sections: V2Section[]) {
  const order = new Map(sections.map(({ sectionId }, index) => [sectionId, index]))
  return buildV2ReferenceIndex(outlineVersion, sections)
    .entries.flatMap((entry) => entry.occurrences)
    .sort(
      (a, b) =>
        (order.get(a.sectionId) ?? 0) - (order.get(b.sectionId) ?? 0) || a.ordinal - b.ordinal
    )
}

function clustersFromOccurrences(
  occurrences: readonly ManuscriptReferenceOccurrence[]
): OrderedFormatterCluster[] {
  const clusters = new Map<string, OrderedFormatterCluster>()
  for (const occurrence of occurrences) {
    if (occurrence.citationKey === undefined || occurrence.clusterId === undefined) continue
    const clusterId = `${occurrence.sectionId}:${occurrence.clusterId}`
    const existing = clusters.get(clusterId)
    const item = {
      citationKey: occurrence.citationKey,
      ...(occurrence.pageIndex === undefined
        ? {}
        : {
            locator: {
              label: 'page' as const,
              startPageIndex: occurrence.pageIndex,
              endPageIndex: occurrence.pageEndIndex ?? occurrence.pageIndex
            }
          })
    }
    if (existing === undefined) {
      clusters.set(clusterId, { clusterId, raw: occurrence.raw, items: [item] })
    } else {
      clusters.set(clusterId, { ...existing, items: [...existing.items, item] })
    }
  }
  return [...clusters.values()]
}

function debounce(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(createAbortError('Citation formatting was superseded'))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, 300)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(createAbortError('Citation formatting was superseded'))
      },
      { once: true }
    )
  })
}
