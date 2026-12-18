import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { Selectable } from 'kysely'
import type { V2Fragment, V2Request, V2Result } from '../../shared/contracts/editor-v2'
import { sha256 } from '../../shared/hash'
import { cachedStatement } from '../db/statement-cache'
import { updateV2CommentAnchors } from '../manuscript/comment-anchor-mapping'
import { pruneSectionRevisionBodies } from '../manuscript/revision-retention'
import { SectionRepository, manuscriptFormat } from '../manuscript/section-repository'
import {
  decodeTexSectionContent,
  joinTexFragments,
  normalizeTexLineEndings,
  prepareTexSectionContent,
  TEX_SECTION_SCHEMA_VERSION
} from '../manuscript/tex-section-content'
import type { SectionRevisionTable } from '../project/database-types'
import type { V2Section } from './types'

type Draft = NonNullable<V2Result['draft']>
type RevisionRow = Selectable<SectionRevisionTable>

export class V2RevisionConflict extends Error {}

function currentRevision(db: Database.Database, sectionId: string): RevisionRow {
  const row = cachedStatement(
    db,
    `SELECT revision.* FROM sections section
     JOIN section_revisions revision ON revision.section_revision_id = section.current_revision_id
     WHERE section.section_id = ? AND section.deleted_at IS NULL`
  ).get(sectionId) as RevisionRow | undefined
  if (row === undefined) throw new Error('Section does not exist')
  return row
}

function decodeRevision(row: RevisionRow): V2Section {
  if (
    row.content_schema_version !== TEX_SECTION_SCHEMA_VERSION ||
    row.content_body_retained !== 1
  ) {
    throw new Error('Section LaTeX revision is unavailable')
  }
  return {
    sectionId: row.section_id,
    revisionId: row.section_revision_id,
    fragments: decodeTexSectionContent(row.content_json, row.content_hash)
  }
}

export function readV2Section(db: Database.Database, sectionId: string): V2Section {
  return decodeRevision(currentRevision(db, sectionId))
}

function fragmentGroups(sources: string[]): Map<string, number[]> {
  const result = new Map<string, number[]>()
  sources.forEach((source, index) => {
    const key = source.replace(/[ \t\n]+/g, ' ').trim()
    const indices = result.get(key) ?? []
    indices.push(index)
    result.set(key, indices)
  })
  return result
}

export function splitFragments(source: string, prior: V2Fragment[]): V2Fragment[] {
  source = normalizeTexLineEndings(source)
  if (source === joinTexFragments(prior)) return prior
  if (source.length === 0) return []
  const parts: string[] = []
  let start = 0
  for (const boundary of source.matchAll(/\n(?:[ \t]*\n)+/g)) {
    const end = boundary.index + boundary[0].length
    parts.push(source.slice(start, end))
    start = end
  }
  if (start < source.length) parts.push(source.slice(start))

  const oldGroups = fragmentGroups(prior.map((fragment) => fragment.source))
  const newGroups = fragmentGroups(parts)
  const matches = new Map<number, number>()
  for (const [key, positions] of newGroups) {
    const previous = oldGroups.get(key)
    if (positions.length === 1 && previous?.length === 1) matches.set(positions[0], previous[0])
  }
  // Keep the ID of an edited paragraph when adjacent matches prove a one-to-one edit.
  // A changed span with more than one candidate on either side gets fresh IDs.
  const anchors = [[-1, -1], ...matches.entries(), [parts.length, prior.length]].sort(
    ([left], [right]) => left - right
  )
  for (let index = 1; index < anchors.length; index += 1) {
    const [leftNew, leftOld] = anchors[index - 1]
    const [rightNew, rightOld] = anchors[index]
    if (rightNew - leftNew === 2 && rightOld - leftOld === 2) {
      const oldFragment = prior[leftOld + 1]
      const existing = newGroups.get(oldFragment.source.replace(/[ \t\n]+/g, ' ').trim())
      const key = parts[leftNew + 1].replace(/[ \t\n]+/g, ' ').trim()
      if (existing === undefined && !oldGroups.has(key)) matches.set(leftNew + 1, leftOld + 1)
    }
  }
  return parts.map((part, index) => ({
    fragmentId: prior[matches.get(index) ?? -1]?.fragmentId ?? randomUUID(),
    source: part
  }))
}

