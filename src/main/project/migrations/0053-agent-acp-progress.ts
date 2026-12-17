import type { DatabaseMigration } from '../../db/migrations'

interface SchemaObjectRow {
  name: string
  sql: string
}

const EVENT_TYPES = [
  'user_message',
  'assistant_message',
  'model_retry',
  'tool_attempted',
  'tool_preflight_failed',
  'tool_call',
  'tool_result',
  'approval_decision',
  'run_interrupted',
  'run_completed',
  'compaction_started',
  'compaction_summary',
  'compaction_failed',
  'acp_progress'
] as const

/**
 * ADR 096: native ACP presentation data is durable but non-authoritative. It
 * never reuses the typed tool_call/tool_result execution evidence types.
 *
 * Checksum source: `writellm-migration:0053-agent-acp-progress:v1`.
 */
export const migration0053: DatabaseMigration = {
  version: 53,
  name: '0053-agent-acp-progress',
  checksum: 'sha256:1e6c386c8a1ad960f29aa4d570be59c7546dfeb4b4a3fe838271ce18a03aa8ef',
  up(database) {
    const current = database
      .prepare(`SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'agent_events'`)
      .get() as { sql: string } | undefined
    if (current === undefined) throw new Error('ACP progress migration could not find agent_events')
    if (current.sql.includes("'acp_progress'")) return

    const dependents = database
      .prepare(
        `SELECT name, sql FROM sqlite_schema
          WHERE type = 'table' AND name != 'agent_events' AND sql IS NOT NULL
            AND (
              sql LIKE '%REFERENCES agent_events(%'
              OR sql LIKE '%REFERENCES "agent_events"(%'
              OR sql LIKE '%REFERENCES mutation_proposals(%'
              OR sql LIKE '%REFERENCES "mutation_proposals"(%'
            )
          ORDER BY name`
      )
      .all() as SchemaObjectRow[]
    const tableDefinitions = new Map(dependents.map((table) => [table.name, table.sql]))
    const indexes = database
      .prepare(
        `SELECT name, sql, tbl_name FROM sqlite_schema
          WHERE type = 'index' AND sql IS NOT NULL
            AND (tbl_name = 'agent_events' OR tbl_name IN (
              SELECT name FROM sqlite_schema
                WHERE type = 'table' AND name != 'agent_events' AND sql IS NOT NULL
                  AND (
                    sql LIKE '%REFERENCES agent_events(%'
                    OR sql LIKE '%REFERENCES "agent_events"(%'
                    OR sql LIKE '%REFERENCES mutation_proposals(%'
                    OR sql LIKE '%REFERENCES "mutation_proposals"(%'
                  )
            ))
          ORDER BY name`
      )
      .all() as Array<SchemaObjectRow & { tbl_name: string }>
    const triggers = database
      .prepare(
        `SELECT name, tbl_name, sql FROM sqlite_schema
          WHERE type = 'trigger' AND sql IS NOT NULL
          ORDER BY name`
      )
      .all() as Array<SchemaObjectRow & { tbl_name: string }>
    const views = database
      .prepare(
        `SELECT name, sql FROM sqlite_schema
          WHERE type = 'view' AND sql IS NOT NULL
          ORDER BY name`
      )
      .all() as SchemaObjectRow[]

    database.pragma('defer_foreign_keys = ON')
    database.pragma('legacy_alter_table = ON')
    for (const view of views) database.exec(`DROP VIEW "${view.name}"`)
    for (const trigger of triggers) database.exec(`DROP TRIGGER "${trigger.name}"`)
    for (const index of indexes) database.exec(`DROP INDEX "${index.name}"`)
    database.exec('CREATE TEMP TABLE migration_0053_agent_events AS SELECT * FROM agent_events')
    for (const table of dependents) {
      database.exec(
        `CREATE TEMP TABLE "migration_0053_${table.name}" AS SELECT * FROM "${table.name}"`
      )
    }
    for (const table of dependents)
      database.exec(`ALTER TABLE "${table.name}" RENAME TO "${table.name}_v52"`)
    database.exec('ALTER TABLE agent_events RENAME TO agent_events_v52')
    for (const table of dependents) database.exec(`DROP TABLE "${table.name}_v52"`)
    database.exec('DROP TABLE agent_events_v52')
    database.exec(`
      CREATE TABLE agent_events (
        agent_event_id TEXT PRIMARY KEY NOT NULL,
        agent_session_id TEXT NOT NULL REFERENCES agent_sessions(agent_session_id) ON DELETE CASCADE,
        agent_run_id TEXT REFERENCES agent_runs(agent_run_id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL CHECK (sequence > 0),
        type TEXT NOT NULL CHECK (type IN (${EVENT_TYPES.map((type) => `'${type}'`).join(', ')})),
        payload_json TEXT NOT NULL CHECK (
          length(CAST(payload_json AS BLOB)) <= 2097152
          AND json_valid(payload_json) AND json_type(payload_json) = 'object'
        ),
        model_request_id TEXT REFERENCES model_requests(model_request_id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        UNIQUE (agent_session_id, sequence)
      ) STRICT;
    `)
    const creationOrder = [...dependents].sort(
      (left, right) =>
        Number(right.name === 'mutation_proposals') - Number(left.name === 'mutation_proposals')
    )
    for (const table of creationOrder) {
      let definition = tableDefinitions.get(table.name) as string
      for (const referenced of creationOrder) {
        definition = definition.replaceAll(`${referenced.name}_v52`, referenced.name)
      }
      database.exec(definition.replaceAll('agent_events_v52', 'agent_events'))
    }
    database.exec('INSERT INTO agent_events SELECT * FROM temp.migration_0053_agent_events')
    for (const table of creationOrder) {
      database.exec(`INSERT INTO "${table.name}" SELECT * FROM temp."migration_0053_${table.name}"`)
      database.exec(`DROP TABLE temp."migration_0053_${table.name}"`)
    }
    database.exec('DROP TABLE temp.migration_0053_agent_events')
    for (const view of views) database.exec(view.sql)
    for (const trigger of triggers) database.exec(trigger.sql)
    for (const index of indexes) database.exec(index.sql)
  }
}
