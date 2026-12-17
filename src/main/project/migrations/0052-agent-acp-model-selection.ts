import type { DatabaseMigration } from '../../db/migrations'
import { hasColumn } from './helpers'

const SESSION_SELECTIONS_MAX_BYTES = 32 * 1024
const RUN_SNAPSHOT_MAX_BYTES = 8 * 1024

const SESSION_SELECTIONS_CHECK = `CHECK (
  length(CAST(acp_model_selections_json AS BLOB)) <= ${SESSION_SELECTIONS_MAX_BYTES}
  AND json_valid(acp_model_selections_json)
  AND json_type(acp_model_selections_json) = 'object'
)`

const RUN_SNAPSHOT_CHECK = `CHECK (
  acp_model_snapshot_json IS NULL
  OR (
    length(CAST(acp_model_snapshot_json AS BLOB)) <= ${RUN_SNAPSHOT_MAX_BYTES}
    AND json_valid(acp_model_snapshot_json)
    AND json_type(acp_model_snapshot_json) = 'object'
  )
)`

/**
 * ADR 096: a conversation keeps its next-run native model selection per ACP agent, while each
 * ACP run keeps the single immutable selection that executed it. Pi conversations keep an empty
 * map and non-ACP runs keep NULL.
 *
 * Checksum source: `writellm-migration:0052-agent-acp-model-selection:v1`.
 */
export const migration0052: DatabaseMigration = {
  version: 52,
  name: '0052-agent-acp-model-selection',
  checksum: 'sha256:31faa883178dada2caacecc1271392cb739c26dea21c019f3258484e9e7406ad',
  up(database) {
    if (!hasColumn(database, 'agent_sessions', 'acp_model_selections_json')) {
      database.exec(
        `ALTER TABLE agent_sessions ADD COLUMN acp_model_selections_json TEXT NOT NULL DEFAULT '{}'
          ${SESSION_SELECTIONS_CHECK}`
      )
    }
    if (!hasColumn(database, 'agent_runs', 'acp_model_snapshot_json')) {
      database.exec(
        `ALTER TABLE agent_runs ADD COLUMN acp_model_snapshot_json TEXT ${RUN_SNAPSHOT_CHECK}`
      )
    }

    const invalidSession = database
      .prepare(
        `SELECT 1 FROM agent_sessions
          WHERE acp_model_selections_json IS NULL
             OR length(CAST(acp_model_selections_json AS BLOB)) > ${SESSION_SELECTIONS_MAX_BYTES}
             OR json_valid(acp_model_selections_json) = 0
             OR json_type(acp_model_selections_json) != 'object'
          LIMIT 1`
      )
      .get()
    if (invalidSession !== undefined) {
      throw new Error('ACP model selection migration found invalid rows in agent_sessions')
    }

    const invalidRun = database
      .prepare(
        `SELECT 1 FROM agent_runs
          WHERE acp_model_snapshot_json IS NOT NULL
            AND (
              length(CAST(acp_model_snapshot_json AS BLOB)) > ${RUN_SNAPSHOT_MAX_BYTES}
              OR json_valid(acp_model_snapshot_json) = 0
              OR json_type(acp_model_snapshot_json) != 'object'
            )
          LIMIT 1`
      )
      .get()
    if (invalidRun !== undefined) {
      throw new Error('ACP model selection migration found invalid rows in agent_runs')
    }
  }
}
