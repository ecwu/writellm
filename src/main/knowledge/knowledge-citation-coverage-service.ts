import { sha256 } from '../../shared/hash'
import { z } from 'zod'
import {
  knowledgeCitationCoveragePageResultSchema,
  type KnowledgeCitationCoverageFilter,
  type KnowledgeCitationCoverageItem,
  type KnowledgeCitationCoveragePageResult
} from '../../shared/contracts/knowledge'
import {
  buildManuscriptReferenceIndex,
  normalizeCitationTitle
} from '../../shared/readable-citation'
import type { ManuscriptService } from '../manuscript/manuscript-service'
import { buildV2ReferenceIndex } from '../manuscript/tex-section-content'
import type { ReferenceLibraryService } from '../references/reference-library-service'
import type { ProjectIndexService } from '../search/index-service'
import type { ReferenceItem } from '../../shared/contracts/references'

const cursorSchema = z
  .object({
    snapshotId: z.string().regex(/^[a-f0-9]{64}$/),
    filter: z.enum(['all', 'cited', 'uncited', 'attention']),
    query: z.string().max(512),
    offset: z.number().int().nonnegative().max(55_000)
  })
  .strict()

export class KnowledgeCitationCoverageService {
  constructor(
    private readonly options: {
      manuscript: Pick<ManuscriptService, 'assemble'> &
        Partial<Pick<ManuscriptService, 'captureV2AgentSnapshot'>>
      projectIndex: Pick<ProjectIndexService, 'currentIndexedSources'>
      references: Pick<ReferenceLibraryService, 'list'>
    }
  ) {}

  async page(
    input: {
      filter: KnowledgeCitationCoverageFilter
      query: string
      cursor?: string
      limit: number
    },
    signal: AbortSignal
  ): Promise<KnowledgeCitationCoveragePageResult> {
    signal.throwIfAborted()
    const indexed = await this.options.projectIndex.currentIndexedSources(signal)
    if (indexed.state === 'preparing') {
      return knowledgeCitationCoveragePageResultSchema.parse({
        state: 'preparing',
        reason: 'index_preparing'
      })
    }
    if (indexed.state === 'unavailable') {
      return knowledgeCitationCoveragePageResultSchema.parse({
        state: 'unavailable',
        reason: 'index_unavailable'
      })
    }

    signal.throwIfAborted()
    const capture = this.options.manuscript.captureV2AgentSnapshot?.()
    const { assembly, references } = capture
      ? {
          assembly: capture.workspace,
          references: buildV2ReferenceIndex(capture.workspace.outlineVersion, capture.sections)
        }
      : legacyCoverage(this.options.manuscript.assemble())
    const referenceItems = this.options.references.list()
    const snapshotId = fingerprint(indexed.generationId, assembly, referenceItems)
    const coverage = matchCoverage(indexed.sources, references.entries, referenceItems)
    const summary = {
      indexedSourceCount: coverage.sources.length,
      citedSourceCount: coverage.sources.filter((item) => item.status === 'cited').length,
      uncitedSourceCount: coverage.sources.filter((item) => item.status === 'uncited').length,
      ambiguousSourceCount: coverage.sources.filter((item) => item.status === 'ambiguous').length,
      unmatchedCitationTitleCount: coverage.unmatched.length,
      unmatchedCitationOccurrenceCount: coverage.unmatched.reduce(
        (total, item) => total + item.citationCount,
        0
      ),
      attentionCount:
        coverage.sources.filter((item) => item.status === 'ambiguous').length +
        coverage.unmatched.length,
      coverageRatio:
        coverage.sources.length === 0
          ? null
          : coverage.sources.filter((item) => item.status === 'cited').length /
            coverage.sources.length
    }

    const confirmed = await this.options.projectIndex.currentIndexedSources(signal)
    if (confirmed.state === 'unavailable') {
      return knowledgeCitationCoveragePageResultSchema.parse({
        state: 'unavailable',
        reason: 'index_unavailable'
      })
    }
    if (confirmed.state !== 'ready' || confirmed.generationId !== indexed.generationId) {
      return knowledgeCitationCoveragePageResultSchema.parse({
        state: 'preparing',
        reason: 'index_preparing'
      })
    }
    if (
      fingerprint(
        indexed.generationId,
        this.options.manuscript.captureV2AgentSnapshot?.()?.workspace ??
          this.options.manuscript.assemble(),
        this.options.references.list()
      ) !== snapshotId
    ) {
      return knowledgeCitationCoveragePageResultSchema.parse({
        state: 'stale',
        reason: 'snapshot_changed'
      })
    }

    const cursor = input.cursor === undefined ? undefined : decodeCursor(input.cursor)
    if (
      cursor !== undefined &&
      (cursor.snapshotId !== snapshotId ||
        cursor.filter !== input.filter ||
        cursor.query !== input.query)
    ) {
      return knowledgeCitationCoveragePageResultSchema.parse({
        state: 'stale',
        reason: 'snapshot_changed'
      })
    }
    const offset = cursor?.offset ?? 0
    const items = filterItems(coverage.sources, coverage.unmatched, input.filter, input.query)
    const pageItems = items.slice(offset, offset + input.limit)
    return knowledgeCitationCoveragePageResultSchema.parse({
      state: 'ready',
      snapshotId,
      indexGenerationId: indexed.generationId,
      outlineVersion: assembly.outlineVersion,
      summary,
      items: pageItems,
      filteredTotal: items.length,
      nextCursor:
        offset + pageItems.length < items.length
          ? encodeCursor({
              snapshotId,
              filter: input.filter,
              query: input.query,
              offset: offset + pageItems.length
            })
          : null
    })
  }
}

