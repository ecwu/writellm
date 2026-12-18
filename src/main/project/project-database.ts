import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { Logger } from 'pino'
import { manuscriptFormatSchema, type ManuscriptFormat } from '../../shared/contracts/projects'
import { createVerifiedDatabaseBackup, cleanupMigrationBackups } from '../db/backup'
import type { OpenedDatabase } from '../db/open-database'
import { openDatabase } from '../db/open-database'
import { hasPendingMigrations, readMigrationState, validateMigrationState } from '../db/migrations'
import { SectionRepository, manuscriptFormat } from '../manuscript/section-repository'
import type { ProjectDatabaseSchema } from './database-types'
import { projectMigrations } from './migrations'
import type { ProjectManifest } from './project-manifest'
import {
  assertJobPersistenceBoundary,
  assertNoPersistedMineruCapabilities
} from './mineru-persistence-invariant'
import { PROJECT_BACKUPS_DIRECTORY, PROJECT_DATABASE_RELATIVE_PATH } from './project-paths'
import { ProjectFilesystem } from './project-filesystem'

export const PROJECT_DATABASE_APPLICATION_ID = 0x574c5052
export const PROJECT_SCHEMA_VERSION = projectMigrations.at(-1)?.version ?? 0

export type ProjectDatabase = OpenedDatabase<ProjectDatabaseSchema>

export function readProjectManuscriptFormat(
  database: Database.Database,
  schemaVersion: number
): ManuscriptFormat {
  if (schemaVersion < 54) return 'v1'
  return manuscriptFormat(database)
}

export function validateProjectManuscriptFormat(
  database: Database.Database,
  expected: ManuscriptFormat,
  schemaVersion: number
): void {
  if (readProjectManuscriptFormat(database, schemaVersion) !== expected) {
    throw new Error('Project manifest and database manuscript formats do not match')
  }
  if (schemaVersion < 6) return
  const unsupportedRevision = database
    .prepare(
      expected === 'v2'
        ? 'SELECT 1 FROM section_revisions WHERE content_schema_version <> 6 LIMIT 1'
        : 'SELECT 1 FROM section_revisions WHERE content_schema_version NOT BETWEEN 1 AND 5 LIMIT 1'
    )
    .get()
  if (unsupportedRevision !== undefined) {
    throw new Error('Project revision schema does not match the project manuscript format')
  }
  if (
    expected === 'v1' &&
    schemaVersion >= 54 &&
    database.prepare('SELECT 1 FROM section_drafts LIMIT 1').get() !== undefined
  ) {
    throw new Error('Project drafts do not match the project manuscript format')
  }
}

function validateProjectIdentity(database: Database.Database, manifest: ProjectManifest): void {
  const applicationId = database.pragma('application_id', { simple: true }) as number
  if (applicationId !== PROJECT_DATABASE_APPLICATION_ID) {
    throw new Error('Project database application identity is invalid')
  }
  const projectId = database
    .prepare('SELECT project_id FROM project_meta WHERE singleton_id = 1')
    .pluck()
    .get() as string | undefined

  if (projectId === undefined) {
    throw new Error('Project database identity is not initialized')
  }
  if (projectId !== manifest.projectId) {
    throw new Error('Project manifest and database identity do not match')
  }
  const { schemaVersion } = validateMigrationState(database, {
    databaseRole: 'project',
    migrations: projectMigrations
  })
  validateProjectManuscriptFormat(database, manifest.manuscriptFormat ?? 'v1', schemaVersion)
}

