import { publishDirectoryExclusive } from './publish-directory'
import { lstat, mkdtemp, realpath, rm, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import Database from 'better-sqlite3'
import { app, BrowserWindow, dialog } from 'electron'
import pino, { type Logger } from 'pino'
import type { V2Request, V2Result } from '../../shared/contracts/editor-v2'
import { sha256 } from '../../shared/hash'
import { assertDatabaseIntegrity } from '../db/integrity'
import { ManuscriptAssetService } from '../manuscript/asset-service'
import { ManuscriptService } from '../manuscript/manuscript-service'
import type { ProjectContext } from '../project/project-context'
import { openProjectDatabase } from '../project/project-database'
import { ProjectFilesystem } from '../project/project-filesystem'
import { createProjectManifest, writeProjectManifest } from '../project/project-manifest'
import { PROJECT_DATABASE_RELATIVE_PATH } from '../project/project-paths'
import {
  createProjectSnapshot,
  PROJECT_SNAPSHOT_MANIFEST_FILE,
  type ProjectSnapshotFile,
  type SnapshotBarrier
} from '../project/project-snapshot'
import { ReferenceLibraryService } from '../references/reference-library-service'
import { assembleV2 } from './assembly'
import { V2CompileError } from './compiler'
import { ConversionBlocked, planConversion, rewriteConversionDatabase } from './conversion-data'
import { conversionFileRecords, verifyConversionFiles } from './conversion-files'
import { inspectV2Pdf } from './rendering-pdf'
import type { V2Compiler } from './types'

type ConversionRequest = Extract<V2Request, { action: 'convert' }> | { action: 'conversionPlan' }

interface ConversionOptions {
  log?: Pick<Logger, 'info' | 'warn' | 'error'>
  chooseDestination?: (ctx: ProjectContext) => Promise<string | undefined>
  applicationVersion?: string
}

const fallbackLog = pino({ enabled: false }).child({
  subsystem: 'project',
  component: 'editor-v2-conversion'
})
const active = new Map<string, AbortController>()
const cancelled = { status: 'cancelled' } as const
const alreadyHeld: SnapshotBarrier = {
  pauseMutations: async () => {},
  finalEditorFlush: async () => {},
  pauseFilePublishers: async () => {},
  resumeFilePublishers: async () => {},
  resumeMutations: async () => {}
}

export function cancelV2Conversion(sessionId: string): void {
  active.get(sessionId)?.abort()
}

export async function convertV2(
  ctx: ProjectContext,
  request: ConversionRequest,
  compiler: V2Compiler,
  options: ConversionOptions = {}
): Promise<V2Result> {
  const sessionId = ctx.projectSessionId
  if (active.has(sessionId))
    return { status: 'conflict', message: 'A conversion is already in progress.' }
  const controller = new AbortController()
  const signal = controller.signal
  active.set(sessionId, controller)
  const release = ctx.operations?.track(controller)
  const log = options.log ?? fallbackLog
  try {
    const source = ctx.database.read(captureData)
    const files = await verifyConversionFiles(ctx.filesystem, source.records, signal)
    const { losses, summary } = source.data
    const digest = conversionDigest(ctx, source.data.materialDigest, files, compiler.identity)
    if (request.action !== 'convert') return { status: 'ready', digest, losses, summary }

    const acceptedLosses = new Set(request.acceptedLosses)
    if (
      request.digest !== digest ||
      request.acceptedLosses.length !== losses.length ||
      acceptedLosses.size !== losses.length ||
      losses.some((loss) => !acceptedLosses.has(loss))
    ) {
      return {
        status: 'conflict',
        message: 'Review the current conversion plan and confirm each loss.',
        digest,
        losses,
        summary
      }
    }

    if (process.platform !== 'win32' && process.platform !== 'linux') {
      return {
        status: 'unavailable',
        message: 'Create-only project publication is unavailable on this platform.'
      }
    }
    const selected = await (options.chooseDestination ?? chooseDestination)(ctx)
    if (!selected || signal.aborted) return cancelled
    const destination = await validateDestination(ctx, selected)
    await publishConversion({
      ctx,
      destination,
      digest,
      compiler,
      signal,
      log,
      applicationVersion: options.applicationVersion ?? app.getVersion()
    })
    log.info(
      { event: 'project.conversion.completed', projectId: ctx.manifest.projectId },
      'Published V2 copy'
    )
    return { status: 'exported', digest, losses, summary }
  } catch (err) {
    log.error(
      { event: 'project.conversion.failed', err, projectId: ctx.manifest.projectId },
      'V2 conversion failed'
    )
    if (signal.aborted) return cancelled
    if (err instanceof V2CompileError) {
      return {
        status: err.code === 'unavailable' ? 'unavailable' : 'failed',
        message: err.message,
        line: err.line
      }
    }
    const block = findBlockedCause(err)
    return {
      status: block?.conflict ? 'conflict' : 'failed',
      message: block?.message ?? 'The converted project could not be verified and saved.'
    }
  } finally {
    release?.()
    active.delete(sessionId)
  }
}

class ConversionChanged extends ConversionBlocked {}

function findBlockedCause(err: unknown): { message: string; conflict: boolean } | undefined {
  for (let cause = err; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof ConversionBlocked) {
      return { message: cause.message, conflict: cause instanceof ConversionChanged }
    }
  }
  return undefined
}

