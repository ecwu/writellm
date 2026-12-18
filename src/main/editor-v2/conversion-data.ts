import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { Selectable } from 'kysely'
import { z } from 'zod'
import type { V2Fragment } from '../../shared/contracts/editor-v2'
import { commentAnchorSegmentSchema } from '../../shared/contracts/manuscript-comments'
import { sha256 } from '../../shared/hash'
import { decodeStoredSectionContent } from '../manuscript/content'
import { SectionRepository } from '../manuscript/section-repository'
import type { SectionRevisionTable, SectionTable } from '../project/database-types'
import { ConversionBlocked, convertBlocks } from './conversion-source'

export { ConversionBlocked } from './conversion-source'

const completedParses = `
  SELECT parse_revision_id FROM parse_revisions
   WHERE state = 'raw_published'
     AND knowledge_item_id IN (SELECT knowledge_item_id FROM knowledge_items WHERE state = 'stored')
`

const retainedRows = {
  manuscripts: '1',
  manuscript_briefs: `version = (
    SELECT max(current.version) FROM manuscript_briefs current
    WHERE current.manuscript_id = manuscript_briefs.manuscript_id
  )`,
  sections: `deleted_at IS NULL OR section_id IN (
    SELECT section_id FROM manuscript_comment_threads WHERE deleted_at IS NULL
  )`,
  knowledge_items: "state = 'stored'",
  file_records:
    "file_record_id IN (SELECT file_record_id FROM knowledge_items WHERE state = 'stored')",
  parse_revisions: `parse_revision_id IN (${completedParses})`,
  parse_tasks: `parse_task_id IN (
    SELECT parse_task_id FROM parse_revisions WHERE parse_revision_id IN (${completedParses})
  )`,
  normalization_runs: `state = 'published' AND parse_revision_id IN (${completedParses})`,
  active_parse_revisions: '1',
  reference_items: '1',
  reference_creators: '1',
  knowledge_reference_links: '1',
  reference_settings: '1',
  manuscript_comment_threads: 'deleted_at IS NULL',
  manuscript_comment_messages: `deleted_at IS NULL AND thread_id IN (
    SELECT thread_id FROM manuscript_comment_threads WHERE deleted_at IS NULL
  )`
} as const

const excludedCounts = [
  [
    'section_revisions',
    'Earlier manuscript revisions',
    `section_revision_id NOT IN (
    SELECT current_revision_id FROM sections WHERE deleted_at IS NULL
  )`
  ],
  ['agent_sessions', 'Agent conversations', '1'],
  ['manuscript_briefs', 'Earlier Brief versions', `NOT (${retainedRows.manuscript_briefs})`],
  ['mutation_proposals', 'Pending proposals', "status = 'pending'"],
  ['jobs', 'Project jobs', '1'],
  ['reference_import_bindings', 'External bibliography connections', '1'],
  ['knowledge_items', 'Unfinished knowledge imports', "state <> 'stored'"]
] as const

type Anchor = z.infer<typeof commentAnchorSegmentSchema>
interface Comment {
  thread_id: string
  section_id: string
  quote: string
  anchor_json: string
  anchor_status: string
  anchor_revision_id: string | null
  created_revision_id: string
}

interface ConvertedSection {
  row: SectionTable
  blocks: ReturnType<typeof convertBlocks>['blocks']
  figures: Set<string>
}

export interface ConversionData {
  sections: ConvertedSection[]
  assetIds: Set<string>
  comments: Map<string, { anchorJson: string; segments?: Anchor[] }>
  losses: string[]
  summary: string[]
  materialDigest: string
}

