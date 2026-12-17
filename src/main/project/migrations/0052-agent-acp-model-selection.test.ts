import Database from 'better-sqlite3'
import pino from 'pino'
import { describe, expect, it } from 'vitest'
import { migrateDatabase } from '../../db/migrations'
import {
  acpModelSelectionSchema,
  acpModelSelectionsSchema
} from '../../../shared/contracts/acp-harness'
import { projectMigrations } from '.'
import { migration0052 } from './0052-agent-acp-model-selection'

const NOW = '2026-09-01T00:00:00.000Z'

const SESSION_MODEL_SELECTIONS = JSON.stringify({
  opencode: {
    method: 'config',
    model: { configId: 'model', value: 'opencode/gpt-5.1' },
    effort: { configId: 'reasoning_effort', value: 'high' }
  },
  codex: { method: 'model', modelId: 'gpt-5.1-codex' }
})

const RUN_MODEL_SNAPSHOT = JSON.stringify({
  method: 'config',
  model: { configId: 'model', value: 'opencode/gpt-5.1' },
  effort: { configId: 'reasoning_effort', value: 'high' }
})

interface ColumnInfo {
  name: string
  notnull: number
  dflt_value: string | null
}

function columnInfo(database: Database.Database, table: 'agent_sessions' | 'agent_runs') {
  return database.prepare(`PRAGMA table_info(${table})`).all() as ColumnInfo[]
}

