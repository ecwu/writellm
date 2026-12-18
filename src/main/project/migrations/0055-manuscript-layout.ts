import type { DatabaseMigration } from '../../db/migrations'

export const migration0055: DatabaseMigration = {
  version: 55,
  name: '0055-manuscript-layout',
  checksum: 'sha256:856cb38a23fffb1ec050129c20ac324fdef1d9d5703c256d18ed60d4881d4079',
  up(database) {
    database.exec(`ALTER TABLE project_meta ADD COLUMN manuscript_layout_json TEXT DEFAULT NULL
      CHECK (manuscript_layout_json IS NULL OR COALESCE((
        json_valid(manuscript_layout_json)
        AND json_extract(manuscript_layout_json, '$.pageSize') IN ('A4', 'letter')
        AND json_extract(manuscript_layout_json, '$.margins') IN ('standard', 'compact', 'wide')
        AND json_type(manuscript_layout_json, '$.includeTableOfContents') IN ('true', 'false')
        AND json_type(manuscript_layout_json, '$.includeReferences') IN ('true', 'false')
        AND json_remove(manuscript_layout_json, '$.pageSize', '$.margins',
          '$.includeTableOfContents', '$.includeReferences') = '{}'
      ), 0))`)
    if ((database.pragma('foreign_key_check') as unknown[]).length)
      throw new Error('Manuscript layout foreign key check failed')
    if (database.pragma('integrity_check', { simple: true }) !== 'ok')
      throw new Error('Manuscript layout integrity check failed')
  }
}
