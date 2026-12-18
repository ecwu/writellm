import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import pino from 'pino'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sha256 } from '../../shared/hash'
import { openAppDatabase } from '../app-db/connection'
import { RecentProjectsRepository } from '../app-db/repositories/recent-projects'
import { JobStore } from '../jobs/job-store'
import { JobHandlerRegistry } from '../jobs/scheduler/job-handler-registry'
import { ProjectRuntime } from '../jobs/scheduler/project-runtime'
import { createProject, ProjectCreateError } from './project-lifecycle'
import { openProjectDatabase } from './project-database'
import { inspectProjectWriteLock, ProjectWriteLock } from './project-lock'
import type { PdfPublicationRenderer } from '../manuscript/pdf-publication'
import { sectionMaterializationPath } from '../manuscript/editor-persistence-service'
import { ProjectManager, ProjectSessionError } from './project-manager'
import {
  createProjectManifest,
  readProjectManifest,
  writeProjectManifest
} from './project-manifest'
import { historyRestorePaths, recoverIncompleteHistoryRestore } from './history-restore-recovery'
import {
  INDEX_DATABASE_RELATIVE_PATH,
  MANUSCRIPT_IMPORT_STAGING_DIRECTORY,
  PROJECT_HISTORY_IGNORE_RELATIVE_PATH,
  PROJECT_HISTORY_RELATIVE_PATH,
  PROJECT_DATABASE_RELATIVE_PATH,
  PROJECT_LOCK_RELATIVE_PATH,
  PROJECT_MANIFEST_FILE,
  resolveProjectPath
} from './project-paths'

import { createTestKnowledgeRuntime } from './project-runtime.test-support'

const temporaryDirectories: string[] = []
const silentLog = pino({ level: 'silent' })

async function testEnvironment(options?: { renderPdfPublication?: PdfPublicationRenderer }) {
  const parent = await mkdtemp(join(tmpdir(), 'writellm-project-manager-'))
  temporaryDirectories.push(parent)
  const appDatabase = await openAppDatabase({
    path: join(parent, 'app.sqlite'),
    applicationVersion: '1.0.0-test',
    log: silentLog
  })
  const recentProjects = new RecentProjectsRepository(appDatabase)
  const manager = new ProjectManager({
    createKnowledgeRuntime: createTestKnowledgeRuntime,
    applicationVersion: '1.0.0-test',
    logger: silentLog,
    recentProjects,
    renderPdfPublication: options?.renderPdfPublication,
    lockOptions: { heartbeatIntervalMs: 0 }
  })
  return { parent, appDatabase, recentProjects, manager }
}