export function planConversion(db: Database.Database): ConversionData {
  const format = db.prepare('SELECT manuscript_format FROM project_meta').pluck().get()
  if (format !== 'v1') throw new ConversionBlocked('Select a V1 project to convert.')
  const referenceKeys = new Set(
    db.prepare('SELECT citation_key FROM reference_items').pluck().all() as string[]
  )
  const sourceSections = db
    .prepare(`
    SELECT * FROM sections WHERE ${retainedRows.sections}
    ORDER BY manuscript_id, parent_section_id, position, section_id
  `)
    .all() as SectionTable[]
  const activeSectionIds = new Set(
    sourceSections.filter((row) => row.deleted_at === null).map((row) => row.section_id)
  )
  const losses: string[] = []
  const assetIds = new Set<string>()
  const readRevision = db.prepare('SELECT * FROM section_revisions WHERE section_revision_id = ?')
  const sections = sourceSections.map((row, index) => {
    if (row.deleted_at !== null) return { row, blocks: [], figures: new Set<string>() }
    const label = `Section ${index + 1} (${row.title})`
    const revision = readRevision.get(row.current_revision_id) as
      | Selectable<SectionRevisionTable>
      | undefined
    if (
      !revision ||
      revision.section_id !== row.section_id ||
      revision.content_body_retained !== 1 ||
      revision.content_schema_version < 1 ||
      revision.content_schema_version > 5 ||
      sha256(revision.content_json) !== revision.content_hash ||
      (row.parent_section_id !== null && !activeSectionIds.has(row.parent_section_id))
    ) {
      throw new ConversionBlocked(`${label}: current text or outline is incomplete.`)
    }
    const document = decodeStoredSectionContent(
      revision.content_json,
      revision.content_schema_version,
      row.section_id
    )
    const projected = convertBlocks(document, label, referenceKeys)
    for (const id of projected.figures) assetIds.add(id)
    losses.push(...projected.losses)
    return { row, blocks: projected.blocks, figures: projected.figures }
  })

  const bySection = new Map(sections.map((section) => [section.row.section_id, section]))
  const comments = new Map<string, { anchorJson: string; segments?: Anchor[] }>()
  const sourceComments = db
    .prepare(`
    SELECT * FROM manuscript_comment_threads WHERE deleted_at IS NULL ORDER BY thread_id
  `)
    .all() as Comment[]
  let orphaned = 0
  for (const comment of sourceComments) {
    const section = bySection.get(comment.section_id)
    const segments = section ? mapCommentSegments(section, comment) : undefined
    if (segments === undefined) orphaned += 1
    comments.set(comment.thread_id, { anchorJson: comment.anchor_json, segments })
  }
  if (orphaned === 1) losses.push('One comment anchor needs relinking.')
  else if (orphaned > 1) losses.push(`${orphaned} comment anchors need relinking.`)
  for (const [table, message, where] of excludedCounts) {
    const count = countRows(db, table, where)
    if (count > 0) losses.push(`${message} stay in the original (${count}).`)
  }
  const unusedAssets =
    countRows(db, 'manuscript_assets', "deletion_state = 'active'") - assetIds.size
  if (unusedAssets > 0)
    losses.push(`Unused manuscript assets stay in the original (${unusedAssets}).`)

  const summary = [
    `Sections: ${activeSectionIds.size}`,
    `References: ${referenceKeys.size}`,
    `Knowledge sources: ${countRows(db, 'knowledge_items', retainedRows.knowledge_items)}`,
    `Manuscript assets: ${assetIds.size}`,
    `Comment threads: ${sourceComments.length}`,
    `Comment messages: ${countRows(db, 'manuscript_comment_messages', retainedRows.manuscript_comment_messages)}`
  ]
  const retained = Object.entries(retainedRows).map(([table, where]) =>
    digestRows(db, table, where)
  )
  const materialDigest = sha256(
    JSON.stringify([retained, sections, [...assetIds], losses, summary])
  )
  return { sections, assetIds, comments, losses, summary, materialDigest }
}

function mapCommentSegments(section: ConvertedSection, comment: Comment): Anchor[] | undefined {
  if (
    comment.anchor_status !== 'attached' ||
    (comment.anchor_revision_id ?? comment.created_revision_id) !== section.row.current_revision_id
  )
    return undefined

  const segments = z
    .array(commentAnchorSegmentSchema)
    .min(1)
    .max(100)
    .parse(JSON.parse(comment.anchor_json))
  const blocks = new Map(section.blocks.map((block) => [block.id, block.anchorText]))
  if (
    segments.every(({ blockId, from, to }) => {
      const text = blocks.get(blockId)
      return text !== undefined && from < text.length && to <= text.length
    })
  )
    return segments
  return undefined
}

function countRows(db: Database.Database, table: string, where: string): number {
  return db.prepare(`SELECT count(*) FROM ${table} WHERE ${where}`).pluck().get() as number
}

function digestRows(db: Database.Database, table: string, where: string): string {
  const rows = db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all()
  return sha256(JSON.stringify(rows.map((row) => JSON.stringify(row)).sort()))
}

function identifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

