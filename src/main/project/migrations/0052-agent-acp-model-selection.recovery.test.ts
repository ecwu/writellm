import Database from 'better-sqlite3'
import { PROJECT_SCHEMA_VERSION } from '../project-database'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createService, FakeAgentRuntime } from '../../agent/session-service.test-support'
import {
  legacyProject,
  listMigrationBackups,
  migrationRecoveryFixtures,
  openMigrationDatabase
} from './migration-test-harness'

describe('migration 0052 ACP model selection recovery', () => {
  it('creates a verified pre-migration backup and leaves existing conversations empty', async () => {
    const root = await legacyProject(migrationRecoveryFixtures.acpModelSelection)
    const database = await openMigrationDatabase(root)
    expect(database.immediate((db) => db.pragma('user_version', { simple: true }))).toBe(
      PROJECT_SCHEMA_VERSION
    )
    expect(database.immediate((db) => db.pragma('integrity_check', { simple: true }))).toBe('ok')
    expect(database.immediate((db) => db.pragma('foreign_key_check'))).toEqual([])
    const [session] = createService(database, new FakeAgentRuntime()).listSessions()
    expect(session).toMatchObject({ title: 'Preserved conversation', harness: { type: 'pi' } })
    expect(
      database.immediate((db) =>
        db.prepare('SELECT acp_model_selections_json FROM agent_sessions').pluck().get()
      )
    ).toBe('{}')
    const names = await listMigrationBackups(root)
    expect(names.length > 0).toBe(true)
    const backup = new Database(join(root, '.writellm', 'backups', names[0] ?? ''), {
      readonly: true
    })
    expect(backup.pragma('user_version', { simple: true })).toBe(51)
    expect(backup.pragma('integrity_check', { simple: true })).toBe('ok')
    backup.close()
    database.close()
  })

  it('retains the original and a recoverable backup when the selection migration fails', async () => {
    const root = await legacyProject(migrationRecoveryFixtures.acpModelSelection, true)
    await expect(openMigrationDatabase(root)).rejects.toThrow()
    const original = new Database(join(root, '.writellm', 'project.sqlite'), { readonly: true })
    expect(original.pragma('user_version', { simple: true })).toBe(51)
    expect(original.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(original.prepare('SELECT title FROM agent_sessions').pluck().get()).toBe(
      'Preserved conversation'
    )
    original.close()
    expect((await listMigrationBackups(root)).length > 0).toBe(true)
  })
})