function matchCoverage(
  sources: Array<{ knowledgeItemId: string; displayName: string; extension: string | null }>,
  references: Array<{ title: string; citationKey?: string; count: number }>,
  referenceItems: readonly ReferenceItem[]
): {
  sources: Array<Extract<KnowledgeCitationCoverageItem, { kind: 'source' }>>
  unmatched: Array<Extract<KnowledgeCitationCoverageItem, { kind: 'unmatched_citation' }>>
} {
  const referenceByKnowledgeItem = new Map<string, ReferenceItem>()
  for (const reference of referenceItems) {
    for (const knowledgeItemId of reference.knowledgeItemIds) {
      if (!referenceByKnowledgeItem.has(knowledgeItemId)) {
        referenceByKnowledgeItem.set(knowledgeItemId, reference)
      }
    }
  }
  const sourceRows = sources.map((source) => {
    const reference = referenceByKnowledgeItem.get(source.knowledgeItemId)
    return {
      kind: 'source' as const,
      ...source,
      referenceId: reference?.referenceId ?? null,
      citationKey: reference?.citationKey ?? null,
      title: reference?.title ?? source.displayName,
      status: 'uncited' as 'cited' | 'uncited' | 'ambiguous',
      citationCount: 0
    }
  })
  const byCitationKey = new Map<string, typeof sourceRows>()
  const byReferenceTitle = new Map<string, Map<string, typeof sourceRows>>()
  const byDisplayName = new Map<string, typeof sourceRows>()
  for (const source of sourceRows) {
    if (source.citationKey !== null) {
      const matches = byCitationKey.get(source.citationKey) ?? []
      matches.push(source)
      byCitationKey.set(source.citationKey, matches)
    }
    if (source.referenceId !== null) {
      const title = normalizeCitationTitle(source.title)
      const groups = byReferenceTitle.get(title) ?? new Map<string, typeof sourceRows>()
      const matches = groups.get(source.referenceId) ?? []
      matches.push(source)
      groups.set(source.referenceId, matches)
      byReferenceTitle.set(title, groups)
    }
    const displayName = normalizeCitationTitle(source.displayName)
    const displayMatches = byDisplayName.get(displayName) ?? []
    displayMatches.push(source)
    byDisplayName.set(displayName, displayMatches)
  }
  const unmatched: Array<Extract<KnowledgeCitationCoverageItem, { kind: 'unmatched_citation' }>> =
    []
  for (const reference of references) {
    let matches: typeof sourceRows = []
    let ambiguous = false
    if (reference.citationKey !== undefined) {
      matches = byCitationKey.get(reference.citationKey) ?? []
    } else {
      const title = normalizeCitationTitle(reference.title)
      const referenceGroups = byReferenceTitle.get(title)
      if (referenceGroups !== undefined && referenceGroups.size > 0) {
        matches = [...referenceGroups.values()].flat()
        ambiguous = referenceGroups.size > 1
      } else {
        matches = byDisplayName.get(title) ?? []
        ambiguous = matches.length > 1
      }
    }
    if (matches.length === 0) {
      unmatched.push({
        kind: 'unmatched_citation',
        title: reference.title,
        citationKey: reference.citationKey ?? null,
        citationCount: reference.count
      })
      continue
    }
    for (const source of matches) {
      if (source.status !== 'cited') source.status = ambiguous ? 'ambiguous' : 'cited'
      source.citationCount += reference.count
    }
  }
  sourceRows.sort(
    (left, right) =>
      compareLabels(left.title, right.title) ||
      compareLabels(left.displayName, right.displayName) ||
      left.knowledgeItemId.localeCompare(right.knowledgeItemId)
  )
  unmatched.sort((left, right) => compareLabels(left.title, right.title))
  return { sources: sourceRows, unmatched }
}