export function rewriteConversionDatabase(
  db: Database.Database,
  plan: ConversionData,
  sourceProjectId: string,
  projectId: string,
  now: string
): void {
  // Retained project-local entities keep their IDs. New revision and fragment IDs
  // are scoped to this copy. The fresh project ID separates both histories.
  const tableNames = db
    .prepare(`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
  `)
    .pluck()
    .all() as string[]
  const keepTables = new Set([
    ...Object.keys(retainedRows),
    'schema_migrations',
    'schema_manifest',
    'project_meta',
    'manuscript_assets'
  ])
  const preservedMaterial = Object.entries(retainedRows).filter(
    ([table]) =>
      ![
        'manuscripts',
        'sections',
        'manuscript_comment_threads',
        'manuscript_comment_messages',
        'parse_tasks'
      ].includes(table)
  )
  const materialBefore = preservedMaterial.map(([table, where]) => digestRows(db, table, where))
  db.pragma('foreign_keys = ON')
  db.transaction(() => {
    db.pragma('defer_foreign_keys = ON')
    db.pragma('secure_delete = ON')
    if (
      db
        .prepare(`
      UPDATE project_meta SET project_id = ?, manuscript_format = 'v2', created_at = ?, updated_at = ?
      WHERE singleton_id = 1 AND project_id = ? AND manuscript_format = 'v1'
    `)
        .run(projectId, now, now, sourceProjectId).changes !== 1
    ) {
      throw new Error('Conversion source identity changed')
    }
    db.prepare('UPDATE manuscripts SET project_id = ? WHERE project_id = ?').run(
      projectId,
      sourceProjectId
    )

    // Remove transient authorities before removing the old revision bodies.
    for (const name of tableNames) {
      if (!keepTables.has(name) && name !== 'section_revisions') {
        db.exec(`DELETE FROM ${identifier(name)}`)
      }
    }
    for (const [table, where] of Object.entries(retainedRows)) {
      if (table !== 'sections') db.exec(`DELETE FROM ${table} WHERE NOT (${where})`)
    }
    // A deleted section with a surviving thread is retained as a shell for relinking.
    db.exec(`
      UPDATE sections SET parent_section_id = NULL WHERE deleted_at IS NOT NULL;
      DELETE FROM sections WHERE NOT (${retainedRows.sections});
      UPDATE section_revisions SET prior_revision_id = NULL;
      DELETE FROM section_revisions;
      UPDATE manuscript_comment_messages
      SET agent_session_id = NULL, agent_run_id = NULL, operation_id = NULL;
      UPDATE manuscript_assets
      SET agent_run_id = NULL, model_request_id = NULL, agent_tool_call_id = NULL,
          generation_request_json = NULL;
      UPDATE parse_tasks
      SET remote_task_id = NULL, trace_id = NULL;
    `)
    const removeAsset = db.prepare('DELETE FROM manuscript_assets WHERE asset_id = ?')
    for (const id of db
      .prepare('SELECT asset_id FROM manuscript_assets')
      .pluck()
      .all() as string[]) {
      if (!plan.assetIds.has(id)) removeAsset.run(id)
    }

    const updateSection = db.prepare(`
      UPDATE sections SET current_revision_id = ? WHERE section_id = ?
    `)
    const updateComment = db.prepare(`
      UPDATE manuscript_comment_threads
         SET created_revision_id = @revision, current_revision_id = @revision,
             anchor_revision_id = @revision,
             resolved_revision_id = CASE WHEN resolved_revision_id IS NULL THEN NULL ELSE @revision END,
             anchor_status = @status, anchor_json = @anchor
       WHERE thread_id = @id AND section_id = @section
    `)
    for (const { row, blocks, figures } of plan.sections) {
      const byBlock = new Map<string, string>()
      const fragments: V2Fragment[] = []
      for (const { id, source } of blocks) {
        if (!source) continue
        const fragmentId = randomUUID()
        byBlock.set(id, fragmentId)
        fragments.push({ fragmentId, source })
      }
      const revisionId = randomUUID()
      SectionRepository.insertRevision(db, {
        sectionId: row.section_id,
        revisionId,
        revisionNumber: 1,
        priorRevisionId: null,
        source: 'import',
        sourceClass: 'import',
        fragments,
        createdAt: now,
        agentRunId: null,
        agentToolCallId: null,
        agentProposalId: null
      })
      const recordedAssets = db
        .prepare(`
        SELECT asset_id FROM section_revision_assets WHERE section_revision_id = ?
      `)
        .pluck()
        .all(revisionId) as string[]
      if (recordedAssets.length !== figures.size || recordedAssets.some((id) => !figures.has(id))) {
        throw new Error('Converted revision asset inventory changed')
      }
      if (updateSection.run(revisionId, row.section_id).changes !== 1) {
        throw new Error('Converted outline is incomplete')
      }
      const threadIds = db
        .prepare(`
        SELECT thread_id FROM manuscript_comment_threads WHERE section_id = ?
      `)
        .pluck()
        .all(row.section_id) as string[]
      for (const id of threadIds) {
        const comment = plan.comments.get(id)
        if (!comment) throw new Error('Converted comment inventory changed')
        const segments = comment.segments?.map((segment) => {
          const fragmentId = byBlock.get(segment.blockId)
          if (!fragmentId) throw new Error('Converted comment fragment is missing')
          return { ...segment, blockId: fragmentId }
        })
        updateComment.run({
          id,
          section: row.section_id,
          revision: revisionId,
          status: segments ? 'attached' : 'orphaned',
          anchor: segments ? JSON.stringify(segments) : comment.anchorJson
        })
      }
    }

    for (const [index, [table]] of preservedMaterial.entries()) {
      if (digestRows(db, table, '1') !== materialBefore[index]) {
        throw new Error('Converted project material changed')
      }
    }
    if (countRows(db, 'manuscript_comment_threads', '1') !== plan.comments.size) {
      throw new Error('Converted comment inventory changed')
    }
  })()
  db.exec('VACUUM')
}
