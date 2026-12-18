import Database from 'better-sqlite3'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_MANUSCRIPT_LAYOUT } from '../../../shared/contracts/manuscript-layout'
import { readManuscriptLayout, updateManuscriptLayout } from '../../manuscript/manuscript-layout'
import type { ProjectContext } from '../project-context'
import { PROJECT_DATABASE_RELATIVE_PATH } from '../project-paths'
import {
  legacyProject,
  listMigrationBackups,
  migrationTestManifest,
  openMigrationDatabase
} from './migration-test-harness'

const fixture = {
  fromVersion: 54,
  failureSql: 'ALTER TABLE project_meta ADD COLUMN manuscript_layout_json TEXT'
}

describe('migration 0055 manuscript layout', () => {
  it('backs up existing metadata, supplies defaults, and persists the project layout', async () => {
    const root = await legacyProject(fixture)
    const database = await openMigrationDatabase(root)
    const layout = {
      pageSize: 'letter',
      margins: 'compact',
      includeTableOfContents: true,
      includeReferences: false
    } as const
    try {
      const context = { database } as ProjectContext
      expect(readManuscriptLayout(context)).toEqual(DEFAULT_MANUSCRIPT_LAYOUT)
      expect(updateManuscriptLayout(context, layout)).toEqual(layout)
      database.read((db) => {
        expect(db.pragma('user_version', { simple: true })).toBe(55)
        expect(db.pragma('foreign_key_check')).toEqual([])
        expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
      })
    } finally {
      database.close()
    }

    const reopened = await openMigrationDatabase(root)
    try {
      expect(readManuscriptLayout({ database: reopened } as ProjectContext)).toEqual(layout)
    } finally {
      reopened.close()
    }
    const [backupName] = await listMigrationBackups(root)
    const backup = new Database(join(root, '.writellm', 'backups', backupName), { readonly: true })
    try {
      expect(backup.pragma('user_version', { simple: true })).toBe(54)
      expect(backup.prepare('SELECT * FROM project_meta').get()).toMatchObject({
        project_id: migrationTestManifest.projectId,
        manuscript_format: 'v1'
      })
      expect(backup.prepare('SELECT * FROM project_meta').get()).not.toHaveProperty(
        'manuscript_layout_json'
      )
    } finally {
      backup.close()
    }
  })

  it('rejects invalid layout shapes at the SQLite boundary', async () => {
    const root = await legacyProject(fixture)
    const database = await openMigrationDatabase(root)
    try {
      database.immediate((db) => {
        const update = db.prepare('UPDATE project_meta SET manuscript_layout_json = ?')
        for (const invalid of [
          '{',
          '{}',
          '[]',
          JSON.stringify({ ...DEFAULT_MANUSCRIPT_LAYOUT, pageSize: 'legal' }),
          JSON.stringify({ ...DEFAULT_MANUSCRIPT_LAYOUT, margins: 'custom' }),
          JSON.stringify({ ...DEFAULT_MANUSCRIPT_LAYOUT, includeReferences: 1 }),
          JSON.stringify({ ...DEFAULT_MANUSCRIPT_LAYOUT, includeTableOfContents: 'false' }),
          JSON.stringify({ ...DEFAULT_MANUSCRIPT_LAYOUT, extra: true })
        ]) {
          expect(() => update.run(invalid)).toThrow()
        }
        expect(db.prepare('SELECT manuscript_layout_json FROM project_meta').pluck().get()).toBe(
          null
        )
      })
    } finally {
      database.close()
    }
  })

  it('keeps the original and a backup at schema 54 if migration fails', async () => {
    const root = await legacyProject(fixture, true)
    await expect(openMigrationDatabase(root)).rejects.toThrow()
    const [backup] = await listMigrationBackups(root)
    for (const file of [
      join(root, PROJECT_DATABASE_RELATIVE_PATH),
      join(root, '.writellm', 'backups', backup)
    ]) {
      const db = new Database(file, { readonly: true })
      try {
        expect(db.pragma('user_version', { simple: true })).toBe(54)
        expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
      } finally {
        db.close()
      }
    }
  })
})