/** Build a valid JSON object whose UTF-8 encoded size is exactly `bytes`. */
function objectWithByteLength(bytes: number): string {
  const prefix = '{"pad":"'
  const suffix = '"}'
  return `${prefix}${'x'.repeat(bytes - prefix.length - suffix.length)}${suffix}`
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

function openVersion51Database(): Database.Database {
  const database = new Database(':memory:')
  database.pragma('foreign_keys = ON')
  migrateDatabase(database, {
    applicationVersion: 'test',
    databaseRole: 'project',
    migrations: projectMigrations.slice(0, 51),
    log: pino({ level: 'silent' })
  })
  return database
}

describe('migration 0052 ACP model selection', () => {
  it('preserves existing conversations and runs with empty selections', () => {
    const database = openVersion51Database()
    insertLegacyConversation(database)

    migrateDatabase(database, {
      applicationVersion: 'test',
      databaseRole: 'project',
      migrations: [...projectMigrations.slice(0, 51), migration0052],
      log: pino({ level: 'silent' })
    })

    expect(database.pragma('user_version', { simple: true })).toBe(52)
    expect(
      database.prepare('SELECT name, checksum FROM schema_migrations WHERE version = 52').get()
    ).toEqual({ name: '0052-agent-acp-model-selection', checksum: migration0052.checksum })
    expect(
      database
        .prepare(
          'SELECT title, acp_model_selections_json FROM agent_sessions WHERE agent_session_id = ?'
        )
        .get('session-1')
    ).toEqual({ title: 'Existing conversation', acp_model_selections_json: '{}' })
    expect(
      database
        .prepare('SELECT acp_model_snapshot_json FROM agent_runs WHERE agent_run_id = ?')
        .get('run-1')
    ).toEqual({ acp_model_snapshot_json: null })

    const sessionColumns = new Map(
      columnInfo(database, 'agent_sessions').map((column) => [column.name, column])
    )
    expect(sessionColumns.get('acp_model_selections_json')).toMatchObject({
      notnull: 1,
      dflt_value: "'{}'"
    })
    const runColumns = new Map(
      columnInfo(database, 'agent_runs').map((column) => [column.name, column])
    )
    expect(runColumns.get('acp_model_snapshot_json')).toMatchObject({
      notnull: 0,
      dflt_value: null
    })

    database
      .prepare('UPDATE agent_sessions SET acp_model_selections_json = ?')
      .run(SESSION_MODEL_SELECTIONS)
    database.prepare('UPDATE agent_runs SET acp_model_snapshot_json = ?').run(RUN_MODEL_SNAPSHOT)
    const storedSelections = database
      .prepare('SELECT acp_model_selections_json FROM agent_sessions WHERE agent_session_id = ?')
      .pluck()
      .get('session-1') as string
    expect(storedSelections).toBe(SESSION_MODEL_SELECTIONS)
    expect(acpModelSelectionsSchema.parse(JSON.parse(storedSelections))).toEqual(
      JSON.parse(storedSelections)
    )
    const storedSnapshot = database
      .prepare('SELECT acp_model_snapshot_json FROM agent_runs WHERE agent_run_id = ?')
      .pluck()
      .get('run-1') as string
    expect(storedSnapshot).toBe(RUN_MODEL_SNAPSHOT)
    expect(acpModelSelectionSchema.parse(JSON.parse(storedSnapshot))).toEqual(
      JSON.parse(storedSnapshot)
    )

    database.prepare('UPDATE agent_runs SET acp_model_snapshot_json = NULL').run()
    expect(
      database
        .prepare('SELECT acp_model_snapshot_json FROM agent_runs WHERE agent_run_id = ?')
        .pluck()
        .get('run-1')
    ).toBeNull()

    expect(database.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(database.pragma('foreign_key_check')).toEqual([])
    database.close()
  })

  it('enforces object-only JSON selections and their byte bounds', () => {
    const database = openVersion51Database()
    insertLegacyConversation(database)
    migration0052.up(database)

    for (const invalid of ['', '{', '[]', '"opencode"', '1', 'null', 'true']) {
      expect(() =>
        database.prepare('UPDATE agent_sessions SET acp_model_selections_json = ?').run(invalid)
      ).toThrow('CHECK constraint failed')
    }
    expect(() =>
      database.prepare('UPDATE agent_sessions SET acp_model_selections_json = NULL').run()
    ).toThrow('NOT NULL constraint failed')

    database
      .prepare('UPDATE agent_sessions SET acp_model_selections_json = ?')
      .run(objectWithByteLength(32768))
    expect(
      database
        .prepare('SELECT length(CAST(acp_model_selections_json AS BLOB)) FROM agent_sessions')
        .pluck()
        .get()
    ).toBe(32768)
    expect(() =>
      database
        .prepare('UPDATE agent_sessions SET acp_model_selections_json = ?')
        .run(objectWithByteLength(32769))
    ).toThrow('CHECK constraint failed')

    database
      .prepare('UPDATE agent_sessions SET acp_model_selections_json = ?')
      .run(objectWithByteLength(1000))
    expect(() =>
      database
        .prepare('UPDATE agent_sessions SET acp_model_selections_json = ?')
        .run(`{"pad":"${'é'.repeat(20000)}"}`)
    ).toThrow('CHECK constraint failed')

    database
      .prepare('UPDATE agent_runs SET acp_model_snapshot_json = ?')
      .run(objectWithByteLength(8192))
    expect(
      database
        .prepare('SELECT length(CAST(acp_model_snapshot_json AS BLOB)) FROM agent_runs')
        .pluck()
        .get()
    ).toBe(8192)
    expect(() =>
      database
        .prepare('UPDATE agent_runs SET acp_model_snapshot_json = ?')
        .run(objectWithByteLength(8193))
    ).toThrow('CHECK constraint failed')
    for (const invalid of ['', '{', '[]', '"opencode"', '1', 'null', 'true']) {
      expect(() =>
        database.prepare('UPDATE agent_runs SET acp_model_snapshot_json = ?').run(invalid)
      ).toThrow('CHECK constraint failed')
    }
    database.prepare('UPDATE agent_runs SET acp_model_snapshot_json = NULL').run()

    expect(database.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(database.pragma('foreign_key_check')).toEqual([])
    database.close()
  })

  it('is idempotent and keeps the selection constraints after a second upgrade', () => {
    const database = new Database(':memory:')
    database.exec(`
      CREATE TABLE agent_sessions (agent_session_id TEXT PRIMARY KEY) STRICT;
      CREATE TABLE agent_runs (agent_run_id TEXT PRIMARY KEY) STRICT;
      INSERT INTO agent_sessions VALUES ('session-1');
      INSERT INTO agent_runs VALUES ('run-1');
    `)

    migration0052.up(database)
    migration0052.up(database)

    expect(columnInfo(database, 'agent_sessions')).toHaveLength(2)
    expect(columnInfo(database, 'agent_runs')).toHaveLength(2)
    expect(database.prepare('SELECT acp_model_selections_json FROM agent_sessions').get()).toEqual({
      acp_model_selections_json: '{}'
    })
    expect(database.prepare('SELECT acp_model_snapshot_json FROM agent_runs').get()).toEqual({
      acp_model_snapshot_json: null
    })

    database
      .prepare('UPDATE agent_sessions SET acp_model_selections_json = ?')
      .run(SESSION_MODEL_SELECTIONS)
    database.prepare('UPDATE agent_runs SET acp_model_snapshot_json = ?').run(RUN_MODEL_SNAPSHOT)
    expect(() =>
      database.prepare('UPDATE agent_sessions SET acp_model_selections_json = ?').run('[]')
    ).toThrow('CHECK constraint failed')
    expect(() =>
      database.prepare('UPDATE agent_sessions SET acp_model_selections_json = NULL').run()
    ).toThrow('NOT NULL constraint failed')
    expect(() =>
      database.prepare('UPDATE agent_runs SET acp_model_snapshot_json = ?').run('"snapshot"')
    ).toThrow('CHECK constraint failed')
    database.prepare('UPDATE agent_runs SET acp_model_snapshot_json = NULL').run()

    expect(database.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(database.pragma('foreign_key_check')).toEqual([])
    database.close()
  })
})
