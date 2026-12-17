import type { DatabaseMigration } from '../../db/migrations'
import { hasColumn } from './helpers'

const HARNESS_TYPE_CHECK = "CHECK (harness_type IN ('pi', 'acp'))"

const HARNESS_AGENT_CHECK = `CHECK (
  (harness_type = 'pi' AND harness_agent IS NULL)
  OR (
    harness_type = 'acp'
    AND harness_agent IS NOT NULL
    AND harness_agent IN ('opencode', 'codex', 'claude-code', 'antigravity')
  )
)`

/**
 * A conversation remembers the harness selected for its next run, while each run keeps the
 * immutable harness snapshot that executed it. Existing conversations and runs remain Pi.
 *
 * Checksum source: `writellm-migration:0051-agent-harness-selection:v1`.
 */
export const migration0051: DatabaseMigration = {
  version: 51,
  name: '0051-agent-harness-selection',
  checksum: 'sha256:3c3794dfa42b28e211899607024e0f4bd9af6768b04fe5c8365f786ce1cb8a33',
  up(database) {
    if (!hasColumn(database, 'agent_sessions', 'harness_type')) {
      database.exec(
        `ALTER TABLE agent_sessions ADD COLUMN harness_type TEXT NOT NULL DEFAULT 'pi' ${HARNESS_TYPE_CHECK}`
      )
    }
    if (!hasColumn(database, 'agent_sessions', 'harness_agent')) {
      database.exec(
        `ALTER TABLE agent_sessions ADD COLUMN harness_agent TEXT ${HARNESS_AGENT_CHECK}`
      )
    }
    if (!hasColumn(database, 'agent_sessions', 'acp_session_id')) {
      database.exec(
        `ALTER TABLE agent_sessions ADD COLUMN acp_session_id TEXT
          CHECK (acp_session_id IS NULL OR length(acp_session_id) BETWEEN 1 AND 512)`
      )
    }
    if (!hasColumn(database, 'agent_runs', 'harness_type')) {
      database.exec(
        `ALTER TABLE agent_runs ADD COLUMN harness_type TEXT NOT NULL DEFAULT 'pi' ${HARNESS_TYPE_CHECK}`
      )
    }
    if (!hasColumn(database, 'agent_runs', 'harness_agent')) {
      database.exec(`ALTER TABLE agent_runs ADD COLUMN harness_agent TEXT ${HARNESS_AGENT_CHECK}`)
    }
    for (const table of ['agent_sessions', 'agent_runs'] as const) {
      const invalid = database
        .prepare(
          `SELECT 1 FROM ${table}
            WHERE harness_type IS NULL
               OR harness_type NOT IN ('pi', 'acp')
               OR (harness_type = 'pi' AND harness_agent IS NOT NULL)
               OR (harness_type = 'acp' AND (
                    harness_agent IS NULL
                    OR harness_agent NOT IN ('opencode', 'codex', 'claude-code', 'antigravity')
               ))
            LIMIT 1`
        )
        .get()
      if (invalid !== undefined) {
        throw new Error(`Agent harness migration found invalid rows in ${table}`)
      }
    }
  }
}
