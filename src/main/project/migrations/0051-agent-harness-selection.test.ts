import Database from 'better-sqlite3'
import pino from 'pino'
import { describe, expect, it } from 'vitest'
import { migrateDatabase } from '../../db/migrations'
import { projectMigrations } from '.'
import { migration0051 } from './0051-agent-harness-selection'

const NOW = '2026-09-01T00:00:00.000Z'

interface ColumnInfo {
  name: string
  notnull: number
  dflt_value: string | null
}

function columnInfo(database: Database.Database, table: 'agent_sessions' | 'agent_runs') {
  return database.prepare(`PRAGMA table_info(${table})`).all() as ColumnInfo[]
}

function insertLegacyConversation(database: Database.Database): void {
  database
    .prepare(
      `INSERT INTO agent_sessions (
         agent_session_id, title, pi_runtime_version, event_schema_version, created_at, updated_at
       ) VALUES ('session-1', 'Existing conversation', '0.80.10', 3, ?, ?)`
    )
    .run(NOW, NOW)
  database
    .prepare(
      `INSERT INTO agent_runs (
         agent_run_id, agent_session_id, status, provider_id, model_id,
         provider_fingerprint, model_fingerprint, editor_context_json,
         started_at, created_at, updated_at
       ) VALUES ('run-1', 'session-1', 'running', 'provider-1', 'model-1', ?, ?, '{}', ?, ?, ?)`
    )
    .run('a'.repeat(64), 'b'.repeat(64), NOW, NOW, NOW)
}

function openVersion50Database(): Database.Database {
  const database = new Database(':memory:')
  database.pragma('foreign_keys = ON')
  migrateDatabase(database, {
    applicationVersion: 'test',
    databaseRole: 'project',
    migrations: projectMigrations.slice(0, 50),
    log: pino({ level: 'silent' })
  })
  return database
}

