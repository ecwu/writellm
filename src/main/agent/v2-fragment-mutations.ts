import type Database from 'better-sqlite3'
import type { z } from 'zod'
import type {
  modelSubmitV2SectionChangeArgsSchema,
  MutationCitedSource,
  V2SectionMutation
} from '../../shared/contracts/agent-mutations'
import {
  agentToolResultPayloadSchema,
  readSectionResultSchema
} from '../../shared/contracts/agent-tools'
import type { V2Fragment } from '../../shared/contracts/editor-v2'
import { sha256 } from '../../shared/hash'
import { applyV2Operations } from '../editor-v2/apply-operations'
import { parseTex, V2TexError } from '../editor-v2/tex-grammar'
import type { V2Section } from '../editor-v2/types'
import {
  joinTexFragments,
  normalizeTexLineEndings,
  prepareTexSectionContent
} from '../manuscript/tex-section-content'
import type { ProposalToolExecutionContext } from './mutation-errors'
import { validateMutationAssetReferences } from './mutation-storage'
import { AgentToolDomainError } from './tool-errors'

export { applyV2Operations }

type FragmentOperation = V2SectionMutation['v2']['operations'][number]
type SectionRead = z.infer<typeof readSectionResultSchema>

export function prepareV2Mutation(
  database: Database.Database,
  args: z.infer<typeof modelSubmitV2SectionChangeArgsSchema>,
  base: V2Section,
  context: ProposalToolExecutionContext,
  beforeSequence: number,
  createId: () => string
): { mutation: V2SectionMutation; fragments: V2Fragment[] } {
  const reads = collectReads(database, context, base, beforeSequence)
  const addressed = new Set<string>()
  const operations = args.operations.map((operation): FragmentOperation => {
    const target = operation.type === 'insertFragment' ? operation.anchor : operation.target
    if (
      operation.type === 'insertFragment' &&
      (operation.placement === 'start') !== (target === null)
    ) {
      throw new AgentToolDomainError(
        'invalid_arguments',
        'Use start for an empty section, or before or after with a fragment anchor'
      )
    }
    assertReadTarget(base, target, reads)
    const key = target?.fragmentId ?? ''
    if (addressed.has(key)) {
      throw new AgentToolDomainError(
        'invalid_arguments',
        'Address each fragment or insertion anchor once per proposal'
      )
    }
    addressed.add(key)
    if (operation.type === 'deleteFragment') return operation
    const source = normalizeTexLineEndings(operation.source)
    return operation.type === 'insertFragment'
      ? { ...operation, fragmentId: createId(), source }
      : { ...operation, source }
  })
  const { fragments } = prepareTexSectionContent(applyV2Operations(base.fragments, operations))
  if (joinTexFragments(base.fragments) === joinTexFragments(fragments)) {
    throw new AgentToolDomainError('invalid_arguments', 'The proposal does not change the section')
  }
  return {
    mutation: {
      schemaVersion: 1,
      sectionId: base.sectionId,
      baseRevisionId: base.revisionId,
      operations: [],
      citationIds: args.citationIds,
      v2: { operations }
    },
    fragments
  }
}

export function assertV2ImageTarget(
  database: Database.Database,
  context: ProposalToolExecutionContext,
  base: V2Section,
  anchor: { blockId: string; expectedBlockHash: string } | null,
  beforeSequence: number
): void {
  const target =
    anchor === null ? null : { fragmentId: anchor.blockId, expectedHash: anchor.expectedBlockHash }
  assertReadTarget(base, target, collectReads(database, context, base, beforeSequence))
}

function assertReadTarget(
  base: V2Section,
  target: { fragmentId: string; expectedHash: string } | null,
  reads: readonly SectionRead[]
): void {
  if (target === null) {
    if (
      base.fragments.length !== 0 ||
      !reads.some(({ v2, totalBlocks }) => v2?.view === 'summary' && totalBlocks === 0)
    ) {
      throw new AgentToolDomainError(
        'invalid_arguments',
        'Read the empty section before inserting its first fragment'
      )
    }
    return
  }
  const fragment = base.fragments.find(({ fragmentId }) => fragmentId === target.fragmentId)
  if (
    fragment === undefined ||
    sha256(fragment.source) !== target.expectedHash ||
    !fullyRead(fragment, target.expectedHash, reads)
  ) {
    throw new AgentToolDomainError(
      'invalid_arguments',
      'Read the complete target fragment in this run and use its current hash'
    )
  }
}

