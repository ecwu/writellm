import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, access, readFile, lstat, realpath, readdir } from 'node:fs/promises'
import { join, dirname, relative, isAbsolute } from 'node:path'
import Database from 'better-sqlite3'
import type { Logger } from 'pino'
import { z } from 'zod'
import { sha256 } from '../../shared/hash'
import {
  copyVerifiedFile,
  createVerifiedDatabaseBackup,
  createVerifiedOpenedDatabaseBackup,
  sha256File,
  verifyDatabaseFile
} from '../db/backup'
import { assertDatabaseIntegrity } from '../db/integrity'
import { projectMigrations } from './migrations'
import { readMigrationState, validateMigrationState } from '../db/migrations'
import type { ProjectDatabase } from './project-database'
import {
  PROJECT_DATABASE_APPLICATION_ID,
  validateProjectManuscriptFormat
} from './project-database'
import {
  readProjectManifest,
  writeProjectManifest,
  type ProjectManifest,
  SUPPORTED_PROJECT_FORMAT_VERSION
} from './project-manifest'
import {
  INDEX_DATABASE_RELATIVE_PATH,
  PROJECT_BACKUPS_DIRECTORY,
  PROJECT_DATABASE_RELATIVE_PATH,
  PROJECT_HISTORY_RELATIVE_PATH,
  PROJECT_MANIFEST_FILE,
  PROJECT_RECOVERY_DIRECTORY,
  resolveProjectPath,
  normalizeProjectRelativePath
} from './project-paths'
import { projectIdSchema, type ManuscriptFormat } from '../../shared/contracts/projects'
import {
  assertJobPersistenceBoundary,
  assertNoPersistedMineruCapabilities
} from './mineru-persistence-invariant'
import { writeAtomicFile } from '../storage/atomic-file'

export const PROJECT_SNAPSHOT_FORMAT = 'writellm-project-snapshot'
export const PROJECT_SNAPSHOT_FORMAT_VERSION = 2
export const PROJECT_SNAPSHOT_FORMAT_VERSION_V1 = 1
export const PROJECT_SNAPSHOT_MANIFEST_FILE = 'writellm.snapshot.json'

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/)
const snapshotFileSchema = z
  .object({
    relativePath: z.string().min(1),
    role: z.string().min(1).max(100),
    sha256: sha256Schema,
    size: z.number().int().nonnegative()
  })
  .strict()

const snapshotManifestBaseSchema = z
  .object({
    snapshotFormat: z.literal(PROJECT_SNAPSHOT_FORMAT),
    projectId: projectIdSchema,
    projectFormatVersion: z.number().int().positive(),
    projectDatabaseSchemaVersion: z.number().int().nonnegative(),
    schemaMigrationsSha256: sha256Schema,
    createdAt: z.iso.datetime(),
    sourceAppVersion: z.string().min(1).max(100),
    indexIncluded: z.boolean(),
    indexRebuildRequired: z.boolean(),
    database: z
      .object({
        path: z.literal(PROJECT_DATABASE_RELATIVE_PATH),
        sha256: sha256Schema,
        size: z.number().int().nonnegative()
      })
      .strict(),
    files: z.array(snapshotFileSchema)
  })
  .strict()

const snapshotManifestV1Schema = snapshotManifestBaseSchema.extend({
  snapshotFormatVersion: z.literal(PROJECT_SNAPSHOT_FORMAT_VERSION_V1)
})

const snapshotManifestV2Schema = snapshotManifestBaseSchema.extend({
  snapshotFormatVersion: z.literal(PROJECT_SNAPSHOT_FORMAT_VERSION),
  versionHistory: z
    .object({
      included: z.boolean(),
      files: z.array(snapshotFileSchema)
    })
    .strict()
})

const snapshotManifestSchema = z.union([snapshotManifestV1Schema, snapshotManifestV2Schema])

export type ProjectSnapshotManifest = z.infer<typeof snapshotManifestSchema>
export type ProjectSnapshotFile = z.infer<typeof snapshotFileSchema>

