import type { DatabaseMigration } from '../../db/migrations'

interface SchemaObject {
  name: string
  sql: string
}

const REVISION_TABLE = 'section_revisions'
const V1_VERSION_CHECK = 'content_schema_version IN (1, 2, 3, 4, 5)'

function identifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

function rebuildRevisionTable(database: Parameters<DatabaseMigration['up']>[0]): void {
  const tables = database
    .prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND sql IS NOT NULL")
    .all() as SchemaObject[]
  const revisions = tables.find((table) => table.name === REVISION_TABLE)
  if (!revisions?.sql.includes(V1_VERSION_CHECK)) {
    throw new Error('Editor V2 migration found an unexpected revision schema')
  }

  // Renaming a table rewrites foreign keys. Capture every dependent table before renaming,
  // including descendants of sections and the comment and proposal tables.
  const dependencies = tables.map((table) => ({
    ...table,
    references: (
      database.pragma(`foreign_key_list(${identifier(table.name)})`) as { table: string }[]
    ).map((key) => key.table)
  }))
  const affected = new Set([REVISION_TABLE])
  for (const name of affected) {
    for (const table of dependencies) {
      if (table.references.includes(name)) affected.add(table.name)
    }
  }
  const rebuild = tables.filter((table) => affected.has(table.name))
  const dependents = database
    .prepare(
      `SELECT name, sql, type, tbl_name FROM sqlite_schema
       WHERE sql IS NOT NULL AND type IN ('index', 'trigger', 'view')
       ORDER BY CASE type WHEN 'view' THEN 0 WHEN 'trigger' THEN 1 ELSE 2 END`
    )
    .all() as (SchemaObject & { type: 'index' | 'trigger' | 'view'; tbl_name: string })[]
  const objects = dependents.filter(
    (entry) => entry.type !== 'index' || affected.has(entry.tbl_name)
  )

  database.pragma('defer_foreign_keys = ON')
  for (const entry of objects) database.exec(`DROP ${entry.type} ${identifier(entry.name)}`)
  for (const { name } of rebuild) {
    database.exec(`
      CREATE TEMP TABLE ${identifier(name)} AS SELECT * FROM main.${identifier(name)};
      ALTER TABLE main.${identifier(name)} RENAME TO ${identifier(`${name}_v53`)};
    `)
  }
  for (const { name } of rebuild.toReversed()) {
    database.exec(`DROP TABLE main.${identifier(`${name}_v53`)}`)
  }
  for (const table of rebuild) {
    database.exec(
      table.name === REVISION_TABLE
        ? table.sql.replace(V1_VERSION_CHECK, 'content_schema_version IN (1, 2, 3, 4, 5, 6)')
        : table.sql
    )
  }
  for (const { name } of rebuild) {
    const table = identifier(name)
    database.exec(`
      INSERT INTO main.${table} SELECT * FROM temp.${table};
      DROP TABLE temp.${table};
    `)
  }
  for (const entry of objects) database.exec(entry.sql)
}

/** Checksum source: writellm-migration:0054-editor-v2-manuscript:v1 */
export const migration0054: DatabaseMigration = {
  version: 54,
  name: '0054-editor-v2-manuscript',
  checksum: 'sha256:4757a2c13224edee85a5ce562d2741668246f151bc66ab9c02a08c17da1eba97',
  up(database) {
    rebuildRevisionTable(database)
    database.exec(`
      ALTER TABLE project_meta ADD COLUMN manuscript_format TEXT NOT NULL DEFAULT 'v1'
        CHECK (manuscript_format IN ('v1', 'v2'));

      CREATE TABLE section_drafts (
        section_id TEXT PRIMARY KEY NOT NULL REFERENCES sections(section_id) ON DELETE CASCADE,
        base_revision_id TEXT NOT NULL,
        generation INTEGER NOT NULL CHECK (generation >= 0),
        content TEXT NOT NULL,
        digest TEXT NOT NULL CHECK (length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (section_id, base_revision_id)
          REFERENCES section_revisions(section_id, section_revision_id) ON DELETE RESTRICT
      ) STRICT;

      CREATE TRIGGER section_revision_format_insert
      BEFORE INSERT ON section_revisions
      WHEN (NEW.content_schema_version = 6) !=
        COALESCE((SELECT manuscript_format = 'v2' FROM project_meta WHERE singleton_id = 1), 0)
      BEGIN
        SELECT RAISE(ABORT, 'Section revision does not match the project manuscript format');
      END;

      CREATE TRIGGER section_revision_format_update
      BEFORE UPDATE OF content_schema_version ON section_revisions
      WHEN (NEW.content_schema_version = 6) !=
        COALESCE((SELECT manuscript_format = 'v2' FROM project_meta WHERE singleton_id = 1), 0)
      BEGIN
        SELECT RAISE(ABORT, 'Section revision does not match the project manuscript format');
      END;
    `)
    if ((database.pragma('foreign_key_check') as unknown[]).length > 0) {
      throw new Error('Editor V2 migration found foreign key violations')
    }
    if (database.pragma('integrity_check', { simple: true }) !== 'ok') {
      throw new Error('Editor V2 migration failed the integrity check')
    }
  }
}