describe('migration 0051 Agent harness selection', () => {
  it('preserves existing conversations and runs as Pi and validates ACP selection', () => {
    const database = openVersion50Database()
    insertLegacyConversation(database)

    migrateDatabase(database, {
      applicationVersion: 'test',
      databaseRole: 'project',
      migrations: [...projectMigrations.slice(0, 50), migration0051],
      log: pino({ level: 'silent' })
    })

    expect(database.pragma('user_version', { simple: true })).toBe(51)
    expect(
      database.prepare('SELECT name, checksum FROM schema_migrations WHERE version = 51').get()
    ).toEqual({ name: '0051-agent-harness-selection', checksum: migration0051.checksum })
    expect(
      database
        .prepare(
          'SELECT harness_type, harness_agent, acp_session_id FROM agent_sessions WHERE agent_session_id = ?'
        )
        .get('session-1')
    ).toEqual({ harness_type: 'pi', harness_agent: null, acp_session_id: null })
    expect(
      database
        .prepare('SELECT harness_type, harness_agent FROM agent_runs WHERE agent_run_id = ?')
        .get('run-1')
    ).toEqual({ harness_type: 'pi', harness_agent: null })
    expect(
      database
        .prepare('SELECT title FROM agent_sessions WHERE agent_session_id = ?')
        .pluck()
        .get('session-1')
    ).toBe('Existing conversation')

    const sessionColumns = new Map(
      columnInfo(database, 'agent_sessions').map((column) => [column.name, column])
    )
    expect(sessionColumns.get('harness_type')).toMatchObject({ notnull: 1, dflt_value: "'pi'" })
    expect(sessionColumns.get('harness_agent')).toMatchObject({ notnull: 0, dflt_value: null })
    expect(sessionColumns.get('acp_session_id')).toMatchObject({ notnull: 0, dflt_value: null })
    const runColumnNames = columnInfo(database, 'agent_runs').map((column) => column.name)
    expect(runColumnNames).toEqual(expect.arrayContaining(['harness_type', 'harness_agent']))
    expect(runColumnNames).not.toContain('acp_session_id')

    database
      .prepare(
        `UPDATE agent_sessions
            SET harness_type = 'acp', harness_agent = 'opencode', acp_session_id = 'ses_01k4example'
          WHERE agent_session_id = 'session-1'`
      )
      .run()
    database
      .prepare(
        `UPDATE agent_runs SET harness_type = 'acp', harness_agent = 'opencode'
          WHERE agent_run_id = 'run-1'`
      )
      .run()
    expect(
      database
        .prepare(
          'SELECT harness_type, harness_agent, acp_session_id FROM agent_sessions WHERE agent_session_id = ?'
        )
        .get('session-1')
    ).toEqual({
      harness_type: 'acp',
      harness_agent: 'opencode',
      acp_session_id: 'ses_01k4example'
    })
    expect(
      database
        .prepare('SELECT harness_type, harness_agent FROM agent_runs WHERE agent_run_id = ?')
        .get('run-1')
    ).toEqual({ harness_type: 'acp', harness_agent: 'opencode' })

    expect(() => database.prepare('UPDATE agent_sessions SET harness_agent = NULL').run()).toThrow(
      'CHECK constraint failed'
    )
    expect(() =>
      database
        .prepare("UPDATE agent_sessions SET harness_type = 'pi', harness_agent = 'opencode'")
        .run()
    ).toThrow('CHECK constraint failed')
    expect(() =>
      database.prepare("UPDATE agent_sessions SET harness_agent = 'unsupported-agent'").run()
    ).toThrow('CHECK constraint failed')
    expect(() =>
      database.prepare("UPDATE agent_sessions SET harness_type = 'remote'").run()
    ).toThrow('CHECK constraint failed')
    expect(() => database.prepare("UPDATE agent_sessions SET acp_session_id = ''").run()).toThrow(
      'CHECK constraint failed'
    )
    expect(() =>
      database.prepare('UPDATE agent_sessions SET acp_session_id = ?').run('x'.repeat(513))
    ).toThrow('CHECK constraint failed')
    database.prepare('UPDATE agent_sessions SET acp_session_id = ?').run('x'.repeat(512))
    expect(
      database.prepare('SELECT length(acp_session_id) FROM agent_sessions').pluck().get()
    ).toBe(512)

    database
      .prepare(
        "UPDATE agent_sessions SET harness_type = 'pi', harness_agent = NULL, acp_session_id = NULL"
      )
      .run()
    expect(() =>
      database.prepare("UPDATE agent_sessions SET harness_agent = 'opencode'").run()
    ).toThrow('CHECK constraint failed')

    expect(() => database.prepare("UPDATE agent_runs SET harness_type = 'pi'").run()).toThrow(
      'CHECK constraint failed'
    )
    expect(() => database.prepare('UPDATE agent_runs SET harness_agent = NULL').run()).toThrow(
      'CHECK constraint failed'
    )
    expect(() =>
      database.prepare("UPDATE agent_runs SET harness_agent = 'unsupported-agent'").run()
    ).toThrow('CHECK constraint failed')
    expect(() =>
      database.prepare("UPDATE agent_runs SET harness_type = 'remote', harness_agent = NULL").run()
    ).toThrow('CHECK constraint failed')

    expect(database.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(database.pragma('foreign_key_check')).toEqual([])
    database.close()
  })

  it('is idempotent and keeps the harness constraints after a second upgrade', () => {
    const database = new Database(':memory:')
    database.exec(`
      CREATE TABLE agent_sessions (agent_session_id TEXT PRIMARY KEY) STRICT;
      CREATE TABLE agent_runs (agent_run_id TEXT PRIMARY KEY) STRICT;
      INSERT INTO agent_sessions VALUES ('session-1');
      INSERT INTO agent_runs VALUES ('run-1');
    `)

    migration0051.up(database)
    migration0051.up(database)

    expect(columnInfo(database, 'agent_sessions')).toHaveLength(4)
    expect(columnInfo(database, 'agent_runs')).toHaveLength(3)
    expect(
      database
        .prepare('SELECT harness_type, harness_agent, acp_session_id FROM agent_sessions')
        .get()
    ).toEqual({ harness_type: 'pi', harness_agent: null, acp_session_id: null })
    expect(database.prepare('SELECT harness_type, harness_agent FROM agent_runs').get()).toEqual({
      harness_type: 'pi',
      harness_agent: null
    })

    database
      .prepare(
        `UPDATE agent_sessions
            SET harness_type = 'acp', harness_agent = 'opencode', acp_session_id = 'ses_01k4example'`
      )
      .run()
    database.prepare("UPDATE agent_runs SET harness_type = 'acp', harness_agent = 'opencode'").run()
    expect(() =>
      database.prepare("UPDATE agent_sessions SET harness_agent = 'unsupported-agent'").run()
    ).toThrow('CHECK constraint failed')
    expect(() => database.prepare('UPDATE agent_runs SET harness_agent = NULL').run()).toThrow(
      'CHECK constraint failed'
    )
    expect(database.pragma('integrity_check', { simple: true })).toBe('ok')
    database.close()
  })
})