function collectReads(
  database: Database.Database,
  context: ProposalToolExecutionContext,
  base: V2Section,
  beforeSequence: number
): SectionRead[] {
  const rows = database
    .prepare(
      `SELECT payload_json FROM agent_effective_events
       WHERE agent_session_id = ? AND agent_run_id = ? AND type = 'tool_result' AND sequence < ?
         AND json_extract(payload_json, '$.toolName') = 'read_section'
         AND json_extract(payload_json, '$.result.section.sectionId') = ?
         AND json_extract(payload_json, '$.result.revisionId') = ?`
    )
    .all(
      context.agentSessionId,
      context.agentRunId,
      beforeSequence,
      base.sectionId,
      base.revisionId
    ) as { payload_json: string }[]
  return rows.flatMap(({ payload_json }) => {
    const event = agentToolResultPayloadSchema.safeParse(JSON.parse(payload_json))
    if (!event.success || event.data.toolName !== 'read_section' || event.data.isError) return []
    const read = readSectionResultSchema.safeParse(event.data.result)
    if (
      !read.success ||
      read.data.section.sectionId !== base.sectionId ||
      read.data.revisionId !== base.revisionId
    )
      return []
    return [read.data]
  })
}

function fullyRead(fragment: V2Fragment, hash: string, reads: readonly SectionRead[]): boolean {
  const ranges = reads
    .flatMap(({ v2 }) => {
      if (v2?.view !== 'source' || v2.fragmentId !== fragment.fragmentId || v2.hash !== hash)
        return []
      const end = v2.offset + v2.source.length
      if (end > fragment.source.length || fragment.source.slice(v2.offset, end) !== v2.source)
        return []
      return [{ start: v2.offset, end }]
    })
    .sort((left, right) => left.start - right.start)
  let end = 0
  for (const range of ranges) {
    if (range.start > end) break
    end = Math.max(end, range.end)
    if (end === fragment.source.length) return true
  }
  return false
}

export function refreshV2Operations(
  before: readonly V2Fragment[],
  current: readonly V2Fragment[],
  operations: readonly FragmentOperation[]
): FragmentOperation[] | null {
  if (joinTexFragments(applyV2Operations(before, operations)) === joinTexFragments(current))
    return []
  const remaining: FragmentOperation[] = []
  for (const operation of operations) {
    if (operation.type === 'insertFragment') {
      if (
        operation.anchor === null ||
        current.some(({ fragmentId }) => fragmentId === operation.fragmentId)
      )
        return null
      const anchor = operation.anchor.fragmentId
      const step = operation.placement === 'before' ? -1 : 1
      const originalIndex = before.findIndex(({ fragmentId }) => fragmentId === anchor)
      const currentIndex = current.findIndex(({ fragmentId }) => fragmentId === anchor)
      if (
        currentIndex < 0 ||
        !sameFragment(before[originalIndex], current[currentIndex]) ||
        !sameFragment(before[originalIndex + step], current[currentIndex + step])
      )
        return null
    } else {
      const target = current.find(({ fragmentId }) => fragmentId === operation.target.fragmentId)
      if (operation.type === 'replaceFragment' && target?.source === operation.source) continue
      if (target === undefined || sha256(target.source) !== operation.target.expectedHash)
        return null
    }
    remaining.push(operation)
  }
  return remaining
}

function sameFragment(left: V2Fragment | undefined, right: V2Fragment | undefined): boolean {
  return left?.fragmentId === right?.fragmentId && left?.source === right?.source
}

export function assertV2Dependencies(
  database: Database.Database,
  before: readonly V2Fragment[],
  after: readonly V2Fragment[],
  citedSources: readonly MutationCitedSource[]
): void {
  const citationCounts = new Map<string, number>()
  let resources: ReturnType<typeof parseTex>
  try {
    for (const resource of parseTex(joinTexFragments(before))) {
      if (resource.kind !== 'citation') continue
      for (const key of resource.keys) {
        const citation = JSON.stringify([key, resource.locator ?? null])
        citationCounts.set(citation, (citationCounts.get(citation) ?? 0) + 1)
      }
    }
    resources = parseTex(joinTexFragments(after))
  } catch (err) {
    if (err instanceof V2TexError) {
      throw new AgentToolDomainError(
        'invalid_arguments',
        `Invalid LaTeX on line ${err.line}: ${err.message}`,
        false,
        { cause: err }
      )
    }
    throw err
  }
  const allowed = new Set(citedSources.flatMap(({ citationKey }) => citationKey ?? []))
  const assets: string[] = []
  const keys = new Set<string>()
  for (const resource of resources) {
    if (resource.kind === 'figure') assets.push(`writellm-asset:${resource.assetId}`)
    if (resource.kind !== 'citation') continue
    for (const key of resource.keys) {
      keys.add(key)
      const citation = JSON.stringify([key, resource.locator ?? null])
      const count = citationCounts.get(citation) ?? 0
      if (count > 0) citationCounts.set(citation, count - 1)
      else if (!allowed.has(key)) {
        throw new AgentToolDomainError(
          'invalid_arguments',
          'Read and cite evidence for every new LaTeX citation'
        )
      }
    }
  }
  const reference = database.prepare('SELECT 1 FROM reference_items WHERE citation_key = ?')
  for (const key of keys) {
    if (reference.get(key) === undefined) {
      throw new AgentToolDomainError(
        'invalid_arguments',
        'The proposal cites an unavailable reference'
      )
    }
  }
  validateMutationAssetReferences(database, assets)
}
