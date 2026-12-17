import Database from 'better-sqlite3'
import pino from 'pino'
import { describe, expect, it } from 'vitest'
import { migrateDatabase } from '../../db/migrations'
import { projectMigrations } from '.'
import { migration0053 } from './0053-agent-acp-progress'

const NOW = '2026-12-08T00:00:00.000Z'

function openVersion52Database(): Database.Database {
  const database = new Database(':memory:')
  database.pragma('foreign_keys = ON')
  migrateDatabase(database, {
    applicationVersion: 'test',
    databaseRole: 'project',
    migrations: projectMigrations.slice(0, 52),
    log: pino({ level: 'silent' })
  })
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
  database
    .prepare(
      `INSERT INTO agent_events (
         agent_event_id, agent_session_id, agent_run_id, sequence, type, payload_json, created_at
       ) VALUES ('event-1', 'session-1', 'run-1', 1, 'user_message', '{}', ?)`
    )
    .run(NOW)
  database
    .prepare(
      `INSERT INTO agent_message_replacements (
         replacement_run_id, agent_session_id, target_event_id,
         from_sequence, through_sequence, created_at
       ) VALUES ('run-1', 'session-1', 'event-1', 1, 1, ?)`
    )
    .run(NOW)
  return database
}

describe('migration 0053 ACP progress events', () => {
  it('preserves event rows and dependent references while adding only acp_progress', () => {
    const database = openVersion52Database()

    migrateDatabase(database, {
      applicationVersion: 'test',
      databaseRole: 'project',
      migrations: [...projectMigrations.slice(0, 52), migration0053],
      log: pino({ level: 'silent' })
    })

    expect(database.pragma('user_version', { simple: true })).toBe(53)
    expect(
      database.prepare('SELECT name, checksum FROM schema_migrations WHERE version = 53').get()
    ).toEqual({ name: '0053-agent-acp-progress', checksum: migration0053.checksum })
    expect(
      database
        .prepare('SELECT type, payload_json FROM agent_events WHERE agent_event_id = ?')
        .get('event-1')
    ).toEqual({ type: 'user_message', payload_json: '{}' })
    expect(
      database
        .prepare('SELECT target_event_id FROM agent_message_replacements WHERE target_event_id = ?')
        .pluck()
        .get('event-1')
    ).toBe('event-1')

    database
      .prepare(
        `INSERT INTO agent_events (
           agent_event_id, agent_session_id, agent_run_id, sequence, type, payload_json, created_at
         ) VALUES ('event-progress', 'session-1', 'run-1', 2, 'acp_progress', ?, ?)`
      )
      .run(
        JSON.stringify({ schemaVersion: 1, kind: 'usage', used: 10, size: 100, timestamp: 1 }),
        NOW
      )
    expect(
      database
        .prepare('SELECT type FROM agent_events WHERE agent_event_id = ?')
        .pluck()
        .get('event-progress')
    ).toBe('acp_progress')
    expect(() =>
      database
        .prepare(
          `INSERT INTO agent_events (
             agent_event_id, agent_session_id, agent_run_id, sequence, type, payload_json, created_at
           ) VALUES ('event-unknown', 'session-1', 'run-1', 3, 'unknown_progress', '{}', ?)`
        )
        .run(NOW)
    ).toThrow('CHECK constraint failed')

    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_schema
            WHERE type = 'view' AND name IN (
              'agent_conversation_history',
              'agent_effective_events',
              'agent_trace_document_v',
              'agent_model_request_trace_v',
              'agent_run_trace_v'
            )`
        )
        .all()
    ).toHaveLength(5)
    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_schema
            WHERE type = 'trigger' AND name IN (
              'manuscript_comments_orphan_on_section_revision',
              'manuscript_comments_reopen_on_proposal_undo',
              'agent_edit_proposal_effect',
              'agent_edit_comment_effect'
            )`
        )
        .all()
    ).toHaveLength(4)
    expect(database.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(database.pragma('foreign_key_check')).toEqual([])
    database.close()
  })

  it('is idempotent and does not duplicate preserved rows', () => {
    const database = openVersion52Database()

    migration0053.up(database)
    migration0053.up(database)

    expect(database.prepare('SELECT COUNT(*) FROM agent_events').pluck().get()).toBe(1)
    expect(database.prepare('SELECT COUNT(*) FROM agent_message_replacements').pluck().get()).toBe(
      1
    )
    expect(database.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(database.pragma('foreign_key_check')).toEqual([])
    database.close()
  })
})