/** Inventory all published project files while excluding rebuildable and transient state. */
export async function inventoryProjectFiles(
  projectRoot: string
): Promise<readonly ProjectSnapshotFile[]> {
  const files: ProjectSnapshotFile[] = []
  const visit = async (relativeDirectory: string): Promise<void> => {
    const absoluteDirectory =
      relativeDirectory === ''
        ? await realpath(projectRoot)
        : resolveProjectPath(projectRoot, relativeDirectory)
    const entries = await readdir(absoluteDirectory, { withFileTypes: true })
    for (const entry of entries) {
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name
      if (
        relativePath === PROJECT_MANIFEST_FILE ||
        relativePath === PROJECT_SNAPSHOT_MANIFEST_FILE ||
        relativePath === '.writellm'
      ) {
        continue
      }
      const target = resolveProjectPath(projectRoot, relativePath)
      if (entry.isSymbolicLink())
        throw new Error('Project snapshot inventory contains a symbolic link')
      if (entry.isDirectory()) {
        await visit(relativePath)
        continue
      }
      if (!entry.isFile()) throw new Error('Project snapshot inventory contains a non-file entry')
      const digest = await sha256File(target)
      files.push({ relativePath, role: snapshotRole(relativePath), ...digest })
    }
  }
  await visit('')
  return files
}

function snapshotRole(relativePath: string): string {
  if (relativePath.startsWith('manuscript/')) return 'manuscript'
  if (relativePath.startsWith('knowledge/')) return 'knowledge'
  return 'project-file'
}

export function parseProjectSnapshotManifest(value: unknown): ProjectSnapshotManifest {
  const manifest = snapshotManifestSchema.parse(value)
  validateSnapshotFilePaths(manifest.files)
  if (manifest.snapshotFormatVersion === PROJECT_SNAPSHOT_FORMAT_VERSION) {
    validateVersionHistoryFilePaths(manifest.versionHistory.files)
    if (manifest.versionHistory.included !== manifest.versionHistory.files.length > 0) {
      throw new Error('Snapshot version history flags are inconsistent')
    }
  }
  if (manifest.indexIncluded === manifest.indexRebuildRequired) {
    throw new Error('Snapshot index flags are inconsistent')
  }
  return manifest
}

function validateVersionHistoryFilePaths(files: readonly ProjectSnapshotFile[]): void {
  const seen = new Set<string>()
  for (const file of files) {
    const normalized = normalizeProjectRelativePath(file.relativePath)
    if (
      normalized !== file.relativePath ||
      !normalized.startsWith(`${PROJECT_HISTORY_RELATIVE_PATH}/`)
    ) {
      throw new Error('Snapshot version history path is invalid')
    }
    const caseFolded = normalized.toLocaleLowerCase('en-US')
    if (seen.has(caseFolded)) {
      throw new Error('Snapshot version history contains duplicate or case-colliding paths')
    }
    seen.add(caseFolded)
  }
}