function captureData(db: Database.Database) {
  const data = planConversion(db)
  return { data, records: conversionFileRecords(db, data.assetIds) }
}

function conversionDigest(
  ctx: ProjectContext,
  material: string,
  files: ProjectSnapshotFile[],
  toolchain: string
): string {
  return sha256(
    JSON.stringify([ctx.manifest.projectId, ctx.projectSessionId, material, files, toolchain])
  )
}

async function chooseDestination(ctx: ProjectContext): Promise<string | undefined> {
  const owner = BrowserWindow.getFocusedWindow()
  const options = {
    title: 'Save a V2 project copy',
    defaultPath: join(dirname(ctx.projectRoot), `${ctx.displayName} V2.writellm`)
  }
  const result = owner
    ? await dialog.showSaveDialog(owner, options)
    : await dialog.showSaveDialog(options)
  return result.canceled ? undefined : result.filePath
}

async function validateDestination(ctx: ProjectContext, selected: string): Promise<string> {
  if (!isAbsolute(selected)) throw new ConversionBlocked('Select a new project location.')
  const name = basename(selected)
  const parent = await realpath(dirname(selected))
  const source = await realpath(ctx.projectRoot)
  const fromSource = relative(source, parent)
  if (
    fromSource === '' ||
    (!isAbsolute(fromSource) && fromSource !== '..' && !fromSource.startsWith(`..${sep}`))
  ) {
    throw new ConversionBlocked('Choose a location outside the original project.')
  }
  const destination = join(parent, /\.writellm$/iu.test(name) ? name : `${name}.writellm`)
  await assertDestinationAbsent(destination)
  return destination
}

async function assertDestinationAbsent(destination: string): Promise<void> {
  await lstat(destination).then(
    () => {
      throw new ConversionBlocked('A project or file already exists at the selected location.')
    },
    (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err
    }
  )
}

async function publishWithoutReplacement(
  stage: string,
  destination: string,
  signal: AbortSignal
): Promise<void> {
  try {
    if (!(await publishDirectoryExclusive(stage, destination, () => !signal.aborted)))
      signal.throwIfAborted()
  } catch (err) {
    if ((err as { code?: unknown }).code === 17) {
      throw new ConversionBlocked('A project or file already exists at the selected location.', {
        cause: err
      })
    }
    throw new ConversionBlocked(
      'The system could not publish the copy with create-only protection.',
      { cause: err }
    )
  }
}

