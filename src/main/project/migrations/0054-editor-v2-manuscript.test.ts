import Database from 'better-sqlite3'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sha256 } from '../../../shared/hash'
import { PROJECT_SCHEMA_VERSION } from '../project-database'
import { PROJECT_DATABASE_RELATIVE_PATH } from '../project-paths'
import {
  legacyProject,
  listMigrationBackups,
  migrationTestManifest,
  openMigrationDatabase
} from './migration-test-harness'

const fixture = { fromVersion: 53, failureSql: 'CREATE TABLE section_drafts (conflict TEXT)' }
const date = migrationTestManifest.createdAt
const content = '[ { "type": "paragraph" } ]'
const hash = sha256(content)

async function populatedProject(fail = false) {
  const root = await legacyProject(fixture, fail)
  const native = new Database(join(root, PROJECT_DATABASE_RELATIVE_PATH))
  try {
    native.transaction(() => {
      native.exec(`
        INSERT INTO sections (
          section_id, manuscript_id, position, level, title, status, current_revision_id,
          created_at, updated_at
        ) SELECT 'root', manuscript_id, 0, 1, 'Root', 'drafting', 'head', '${date}', '${date}'
          FROM manuscripts WHERE is_primary = 1;
      `)
      const revision = native.prepare(`
        INSERT INTO section_revisions (
          section_revision_id, section_id, revision_number, source, content_json,
          content_schema_version, content_hash, prior_revision_id, word_count, character_count,
          count_algorithm_version, created_at
        ) VALUES (?, 'root', ?, 'manual', ?, ?, ?, ?, 0, 0, 2, ?)
      `)
      revision.run('original', 1, content, 4, hash, null, date)
      revision.run('head', 2, content, 5, hash, 'original', date)
      native.exec(`
        INSERT INTO manuscript_comment_threads (
          thread_id, section_id, status, anchor_status, quote, anchor_json, created_revision_id,
          current_revision_id, anchor_revision_id, created_at, updated_at
        ) VALUES ('thread', 'root', 'open', 'attached', 'quote', '[]', 'original', 'head',
                  'head', '${date}', '${date}');
        INSERT INTO manuscript_comment_messages (
          message_id, thread_id, author, body, created_at, updated_at
        ) VALUES ('reply', 'thread', 'author', 'Comment', '${date}', '${date}');
      `)
    })()
    return { root, expected: manuscriptRows(native) }
  } finally {
    native.close()
  }
}

function manuscriptRows(database: Database.Database) {
  return {
    sections: database.prepare('SELECT * FROM sections ORDER BY section_id').all(),
    revisions: database.prepare('SELECT * FROM section_revisions ORDER BY revision_number').all(),
    threads: database.prepare('SELECT * FROM manuscript_comment_threads').all(),
    messages: database.prepare('SELECT * FROM manuscript_comment_messages').all()
  }
}

describe('migration 0054 Editor V2 manuscript', () => {
  it('keeps V1 revision bytes and dependencies through a backed-up upgrade', async () => {
    const { root, expected } = await populatedProject()
    const database = await openMigrationDatabase(root)
    try {
      database.read((native) => {
        expect(native.pragma('user_version', { simple: true })).toBe(PROJECT_SCHEMA_VERSION)
        expect(native.pragma('foreign_key_check')).toEqual([])
        expect(native.pragma('integrity_check', { simple: true })).toBe('ok')
        expect(manuscriptRows(native)).toEqual(expected)
        expect(native.prepare('SELECT manuscript_format FROM project_meta').pluck().get()).toBe(
          'v1'
        )
        expect(native.prepare('SELECT * FROM section_drafts').all()).toEqual([])
        expect(() =>
          native
            .prepare(
              "UPDATE section_revisions SET content_schema_version = 6 WHERE section_revision_id = 'head'"
            )
            .run()
        ).toThrow('Section revision does not match the project manuscript format')
      })
    } finally {
      database.close()
    }

    const [backupName] = await listMigrationBackups(root)
    const backup = new Database(join(root, '.writellm', 'backups', backupName), { readonly: true })
    try {
      expect(backup.pragma('user_version', { simple: true })).toBe(53)
      expect(backup.pragma('integrity_check', { simple: true })).toBe('ok')
      expect(manuscriptRows(backup)).toEqual(expected)
    } finally {
      backup.close()
    }
  })

  it('rolls back the rebuild and keeps the backup if a later migration step fails', async () => {
    const { root, expected } = await populatedProject(true)
    await expect(openMigrationDatabase(root)).rejects.toThrow()
    expect(await listMigrationBackups(root)).toHaveLength(1)
    const database = new Database(join(root, PROJECT_DATABASE_RELATIVE_PATH), { readonly: true })
    try {
      expect(database.pragma('user_version', { simple: true })).toBe(53)
      expect(database.pragma('integrity_check', { simple: true })).toBe('ok')
      expect(database.pragma('foreign_key_check')).toEqual([])
      expect(manuscriptRows(database)).toEqual(expected)
    } finally {
      database.close()
    }
  })
})