async function inventoryVersionHistory(
  projectRoot: string
): Promise<readonly ProjectSnapshotFile[]> {
  const historyRoot = resolveProjectPath(projectRoot, PROJECT_HISTORY_RELATIVE_PATH)
  try {
    const rootMetadata = await lstat(historyRoot)
    if (rootMetadata.isSymbolicLink() || !rootMetadata.isDirectory()) {
      throw new Error('Project version history is not a regular directory')
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  const files: ProjectSnapshotFile[] = []
  const visit = async (relativeDirectory: string): Promise<void> => {
    const absoluteDirectory = resolveProjectPath(projectRoot, relativeDirectory)
    const entries = await readdir(absoluteDirectory, { withFileTypes: true })
    for (const entry of entries) {
      const relativePath = `${relativeDirectory}/${entry.name}`
      if (entry.isSymbolicLink()) {
        throw new Error('Project version history contains a symbolic link')
      }
      if (entry.isDirectory()) {
        await visit(relativePath)
      } else if (entry.isFile()) {
        files.push({
          relativePath,
          role: 'version-history',
          ...(await sha256File(resolveProjectPath(projectRoot, relativePath)))
        })
      } else {
        throw new Error('Project version history contains an unsupported entry')
      }
    }
  }
  await visit(PROJECT_HISTORY_RELATIVE_PATH)
  return files
}

export async function readProjectSnapshotManifest(
  snapshotRoot: string
): Promise<ProjectSnapshotManifest> {
  try {
    const text = await readFile(join(snapshotRoot, PROJECT_SNAPSHOT_MANIFEST_FILE), 'utf8')
    return parseProjectSnapshotManifest(JSON.parse(text) as unknown)
  } catch (err) {
    throw new Error('Failed to read project snapshot manifest', { cause: err })
  }
}

function schemaMigrationsHash(database: Database.Database): string {
  const rows = database
    .prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version')
    .all()
  return sha256(JSON.stringify(rows))
}

function validateProjectDatabaseIdentity(database: Database.Database, projectId: string): void {
  const actual = database
    .prepare('SELECT project_id FROM project_meta WHERE singleton_id = 1')
    .pluck()
    .get() as string | undefined
  if (actual !== projectId) throw new Error('Snapshot database project ID does not match manifest')
}

function validateSnapshotFilePaths(files: readonly ProjectSnapshotFile[]): void {
  const seen = new Set<string>()
  for (const file of files) {
    const normalized = normalizeProjectRelativePath(file.relativePath)
    if (normalized !== file.relativePath) throw new Error('Snapshot path is not normalized')
    const caseFolded = normalized.toLocaleLowerCase('en-US')
    if (seen.has(caseFolded)) throw new Error('Snapshot contains duplicate or case-colliding paths')
    seen.add(caseFolded)
    if (
      normalized === PROJECT_DATABASE_RELATIVE_PATH ||
      normalized === `${PROJECT_DATABASE_RELATIVE_PATH}-wal` ||
      normalized === `${PROJECT_DATABASE_RELATIVE_PATH}-shm` ||
      normalized === INDEX_DATABASE_RELATIVE_PATH ||
      normalized === `${INDEX_DATABASE_RELATIVE_PATH}-wal` ||
      normalized === `${INDEX_DATABASE_RELATIVE_PATH}-shm` ||
      normalized === PROJECT_MANIFEST_FILE ||
      normalized === PROJECT_SNAPSHOT_MANIFEST_FILE ||
      normalized.startsWith('.writellm/temp/') ||
      normalized.startsWith('.writellm/backups/') ||
      normalized.startsWith('.writellm/recovery/')
    ) {
      throw new Error('Snapshot inventory contains an excluded path')
    }
    if (normalized.endsWith('.partial'))
      throw new Error('Snapshot inventory contains a partial file')
  }
}

async function assertExistingFileContained(root: string, relativePath: string): Promise<string> {
  const normalized = normalizeProjectRelativePath(relativePath)
  const canonicalRoot = await realpath(root)
  let current = canonicalRoot
  for (const segment of normalized.split('/')) {
    current = join(current, segment)
    const entry = await lstat(current)
    if (entry.isSymbolicLink()) throw new Error('Snapshot path contains a symbolic link')
  }
  const canonicalFile = await realpath(current)
  const fromRoot = relative(canonicalRoot, canonicalFile)
  if (fromRoot === '' || fromRoot.startsWith('..') || isAbsolute(fromRoot)) {
    throw new Error('Snapshot path escapes its root')
  }
  return canonicalFile
}

async function ensureDestinationAbsent(path: string): Promise<void> {
  await access(path).then(
    () => {
      throw new Error('Snapshot destination already exists')
    },
    (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err
    }
  )
}

export interface SnapshotBarrier {
  pauseMutations(): Promise<void>
  finalEditorFlush(): Promise<void>
  pauseFilePublishers(): Promise<void>
  resumeFilePublishers(): Promise<void>
  resumeMutations(): Promise<void>
}

export async function createProjectSnapshot(options: {
  sourceRoot: string
  manifest: ProjectManifest
  sourceDatabase: Pick<ProjectDatabase, 'backup'>
  destination: string
  sourceAppVersion: string
  inventoryFromBackup: (
    database: Database.Database
  ) => Promise<readonly ProjectSnapshotFile[]> | readonly ProjectSnapshotFile[]
  barrier: SnapshotBarrier
  includeVersionHistory?: boolean
  log: Pick<Logger, 'info' | 'error'>
}): Promise<ProjectSnapshotManifest> {
  const barrier = options.barrier
  const parent = dirname(options.destination)
  // Keep the live-backup path below Windows' legacy MAX_PATH boundary. The nested
  // SQLite backup adds another UUID-bearing suffix before it is atomically published.
  const stage = join(parent, `.snapshot-${randomUUID()}.partial`)
  let mutationsPaused = false
  let publishersPaused = false
  try {
    await ensureDestinationAbsent(options.destination)
    await mkdir(stage, { recursive: true, mode: 0o700 })
    await barrier.pauseMutations()
    mutationsPaused = true
    await barrier.finalEditorFlush()
    await barrier.pauseFilePublishers()
    publishersPaused = true

    const stagedDatabasePath = resolveProjectPath(stage, PROJECT_DATABASE_RELATIVE_PATH)
    await mkdir(dirname(stagedDatabasePath), { recursive: true })
    await createVerifiedOpenedDatabaseBackup({
      source: options.sourceDatabase,
      destination: stagedDatabasePath,
      databaseRole: 'project',
      applicationId: PROJECT_DATABASE_APPLICATION_ID,
      log: options.log,
      validate: (database) => validateProjectDatabaseIdentity(database, options.manifest.projectId)
    })

    const backupDatabase = new Database(stagedDatabasePath, { readonly: true, fileMustExist: true })
    let inventory: readonly ProjectSnapshotFile[]
    try {
      backupDatabase.pragma('foreign_keys = ON')
      assertDatabaseIntegrity(backupDatabase, 'snapshot', 'full', options.log)
      validateProjectDatabaseIdentity(backupDatabase, options.manifest.projectId)
      assertNoPersistedMineruCapabilities(backupDatabase)
      assertJobPersistenceBoundary(backupDatabase)
      const { schemaVersion } = validateMigrationState(backupDatabase, {
        databaseRole: 'project',
        migrations: projectMigrations
      })
      validateProjectManuscriptFormat(
        backupDatabase,
        options.manifest.manuscriptFormat ?? 'v1',
        schemaVersion
      )
      inventory = await options.inventoryFromBackup(backupDatabase)
    } finally {
      backupDatabase.close()
    }
    const files = inventory.map((file) => snapshotFileSchema.parse(file))
    validateSnapshotFilePaths(files)
    const versionHistoryFiles = options.includeVersionHistory
      ? await inventoryVersionHistory(options.sourceRoot)
      : []
    validateVersionHistoryFilePaths(versionHistoryFiles)

    for (const file of files) {
      const source = await assertExistingFileContained(options.sourceRoot, file.relativePath)
      const destination = resolveProjectPath(stage, file.relativePath)
      await copyVerifiedFile({
        source,
        destination,
        expectedSha256: file.sha256,
        expectedSize: file.size
      })
    }
    for (const file of versionHistoryFiles) {
      const source = await assertExistingFileContained(options.sourceRoot, file.relativePath)
      await copyVerifiedFile({
        source,
        destination: resolveProjectPath(stage, file.relativePath),
        expectedSha256: file.sha256,
        expectedSize: file.size
      })
    }
    await writeProjectManifest(stage, options.manifest)
    const databaseDigest = await sha256File(stagedDatabasePath)
    const backupForMetadata = new Database(stagedDatabasePath, {
      readonly: true,
      fileMustExist: true
    })
    let schemaVersion: number
    let migrationHash: string
    try {
      schemaVersion = readMigrationState(backupForMetadata).schemaVersion
      migrationHash = schemaMigrationsHash(backupForMetadata)
    } finally {
      backupForMetadata.close()
    }
    const snapshotManifest = parseProjectSnapshotManifest({
      snapshotFormat: PROJECT_SNAPSHOT_FORMAT,
      snapshotFormatVersion: PROJECT_SNAPSHOT_FORMAT_VERSION,
      projectId: options.manifest.projectId,
      projectFormatVersion: options.manifest.formatVersion,
      projectDatabaseSchemaVersion: schemaVersion,
      schemaMigrationsSha256: migrationHash,
      createdAt: new Date().toISOString(),
      sourceAppVersion: options.sourceAppVersion,
      indexIncluded: false,
      indexRebuildRequired: true,
      database: { path: PROJECT_DATABASE_RELATIVE_PATH, ...databaseDigest },
      files,
      versionHistory: {
        included: versionHistoryFiles.length > 0,
        files: versionHistoryFiles
      }
    })
    try {
      await writeAtomicFile(
        join(stage, PROJECT_SNAPSHOT_MANIFEST_FILE),
        `${JSON.stringify(snapshotManifest, null, 2)}\n`
      )
    } catch (err) {
      throw new Error('Failed to atomically write snapshot manifest', { cause: err })
    }
    await ensureDestinationAbsent(options.destination)
    await rename(stage, options.destination)
    options.log.info(
      {
        event: 'project.snapshot.completed',
        projectId: options.manifest.projectId,
        fileCount: files.length,
        indexIncluded: snapshotManifest.indexIncluded
      },
      'Project snapshot published'
    )
    return snapshotManifest
  } catch (err) {
    options.log.error(
      { event: 'project.snapshot.failed', err, projectId: options.manifest.projectId },
      'Project snapshot failed'
    )
    throw new Error('Project snapshot failed', { cause: err })
  } finally {
    if (publishersPaused) {
      await barrier.resumeFilePublishers().catch((err) =>
        options.log.error(
          {
            event: 'project.snapshot.resume_publishers_failed',
            err,
            projectId: options.manifest.projectId
          },
          'Failed to resume snapshot file publishers'
        )
      )
    }
    if (mutationsPaused) {
      await barrier.resumeMutations().catch((err) =>
        options.log.error(
          {
            event: 'project.snapshot.resume_mutations_failed',
            err,
            projectId: options.manifest.projectId
          },
          'Failed to resume snapshot mutations'
        )
      )
    }
    await rm(stage, { recursive: true, force: true }).catch((err) =>
      options.log.error(
        {
          event: 'project.snapshot.stage_cleanup_failed',
          err,
          projectId: options.manifest.projectId
        },
        'Failed to clean snapshot staging directory'
      )
    )
  }
}

export async function restoreProjectSnapshot(options: {
  snapshotRoot: string
  destination: string
  log: Pick<Logger, 'info' | 'error'>
}): Promise<{ projectId: string; destination: string; indexRebuildRequired: boolean }> {
  const stage = join(dirname(options.destination), `.${randomUUID()}.restore.partial`)
  try {
    const snapshot = await readProjectSnapshotManifest(options.snapshotRoot)
    const projectManifest = await readProjectManifest(options.snapshotRoot)
    if (projectManifest.projectId !== snapshot.projectId) {
      throw new Error('Snapshot and project manifest project IDs do not match')
    }
    if (
      snapshot.projectFormatVersion !== projectManifest.formatVersion ||
      snapshot.projectFormatVersion !== SUPPORTED_PROJECT_FORMAT_VERSION
    ) {
      throw new Error('Snapshot project format version is not supported')
    }
    await ensureDestinationAbsent(options.destination)
    await mkdir(stage, { recursive: true, mode: 0o700 })
    await writeProjectManifest(stage, projectManifest)

    const sourceDatabase = await assertExistingFileContained(
      options.snapshotRoot,
      snapshot.database.path
    )
    const stagedDatabase = resolveProjectPath(stage, snapshot.database.path)
    await copyVerifiedFile({
      source: sourceDatabase,
      destination: stagedDatabase,
      expectedSha256: snapshot.database.sha256,
      expectedSize: snapshot.database.size
    })
    await verifyDatabaseFile(stagedDatabase, {
      databaseRole: 'snapshot',
      applicationId: PROJECT_DATABASE_APPLICATION_ID,
      integrity: 'full',
      log: options.log,
      validate: (database) => {
        validateProjectDatabaseIdentity(database, snapshot.projectId)
        assertNoPersistedMineruCapabilities(database)
        assertJobPersistenceBoundary(database)
        const state = validateMigrationState(database, {
          databaseRole: 'project',
          migrations: projectMigrations
        })
        if (state.schemaVersion !== snapshot.projectDatabaseSchemaVersion) {
          throw new Error('Snapshot database schema version does not match manifest')
        }
        validateProjectManuscriptFormat(
          database,
          projectManifest.manuscriptFormat ?? 'v1',
          state.schemaVersion
        )
        if (schemaMigrationsHash(database) !== snapshot.schemaMigrationsSha256) {
          throw new Error('Snapshot database migration checksum does not match manifest')
        }
      }
    })
    for (const file of snapshot.files) {
      const source = await assertExistingFileContained(options.snapshotRoot, file.relativePath)
      await copyVerifiedFile({
        source,
        destination: resolveProjectPath(stage, file.relativePath),
        expectedSha256: file.sha256,
        expectedSize: file.size
      })
    }
    if (snapshot.snapshotFormatVersion === PROJECT_SNAPSHOT_FORMAT_VERSION) {
      for (const file of snapshot.versionHistory.files) {
        const source = await assertExistingFileContained(options.snapshotRoot, file.relativePath)
        await copyVerifiedFile({
          source,
          destination: resolveProjectPath(stage, file.relativePath),
          expectedSha256: file.sha256,
          expectedSize: file.size
        })
      }
    }
    await ensureDestinationAbsent(options.destination)
    await rename(stage, options.destination)
    options.log.info(
      {
        event: 'project.snapshot.restore.completed',
        projectId: snapshot.projectId,
        indexRebuildRequired: snapshot.indexRebuildRequired
      },
      'Project snapshot restored'
    )
    return {
      projectId: snapshot.projectId,
      destination: options.destination,
      indexRebuildRequired: snapshot.indexRebuildRequired
    }
  } catch (err) {
    options.log.error(
      { event: 'project.snapshot.restore.failed', err },
      'Project snapshot restore failed'
    )
    throw new Error('Project snapshot restore failed', { cause: err })
  } finally {
    await rm(stage, { recursive: true, force: true }).catch((err) =>
      options.log.error(
        { event: 'project.snapshot.restore.cleanup_failed', err },
        'Failed to clean restore staging'
      )
    )
  }
}

export async function restoreProjectDatabase(options: {
  projectRoot: string
  candidateDatabase: string
  projectId: string
  manuscriptFormat?: ManuscriptFormat
  log: Pick<Logger, 'info' | 'error'>
}): Promise<{ preRestoreBackup: string; quarantine: string }> {
  projectIdSchema.parse(options.projectId)
  const databasePath = resolveProjectPath(options.projectRoot, PROJECT_DATABASE_RELATIVE_PATH)
  const backups = resolveProjectPath(options.projectRoot, PROJECT_BACKUPS_DIRECTORY)
  const recovery = resolveProjectPath(options.projectRoot, PROJECT_RECOVERY_DIRECTORY)
  await mkdir(backups, { recursive: true })
  await mkdir(recovery, { recursive: true })
  const preRestoreBackup = join(backups, `pre-restore-${randomUUID()}.sqlite`)
  const quarantine = join(recovery, `project.sqlite.${randomUUID()}.quarantine`)
  let current: Database.Database | undefined
  try {
    await verifyDatabaseFile(options.candidateDatabase, {
      databaseRole: 'snapshot',
      applicationId: PROJECT_DATABASE_APPLICATION_ID,
      integrity: 'full',
      log: options.log,
      validate: (database) => {
        validateProjectDatabaseIdentity(database, options.projectId)
        assertNoPersistedMineruCapabilities(database)
        assertJobPersistenceBoundary(database)
        const { schemaVersion } = validateMigrationState(database, {
          databaseRole: 'project',
          migrations: projectMigrations
        })
        validateProjectManuscriptFormat(database, options.manuscriptFormat ?? 'v1', schemaVersion)
      }
    })
    current = new Database(databasePath, { fileMustExist: true })
    await createVerifiedDatabaseBackup({
      source: current,
      destination: preRestoreBackup,
      databaseRole: 'project',
      applicationId: PROJECT_DATABASE_APPLICATION_ID,
      log: options.log,
      validate: (database) => validateProjectDatabaseIdentity(database, options.projectId)
    })
    current.close()
    current = undefined
    const staged = `${databasePath}.${randomUUID()}.restore.partial`
    const walQuarantine = `${quarantine}-wal`
    const shmQuarantine = `${quarantine}-shm`
    let databaseQuarantined = false
    let walQuarantined = false
    let shmQuarantined = false
    try {
      const candidate = new Database(options.candidateDatabase, {
        readonly: true,
        fileMustExist: true
      })
      try {
        await candidate.backup(staged)
      } finally {
        candidate.close()
      }
      await verifyDatabaseFile(staged, {
        databaseRole: 'snapshot',
        applicationId: PROJECT_DATABASE_APPLICATION_ID,
        integrity: 'full',
        log: options.log,
        validate: (database) => {
          validateProjectDatabaseIdentity(database, options.projectId)
          assertNoPersistedMineruCapabilities(database)
          assertJobPersistenceBoundary(database)
          const { schemaVersion } = validateMigrationState(database, {
            databaseRole: 'project',
            migrations: projectMigrations
          })
          validateProjectManuscriptFormat(database, options.manuscriptFormat ?? 'v1', schemaVersion)
        }
      })
      await rename(databasePath, quarantine)
      databaseQuarantined = true
      try {
        walQuarantined = await moveIfPresent(`${databasePath}-wal`, walQuarantine)
        shmQuarantined = await moveIfPresent(`${databasePath}-shm`, shmQuarantine)
        await rename(staged, databasePath)
        databaseQuarantined = false
      } catch (err) {
        await rm(databasePath, { force: true })
        await rename(quarantine, databasePath)
        databaseQuarantined = false
        if (walQuarantined) await rename(walQuarantine, `${databasePath}-wal`)
        if (shmQuarantined) await rename(shmQuarantine, `${databasePath}-shm`)
        throw err
      }
      options.log.info(
        { event: 'project.database.restore.completed', projectId: options.projectId },
        'Project database restored'
      )
      return { preRestoreBackup, quarantine }
    } finally {
      if (databaseQuarantined) {
        try {
          await rm(databasePath, { force: true })
          await rename(quarantine, databasePath)
          if (walQuarantined) await rename(walQuarantine, `${databasePath}-wal`)
          if (shmQuarantined) await rename(shmQuarantine, `${databasePath}-shm`)
        } catch (err) {
          options.log.error(
            {
              event: 'project.database.restore.rollback_failed',
              err,
              projectId: options.projectId
            },
            'Database restore rollback failed'
          )
        }
      }
      await rm(staged, { force: true }).catch((err) =>
        options.log.error(
          {
            event: 'project.database.restore.stage_cleanup_failed',
            err,
            projectId: options.projectId
          },
          'Failed to clean staged project database restore'
        )
      )
    }
  } catch (err) {
    options.log.error(
      { event: 'project.database.restore.failed', err, projectId: options.projectId },
      'Project database restore failed'
    )
    throw new Error('Project database restore failed', { cause: err })
  } finally {
    try {
      current?.close()
    } catch (err) {
      options.log.error(
        { event: 'project.database.restore.close_failed', err, projectId: options.projectId },
        'Failed to close database during restore'
      )
    }
  }
}

async function moveIfPresent(source: string, destination: string): Promise<boolean> {
  try {
    await rename(source, destination)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
}