async function publishConversion(options: {
  ctx: ProjectContext
  destination: string
  digest: string
  compiler: V2Compiler
  signal: AbortSignal
  log: Pick<Logger, 'info' | 'warn' | 'error'>
  applicationVersion: string
}): Promise<void> {
  const { ctx, destination, digest, compiler, signal, log, applicationVersion } = options
  signal.throwIfAborted()
  const parent = dirname(destination)
  const workspace = await mkdtemp(join(parent, '.writellm-v2-'))
  if (dirname(workspace) !== parent || !basename(workspace).startsWith('.writellm-v2-')) {
    throw new Error('Conversion staging path escaped its parent')
  }
  const stage = join(workspace, 'project')
  try {
    const manifest = createProjectManifest({ manuscriptFormat: 'v2' })
    log.info(
      {
        event: 'project.conversion.started',
        projectId: ctx.manifest.projectId,
        copyProjectId: manifest.projectId
      },
      'Preparing V2 copy'
    )
    const snapshot = await createProjectSnapshot({
      sourceRoot: ctx.projectRoot,
      manifest: ctx.manifest,
      sourceDatabase: ctx.database,
      destination: stage,
      sourceAppVersion: applicationVersion,
      barrier: alreadyHeld,
      includeVersionHistory: false,
      log,
      inventoryFromBackup: async (db) => {
        const { data, records } = captureData(db)
        const inventory = await verifyConversionFiles(ctx.filesystem, records, signal)
        if (conversionDigest(ctx, data.materialDigest, inventory, compiler.identity) !== digest) {
          throw new ConversionChanged(
            'The source project changed. Review the current conversion plan.'
          )
        }
        return inventory
      }
    })
    signal.throwIfAborted()

    const filesystem = new ProjectFilesystem(stage, log)
    const databasePath = await filesystem.assertExistingRegularFile(PROJECT_DATABASE_RELATIVE_PATH)
    const stagedDb = new Database(databasePath, { fileMustExist: true })
    try {
      const plan = planConversion(stagedDb)
      rewriteConversionDatabase(
        stagedDb,
        plan,
        ctx.manifest.projectId,
        manifest.projectId,
        manifest.createdAt
      )
      assertDatabaseIntegrity(stagedDb, 'snapshot', 'full', log)
    } finally {
      stagedDb.close()
    }

    await writeProjectManifest(stage, manifest)
    await unlink(join(stage, PROJECT_SNAPSHOT_MANIFEST_FILE))
    const database = await openProjectDatabase({
      projectRoot: stage,
      filesystem,
      manifest,
      applicationVersion,
      log: log as Logger
    })
    try {
      const stagedContext = {
        projectRoot: stage,
        projectSessionId: ctx.projectSessionId,
        filesystem,
        database,
        manifest,
        manuscript: new ManuscriptService({ database, projectId: manifest.projectId, log }),
        manuscriptAssets: new ManuscriptAssetService({
          projectRoot: stage,
          database,
          projectId: manifest.projectId,
          log
        }),
        references: new ReferenceLibraryService({ database, log })
      } as ProjectContext
      const assembled = await assembleV2(stagedContext, undefined, compiler.identity)
      if (
        assembled.sections.some(({ fragments }) => fragments.some(({ source }) => source.trim()))
      ) {
        const output = await compiler.compile(assembled, signal)
        await inspectV2Pdf(output, assembled, signal)
      }
      const stagedFiles = await verifyConversionFiles(
        filesystem,
        database.read((db) =>
          conversionFileRecords(
            db,
            new Set(db.prepare('SELECT asset_id FROM manuscript_assets').pluck().all() as string[])
          )
        ),
        signal
      )
      if (JSON.stringify(stagedFiles) !== JSON.stringify(snapshot.files)) {
        throw new Error('Final conversion file inventory changed')
      }
    } finally {
      database.close()
    }

    await assertDestinationAbsent(destination)
    signal.throwIfAborted()
    await publishWithoutReplacement(stage, destination, signal)
  } finally {
    await rm(workspace, { recursive: true, force: true }).catch((err) => {
      log.error(
        { event: 'project.conversion.cleanup_failed', err },
        'Could not remove conversion staging'
      )
    })
  }
}
