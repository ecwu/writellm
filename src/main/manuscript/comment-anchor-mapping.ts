import { cachedStatement } from '../db/statement-cache'
import type Database from 'better-sqlite3'
import { blockNoteInlinePlainText } from '../../shared/blocknote-inline-text'
import {
  commentAnchorSegmentSchema,
  type CommentAnchorSegment
} from '../../shared/contracts/manuscript-comments'
import type { BlockNoteDocument } from '../../shared/contracts/manuscript'
import type { V2Fragment } from '../../shared/contracts/editor-v2'
import type { V2Section } from '../editor-v2/types'
import { decodeStoredSectionContent } from './content'
import { TEX_SECTION_SCHEMA_VERSION } from './tex-section-content'

/**
 * The editor stores positions as JavaScript string offsets.  Keep the mapper in
 * UTF-16 code units as well, rather than converting to code points and risking
 * an off-by-one around emoji or combining characters.
 */
const MAX_DIFF_CELLS = 4_000_000
const MAX_BLOCK_WINDOW = 32

export interface CommentAnchorUpdateResult {
  sectionId: string
  scanned: number
  updated: number
  attached: number
  orphaned: number
  restored: number
  historyRows: number
}

interface SectionRevisionRow {
  section_revision_id: string
  section_id: string
  content_json: string
  content_schema_version: number
  content_hash: string
  content_body_retained: number
}

interface CommentThreadRow {
  thread_id: string
  section_id: string
  version: number
  anchor_status: 'attached' | 'orphaned'
  quote: string
  anchor_json: string
  created_revision_id: string
  current_revision_id: string
  anchor_revision_id: string | null
  deleted_at: string | null
}

interface AnchorHistoryRow {
  revision_id: string
  content_hash: string
  anchor_json: string
  anchor_status: 'attached' | 'orphaned'
}

interface BlockSnapshot {
  id: string
  text: string
  order: number
}

interface BlockTarget {
  blockId: string
  oldFrom: number
  oldTo: number
  newFrom: number
  newTo: number
}

interface BlockRelation {
  targets: BlockTarget[]
  exact: boolean
}

interface DiffChunk {
  type: 'equal' | 'delete' | 'insert' | 'unknown'
  oldStart: number
  oldEnd: number
  newStart: number
  newEnd: number
}

type RawDiff = { type: DiffChunk['type']; oldLength: number; newLength: number }

type NativeDatabase = Database.Database

/**
 * Reconcile all live comment anchors for one section after its current
 * revision changes. The caller must invoke this from the same transaction that
 * updates sections.current_revision_id. This makes the section revision and
 * the persisted anchor transition one atomic state change.
 */
export function updateCommentAnchors(
  database: NativeDatabase,
  sectionId: string,
  options: { now?: string } = {}
): CommentAnchorUpdateResult {
  return reconcileAnchors(database, sectionId, options.now ?? new Date().toISOString())
}

export function updateV2CommentAnchors(
  database: NativeDatabase,
  before: V2Section,
  after: V2Section
): void {
  if (!database.inTransaction || before.sectionId !== after.sectionId) {
    throw new Error('V2 comment mapping requires a section revision transaction')
  }
  reconcileAnchors(database, after.sectionId, new Date().toISOString(), { before, after })
}