async function existingProject(parent: string, name: string) {
  const created = await createProject({
    destination: join(parent, name),
    forbiddenApplicationDirectories: [],
    applicationVersion: '1.0.0-test',
    log: silentLog
  })
  await created.writeLock.release()
  return created
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

describe('ProjectManager', () => {
  it('creates V2 through the normal lifecycle and preserves drafts through snapshot restore', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const root = join(parent, 'V2.writellm')
    const snapshotRoot = join(parent, 'snapshot')
    const restoredRoot = join(parent, 'Restored.writellm')
    try {
      const { activeProject } = await manager.create({
        parentDirectory: parent,
        name: 'V2',
        manuscriptFormat: 'v2'
      })
      if (!activeProject) throw new Error('Expected an active project')
      expect(activeProject.manuscriptFormat).toBe('v2')
      const { projectSessionId } = activeProject
      const manifest = await readProjectManifest(root)
      expect(manifest.manuscriptFormat).toBe('v2')
      const { draft, mirror } = manager
        .assertActiveSession(projectSessionId)
        .database.immediate((database) => {
          const head = database
            .prepare(`
          SELECT section_id, section_revision_id, content_schema_version, content_hash, content_json
          FROM section_revisions
        `)
            .get() as {
            section_id: string
            section_revision_id: string
            content_schema_version: number
            content_hash: string
            content_json: string
          }
          expect(head).toMatchObject({
            content_schema_version: 6,
            content_json: '[]',
            content_hash: sha256('v6:[]')
          })
          const content = '% incomplete draft\n\\textbf{'
          database
            .prepare(`
          INSERT INTO section_drafts (section_id, base_revision_id, generation, content, digest, created_at, updated_at)
          VALUES (?, ?, 1, ?, ?, ?, ?)
        `)
            .run(
              head.section_id,
              head.section_revision_id,
              content,
              sha256(content),
              manifest.createdAt,
              manifest.createdAt
            )
          return {
            draft: database.prepare('SELECT * FROM section_drafts').get(),
            mirror: sectionMaterializationPath(head.section_id, 'v2')
          }
        })
      await expect(
        manager.exportManuscript(projectSessionId, join(parent, 'export'), 'latex')
      ).rejects.toThrow('Use Editor V2 manuscript export')
      await manager.createSnapshot(projectSessionId, snapshotRoot)
      await manager.close()

      const restored = await manager.restoreSnapshot({ snapshotRoot, destination: restoredRoot })
      expect(restored.activeProject?.manuscriptFormat).toBe('v2')
      if (!restored.activeProject) throw new Error('Expected an active restored project')
      expect(
        manager
          .assertActiveSession(restored.activeProject.projectSessionId)
          .database.read((database) => database.prepare('SELECT * FROM section_drafts').get())
      ).toEqual(draft)
      await manager.close()
      await rm(join(restoredRoot, PROJECT_MANIFEST_FILE))
      await rm(resolveProjectPath(restoredRoot, mirror))

      await expect(manager.open(restoredRoot)).rejects.toThrow()
      const recovered = await manager.recoverMissingManifest()
      expect(recovered.activeProject?.manuscriptFormat).toBe('v2')
      expect(await readProjectManifest(restoredRoot)).toEqual(manifest)
      expect(await readFile(resolveProjectPath(restoredRoot, mirror), 'utf8')).toBe('')

      if (!recovered.activeProject) throw new Error('Expected an active recovered project')
      const clone = await manager.cloneProject(
        recovered.activeProject.projectSessionId,
        join(parent, 'Clone.writellm')
      )
      expect(clone.activeProject?.manuscriptFormat).toBe('v2')
      expect(clone.activeProject?.projectId).not.toBe(manifest.projectId)
    } finally {
      if (manager.snapshot().state === 'open') await manager.close()
      await appDatabase.close()
    }
  })

  it('releases the V2 snapshot barrier after a failed operation', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    try {
      const { activeProject } = await manager.create({ parentDirectory: parent, name: 'Barrier' })
      if (!activeProject) throw new Error('Expected an active project')
      const calls: string[] = []
      manager.setSnapshotParticipants({
        finalEditorFlush: async () => {
          calls.push('flush')
        },
        pauseFilePublishers: async () => {
          calls.push('pause')
        },
        resumeFilePublishers: async () => {
          calls.push('resume')
        }
      })
      const { projectSessionId } = activeProject
      const failure = new Error('Snapshot operation failed')
      await expect(
        manager.withV2Barrier(
          projectSessionId,
          async (context) => {
            expect(() => context.operations?.assertMutationsAllowed()).toThrow('temporarily paused')
            calls.push('run')
            throw failure
          },
          false
        )
      ).rejects.toBe(failure)
      expect(calls).toEqual(['pause', 'run', 'resume'])
      expect(() => manager.assertMutationSession(projectSessionId)).not.toThrow()

      calls.length = 0
      await expect(manager.withV2Barrier(projectSessionId, async () => 'ok', true)).resolves.toBe(
        'ok'
      )
      expect(calls).toEqual(['flush', 'pause', 'resume'])
    } finally {
      if (manager.snapshot().state === 'open') await manager.close()
      await appDatabase.close()
    }
  })

  it('diagnoses open failures and rejects an unsafe missing-manifest repair', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    try {
      await expect(manager.open(join(parent, 'moved-project'))).rejects.toThrow()
      expect(manager.snapshot().recovery).toEqual({ kind: 'open', reason: 'folder-missing' })

      const { projectRoot, manifest } = await existingProject(parent, 'incomplete-project')
      const manifestPath = join(projectRoot, PROJECT_MANIFEST_FILE)
      await writeFile(manifestPath, '{invalid')
      await expect(manager.locateMovedProject(projectRoot)).rejects.toThrow()
      expect(manager.snapshot().recovery).toEqual({ kind: 'open', reason: 'manifest-invalid' })

      await rm(manifestPath)
      await expect(manager.retryOpen()).rejects.toThrow()
      expect(manager.snapshot().recovery).toEqual({ kind: 'open', reason: 'manifest-missing' })
      await expect(manager.recoverMissingManifest(async () => projectRoot)).rejects.toThrow(
        'Choose a recovery location outside the original project'
      )
      expect(await inspectProjectWriteLock(projectRoot, { logger: silentLog })).toBeNull()
      await expect(readFile(manifestPath)).rejects.toMatchObject({ code: 'ENOENT' })

      await writeProjectManifest(projectRoot, manifest)
      await expect(manager.recoverMissingManifest()).rejects.toThrow(
        'The source already has a project manifest'
      )
      await expect(readProjectManifest(projectRoot)).resolves.toEqual(manifest)
      await rm(manifestPath)

      const databasePath = join(projectRoot, PROJECT_DATABASE_RELATIVE_PATH)
      await writeFile(databasePath, 'not a database')
      await expect(manager.recoverMissingManifest()).rejects.toThrow()
      expect(await inspectProjectWriteLock(projectRoot, { logger: silentLog })).toBeNull()
      await expect(readFile(manifestPath)).rejects.toMatchObject({ code: 'ENOENT' })

      await rm(databasePath)
      await writeProjectManifest(projectRoot, createProjectManifest())
      await expect(manager.retryOpen()).rejects.toThrow()
      expect(manager.snapshot().recovery).toEqual({ kind: 'open', reason: 'database-unavailable' })
    } finally {
      await appDatabase.close()
    }
  })

  it('requires the feature factory and releases project resources when assembly fails', async () => {
    const { parent, recentProjects, appDatabase, manager } = await testEnvironment()
    expect(
      () =>
        new ProjectManager({
          applicationVersion: 'test',
          logger: silentLog,
          recentProjects
        } as never)
    ).toThrow('requires a complete feature runtime factory')
    const created = await existingProject(parent, 'assembly-failure')
    const original = new Error('Feature assembly failed')
    const error = vi.fn()
    const failing = new ProjectManager({
      applicationVersion: 'test',
      logger: { info: vi.fn(), warn: vi.fn(), error },
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      createKnowledgeRuntime: () => {
        throw original
      }
    })
    await expect(failing.open(created.projectRoot)).rejects.toThrow('Failed to open project')
    expect(await inspectProjectWriteLock(created.projectRoot, { logger: silentLog })).toBeNull()
    expect(error.mock.calls.some(([fields]) => fields.err === original)).toBe(true)
    expect(failing.snapshot().state).toBe('recovery-required')
    // A fresh manager opens the same database and lock after failed assembly.
    await expect(manager.open(created.projectRoot)).resolves.toMatchObject({ state: 'open' })
    await manager.close()
    appDatabase.close()
  })

  it('creates through staging and immediately opens with a path-free public snapshot', async () => {
    const { parent, appDatabase, recentProjects, manager } = await testEnvironment()
    const destination = join(parent, '新项目.writellm')

    expect(manager.snapshot()).toEqual({ state: 'closed', activeProject: null })
    const snapshot = await manager.create({ parentDirectory: parent, name: '新项目' })

    expect(snapshot.state).toBe('open')
    expect(snapshot.activeProject?.displayName).toBe('新项目')
    expect(JSON.stringify(snapshot)).not.toContain(destination)
    expect(await inspectProjectWriteLock(destination, { logger: silentLog })).not.toBeNull()
    expect(await recentProjects.list()).toEqual([
      expect.objectContaining({
        projectId: snapshot.activeProject?.projectId,
        projectPath: await realpath(destination),
        displayName: '新项目'
      })
    ])
    const projectSessionId = snapshot.activeProject?.projectSessionId
    expect(projectSessionId).toBeDefined()
    await expect(manager.versionHistoryState(projectSessionId as string)).resolves.toBe('ready')
    await expect(
      manager.listCheckpoints(projectSessionId as string, { limit: 50 })
    ).resolves.toMatchObject({
      checkpoints: [{ name: 'Initial checkpoint', parentOid: null }],
      nextCursor: null
    })

    await manager.close()
    appDatabase.close()
  })

  it('saves an independent clone, opens it without history, and can reopen the source', async () => {
    const { parent, appDatabase, recentProjects, manager } = await testEnvironment()
    const sourceRoot = join(parent, 'Clone source.writellm')
    const created = await manager.create({ parentDirectory: parent, name: 'Clone source' })
    const source = created.activeProject
    if (source === null) throw new Error('Missing source project')
    await manager
      .assertActiveSession(source.projectSessionId)
      .database.kysely.updateTable('manuscript_briefs')
      .set({ title: 'Copied manuscript title' })
      .execute()

    const cloneRoot = join(parent, '克隆副本.writellm')
    const cloned = await manager.cloneProject(source.projectSessionId, cloneRoot)
    const clone = cloned.activeProject
    if (clone === null) throw new Error('Missing cloned project')
    expect(clone.projectId).not.toBe(source.projectId)
    expect(clone.projectSessionId).not.toBe(source.projectSessionId)
    await expect(manager.versionHistoryState(clone.projectSessionId)).resolves.toBe('uninitialized')
    await expect(
      manager
        .assertActiveSession(clone.projectSessionId)
        .database.kysely.selectFrom('manuscript_briefs')
        .select('title')
        .executeTakeFirstOrThrow()
    ).resolves.toEqual({ title: 'Copied manuscript title' })
    expect((await recentProjects.list()).map((project) => project.projectId)).toEqual(
      expect.arrayContaining([source.projectId, clone.projectId])
    )

    await manager.close()
    const reopened = await manager.open(sourceRoot)
    expect(reopened.activeProject?.projectId).toBe(source.projectId)
    await manager.close()
    appDatabase.close()
  })

  it('returns to closed after a clean create failure and permits a retry', async () => {
    const { parent, appDatabase, recentProjects } = await testEnvironment()
    let attempts = 0
    const manager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      dependencies: {
        createProject: async (options) => {
          attempts += 1
          if (attempts === 1) {
            throw new ProjectCreateError(new Error('destination rejected'), 'clean')
          }
          return createProject(options)
        }
      }
    })

    await expect(manager.create({ parentDirectory: parent, name: 'retry' })).rejects.toThrow(
      'Failed to create and open project'
    )
    expect(manager.snapshot()).toEqual({ state: 'closed', activeProject: null })

    const retried = await manager.create({ parentDirectory: parent, name: 'retry' })
    expect(retried.state).toBe('open')
    await manager.close()
    appDatabase.close()
  })

  it('restores an older checkpoint and appends a history-preserving restore commit', async () => {
    const { parent, appDatabase, manager, recentProjects } = await testEnvironment()
    const opened = await manager.create({ parentDirectory: parent, name: 'restore-history' })
    const sessionId = opened.activeProject?.projectSessionId
    if (sessionId === undefined) throw new Error('Missing project session')
    const initial = (await manager.listCheckpoints(sessionId, { limit: 50 })).checkpoints[0]
    if (initial === undefined) throw new Error('Missing initial checkpoint')
    const context = manager.assertActiveSession(sessionId)
    const originalUpdatedAt = await context.database.kysely
      .selectFrom('project_meta')
      .select('updated_at')
      .where('singleton_id', '=', 1)
      .executeTakeFirstOrThrow()
    await context.database.kysely
      .updateTable('project_meta')
      .set({ updated_at: '2099-01-01T00:00:00.000Z' })
      .where('singleton_id', '=', 1)
      .execute()
    const changed = await manager.createCheckpoint(sessionId, { name: 'Changed state' })

    const contender = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 }
    })
    const moveOriginal = context.writeLock.moveProjectRoot.bind(context.writeLock)
    const move = vi.spyOn(context.writeLock, 'moveProjectRoot').mockImplementation(async (path) => {
      await moveOriginal(path)
      await expect(contender.open(context.projectRoot)).rejects.toThrow('Failed to open project')
      expect(contender.snapshot().recovery).toEqual({ kind: 'open', reason: 'lock-contended' })
    })
    const restored = await manager.restoreCheckpoint(sessionId, initial.oid)
    expect(move).toHaveBeenCalledOnce()
    const restoredSessionId = restored.snapshot.activeProject?.projectSessionId
    expect(restoredSessionId).toBeDefined()
    expect(restoredSessionId).not.toBe(sessionId)
    expect(restored.checkpoint.parentOid).toBe(changed.oid)
    expect(restored.checkpoint.name).toBe('Restored Initial checkpoint')
    const restoredContext = manager.assertActiveSession(restoredSessionId as string)
    expect(restoredContext.writeLock).not.toBe(context.writeLock)
    await expect(
      inspectProjectWriteLock(context.projectRoot, { logger: silentLog })
    ).resolves.toMatchObject({
      ownerToken: restoredContext.writeLock.metadata.ownerToken
    })
    await expect(
      restoredContext.database.kysely
        .selectFrom('project_meta')
        .select('updated_at')
        .where('singleton_id', '=', 1)
        .executeTakeFirstOrThrow()
    ).resolves.toEqual(originalUpdatedAt)
    expect(
      (await manager.listCheckpoints(restoredSessionId as string, { limit: 50 })).checkpoints
    ).toHaveLength(3)

    await manager.close()
    appDatabase.close()
  })

  it('replays the journal and reopens the original project when candidate open fails', async () => {
    const { parent, appDatabase, recentProjects } = await testEnvironment()
    const openDatabase = vi.fn(openProjectDatabase)
    const manager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      dependencies: { openDatabase }
    })
    const opened = await manager.create({ parentDirectory: parent, name: 'restore-rollback' })
    const sessionId = opened.activeProject?.projectSessionId
    if (sessionId === undefined) throw new Error('Missing project session')
    const initial = (await manager.listCheckpoints(sessionId, { limit: 50 })).checkpoints[0]
    if (initial === undefined) throw new Error('Missing initial checkpoint')
    const {
      projectRoot,
      database,
      writeLock: originalLock
    } = manager.assertActiveSession(sessionId)
    await database.kysely
      .updateTable('project_meta')
      .set({ updated_at: '2099-01-01T00:00:00.000Z' })
      .where('singleton_id', '=', 1)
      .execute()
    const changed = await manager.createCheckpoint(sessionId, { name: 'Keep this checkpoint' })
    const ignorePath = resolveProjectPath(projectRoot, PROJECT_HISTORY_IGNORE_RELATIVE_PATH)
    const ignore = await readFile(ignorePath, 'utf8')
    const candidateFailure = new Error('Candidate could not open')
    const candidateOpen = vi.fn(async () => {
      expect(originalLock.projectRoot).not.toBe(projectRoot)
      await expect(
        inspectProjectWriteLock(originalLock.projectRoot, { logger: silentLog })
      ).resolves.toMatchObject({
        ownerToken: originalLock.metadata.ownerToken
      })
      await expect(
        inspectProjectWriteLock(projectRoot, { logger: silentLog })
      ).resolves.not.toBeNull()
      await expect(
        ProjectWriteLock.acquire(projectRoot, { logger: silentLog, heartbeatIntervalMs: 0 })
      ).rejects.toMatchObject({ projectRoot })
      throw candidateFailure
    })
    openDatabase.mockImplementationOnce(candidateOpen)

    await expect(manager.restoreCheckpoint(sessionId, initial.oid)).rejects.toMatchObject({
      message: 'Failed to restore the project checkpoint',
      cause: {
        cause: expect.objectContaining({
          reason: 'database-open-failed',
          cause: candidateFailure
        })
      }
    })
    const reopened = manager.snapshot().activeProject?.projectSessionId
    if (reopened === undefined) throw new Error('Original project did not reopen')
    expect(candidateOpen).toHaveBeenCalledOnce()
    expect(manager.assertActiveSession(reopened).writeLock).toBe(originalLock)
    expect(reopened).not.toBe(sessionId)
    expect((await manager.listCheckpoints(reopened, { limit: 50 })).checkpoints[0]?.oid).toBe(
      changed.oid
    )
    await expect(readFile(ignorePath, 'utf8')).resolves.toBe(ignore)
    await expect(
      access(join(parent, `.writellm-restore-${opened.activeProject?.projectId}.json`))
    ).rejects.toMatchObject({ code: 'ENOENT' })
    await manager.close()
    appDatabase.close()
  })

  it('recovers interrupted restore rename boundaries from the durable journal', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'writellm-restore-journal-'))
    temporaryDirectories.push(parent)
    const projectRootName = 'journal.writellm'
    const projectRoot = join(parent, projectRootName)
    const projectId = '11111111-1111-4111-8111-111111111111'
    const token = '22222222-2222-4222-8222-222222222222'
    const prefix = `.${projectRootName}.${token}`
    const rollback = join(parent, `${prefix}.rollback`)
    const candidate = join(parent, `${prefix}.candidate`)
    const failed = join(parent, `${prefix}.failed`)
    const materialized = join(parent, `${prefix}.git-restore`)
    const journal = join(parent, `.writellm-restore-${projectId}.json`)
    const manifest = createProjectManifest({ projectId })
    await mkdir(join(rollback, '.writellm', 'history.git'), { recursive: true })
    await writeProjectManifest(rollback, manifest)
    await writeFile(join(rollback, 'original.txt'), 'original')
    await mkdir(candidate)
    await mkdir(materialized)
    await writeFile(
      journal,
      JSON.stringify({
        format: 'writellm-history-restore',
        formatVersion: 1,
        projectId,
        projectRootName,
        token,
        phase: 'original-moved',
        targetOid: 'a'.repeat(40)
      })
    )

    await recoverIncompleteHistoryRestore(projectRoot, silentLog)
    expect(await readFile(join(projectRoot, 'original.txt'), 'utf8')).toBe('original')
    await expect(access(candidate)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(materialized)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(journal)).rejects.toMatchObject({ code: 'ENOENT' })

    await rename(projectRoot, rollback)
    await rm(join(rollback, '.writellm', 'history.git'), { recursive: true })
    await mkdir(join(projectRoot, '.writellm', 'history.git'), { recursive: true })
    await writeProjectManifest(projectRoot, manifest)
    await writeFile(join(projectRoot, '.writellm', 'history.git', 'HEAD'), 'restored-history')
    await writeFile(
      journal,
      JSON.stringify({
        format: 'writellm-history-restore',
        formatVersion: 1,
        projectId,
        projectRootName,
        token,
        phase: 'history-moved',
        targetOid: 'b'.repeat(40)
      })
    )

    await recoverIncompleteHistoryRestore(projectRoot, silentLog)
    expect(await readFile(join(projectRoot, 'original.txt'), 'utf8')).toBe('original')
    expect(await readFile(join(projectRoot, '.writellm', 'history.git', 'HEAD'), 'utf8')).toBe(
      'restored-history'
    )

    await rename(projectRoot, rollback)
    await mkdir(join(failed, '.writellm'), { recursive: true })
    await writeProjectManifest(failed, manifest)
    await rename(
      resolveProjectPath(rollback, PROJECT_HISTORY_RELATIVE_PATH),
      resolveProjectPath(failed, PROJECT_HISTORY_RELATIVE_PATH)
    )
    await writeFile(
      resolveProjectPath(failed, PROJECT_HISTORY_IGNORE_RELATIVE_PATH),
      'preserved ignore rules'
    )
    const interruptedRollback = JSON.stringify({
      format: 'writellm-history-restore',
      formatVersion: 1,
      projectId,
      projectRootName,
      token,
      phase: 'history-moved',
      targetOid: 'c'.repeat(40)
    })
    await writeFile(journal, interruptedRollback)

    await recoverIncompleteHistoryRestore(projectRoot, silentLog)
    await expect(readFile(join(projectRoot, 'original.txt'), 'utf8')).resolves.toBe('original')
    await expect(
      readFile(join(projectRoot, PROJECT_HISTORY_RELATIVE_PATH, 'HEAD'), 'utf8')
    ).resolves.toBe('restored-history')
    await expect(
      readFile(resolveProjectPath(projectRoot, PROJECT_HISTORY_IGNORE_RELATIVE_PATH), 'utf8')
    ).resolves.toBe('preserved ignore rules')
    await expect(access(failed)).rejects.toMatchObject({ code: 'ENOENT' })

    await mkdir(failed)
    await writeFile(journal, interruptedRollback)
    await recoverIncompleteHistoryRestore(projectRoot, silentLog)
    await expect(access(failed)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(journal)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['another project', 'a symbolic link'])(
    'does not move the selected directory when it is %s',
    async (kind) => {
      const parent = await mkdtemp(join(tmpdir(), 'writellm-restore-ownership-'))
      temporaryDirectories.push(parent)
      const manifest = createProjectManifest()
      const journal = {
        format: 'writellm-history-restore',
        formatVersion: 1,
        projectId: manifest.projectId,
        projectRootName: 'selected.writellm',
        token: crypto.randomUUID(),
        phase: 'candidate-installed',
        targetOid: 'a'.repeat(40)
      }
      const paths = historyRestorePaths(parent, journal)
      const symbolic = kind === 'a symbolic link'
      const existing = symbolic ? join(parent, 'target.writellm') : paths.projectRoot
      await mkdir(join(existing, '.writellm'), { recursive: true })
      await writeProjectManifest(existing, symbolic ? manifest : createProjectManifest())
      await writeFile(join(existing, 'sentinel.txt'), 'current project')
      if (symbolic) await symlink(existing, paths.projectRoot, 'junction')
      await mkdir(join(paths.rollback, '.writellm'), { recursive: true })
      await writeProjectManifest(paths.rollback, manifest)
      await writeFile(paths.journal, JSON.stringify(journal))

      await expect(recoverIncompleteHistoryRestore(paths.projectRoot, silentLog)).rejects.toThrow(
        'Failed to recover an interrupted project history restore'
      )
      await expect(readFile(join(paths.projectRoot, 'sentinel.txt'), 'utf8')).resolves.toBe(
        'current project'
      )
      await expect(readProjectManifest(paths.rollback)).resolves.toEqual(manifest)
      await expect(access(paths.journal)).resolves.toBeUndefined()
      await expect(access(paths.failed)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  )

  it('blocks journal replay while another manager has the installed candidate open', async () => {
    const { parent, appDatabase, recentProjects, manager } = await testEnvironment()
    const current = await existingProject(parent, 'live-restore-candidate.writellm')
    const opened = await manager.open(current.projectRoot)
    const sessionId = opened.activeProject?.projectSessionId
    if (sessionId === undefined) throw new Error('Missing project session')
    const journal = {
      format: 'writellm-history-restore',
      formatVersion: 1,
      projectId: current.manifest.projectId,
      projectRootName: basename(current.projectRoot),
      token: crypto.randomUUID(),
      phase: 'history-moved',
      targetOid: 'a'.repeat(40)
    }
    const paths = historyRestorePaths(parent, journal)
    await mkdir(join(paths.rollback, '.writellm'), { recursive: true })
    await writeProjectManifest(paths.rollback, current.manifest)
    await writeFile(paths.journal, JSON.stringify(journal))
    const alias = join(parent, 'alias.writellm')
    await symlink(current.projectRoot, alias, 'junction')
    const second = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 }
    })

    await expect(second.open(alias)).rejects.toThrow('Failed to open project')
    expect(second.snapshot().recovery).toEqual({ kind: 'open', reason: 'lock-contended' })
    await expect(second.recoverStaleLockAndRetryOpen()).rejects.toThrow(
      'Failed to recover the stale project lock'
    )
    const context = manager.assertActiveSession(sessionId)
    expect(context.database.read((db) => db.prepare('SELECT 1').pluck().get())).toBe(1)
    await expect(access(paths.journal)).resolves.toBeUndefined()
    await expect(access(paths.rollback)).resolves.toBeUndefined()
    await expect(access(paths.failed)).rejects.toMatchObject({ code: 'ENOENT' })
    await manager.close()
    appDatabase.close()
  })

  it('recovers a stale rollback lock when the selected project root is missing', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const created = await existingProject(parent, 'missing-restore-root.writellm')
    const journal = {
      format: 'writellm-history-restore',
      formatVersion: 1,
      projectId: created.manifest.projectId,
      projectRootName: basename(created.projectRoot),
      token: crypto.randomUUID(),
      phase: 'original-moved',
      targetOid: 'a'.repeat(40)
    }
    const paths = historyRestorePaths(parent, journal)
    await rename(created.projectRoot, paths.rollback)
    await writeFile(paths.journal, JSON.stringify(journal))
    const stale = await ProjectWriteLock.acquire(paths.rollback, {
      logger: silentLog,
      heartbeatIntervalMs: 0,
      dependencies: { now: () => new Date('2000-01-01T00:00:00.000Z') }
    })

    await expect(manager.open(paths.projectRoot)).rejects.toThrow('Failed to open project')
    expect(manager.snapshot().recovery).toEqual({ kind: 'open', reason: 'lock-contended' })
    await expect(access(paths.projectRoot)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(manager.recoverStaleLockAndRetryOpen()).resolves.toMatchObject({
      state: 'open',
      activeProject: { projectId: created.manifest.projectId }
    })
    await expect(stale.release()).resolves.toBe(false)
    await expect(access(paths.journal)).rejects.toMatchObject({ code: 'ENOENT' })
    await manager.close()
    appDatabase.close()
  })

  it('keeps ambiguous create failures in recovery-required', async () => {
    const manager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects: { upsert: vi.fn() },
      dependencies: {
        createProject: async () => {
          throw new ProjectCreateError(new Error('rollback failed'), 'recovery-required')
        }
      }
    })

    await expect(manager.create({ parentDirectory: '/', name: 'selected' })).rejects.toThrow(
      'Failed to create and open project'
    )
    expect(manager.snapshot()).toEqual({
      state: 'recovery-required',
      activeProject: null,
      recovery: { kind: 'create' }
    })
  })

  it('keeps an opened project authoritative when recent metadata update fails', async () => {
    const calls: string[] = []
    const canonicalRoot = await mkdtemp(join(tmpdir(), 'writellm-project-manager-mocked-open-'))
    temporaryDirectories.push(canonicalRoot)
    await mkdir(join(canonicalRoot, '.writellm'))
    await writeFile(join(canonicalRoot, '.writellm', 'project.sqlite'), 'mock database')
    const database = {
      read: vi.fn(() => 'v1'),
      immediate: vi.fn(() => ({ recovered: 0, cancelled: 0, failed: 0 })),
      close: vi.fn(() => calls.push('database.close'))
    }
    const lock = { release: vi.fn(async () => calls.push('lock.release')) }
    const manifest = {
      format: 'writellm-project' as const,
      formatVersion: 1,
      projectId: '11111111-1111-4111-8111-111111111111',
      createdAt: '2026-07-14T00:00:00.000Z'
    }
    const recentProjects = {
      upsert: vi.fn(async () => {
        throw new Error('recent failed')
      })
    }
    const manager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      createManuscriptService: () => ({ listSections: () => [] }) as never,
      lockOptions: { heartbeatIntervalMs: 0 },
      dependencies: {
        canonicalizeRoot: async () => {
          calls.push('realpath')
          return canonicalRoot
        },
        readManifest: async () => {
          calls.push('manifest')
          return manifest
        },
        acquireLock: async () => {
          calls.push('lock')
          return lock as never
        },
        openDatabase: async () => {
          calls.push('database')
          return database as never
        }
      }
    })

    await expect(manager.open('/selected/alias')).resolves.toMatchObject({ state: 'open' })
    expect(calls).toEqual(['realpath', 'manifest', 'lock', 'database'])
    expect(manager.snapshot()).toMatchObject({ state: 'open' })
    await manager.close()
    expect(calls).toEqual([
      'realpath',
      'manifest',
      'lock',
      'database',
      'database.close',
      'lock.release'
    ])
  })

  it('allows at most one active project and creates a fresh session on every open', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const created = await existingProject(parent, 'one')

    const first = await manager.open(created.projectRoot)
    await expect(manager.open(created.projectRoot)).rejects.toThrow('must be closed')
    await manager.close()
    const second = await manager.open(created.projectRoot)

    expect(second.activeProject?.projectSessionId).not.toBe(first.activeProject?.projectSessionId)
    await manager.close()
    appDatabase.close()
  })

  it('publishes the project session before deferred index initialization finishes', async () => {
    const { parent, appDatabase, recentProjects } = await testEnvironment()
    const created = await existingProject(parent, 'background-index')
    let finishInitialization!: () => void
    const initialization = new Promise<void>((resolve) => {
      finishInitialization = resolve
    })
    let initialized = false
    const initialize = vi.fn(async () => {
      await initialization
      initialized = true
    })
    const closeIndex = vi.fn(async () => undefined)
    const projectIndex = {
      initialize,
      startInitialization: vi.fn(() => {
        void initialize()
      }),
      readiness: vi.fn(() => (initialized ? 'available' : 'preparing')),
      requestItemDelete: vi.fn(),
      close: closeIndex
    }
    const manager = new ProjectManager({
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      createKnowledgeRuntime: () => ({
        ...createTestKnowledgeRuntime(),
        projectIndex: projectIndex as never
      }),
      closeParticipants: {
        stopWorkersAndIndex: async (context) => context.projectIndex?.close()
      }
    })

    const opened = await manager.open(created.projectRoot)
    const sessionId = opened.activeProject?.projectSessionId
    expect(sessionId).toBeDefined()
    expect(projectIndex.startInitialization).toHaveBeenCalledOnce()
    expect(initialize).toHaveBeenCalledOnce()
    expect(initialized).toBe(false)
    expect(manager.assertActiveSession(sessionId as string).manuscript.getWorkspace()).toBeDefined()

    await manager.close()
    expect(closeIndex).toHaveBeenCalledOnce()
    expect(() => manager.assertActiveSession(sessionId as string)).toThrow(ProjectSessionError)
    finishInitialization()
    await initialization
    appDatabase.close()
  })

  it.each(['open', 'create'] as const)(
    'keeps the lock for close retry when %s fails after runtime start',
    async (entry) => {
      const { parent, appDatabase, recentProjects } = await testEnvironment()
      const name = 'failed-index-start'
      const projectRoot =
        entry === 'open'
          ? (await existingProject(parent, `${name}.writellm`)).projectRoot
          : join(parent, `${name}.writellm`)
      const original = new Error('Index startup failed')
      const features = createTestKnowledgeRuntime()
      vi.mocked(features.projectIndex.startInitialization).mockImplementationOnce(() => {
        throw original
      })
      const stopWorkersAndIndex = vi.fn().mockRejectedValueOnce(new Error('Index did not stop'))
      const parkWorkers = vi.fn()
      const revokeSubscriptions = vi.fn()
      const manager = new ProjectManager({
        createKnowledgeRuntime: () => features,
        applicationVersion: 'test',
        logger: silentLog,
        recentProjects,
        lockOptions: { heartbeatIntervalMs: 0 },
        closeParticipants: { parkWorkers, stopWorkersAndIndex, revokeSubscriptions }
      })
      const opening =
        entry === 'open'
          ? manager.open(projectRoot)
          : manager.create({ parentDirectory: parent, name })

      await expect(opening).rejects.toMatchObject({ cause: original })
      expect(manager.snapshot()).toEqual({
        state: 'recovery-required',
        activeProject: null,
        recovery: { kind: 'close' }
      })
      expect(await inspectProjectWriteLock(projectRoot, { logger: silentLog })).not.toBeNull()
      expect(parkWorkers).toHaveBeenCalledOnce()
      expect(revokeSubscriptions).toHaveBeenCalledOnce()

      await expect(manager.retryClose()).resolves.toMatchObject({ state: 'closed' })
      expect(stopWorkersAndIndex).toHaveBeenCalledTimes(2)
      expect(parkWorkers).toHaveBeenCalledOnce()
      expect(revokeSubscriptions).toHaveBeenCalledOnce()
      expect(await inspectProjectWriteLock(projectRoot, { logger: silentLog })).toBeNull()
      appDatabase.close()
    }
  )

  it('keeps the lock when database cleanup fails before workers start', async () => {
    const { parent, appDatabase, recentProjects } = await testEnvironment()
    const created = await existingProject(parent, 'assembly-close-failure')
    const original = new Error('Feature assembly failed')
    const stopWorkersAndIndex = vi.fn()
    const manager = new ProjectManager({
      createKnowledgeRuntime: () => {
        throw original
      },
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      closeParticipants: { stopWorkersAndIndex },
      dependencies: {
        openDatabase: async (options) => {
          const database = await openProjectDatabase(options)
          vi.spyOn(database, 'close').mockImplementationOnce(() => {
            throw new Error('Database did not close')
          })
          return database
        }
      }
    })
    await expect(manager.open(created.projectRoot)).rejects.toMatchObject({ cause: original })
    expect(manager.snapshot()).toMatchObject({ recovery: { kind: 'close' } })
    expect(await inspectProjectWriteLock(created.projectRoot, { logger: silentLog })).not.toBeNull()
    await expect(manager.retryClose()).resolves.toMatchObject({ state: 'closed' })
    expect(await inspectProjectWriteLock(created.projectRoot, { logger: silentLog })).toBeNull()
    expect(stopWorkersAndIndex).not.toHaveBeenCalled()
    appDatabase.close()
  })

  it('releases the transferred create lock if the first manifest read fails', async () => {
    const { parent, appDatabase, recentProjects } = await testEnvironment()
    const original = new Error('Manifest read failed')
    const manager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      dependencies: { readManifest: vi.fn(readProjectManifest).mockRejectedValueOnce(original) }
    })
    const name = 'read-manifest-retry'
    await expect(manager.create({ parentDirectory: parent, name })).rejects.toMatchObject({
      cause: original
    })
    expect(manager.snapshot()).toMatchObject({ recovery: { kind: 'open' } })
    expect(
      await inspectProjectWriteLock(join(parent, `${name}.writellm`), { logger: silentLog })
    ).toBeNull()
    await expect(manager.retryOpen()).resolves.toMatchObject({ state: 'open' })
    await manager.close()
    appDatabase.close()
  })

  it('recovers expired job leases before publishing an open project session', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const created = await existingProject(parent, 'lease-recovery')
    const database = await openProjectDatabase({
      projectRoot: created.projectRoot,
      manifest: created.manifest,
      applicationVersion: '1.0.0-test',
      log: silentLog
    })
    const store = new JobStore({
      database,
      projectId: created.manifest.projectId,
      log: silentLog,
      now: () => new Date('2020-01-01T00:00:00.000Z')
    })
    const job = store.enqueue({ type: 'rebuild_index', payload: { generationId: 'old' } }).job
    store.claimNext({ workerId: 'crashed-worker', leaseMs: 1_000 })
    database.close()

    await expect(manager.open(created.projectRoot)).resolves.toMatchObject({ state: 'open' })
    await manager.close()
    const verified = await openProjectDatabase({
      projectRoot: created.projectRoot,
      manifest: created.manifest,
      applicationVersion: '1.0.0-test',
      log: silentLog
    })
    expect(
      await verified.kysely
        .selectFrom('jobs')
        .select(['state', 'attempts', 'lease_owner'])
        .where('job_id', '=', job.jobId)
        .executeTakeFirstOrThrow()
    ).toEqual({ state: 'queued', attempts: 1, lease_owner: null })
    verified.close()
    appDatabase.close()
  })

  it('publishes the project identity before the index worker creates a missing index', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const created = await existingProject(parent, 'missing-index')
    const indexPath = resolveProjectPath(created.projectRoot, INDEX_DATABASE_RELATIVE_PATH)

    const opened = await manager.open(created.projectRoot)
    expect(opened.activeProject).toEqual({
      projectId: created.manifest.projectId,
      projectSessionId: expect.any(String),
      displayName: 'missing-index'
    })
    await expect(realpath(indexPath)).rejects.toMatchObject({ code: 'ENOENT' })

    await manager.close()
    appDatabase.close()
  })

  it('opens a manuscript while an incompatible index awaits worker recovery', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const created = await existingProject(parent, 'incompatible-index')
    const indexPath = resolveProjectPath(created.projectRoot, INDEX_DATABASE_RELATIVE_PATH)
    const index = new (await import('better-sqlite3')).default(indexPath)
    index.pragma('application_id = 123')
    index.close()

    const opened = await manager.open(created.projectRoot)
    expect(opened.state).toBe('open')

    await manager.close()
    appDatabase.close()
  })

  it('rejects a linked internal root before acquiring the project lock', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const created = await existingProject(parent, 'linked-internal-root')
    const outside = join(parent, 'outside-internal-root')
    await mkdir(outside)
    await writeFile(join(outside, 'sentinel.txt'), 'unchanged')
    await rm(join(created.projectRoot, '.writellm'), { recursive: true })
    await symlink(outside, join(created.projectRoot, '.writellm'))

    await expect(manager.open(created.projectRoot)).rejects.toThrow('Failed to open project')
    await expect(readFile(join(outside, 'sentinel.txt'), 'utf8')).resolves.toBe('unchanged')
    await expect(access(join(outside, 'project.lock'))).rejects.toMatchObject({ code: 'ENOENT' })

    appDatabase.close()
  })

  it('cleans stale import staging only after acquiring the project lock', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const created = await existingProject(parent, 'import-staging-lock')
    const staging = resolveProjectPath(created.projectRoot, MANUSCRIPT_IMPORT_STAGING_DIRECTORY)
    const plan = join(staging, 'plan')
    const stagedSource = join(plan, 'source.md')
    const lock = await ProjectWriteLock.acquire(created.projectRoot, {
      heartbeatIntervalMs: 0,
      logger: silentLog
    })
    try {
      await mkdir(plan, { recursive: true })
      await writeFile(stagedSource, 'Active import source')
      await expect(manager.open(created.projectRoot)).rejects.toThrow('Failed to open project')
      expect(manager.snapshot().recovery).toEqual({ kind: 'open', reason: 'lock-contended' })
      await expect(readFile(stagedSource, 'utf8')).resolves.toBe('Active import source')
    } finally {
      await lock.release()
    }

    await expect(manager.retryOpen()).resolves.toMatchObject({ state: 'open' })
    await expect(access(staging)).rejects.toMatchObject({ code: 'ENOENT' })
    await manager.close()
    appDatabase.close()
  })

  it('restores only through a locked manager transition and reopens with a new session', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const created = await existingProject(parent, 'managed-restore')
    const databasePath = resolveProjectPath(created.projectRoot, '.writellm/project.sqlite')
    const candidate = join(parent, 'candidate.sqlite')
    const database = new (await import('better-sqlite3')).default(databasePath)
    await database.backup(candidate)
    database.prepare("UPDATE project_meta SET updated_at = 'changed'").run()
    database.close()

    const restored = await manager.restoreDatabase({
      selectedRoot: created.projectRoot,
      candidateDatabase: candidate
    })
    expect(restored.state).toBe('open')
    expect(restored.activeProject?.projectId).toBe(created.manifest.projectId)
    expect(await inspectProjectWriteLock(created.projectRoot, { logger: silentLog })).not.toBeNull()
    const restoredDatabase = new (await import('better-sqlite3')).default(databasePath, {
      readonly: true
    })
    expect(restoredDatabase.prepare('SELECT updated_at FROM project_meta').pluck().get()).not.toBe(
      'changed'
    )
    restoredDatabase.close()

    await manager.close()
    appDatabase.close()
  })

  it('creates a verified snapshot through the live manager and restores it elsewhere', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const created = await existingProject(parent, 'snapshot-source')
    const opened = await manager.open(created.projectRoot)
    const sessionId = opened.activeProject?.projectSessionId
    if (sessionId === undefined) throw new Error('Missing project session')
    await manager.enableVersionHistory(sessionId)
    const snapshotRoot = join(parent, 'snapshot.writellm-snapshot')
    const manifest = await manager.createSnapshot(sessionId, snapshotRoot)
    expect(manifest.projectId).toBe(created.manifest.projectId)
    expect(manifest.snapshotFormatVersion === 2 && manifest.versionHistory.included).toBe(true)
    await manager.close()

    const restored = await manager.restoreSnapshot({
      snapshotRoot,
      destination: join(parent, 'snapshot-restored.writellm')
    })
    expect(restored.state).toBe('open')
    expect(restored.activeProject?.projectId).toBe(created.manifest.projectId)
    expect(restored.activeProject?.projectSessionId).not.toBe(sessionId)
    await expect(
      manager.versionHistoryState(restored.activeProject?.projectSessionId as string)
    ).resolves.toBe('ready')
    await manager.close()
    appDatabase.close()
  })

  it('exports the active manuscript through the live manager without exposing its root', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const created = await existingProject(parent, 'export-source')
    const opened = await manager.open(created.projectRoot)
    const sessionId = opened.activeProject?.projectSessionId
    if (sessionId === undefined) throw new Error('Missing project session')
    const destination = join(parent, 'whole manuscript')

    const exported = await manager.exportManuscript(sessionId, destination, 'native')

    expect(exported.packageName).toBe('whole manuscript')
    expect(exported.manifest.kind).toBe('native')
    expect(JSON.stringify(exported)).not.toContain(created.projectRoot)
    await expect(readFile(join(destination, 'manuscript.json'), 'utf8')).resolves.toContain(
      'Untitled Section'
    )
    await manager.close()
    appDatabase.close()
  })

  it('cancels an active PDF export without serializing the cancellation behind it', async () => {
    let markStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const renderPdfPublication: PdfPublicationRenderer = ({ signal }) =>
      new Promise((_resolve, reject) => {
        markStarted?.()
        signal?.addEventListener(
          'abort',
          () => reject(new Error('PDF publication was cancelled')),
          { once: true }
        )
      })
    const { parent, appDatabase, manager } = await testEnvironment({ renderPdfPublication })
    const created = await existingProject(parent, 'cancel-export-source')
    const opened = await manager.open(created.projectRoot)
    const sessionId = opened.activeProject?.projectSessionId
    if (sessionId === undefined) throw new Error('Missing project session')
    const destination = join(parent, 'cancelled PDF')

    const exporting = manager.exportManuscript(sessionId, destination, 'pdf')
    await started
    expect(manager.cancelManuscriptExport(sessionId)).toEqual({ cancelled: true })
    await expect(exporting).rejects.toThrow('Failed to export the project manuscript')
    expect(manager.cancelManuscriptExport(sessionId)).toEqual({ cancelled: false })
    await expect(access(destination)).rejects.toMatchObject({ code: 'ENOENT' })

    await manager.close()
    appDatabase.close()
  })

  it('rejects stale sessions, rejects immediately while closing, and guards delayed results', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const created = await existingProject(parent, 'session')
    const opened = await manager.open(created.projectRoot)
    const sessionId = opened.activeProject?.projectSessionId as string
    let resolveFlush: (() => void) | undefined
    const flush = new Promise<void>((resolve) => {
      resolveFlush = resolve
    })
    const closeManager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects: { upsert: vi.fn() },
      closeParticipants: { flushEditors: () => flush },
      lockOptions: { heartbeatIntervalMs: 0 }
    })
    await manager.close()
    const reopened = await closeManager.open(created.projectRoot)
    const currentSession = reopened.activeProject?.projectSessionId as string

    expect(() => closeManager.assertActiveSession(sessionId)).toThrow(ProjectSessionError)
    let resolveResult: ((value: string) => void) | undefined
    const delayed = new Promise<string>((resolve) => {
      resolveResult = resolve
    })
    const guarded = closeManager.guardDelayedResult(currentSession, delayed)
    const closing = closeManager.close()
    expect(closeManager.snapshot().state).toBe('closing')
    expect(() => closeManager.assertActiveSession(currentSession)).toThrow(ProjectSessionError)
    resolveResult?.('late')
    await expect(guarded).rejects.toThrow(ProjectSessionError)
    resolveFlush?.()
    await closing
    appDatabase.close()
  })

  it('closes in strict order and revokes the external session last', async () => {
    const { parent, appDatabase, recentProjects } = await testEnvironment()
    const created = await existingProject(parent, 'ordered')
    const order: string[] = []
    const manager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      closeParticipants: {
        flushEditors: async () => {
          order.push('flush')
        },
        stopJobClaims: async () => {
          order.push('claims')
        },
        parkWorkers: async () => {
          order.push('park')
        },
        stopWorkersAndIndex: async () => {
          order.push('workers')
        },
        revokeSubscriptions: async () => {
          order.push('revoke')
        }
      },
      dependencies: {
        openDatabase: async (options) => {
          const actual = await import('./project-database').then(({ openProjectDatabase }) =>
            openProjectDatabase(options)
          )
          const close = actual.close.bind(actual)
          actual.close = () => {
            order.push('database')
            close()
          }
          return actual
        },
        acquireLock: async (root, options) => {
          const actual = await import('./project-lock').then(({ ProjectWriteLock }) =>
            ProjectWriteLock.acquire(root, options)
          )
          const release = actual.release.bind(actual)
          actual.release = async () => {
            order.push('lock')
            return release()
          }
          return actual
        }
      }
    })

    await manager.open(created.projectRoot)
    await manager.close()
    expect(order).toEqual(['flush', 'claims', 'park', 'workers', 'database', 'lock', 'revoke'])
    appDatabase.close()
  })

  it('authorizes and bounds the final editor flush', async () => {
    const { parent, appDatabase, recentProjects } = await testEnvironment()
    const created = await existingProject(parent, 'flush-boundary')
    let authorization:
      | { projectSessionId: string; currentRevision: string | null; closingToken: string }
      | undefined
    let verifiedAuthorization: typeof authorization
    const manager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      finalFlushTimeoutMs: 10,
      lockOptions: { heartbeatIntervalMs: 0 },
      closeParticipants: {
        getCurrentRevision: async () => 'revision-1',
        flushEditors: async (_context, value) => {
          authorization = value
          expect(manager.authorizeFinalFlush(value.projectSessionId, value.closingToken)).toBe(
            _context
          )
          expect(() =>
            manager.authorizeFinalFlush(value.projectSessionId, value.closingToken)
          ).toThrow('not authorized')
          expect(() =>
            manager.authorizeFinalFlush(value.projectSessionId, crypto.randomUUID())
          ).toThrow('not authorized')
        },
        verifyFinalEditorFlush: async (_context, value) => {
          verifiedAuthorization = value
        }
      }
    })
    const opened = await manager.open(created.projectRoot)
    await manager.close()
    expect(authorization).toMatchObject({
      projectSessionId: opened.activeProject?.projectSessionId,
      currentRevision: 'revision-1'
    })
    expect(authorization?.closingToken).toMatch(/^[0-9a-f-]{36}$/)
    expect(verifiedAuthorization).toBe(authorization)
    expect(() =>
      manager.authorizeFinalFlush(
        authorization?.projectSessionId ?? '',
        authorization?.closingToken ?? ''
      )
    ).toThrow('not authorized')
    appDatabase.close()

    const timedOut = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects: { upsert: vi.fn() },
      finalFlushTimeoutMs: 10,
      closeParticipants: { flushEditors: () => new Promise<void>(() => undefined) },
      lockOptions: { heartbeatIntervalMs: 0 }
    })
    await timedOut.open(created.projectRoot)
    await expect(timedOut.close()).rejects.toThrow('Failed to close project cleanly')
    expect(timedOut.snapshot().state).toBe('recovery-required')
  })

  it('revokes authority and enters recovery-required while continuing cleanup after close failure', async () => {
    const { parent, appDatabase, recentProjects } = await testEnvironment()
    const created = await existingProject(parent, 'recovery')
    const error = new Error('flush failed')
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const revoke = vi.fn()
    const manager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      closeParticipants: {
        flushEditors: async () => {
          throw error
        },
        revokeSubscriptions: revoke
      }
    })
    const opened = await manager.open(created.projectRoot)

    await expect(manager.close()).rejects.toMatchObject({ cause: error })
    expect(manager.snapshot()).toEqual({
      state: 'recovery-required',
      activeProject: null,
      recovery: { kind: 'close' }
    })
    expect(() =>
      manager.assertActiveSession(opened.activeProject?.projectSessionId as string)
    ).toThrow()
    expect(revoke).toHaveBeenCalledOnce()
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'project_manager.close.editor_flush_failed', err: error }),
      expect.any(String)
    )
    expect(await inspectProjectWriteLock(created.projectRoot, { logger: silentLog })).toBeNull()
    appDatabase.close()
  })

  it('retries the unresolved close steps after a recovery-required close', async () => {
    const { parent, appDatabase, recentProjects } = await testEnvironment()
    const created = await existingProject(parent, 'retry-close')
    const stopWorkers = vi.fn().mockRejectedValueOnce(new Error('worker stop failed'))
    const revoke = vi
      .fn()
      .mockRejectedValueOnce(new Error('initial subscription revoke failed'))
      .mockRejectedValueOnce(new Error('retry subscription revoke failed'))
    const manager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      closeParticipants: { stopWorkersAndIndex: stopWorkers, revokeSubscriptions: revoke }
    })
    const opened = await manager.open(created.projectRoot)
    const context = manager.assertActiveSession(opened.activeProject?.projectSessionId as string)
    await expect(manager.close()).rejects.toThrow('Failed to close project cleanly')
    expect(manager.snapshot().state).toBe('recovery-required')
    expect(await inspectProjectWriteLock(created.projectRoot, { logger: silentLog })).not.toBeNull()
    expect(context.database.read((database) => database.prepare('SELECT 1').pluck().get())).toBe(1)
    expect(revoke).toHaveBeenCalledOnce()
    await expect(manager.locateMovedProject(created.projectRoot)).rejects.toThrow(
      'Retry the pending project close first'
    )
    await expect(manager.retryClose()).rejects.toThrow('Failed to retry closing the project')
    expect(manager.snapshot().state).toBe('recovery-required')
    expect(await inspectProjectWriteLock(created.projectRoot, { logger: silentLog })).toBeNull()
    await expect(manager.retryClose()).resolves.toEqual({ state: 'closed', activeProject: null })
    expect(stopWorkers).toHaveBeenCalledTimes(2)
    expect(revoke).toHaveBeenCalledTimes(3)
    appDatabase.close()
  })

  it.each(['stopJobClaims', 'parkWorkers'] as const)(
    'keeps the database and lock until %s succeeds on retry',
    async (step) => {
      const { parent, appDatabase, recentProjects } = await testEnvironment()
      const created = await existingProject(parent, 'retry-drain')
      const original = new Error('Could not drain project work')
      const participants = {
        stopJobClaims: vi.fn(),
        parkWorkers: vi.fn(),
        stopWorkersAndIndex: vi.fn(),
        revokeSubscriptions: vi.fn()
      }
      participants[step].mockRejectedValueOnce(original)
      const manager = new ProjectManager({
        createKnowledgeRuntime: createTestKnowledgeRuntime,
        applicationVersion: 'test',
        logger: silentLog,
        recentProjects,
        lockOptions: { heartbeatIntervalMs: 0 },
        closeParticipants: participants
      })
      const opened = await manager.open(created.projectRoot)
      const context = manager.assertActiveSession(opened.activeProject?.projectSessionId as string)
      await expect(manager.close()).rejects.toMatchObject({ cause: original })
      expect(participants.stopWorkersAndIndex).not.toHaveBeenCalled()
      expect(participants.revokeSubscriptions).toHaveBeenCalledOnce()
      expect(context.database.read((db) => db.prepare('SELECT 1').pluck().get())).toBe(1)
      expect(
        await inspectProjectWriteLock(created.projectRoot, { logger: silentLog })
      ).not.toBeNull()

      await expect(manager.retryClose()).resolves.toMatchObject({ state: 'closed' })
      expect(participants[step]).toHaveBeenCalledTimes(2)
      expect(participants.stopJobClaims).toHaveBeenCalledTimes(step === 'stopJobClaims' ? 2 : 1)
      expect(participants.stopWorkersAndIndex).toHaveBeenCalledOnce()
      expect(participants.revokeSubscriptions).toHaveBeenCalledOnce()
      expect(await inspectProjectWriteLock(created.projectRoot, { logger: silentLog })).toBeNull()
      appDatabase.close()
    }
  )

  it('supports retry-open, locate-moved, diagnostics export, return-to-closed, and create discard exits', async () => {
    const { parent, appDatabase, recentProjects } = await testEnvironment()
    const created = await existingProject(parent, 'recovery-exits')
    let failOpen = true
    const manager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      dependencies: {
        openDatabase: async (options) => {
          if (failOpen) {
            failOpen = false
            throw new Error('open failed')
          }
          return openProjectDatabase(options)
        }
      },
      exportDiagnostics: async () => ({ exported: true })
    })
    await expect(manager.open(created.projectRoot)).rejects.toThrow('Failed to open project')
    await expect(manager.retryOpen()).resolves.toMatchObject({ state: 'open' })
    await manager.close()

    await expect(manager.open(join(parent, 'missing-project'))).rejects.toThrow()
    await expect(manager.exportDiagnostics()).resolves.toEqual({ exported: true })
    await expect(manager.returnToClosed()).resolves.toEqual({
      state: 'closed',
      activeProject: null
    })

    await expect(manager.open(join(parent, 'missing-project'))).rejects.toThrow()
    await expect(manager.locateMovedProject(created.projectRoot)).resolves.toMatchObject({
      state: 'open'
    })
    await manager.close()

    const incompleteRoot = join(parent, 'incomplete.writellm')
    await mkdir(incompleteRoot, { recursive: true })
    await mkdir(join(incompleteRoot, '.writellm'), { recursive: true })
    const discardManager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      dependencies: {
        createProject: async () => {
          throw new ProjectCreateError(new Error('ambiguous create'), 'recovery-required')
        }
      }
    })
    await expect(
      discardManager.create({ parentDirectory: parent, name: 'incomplete' })
    ).rejects.toThrow('Failed to create and open project')
    await expect(discardManager.discardIncompleteCreate()).resolves.toEqual({
      state: 'closed',
      activeProject: null
    })
    await expect(realpath(incompleteRoot)).rejects.toMatchObject({ code: 'ENOENT' })
    appDatabase.close()
  })

  it('recovers an observed stale lock and retries the failed open', async () => {
    const { parent, appDatabase, manager } = await testEnvironment()
    const created = await existingProject(parent, 'stale-lock-recovery')
    const ownerToken = '11111111-1111-4111-8111-111111111111'
    const lockDirectory = resolveProjectPath(created.projectRoot, PROJECT_LOCK_RELATIVE_PATH)
    await mkdir(lockDirectory)
    await writeFile(
      join(lockDirectory, `${ownerToken}.json`),
      JSON.stringify({
        ownerToken,
        pid: 1234,
        host: 'stale-host',
        acquiredAt: '2000-01-01T00:00:00.000Z',
        heartbeatAt: '2000-01-01T00:00:00.000Z'
      })
    )

    await expect(manager.open(created.projectRoot)).rejects.toThrow('Failed to open project')
    expect(manager.snapshot()).toEqual({
      state: 'recovery-required',
      activeProject: null,
      recovery: { kind: 'open', reason: 'lock-contended' }
    })

    await expect(manager.recoverStaleLockAndRetryOpen()).resolves.toMatchObject({ state: 'open' })
    await manager.close()
    appDatabase.close()
  })

  it('switches strictly by completing close before opening the selected project', async () => {
    const { parent, appDatabase, recentProjects } = await testEnvironment()
    const first = await existingProject(parent, 'first')
    const second = await existingProject(parent, 'second')
    const events: string[] = []
    const manager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      closeParticipants: {
        revokeSubscriptions: async () => {
          events.push('closed')
        }
      },
      dependencies: {
        canonicalizeRoot: async (root) => {
          events.push(`open:${basename(root)}`)
          return realpath(root)
        }
      }
    })
    await manager.open(first.projectRoot)
    events.length = 0

    const switched = await manager.switch(second.projectRoot)
    expect(events).toEqual(['closed', 'open:second'])
    expect(switched.activeProject?.projectId).toBe(second.manifest.projectId)
    await manager.close()
    appDatabase.close()
  })

  it('requeues runtime work on close and completes it once after reopen without spending an attempt', async () => {
    const { parent, appDatabase, recentProjects } = await testEnvironment()
    const created = await existingProject(parent, 'runtime-reopen')
    let firstExecutions = 0
    const firstRegistry = new JobHandlerRegistry()
    firstRegistry.register('artifact_cleanup', async ({ signal }) => {
      firstExecutions += 1
      await new Promise<void>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    const firstManager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      createRuntime: (options) =>
        new ProjectRuntime({ ...options, registry: firstRegistry, pollIntervalMs: 5 })
    })
    const firstOpen = await firstManager.open(created.projectRoot)
    const firstContext = firstManager.assertActiveSession(
      firstOpen.activeProject?.projectSessionId as string
    )
    const job = firstContext.jobs.enqueue({
      type: 'artifact_cleanup',
      payload: { cleanupId: 'manager-runtime' },
      maxAttempts: 1
    }).job
    firstContext.runtime.scheduler.wake()
    await waitFor(() => firstContext.jobs.require(job.jobId).state === 'running')
    await firstManager.close()
    expect(firstExecutions).toBe(1)

    let resumedExecutions = 0
    const secondRegistry = new JobHandlerRegistry()
    secondRegistry.register('artifact_cleanup', async () => {
      resumedExecutions += 1
    })
    const secondManager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects,
      lockOptions: { heartbeatIntervalMs: 0 },
      createRuntime: (options) =>
        new ProjectRuntime({ ...options, registry: secondRegistry, pollIntervalMs: 5 })
    })
    const reopened = await secondManager.open(created.projectRoot)
    const secondContext = secondManager.assertActiveSession(
      reopened.activeProject?.projectSessionId as string
    )
    await waitFor(() => secondContext.jobs.require(job.jobId).state === 'succeeded')
    expect(secondContext.jobs.require(job.jobId).attempts).toBe(1)
    expect(resumedExecutions).toBe(1)
    expect(secondContext.jobs.listTransitions(job.jobId).map(({ event }) => event)).toEqual([
      'enqueued',
      'claimed',
      'project_close_requeued',
      'claimed',
      'completed'
    ])
    await secondManager.close()
    appDatabase.close()
  })

  it('updates recent metadata by stable manifest ID after a project move', async () => {
    const { parent, appDatabase, recentProjects, manager } = await testEnvironment()
    const created = await existingProject(parent, 'original')
    await manager.open(created.projectRoot)
    await manager.close()
    const moved = join(parent, 'renamed')
    await rename(created.projectRoot, moved)

    await manager.open(moved)
    expect(await recentProjects.list()).toEqual([
      expect.objectContaining({
        projectId: created.manifest.projectId,
        projectPath: await realpath(moved),
        displayName: 'renamed'
      })
    ])
    await manager.close()
    appDatabase.close()
  })

  it('exposes stale-lock recovery only as an explicit root and observed-owner operation', async () => {
    const recover = vi.fn(async () => true)
    const manager = new ProjectManager({
      createKnowledgeRuntime: createTestKnowledgeRuntime,
      applicationVersion: 'test',
      logger: silentLog,
      recentProjects: { upsert: vi.fn() },
      dependencies: {
        canonicalizeRoot: async () => '/canonical/selected',
        recoverStaleLock: recover
      }
    })
    const staleBefore = new Date('2026-07-14T12:00:00.000Z')

    await expect(
      manager.recoverStaleLock({
        selectedRoot: '/selected',
        observedOwnerToken: 'observed-owner',
        staleBefore
      })
    ).resolves.toBe(true)
    expect(recover).toHaveBeenCalledWith(
      '/canonical/selected',
      expect.objectContaining({
        expectedOwnerToken: 'observed-owner',
        staleBefore
      })
    )
    expect(manager.snapshot()).toEqual({ state: 'closed', activeProject: null })
  })
})

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for project runtime state')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