export function commitV2Section(
  db: Database.Database,
  section: V2Section,
  source: 'manual' | 'agent' | 'undo' | 'import',
  agent?: { runId: string; toolCallId: string; proposalId: string }
): V2Section {
  if (!db.inTransaction) throw new Error('LaTeX revision writes require a transaction')
  if (manuscriptFormat(db) !== 'v2') throw new Error('This operation requires a LaTeX manuscript')
  if ((source === 'agent') !== (agent !== undefined)) throw new Error('Invalid revision lineage')
  const current = currentRevision(db, section.sectionId)
  if (current.section_revision_id !== section.revisionId) {
    throw new V2RevisionConflict('The section body has changed')
  }
  if ((source === 'agent' || source === 'undo') && readDraft(db, section.sectionId) !== null) {
    throw new V2RevisionConflict('The section has an unsubmitted draft')
  }
  const before = decodeRevision(current)
  const { fragments } = prepareTexSectionContent(section.fragments)
  if (joinTexFragments(before.fragments) === joinTexFragments(fragments)) return before
  const after = { ...section, revisionId: randomUUID(), fragments }
  const now = new Date().toISOString()
  SectionRepository.insertRevision(db, {
    sectionId: section.sectionId,
    revisionId: after.revisionId,
    revisionNumber: current.revision_number + 1,
    priorRevisionId: before.revisionId,
    source,
    sourceClass:
      source === 'agent' ? 'agent_accepted' : source === 'import' ? 'import' : 'manual_checkpoint',
    fragments,
    createdAt: now,
    agentRunId: agent?.runId ?? null,
    agentToolCallId: agent?.toolCallId ?? null,
    agentProposalId: agent?.proposalId ?? null
  })
  if (
    !SectionRepository.updateCurrentRevision(db, {
      sectionId: section.sectionId,
      revisionId: after.revisionId,
      expectedRevisionId: before.revisionId,
      updatedAt: now
    })
  )
    throw new V2RevisionConflict('The section body has changed')
  updateV2CommentAnchors(db, before, after)
  pruneSectionRevisionBodies(db, section.sectionId)
  return after
}

export function readDraft(db: Database.Database, sectionId: string): Draft | null {
  const row = cachedStatement(
    db,
    `SELECT content AS source, generation, base_revision_id AS baseRevisionId, digest
     FROM section_drafts WHERE section_id = ?`
  ).get(sectionId) as (Draft & { digest: string }) | undefined
  if (row === undefined) return null
  const { digest, ...draft } = row
  if (sha256(draft.source) !== digest) throw new Error('Stored section draft failed verification')
  return draft
}

export function saveDraft(
  db: Database.Database,
  request: Extract<V2Request, { action: 'save' }>
): Draft {
  return db
    .transaction(() => {
      if (manuscriptFormat(db) !== 'v2')
        throw new Error('This operation requires a LaTeX manuscript')
      const { sectionId, baseRevisionId } = request
      const current = currentRevision(db, sectionId)
      if (current.section_revision_id !== baseRevisionId) {
        throw new V2RevisionConflict('The section body has changed')
      }
      const source = normalizeTexLineEndings(request.source)
      if (source.length > 2_000_000 || Buffer.from(source).toString('utf8') !== source) {
        throw new Error('Section draft exceeds its encoding or length limits')
      }
      const prior = readDraft(db, sectionId)
      if (prior !== null && prior.baseRevisionId !== baseRevisionId) {
        throw new V2RevisionConflict('The section draft has a different base revision')
      }
      const generation = (prior?.generation ?? 0) + 1
      if (request.generation !== generation - 1) {
        if (
          prior?.generation === request.generation + 1 &&
          prior.baseRevisionId === baseRevisionId &&
          prior.source === source
        )
          return prior
        throw new V2RevisionConflict('The section draft has changed')
      }
      if (!Number.isSafeInteger(generation))
        throw new Error('Section draft generation is out of range')
      const now = new Date().toISOString()
      cachedStatement(
        db,
        `INSERT INTO section_drafts (section_id, base_revision_id, generation, content, digest, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(section_id) DO UPDATE SET base_revision_id = excluded.base_revision_id,
         generation = excluded.generation, content = excluded.content,
         digest = excluded.digest, updated_at = excluded.updated_at`
      ).run(sectionId, baseRevisionId, generation, source, sha256(source), now, now)
      return { source, generation, baseRevisionId }
    })
    .immediate()
}

export function undoTarget(db: Database.Database, sectionId: string): V2Section {
  const current = currentRevision(db, sectionId)
  const parent = cachedStatement(
    db,
    'SELECT * FROM section_revisions WHERE section_id = ? AND section_revision_id = ?'
  ).get(sectionId, current.prior_revision_id) as RevisionRow | undefined
  if (parent === undefined) throw new Error('No previous section revision is available')
  return { ...decodeRevision(parent), revisionId: current.section_revision_id }
}