function reconcileAnchors(
  database: NativeDatabase,
  sectionId: string,
  now: string,
  v2?: { before: V2Section; after: V2Section }
): CommentAnchorUpdateResult {
  const current = database
    .prepare(
      `SELECT r.section_revision_id, r.section_id, r.content_json,
              r.content_schema_version, r.content_hash, r.content_body_retained
       FROM sections s
       JOIN section_revisions r ON r.section_revision_id = s.current_revision_id
       WHERE s.section_id = ? AND s.deleted_at IS NULL`
    )
    .get(sectionId) as SectionRevisionRow | undefined

  if (
    v2 !== undefined &&
    (current?.content_schema_version !== TEX_SECTION_SCHEMA_VERSION ||
      current.section_revision_id !== v2.after.revisionId)
  ) {
    throw new Error('V2 comments must be mapped after updating the section head')
  }

  if (
    current === undefined ||
    (current.content_schema_version === TEX_SECTION_SCHEMA_VERSION && v2 === undefined)
  ) {
    return {
      sectionId,
      scanned: 0,
      updated: 0,
      attached: 0,
      orphaned: 0,
      restored: 0,
      historyRows: 0
    }
  }

  const currentDocument = v2 === undefined ? retainedDocument(current) : null
  const mapFragments =
    v2 === undefined ? undefined : fragmentMapper(v2.before.fragments, v2.after.fragments)
  const rows = database
    .prepare(
      `SELECT thread_id, section_id, version, anchor_status, quote, anchor_json,
              created_revision_id, current_revision_id, anchor_revision_id, deleted_at
       FROM manuscript_comment_threads
       WHERE section_id = ? AND deleted_at IS NULL
       ORDER BY created_at, thread_id`
    )
    .all(sectionId) as CommentThreadRow[]

  const result: CommentAnchorUpdateResult = {
    sectionId,
    scanned: rows.length,
    updated: 0,
    attached: 0,
    orphaned: 0,
    restored: 0,
    historyRows: 0
  }

  for (const row of rows) {
    const sourceRevisionId = row.anchor_revision_id ?? row.created_revision_id
    const source = cachedStatement(
      database,
      `SELECT section_revision_id, section_id, content_json,
                content_schema_version, content_hash, content_body_retained
         FROM section_revisions WHERE section_revision_id = ?`
    ).get(sourceRevisionId) as SectionRevisionRow | undefined

    const sourceHistory = database
      .prepare(
        `SELECT revision_id, content_hash, anchor_json, anchor_status
         FROM manuscript_comment_anchor_history
         WHERE thread_id = ? AND revision_id = ?`
      )
      .get(row.thread_id, sourceRevisionId) as AnchorHistoryRow | undefined

    const sameRevision = sourceRevisionId === current.section_revision_id
    const sourceAnchorJson = sameRevision
      ? row.anchor_json
      : (sourceHistory?.anchor_json ?? row.anchor_json)
    const sourceAnchorStatus = sameRevision
      ? row.anchor_status
      : (sourceHistory?.anchor_status ?? inferSourceStatus(row, source))
    const sourceHash = sourceHistory?.content_hash ?? source?.content_hash

    // Seed a durable representation of the anchor before changing its
    // revision pointer. For rows created before the history table existed,
    // this is the only copy of the old range we can preserve.
    result.historyRows += insertHistory(
      database,
      row.thread_id,
      sourceRevisionId,
      sourceHash,
      sourceAnchorJson,
      sourceAnchorStatus
    )

    const targetHistory = sameRevision
      ? undefined
      : (database
          .prepare(
            `SELECT h.revision_id, h.content_hash, h.anchor_json, h.anchor_status
             FROM manuscript_comment_anchor_history h
             JOIN section_revisions r ON r.section_revision_id = h.revision_id
             WHERE h.thread_id = ? AND h.content_hash = ?
             ${
               v2 === undefined
                 ? ''
                 : `AND r.revision_number >= coalesce((
                     SELECT relink.revision_number FROM manuscript_comment_events e
                     JOIN section_revisions relink ON relink.section_revision_id = e.section_revision_id
                     WHERE e.thread_id = h.thread_id AND e.type = 'anchor_rebased' AND e.actor = 'author'
                     ORDER BY e.rowid DESC LIMIT 1
                   ), 0)`
             }
             ORDER BY CASE WHEN h.revision_id = ? THEN 0 ELSE 1 END,
               ${v2 === undefined ? 'h.revision_id' : 'r.revision_number DESC'}
             LIMIT 1`
          )
          .get(row.thread_id, current.content_hash, current.section_revision_id) as
          | AnchorHistoryRow
          | undefined)

    let nextAnchorJson = sourceAnchorJson
    let nextStatus: 'attached' | 'orphaned' = sourceAnchorStatus
    let restored = false

    if (targetHistory !== undefined) {
      // A content hash is the identity of the complete canonical document.
      // Reusing an anchor from a matching historical document is therefore
      // safe even when the revision ID changed after undo/restore.
      nextAnchorJson = targetHistory.anchor_json
      nextStatus = targetHistory.anchor_status
      restored = !sameRevision && targetHistory.revision_id !== sourceRevisionId
    } else if (!sameRevision) {
      let mapped: CommentAnchorSegment[] | null = null
      if (sourceAnchorStatus === 'attached' && sourceHash !== undefined) {
        if (v2 !== undefined && sourceRevisionId === v2.before.revisionId) {
          mapped = mapFragments?.(parseSegments(sourceAnchorJson)) ?? null
        } else if (currentDocument !== null) {
          const sourceDocument = retainedDocument(source)
          if (sourceDocument !== null) {
            mapped = mapAnchor(sourceDocument, currentDocument, parseSegments(sourceAnchorJson))
          }
        }
      }
      if (mapped !== null) nextAnchorJson = JSON.stringify(mapped)
      nextStatus = mapped === null ? 'orphaned' : 'attached'
    }

    result.historyRows += insertHistory(
      database,
      row.thread_id,
      current.section_revision_id,
      current.content_hash,
      nextAnchorJson,
      nextStatus
    )

    const needsUpdate =
      row.anchor_revision_id !== current.section_revision_id ||
      row.current_revision_id !== current.section_revision_id ||
      row.anchor_status !== nextStatus ||
      row.anchor_json !== nextAnchorJson
    if (!needsUpdate) continue

    const updated = database
      .prepare(
        `UPDATE manuscript_comment_threads
         SET anchor_revision_id = ?, current_revision_id = ?, anchor_status = ?,
             anchor_json = ?, version = version + 1, updated_at = ?
         WHERE thread_id = ? AND version = ? AND deleted_at IS NULL`
      )
      .run(
        current.section_revision_id,
        current.section_revision_id,
        nextStatus,
        nextAnchorJson,
        now,
        row.thread_id,
        row.version
      )
    if (updated.changes !== 1) continue

    result.updated += 1
    if (nextStatus === 'attached') result.attached += 1
    else result.orphaned += 1
    if (restored) result.restored += 1
    insertAnchorEvent(database, {
      threadId: row.thread_id,
      type: nextStatus === 'attached' ? 'anchor_rebased' : 'anchor_orphaned',
      revisionId: current.section_revision_id,
      now,
      payload: {
        reason: restored ? 'historical_content_restored' : 'revision_update',
        fromRevisionId: sourceRevisionId,
        toRevisionId: current.section_revision_id
      }
    })
  }

  return result
}