export async function initializeProjectDatabase(options: {
  projectRoot: string
  filesystem?: ProjectFilesystem
  manifest: ProjectManifest
  applicationVersion: string
  log: Logger
  initialTitle?: string
}): Promise<ProjectDatabase> {
  const filesystem = options.filesystem ?? new ProjectFilesystem(options.projectRoot, options.log)
  await filesystem.ensureDirectory('.writellm')
  const createdDatabase = await filesystem.createExclusiveFile(PROJECT_DATABASE_RELATIVE_PATH)
  await createdDatabase.handle.close()
  const databasePath = createdDatabase.path
  const database = await openDatabase<ProjectDatabaseSchema>({
    path: databasePath,
    applicationId: PROJECT_DATABASE_APPLICATION_ID,
    applicationVersion: options.applicationVersion,
    databaseRole: 'project',
    migrations: projectMigrations,
    log: options.log
  })

  try {
    const now = new Date().toISOString()
    const manuscriptId = randomUUID()
    const manuscriptBriefId = randomUUID()
    const sectionId = randomUUID()
    const sectionRevisionId = randomUUID()
    const format = manuscriptFormatSchema.parse(options.manifest.manuscriptFormat ?? 'v1')

    database.immediate((native) => {
      native
        .prepare(
          `INSERT INTO project_meta (singleton_id, project_id, manuscript_format, created_at, updated_at)
           VALUES (1, ?, ?, ?, ?)`
        )
        .run(options.manifest.projectId, format, options.manifest.createdAt, now)
      native
        .prepare(
          `INSERT INTO manuscripts (manuscript_id, project_id, is_primary, outline_version, created_at, updated_at)
           VALUES (?, ?, 1, 1, ?, ?)`
        )
        .run(manuscriptId, options.manifest.projectId, now, now)
      native
        .prepare(
          `INSERT INTO manuscript_briefs (
             manuscript_brief_id, manuscript_id, version, schema_version, title, description, topic,
             target_audience, language, style_tone, scope_exclusions, target_length,
             citation_requirements, additional_instructions, extensible_json, created_at, updated_at
           ) VALUES (?, ?, 1, 1, ?, '', '', '', '', '', '', '', '', '', '{}', ?, ?)`
        )
        .run(
          manuscriptBriefId,
          manuscriptId,
          options.initialTitle ?? 'Untitled Manuscript',
          now,
          now
        )
      SectionRepository.insertSection(native, {
        sectionId,
        manuscriptId,
        parentSectionId: null,
        position: 0,
        level: 1,
        title: 'Untitled Section',
        objective: null,
        status: 'planned',
        currentRevisionId: sectionRevisionId,
        createdAt: now,
        updatedAt: now
      })
      SectionRepository.insertRevision(native, {
        revisionId: sectionRevisionId,
        sectionId,
        revisionNumber: 1,
        source: 'bootstrap',
        sourceClass: 'manual_checkpoint',
        ...(format === 'v2' ? { fragments: [] } : { content: [] }),
        priorRevisionId: null,
        agentRunId: null,
        agentToolCallId: null,
        agentProposalId: null,
        createdAt: now
      })
    })
    options.log.info(
      {
        event: 'project.database_bootstrap.completed',
        projectId: options.manifest.projectId,
        manuscriptId,
        sectionId,
        sectionRevisionId
      },
      'Initialized project database records'
    )
    return database
  } catch (err) {
    options.log.error(
      {
        event: 'project.database_identity.initialize_failed',
        err,
        projectId: options.manifest.projectId
      },
      'Failed to initialize project database identity'
    )
    database.close()
    throw new Error('Failed to initialize project database identity', { cause: err })
  }
}

export async function openProjectDatabase(options: {
  projectRoot: string
  filesystem?: ProjectFilesystem
  manifest: ProjectManifest
  applicationVersion: string
  log: Logger
}): Promise<ProjectDatabase> {
  const filesystem = options.filesystem ?? new ProjectFilesystem(options.projectRoot, options.log)
  const databasePath = await filesystem.assertExistingRegularFile(PROJECT_DATABASE_RELATIVE_PATH)
  try {
    const database = await openDatabase<ProjectDatabaseSchema>({
      path: databasePath,
      applicationId: PROJECT_DATABASE_APPLICATION_ID,
      applicationVersion: options.applicationVersion,
      databaseRole: 'project',
      migrations: projectMigrations,
      log: options.log,
      preflight: (database) => {
        validateProjectIdentity(database, options.manifest)
      },
      beforeMigrate: async (nativeDatabase) => {
        if (!hasPendingMigrations(nativeDatabase, projectMigrations)) return
        const state = readMigrationState(nativeDatabase)
        const destinationRelativePath = `${PROJECT_BACKUPS_DIRECTORY}/migration-v${state.schemaVersion}-to-v${PROJECT_SCHEMA_VERSION}-${randomUUID()}.sqlite`
        await filesystem.ensureDirectory(PROJECT_BACKUPS_DIRECTORY)
        const destination = await filesystem.resolveForCreation(destinationRelativePath)
        await createVerifiedDatabaseBackup({
          source: nativeDatabase,
          destination,
          databaseRole: 'project',
          applicationId: PROJECT_DATABASE_APPLICATION_ID,
          log: options.log,
          validate: (backup) => {
            validateProjectIdentity(backup, options.manifest)
          }
        })
      },
      validate: (database) => {
        validateProjectIdentity(database, options.manifest)
        assertNoPersistedMineruCapabilities(database)
        assertJobPersistenceBoundary(database)
      }
    })
    try {
      await cleanupMigrationBackups(await filesystem.ensureDirectory(PROJECT_BACKUPS_DIRECTORY), {
        keep: 3,
        log: options.log
      })
    } catch (err) {
      database.close()
      throw err
    }
    return database
  } catch (err) {
    options.log.error(
      {
        event: 'project.database.open_with_backup.failed',
        err,
        projectId: options.manifest.projectId
      },
      'Failed to open project database with migration backup'
    )
    throw new Error('Failed to open project database with migration backup', { cause: err })
  }
}