function filterItems(
  sources: Array<Extract<KnowledgeCitationCoverageItem, { kind: 'source' }>>,
  unmatched: Array<Extract<KnowledgeCitationCoverageItem, { kind: 'unmatched_citation' }>>,
  filter: KnowledgeCitationCoverageFilter,
  query: string
): KnowledgeCitationCoverageItem[] {
  const selected =
    filter === 'all'
      ? sources
      : filter === 'cited'
        ? sources.filter((item) => item.status === 'cited')
        : filter === 'uncited'
          ? sources.filter((item) => item.status === 'uncited')
          : [...sources.filter((item) => item.status === 'ambiguous'), ...unmatched]
  const needle = query.normalize('NFC').toLowerCase()
  if (needle === '') return selected
  return selected.filter((item) =>
    (item.kind === 'source'
      ? [item.title, item.citationKey ?? '', item.displayName]
      : [item.title, item.citationKey ?? '']
    ).some((value) => value.normalize('NFC').toLowerCase().includes(needle))
  )
}

function legacyCoverage(assembly: ReturnType<ManuscriptService['assemble']>) {
  return { assembly, references: buildManuscriptReferenceIndex(assembly) }
}

function fingerprint(
  generationId: string,
  assembly: ReturnType<ManuscriptService['getWorkspace']>,
  references: readonly ReferenceItem[]
): string {
  return sha256(
    JSON.stringify({
      generationId,
      outlineVersion: assembly.outlineVersion,
      revisions: assembly.sections.map(({ section, revision }) => ({
        sectionId: section.sectionId,
        revisionId: revision.sectionRevisionId,
        contentHash: revision.contentHash
      })),
      references: references.map((reference) => ({
        referenceId: reference.referenceId,
        citationKey: reference.citationKey,
        title: reference.title,
        evidenceAvailable: reference.evidenceAvailable,
        knowledgeItemIds: reference.knowledgeItemIds,
        updatedAt: reference.updatedAt
      }))
    })
  )
}

function compareLabels(left: string, right: string): number {
  const first = left.normalize('NFC')
  const second = right.normalize('NFC')
  return first < second ? -1 : first > second ? 1 : 0
}

function encodeCursor(cursor: z.infer<typeof cursorSchema>): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url')
}

function decodeCursor(cursor: string): z.infer<typeof cursorSchema> {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')))
  } catch (err) {
    throw new Error('Knowledge citation coverage cursor is invalid', { cause: err })
  }
}