function retainedDocument(row: SectionRevisionRow | undefined): BlockNoteDocument | null {
  if (
    row === undefined ||
    row.content_schema_version === TEX_SECTION_SCHEMA_VERSION ||
    row.content_body_retained !== 1
  ) {
    return null
  }
  return decodeStoredSectionContent(row.content_json, row.content_schema_version, row.section_id)
}

function inferSourceStatus(
  row: CommentThreadRow,
  source: SectionRevisionRow | undefined
): 'attached' | 'orphaned' {
  // The 0044 trigger marks a row orphaned as soon as the section pointer moves.
  // When its anchor still belongs to the prior revision, the prior state was
  // attached unless history already says it was explicitly orphaned.
  if (source !== undefined && source.section_revision_id !== row.current_revision_id) {
    return 'attached'
  }
  return row.anchor_status
}

function insertHistory(
  database: NativeDatabase,
  threadId: string,
  revisionId: string,
  contentHash: string | undefined,
  anchorJson: string,
  anchorStatus: 'attached' | 'orphaned'
): number {
  if (contentHash === undefined) return 0
  const result = database
    .prepare(
      `INSERT OR IGNORE INTO manuscript_comment_anchor_history
       (thread_id, revision_id, content_hash, anchor_json, anchor_status)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(threadId, revisionId, contentHash, anchorJson, anchorStatus)
  return result.changes
}

function insertAnchorEvent(
  database: NativeDatabase,
  input: {
    threadId: string
    type: 'anchor_rebased' | 'anchor_orphaned'
    revisionId: string
    now: string
    payload: object
  }
): void {
  database
    .prepare(
      `INSERT INTO manuscript_comment_events
       (event_id, thread_id, type, actor, section_revision_id, payload_json, created_at)
       VALUES (lower(hex(randomblob(16))), ?, ?, 'system', ?, ?, ?)`
    )
    .run(input.threadId, input.type, input.revisionId, JSON.stringify(input.payload), input.now)
}

function parseSegments(anchorJson: string): CommentAnchorSegment[] {
  return commentAnchorSegmentSchema.array().parse(JSON.parse(anchorJson))
}

function blockSnapshots(content: BlockNoteDocument): BlockSnapshot[] {
  const snapshots: BlockSnapshot[] = []
  const visit = (blocks: BlockNoteDocument): void => {
    for (const block of blocks) {
      const text = Array.isArray(block.content) ? blockNoteInlinePlainText(block.content) : ''
      snapshots.push({ id: block.id, text, order: snapshots.length })
      if (block.children.length > 0) visit(block.children)
    }
  }
  visit(content)
  return snapshots
}

function mapAnchor(
  oldDocument: BlockNoteDocument,
  newDocument: BlockNoteDocument,
  segments: CommentAnchorSegment[]
): CommentAnchorSegment[] | null {
  return anchorMapper(blockSnapshots(oldDocument), blockSnapshots(newDocument))(segments)
}

function fragmentMapper(before: V2Fragment[], after: V2Fragment[]) {
  const snapshots = (fragments: V2Fragment[]) =>
    fragments.map(({ fragmentId, source }, order) => ({ id: fragmentId, text: source, order }))
  return anchorMapper(snapshots(before), snapshots(after), true)
}

function anchorMapper(oldBlocks: BlockSnapshot[], newBlocks: BlockSnapshot[], v2 = false) {
  const oldById = new Map(oldBlocks.map((block) => [block.id, block]))
  const newById = new Map(newBlocks.map((block) => [block.id, block]))
  const relations = v2
    ? new Map<string, BlockRelation>()
    : buildBlockRelations(oldBlocks, newBlocks)
  const inspected = new Set<string>()
  return (segments: CommentAnchorSegment[]): CommentAnchorSegment[] | null => {
    const mapped: CommentAnchorSegment[] = []

    for (const segment of segments) {
      const oldBlock = oldById.get(segment.blockId)
      if (oldBlock === undefined || segment.to > oldBlock.text.length) return null
      const stable = newById.get(segment.blockId)
      if (v2 && stable?.text === oldBlock.text) {
        mapped.push(segment)
        continue
      }
      if (v2 && !inspected.has(segment.blockId)) {
        inspected.add(segment.blockId)
        const relation = buildBlockRelations(oldBlocks, newBlocks, [oldBlock], true).get(
          oldBlock.id
        )
        if (relation !== undefined) relations.set(oldBlock.id, relation)
      }
      const relation = relations.get(segment.blockId)
      if (relation === undefined) return null

      let mappedForSegment = 0
      if (relation.exact) {
        for (const target of relation.targets) {
          const from = Math.max(segment.from, target.oldFrom)
          const to = Math.min(segment.to, target.oldTo)
          if (from >= to) continue
          mapped.push({
            blockId: target.blockId,
            from: target.newFrom + (from - target.oldFrom),
            to: target.newFrom + (to - target.oldFrom)
          })
          mappedForSegment += 1
        }
        if (mappedForSegment === 0) return null
        continue
      }

      if (relation.targets.length !== 1) return null
      const target = relation.targets[0]
      if (target === undefined || target.blockId !== segment.blockId) return null
      const newBlock = newById.get(target.blockId)
      if (newBlock === undefined) return null
      const mappedRange = mapTextRange(oldBlock.text, newBlock.text, segment.from, segment.to)
      if (mappedRange === null) return null
      if (v2 && !hasUniqueRange(oldBlock.text, newBlock.text, segment, mappedRange)) return null
      mapped.push({ blockId: target.blockId, ...mappedRange })
      mappedForSegment += 1
    }

    if (mapped.length === 0 || (v2 && mapped.length > 100)) return null
    mapped.sort((left, right) => {
      const leftOrder = newById.get(left.blockId)?.order ?? Number.MAX_SAFE_INTEGER
      const rightOrder = newById.get(right.blockId)?.order ?? Number.MAX_SAFE_INTEGER
      return leftOrder - rightOrder || left.from - right.from
    })
    for (const segment of mapped) {
      const block = newById.get(segment.blockId)
      if (
        block === undefined ||
        segment.from < 0 ||
        segment.to <= segment.from ||
        segment.to > block.text.length ||
        (v2 &&
          (splitsSurrogatePair(block.text, segment.from) ||
            splitsSurrogatePair(block.text, segment.to)))
      ) {
        return null
      }
    }
    return mapped
  }
}

export function splitsSurrogatePair(source: string, offset: number): boolean {
  const left = source.charCodeAt(offset - 1)
  const right = source.charCodeAt(offset)
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff
}

function hasUniqueRange(
  before: string,
  after: string,
  original: { from: number; to: number },
  mapped: { from: number; to: number }
): boolean {
  // Compare alignments from both directions to catch ambiguous edit boundaries.
  const reverseUnits = (value: string) => value.split('').reverse().join('')
  const reverse = mapTextRange(
    reverseUnits(before),
    reverseUnits(after),
    before.length - original.to,
    before.length - original.from
  )
  return reverse?.from === after.length - mapped.to && reverse.to === after.length - mapped.from
}

function buildBlockRelations(
  oldBlocks: BlockSnapshot[],
  newBlocks: BlockSnapshot[],
  candidatesToMap = oldBlocks,
  v2 = false
): Map<string, BlockRelation> {
  const relations = new Map<string, BlockRelation>()
  const newById = new Map(newBlocks.map((block) => [block.id, block]))
  const oldById = v2 ? new Map(oldBlocks.map((block) => [block.id, block])) : undefined

  for (const oldBlock of candidatesToMap) {
    const stable = newById.get(oldBlock.id)
    // A block split into several new IDs is provable only when their complete
    // concatenation matches the old canonical block text. Prefer windows that
    // retain the stable ID, which also handles a normal editor split.
    if (v2 && stable === undefined && newBlocks.some((block) => block.text === oldBlock.text)) {
      continue
    }
    const splitCandidates = exactSplitCandidates(oldBlock, newBlocks, stable?.id).filter(
      ({ targets }) =>
        !v2 || targets.every(({ blockId }) => !oldById?.has(blockId) || blockId === stable?.id)
    )

    // A block merge is the inverse relation: a new block is exactly the
    // concatenation of a contiguous old window. Add the target slice for this
    // old block so each selected range can move into the merged block.
    const mergeCandidates = exactMergeCandidates(
      oldBlock,
      oldBlocks,
      newBlocks,
      stable?.id,
      v2 ? { oldById, newById } : undefined
    )

    const candidates = [...splitCandidates, ...mergeCandidates]
    if (candidates.length === 0 && stable !== undefined) {
      candidates.push({
        exact: false,
        targets: [
          {
            blockId: stable.id,
            oldFrom: 0,
            oldTo: oldBlock.text.length,
            newFrom: 0,
            newTo: stable.text.length
          }
        ]
      })
    }

    const unique = dedupeRelations(candidates)
    if (unique.length === 1) relations.set(oldBlock.id, unique[0] as BlockRelation)
  }
  return relations
}

function exactSplitCandidates(
  oldBlock: BlockSnapshot,
  newBlocks: BlockSnapshot[],
  stableId: string | undefined
): BlockRelation[] {
  const candidates: BlockRelation[] = []
  for (let start = 0; start < newBlocks.length; start += 1) {
    let joined = ''
    for (let end = start; end < Math.min(newBlocks.length, start + MAX_BLOCK_WINDOW); end += 1) {
      joined += newBlocks[end]?.text ?? ''
      if (joined.length > oldBlock.text.length) break
      if (joined !== oldBlock.text) continue
      const window = newBlocks.slice(start, end + 1)
      if (window.length <= 1) continue
      if (stableId !== undefined && !window.some((block) => block.id === stableId)) continue
      candidates.push({ exact: true, targets: exactTargetsForSplit(window) })
    }
  }
  return candidates
}

function exactTargetsForSplit(window: BlockSnapshot[]): BlockTarget[] {
  const targets: BlockTarget[] = []
  let offset = 0
  for (const block of window) {
    targets.push({
      blockId: block.id,
      oldFrom: offset,
      oldTo: offset + block.text.length,
      newFrom: 0,
      newTo: block.text.length
    })
    offset += block.text.length
  }
  return targets
}

function exactMergeCandidates(
  oldBlock: BlockSnapshot,
  oldBlocks: BlockSnapshot[],
  newBlocks: BlockSnapshot[],
  stableId: string | undefined,
  fragmentIds?: { oldById?: Map<string, BlockSnapshot>; newById: Map<string, BlockSnapshot> }
): BlockRelation[] {
  const oldIndex = oldBlock.order
  const candidates: BlockRelation[] = []
  for (const newBlock of newBlocks) {
    if (stableId !== undefined && newBlock.id !== stableId) continue
    if (fragmentIds?.oldById?.has(newBlock.id) && newBlock.id !== stableId) continue
    for (let start = Math.max(0, oldIndex - MAX_BLOCK_WINDOW + 1); start <= oldIndex; start += 1) {
      let joined = ''
      for (let end = start; end < Math.min(oldBlocks.length, start + MAX_BLOCK_WINDOW); end += 1) {
        const block = oldBlocks[end]
        if (block === undefined) continue
        joined += block.text
        if (joined.length > newBlock.text.length) break
        if (end < oldIndex || joined !== newBlock.text) continue
        if (end === start) continue
        const window = oldBlocks.slice(start, end + 1)
        if (!window.some((candidate) => candidate.id === oldBlock.id)) continue
        if (
          fragmentIds !== undefined &&
          window.some(({ id }) => id !== newBlock.id && fragmentIds.newById.has(id))
        )
          continue
        let newOffset = 0
        const target = window
          .map((candidate) => {
            const candidateTarget = {
              blockId: newBlock.id,
              oldFrom: 0,
              oldTo: candidate.text.length,
              newFrom: newOffset,
              newTo: newOffset + candidate.text.length
            }
            newOffset += candidate.text.length
            return { candidate, candidateTarget }
          })
          .find(({ candidate }) => candidate.id === oldBlock.id)?.candidateTarget
        if (target === undefined) continue
        candidates.push({ exact: true, targets: [target] })
      }
    }
  }
  return candidates
}

function dedupeRelations(candidates: BlockRelation[]): BlockRelation[] {
  const byValue = new Map<string, BlockRelation>()
  for (const candidate of candidates) {
    const key = JSON.stringify(candidate.targets)
    byValue.set(key, candidate)
  }
  return [...byValue.values()]
}

function mapTextRange(
  oldText: string,
  newText: string,
  from: number,
  to: number
): { from: number; to: number } | null {
  const quote = oldText.slice(from, to)
  if (quote.length === 0) return null
  if (
    oldText !== newText &&
    (countOccurrences(oldText, quote) > 1 || countOccurrences(newText, quote) > 1)
  )
    return null

  const chunks = diffText(oldText, newText)
  let outputFrom: number | undefined
  let outputTo: number | undefined
  let touched = false
  let removed = false

  for (const chunk of chunks) {
    if (chunk.type === 'unknown' && rangesOverlap(from, to, chunk.oldStart, chunk.oldEnd)) {
      return null
    }
    if (chunk.type === 'delete' && rangesOverlap(from, to, chunk.oldStart, chunk.oldEnd)) {
      removed = true
    }
    if (chunk.type === 'equal' && rangesOverlap(from, to, chunk.oldStart, chunk.oldEnd)) {
      const start = chunk.newStart + Math.max(from, chunk.oldStart) - chunk.oldStart
      const end = chunk.newStart + Math.min(to, chunk.oldEnd) - chunk.oldStart
      outputFrom = outputFrom === undefined ? start : Math.min(outputFrom, start)
      outputTo = outputTo === undefined ? end : Math.max(outputTo, end)
      touched = true
    }
  }

  for (const chunk of chunks) {
    if (chunk.type !== 'insert') continue
    const isInside = chunk.oldStart > from && chunk.oldStart < to
    const isReplacement = removed && chunk.oldStart >= from && chunk.oldStart <= to
    if (isInside || isReplacement) {
      outputFrom = outputFrom === undefined ? chunk.newStart : Math.min(outputFrom, chunk.newStart)
      outputTo = outputTo === undefined ? chunk.newEnd : Math.max(outputTo, chunk.newEnd)
      touched = true
    }
  }

  if (!touched || outputFrom === undefined || outputTo === undefined || outputTo <= outputFrom) {
    return null
  }
  if (
    removed &&
    !chunks.some(
      (chunk) =>
        chunk.type === 'insert' &&
        chunk.oldStart >= from &&
        chunk.oldStart <= to &&
        chunk.newEnd > chunk.newStart
    ) &&
    !chunks.some(
      (chunk) => chunk.type === 'equal' && rangesOverlap(from, to, chunk.oldStart, chunk.oldEnd)
    )
  ) {
    return null
  }
  return { from: outputFrom, to: outputTo }
}

function rangesOverlap(
  leftFrom: number,
  leftTo: number,
  rightFrom: number,
  rightTo: number
): boolean {
  return leftFrom < rightTo && rightFrom < leftTo
}

function countOccurrences(text: string, query: string): number {
  if (query.length === 0) return 0
  let count = 0
  for (let index = text.indexOf(query); index >= 0; index = text.indexOf(query, index + 1))
    count += 1
  return count
}

function diffText(oldText: string, newText: string): DiffChunk[] {
  let prefix = 0
  while (
    prefix < oldText.length &&
    prefix < newText.length &&
    oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)
  ) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < oldText.length - prefix &&
    suffix < newText.length - prefix &&
    oldText.charCodeAt(oldText.length - suffix - 1) ===
      newText.charCodeAt(newText.length - suffix - 1)
  ) {
    suffix += 1
  }

  const oldMiddle = oldText.slice(prefix, oldText.length - suffix)
  const newMiddle = newText.slice(prefix, newText.length - suffix)
  const raw: RawDiff[] = []
  if (prefix > 0) raw.push({ type: 'equal', oldLength: prefix, newLength: prefix })
  raw.push(...myersRawDiff(oldMiddle, newMiddle))
  if (suffix > 0) raw.push({ type: 'equal', oldLength: suffix, newLength: suffix })

  const chunks: DiffChunk[] = []
  let oldOffset = 0
  let newOffset = 0
  for (const item of mergeRawDiff(raw)) {
    chunks.push({
      type: item.type,
      oldStart: oldOffset,
      oldEnd: oldOffset + item.oldLength,
      newStart: newOffset,
      newEnd: newOffset + item.newLength
    })
    oldOffset += item.oldLength
    newOffset += item.newLength
  }
  return chunks
}

function myersRawDiff(oldText: string, newText: string): RawDiff[] {
  const oldLength = oldText.length
  const newLength = newText.length
  if (oldLength === 0 && newLength === 0) return []
  if (oldLength === 0) return [{ type: 'insert', oldLength: 0, newLength }]
  if (newLength === 0) return [{ type: 'delete', oldLength, newLength: 0 }]
  if (oldLength * newLength > MAX_DIFF_CELLS) {
    // A bounded fallback never guesses inside a large changed middle. Ranges
    // wholly before or after it can still be shifted safely by the known
    // prefix and suffix chunks in diffText.
    return [{ type: 'unknown', oldLength, newLength }]
  }

  const width = newLength + 1
  const lcs = new Uint32Array((oldLength + 1) * width)
  for (let oldIndex = oldLength - 1; oldIndex >= 0; oldIndex -= 1) {
    for (let newIndex = newLength - 1; newIndex >= 0; newIndex -= 1) {
      const index = oldIndex * width + newIndex
      if (oldText.charCodeAt(oldIndex) === newText.charCodeAt(newIndex)) {
        lcs[index] = lcs[(oldIndex + 1) * width + newIndex + 1] + 1
      } else {
        lcs[index] = Math.max(
          lcs[(oldIndex + 1) * width + newIndex],
          lcs[oldIndex * width + newIndex + 1]
        )
      }
    }
  }

  const raw: RawDiff[] = []
  let oldIndex = 0
  let newIndex = 0
  while (oldIndex < oldLength && newIndex < newLength) {
    if (oldText.charCodeAt(oldIndex) === newText.charCodeAt(newIndex)) {
      raw.push({ type: 'equal', oldLength: 1, newLength: 1 })
      oldIndex += 1
      newIndex += 1
    } else if (lcs[(oldIndex + 1) * width + newIndex] >= lcs[oldIndex * width + newIndex + 1]) {
      raw.push({ type: 'delete', oldLength: 1, newLength: 0 })
      oldIndex += 1
    } else {
      raw.push({ type: 'insert', oldLength: 0, newLength: 1 })
      newIndex += 1
    }
  }
  if (oldIndex < oldLength)
    raw.push({ type: 'delete', oldLength: oldLength - oldIndex, newLength: 0 })
  if (newIndex < newLength)
    raw.push({ type: 'insert', oldLength: 0, newLength: newLength - newIndex })
  return raw
}

function mergeRawDiff(items: RawDiff[]): RawDiff[] {
  const merged: RawDiff[] = []
  for (const item of items) {
    if (item.oldLength === 0 && item.newLength === 0) continue
    const previous = merged.at(-1)
    if (previous?.type === item.type) {
      previous.oldLength += item.oldLength
      previous.newLength += item.newLength
    } else {
      merged.push({ ...item })
    }
  }
  return merged
}
