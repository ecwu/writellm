import type Database from 'better-sqlite3'

const MANUAL_AUTOSAVE_BODY_LIMIT = 20
const IMPORT_BODY_LIMIT = 5

const protectV2Dependencies = `AND (
  content_schema_version <> 6 OR (
    NOT EXISTS (
      SELECT 1 FROM section_drafts draft
      WHERE draft.base_revision_id = section_revisions.section_revision_id
    ) AND NOT EXISTS (
      SELECT 1 FROM sections section
      JOIN section_revisions head ON head.section_revision_id = section.current_revision_id
      WHERE section.section_id = section_revisions.section_id
        AND head.prior_revision_id = section_revisions.section_revision_id
    )
  )
)`

export function pruneSectionRevisionBodies(database: Database.Database, sectionId: string): void {
  database
    .prepare(
      `UPDATE section_revisions SET content_json = '[]', content_body_retained = 0
       WHERE section_revision_id IN (
         SELECT section_revision_id FROM section_revisions
         WHERE section_id = ? AND content_body_retained = 1
           AND section_revision_id <> (SELECT current_revision_id FROM sections WHERE section_id = ?)
           AND source_class = 'manual_autosave'
           ${protectV2Dependencies}
           AND NOT EXISTS (
             SELECT 1 FROM section_revisions AS agent_revision
             WHERE agent_revision.source_class = 'agent_accepted'
               AND agent_revision.prior_revision_id = section_revisions.section_revision_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM section_revisions AS checkpoint_revision
             WHERE checkpoint_revision.source_class = 'manual_checkpoint'
               AND checkpoint_revision.content_body_retained = 1
               AND checkpoint_revision.prior_revision_id = section_revisions.section_revision_id
               AND checkpoint_revision.section_revision_id =
                 (SELECT current_revision_id FROM sections WHERE section_id = ?)
           )
           AND NOT EXISTS (
             SELECT 1 FROM mutation_proposals AS pending_proposal
             WHERE pending_proposal.kind IN ('section_patch', 'generated_image_insert')
               AND pending_proposal.status IN ('pending', 'generating')
               AND pending_proposal.base_revision_id = section_revisions.section_revision_id
           )
         ORDER BY revision_number DESC LIMIT -1 OFFSET ?
       )`
    )
    .run(sectionId, sectionId, sectionId, MANUAL_AUTOSAVE_BODY_LIMIT)

  // Manual checkpoints: older than 30 days drop entirely; 24h-30d compact to the
  // newest per day; sub-24h compact to the newest per hour bucket. The current
  // revision and direct parents of retained accepted-agent/manual-checkpoint revisions are
  // always retained.
  database
    .prepare(
      `UPDATE section_revisions SET content_json = '[]', content_body_retained = 0
       WHERE section_id = ? AND content_body_retained = 1
         AND section_revision_id <> (SELECT current_revision_id FROM sections WHERE section_id = ?)
         AND source_class = 'manual_checkpoint'
         ${protectV2Dependencies}
         AND NOT EXISTS (
           SELECT 1 FROM section_revisions AS agent_revision
             WHERE agent_revision.source_class = 'agent_accepted'
               AND agent_revision.prior_revision_id = section_revisions.section_revision_id
         )
         AND NOT EXISTS (
           SELECT 1 FROM section_revisions AS checkpoint_revision
             WHERE checkpoint_revision.source_class = 'manual_checkpoint'
               AND checkpoint_revision.content_body_retained = 1
               AND checkpoint_revision.prior_revision_id = section_revisions.section_revision_id
               AND checkpoint_revision.section_revision_id =
                 (SELECT current_revision_id FROM sections WHERE section_id = ?)
         )
         AND NOT EXISTS (
           SELECT 1 FROM mutation_proposals AS pending_proposal
           WHERE pending_proposal.kind IN ('section_patch', 'generated_image_insert')
             AND pending_proposal.status IN ('pending', 'generating')
             AND pending_proposal.base_revision_id = section_revisions.section_revision_id
         )
         AND (
           julianday(created_at) < julianday('now', '-30 days')
           OR (
             julianday(created_at) < julianday('now', '-24 hours')
             AND EXISTS (
               SELECT 1 FROM section_revisions AS newer
               WHERE newer.section_id = section_revisions.section_id
                 AND newer.source_class = 'manual_checkpoint'
                 AND newer.created_at > section_revisions.created_at
                 AND date(newer.created_at) = date(section_revisions.created_at)
             )
           )
           OR (
             julianday(created_at) >= julianday('now', '-24 hours')
             AND EXISTS (
               SELECT 1 FROM section_revisions AS newer
               WHERE newer.section_id = section_revisions.section_id
                 AND newer.source_class = 'manual_checkpoint'
                 AND newer.created_at > section_revisions.created_at
                 AND strftime('%Y-%m-%dT%H', newer.created_at) =
                     strftime('%Y-%m-%dT%H', section_revisions.created_at)
             )
           )
         )`
    )
    .run(sectionId, sectionId, sectionId)

  // Import-class bodies: retain only the latest IMPORT_BODY_LIMIT per section, counting
  // the current revision in the ranking; the outer guard keeps it regardless.
  database
    .prepare(
      `UPDATE section_revisions SET content_json = '[]', content_body_retained = 0
       WHERE section_revision_id <> (SELECT current_revision_id FROM sections WHERE section_id = ?)
         AND section_revision_id IN (
         SELECT section_revision_id FROM section_revisions
         WHERE section_id = ? AND content_body_retained = 1
           AND source_class = 'import'
           ${protectV2Dependencies}
           AND NOT EXISTS (
             SELECT 1 FROM section_revisions AS agent_revision
             WHERE agent_revision.source_class = 'agent_accepted'
               AND agent_revision.prior_revision_id = section_revisions.section_revision_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM mutation_proposals AS pending_proposal
             WHERE pending_proposal.kind IN ('section_patch', 'generated_image_insert')
               AND pending_proposal.status IN ('pending', 'generating')
               AND pending_proposal.base_revision_id = section_revisions.section_revision_id
           )
         ORDER BY revision_number DESC LIMIT -1 OFFSET ?
       )`
    )
    .run(sectionId, sectionId, IMPORT_BODY_LIMIT)

  database
    .prepare(
      `DELETE FROM section_revision_assets
       WHERE section_revision_id IN (
         SELECT section_revision_id FROM section_revisions
         WHERE section_id = ? AND content_body_retained = 0
       )`
    )
    .run(sectionId)
}
