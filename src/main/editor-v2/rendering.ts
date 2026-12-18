import { BrowserWindow, dialog } from 'electron'
import type { Logger } from 'pino'
import type { V2Request, V2Result } from '../../shared/contracts/editor-v2'
import { sha256 } from '../../shared/hash'
import type { ProjectContext } from '../project/project-context'
import { writeAtomicFile } from '../storage/atomic-file'
import { createV2Compiler, V2CompileError } from './compiler'
import { grantV2Preview, registerV2PreviewHandler, revokeV2Preview } from './preview-protocol'
import { type CachedV2Pdf, maxCacheBytes, maxCacheEntries, V2DiskCache } from './rendering-cache'
import { bindV2Pdf, inspectV2Pdf, selectV2Source } from './rendering-pdf'
import {
  defaultSourceOptions,
  prepareV2Source,
  type V2SourceOptions,
  zipV2Source
} from './rendering-source'
import { publishV2SourceFolder, V2ExportExistsError } from './source-export'
import type { V2Compiler, V2Snapshot } from './types'

const cancelled: V2Result = { status: 'cancelled' }

type BoundSnapshot = Pick<V2Snapshot, 'digest' | 'sections' | 'map'>
interface Preview extends ReturnType<typeof bindV2Pdf>, CachedV2Pdf {
  snapshot: BoundSnapshot
  url: string
}

interface RenderJob {
  controller: AbortController
  snapshot: V2Snapshot
  compiler: V2Compiler
  settle(result: V2Result): void
}

interface ProjectPreviews {
  epoch: number
  cache: Map<string, CachedV2Pdf>
  disk?: V2DiskCache
  active?: Preview
  retiringUrl?: string
  running?: RenderJob
  pending?: RenderJob
  compiler?: V2Compiler
}

const projects = new Map<string, ProjectPreviews>()
const revokedSessions = new Set<string>()
let log: Pick<Logger, 'info' | 'error'> | undefined
let protocolRegistered = false

export function registerV2Protocol(logger?: Pick<Logger, 'info' | 'error'>): void {
  log = logger ?? log
  if (protocolRegistered) return
  registerV2PreviewHandler()
  protocolRegistered = true
}

export function renderV2(
  ctx: ProjectContext,
  snapshot: V2Snapshot,
  compiler: V2Compiler,
  allowBlank = false
): Promise<V2Result> {
  if (revokedSessions.has(ctx.projectSessionId)) return Promise.resolve(cancelled)
  const project = projects.get(ctx.projectSessionId) ?? createProjectPreviews(ctx)
  projects.set(ctx.projectSessionId, project)
  cancelV2(ctx.projectSessionId)
  project.compiler = compiler
  const hasBody = snapshot.sections.some(({ fragments }) =>
    fragments.some(({ source }) => source.trim() !== '')
  )
  if (snapshot.sections.length === 0 || (!allowBlank && !hasBody)) {
    return Promise.resolve({ status: 'empty' })
  }
  const controller = new AbortController()
  const release = ctx.operations?.track(controller)
  return new Promise((resolve) => {
    const abort = () => settle(cancelled)
    const settle = (result: V2Result) => {
      controller.signal.removeEventListener('abort', abort)
      release?.()
      resolve(result)
    }
    controller.signal.addEventListener('abort', abort, { once: true })
    project.pending = { controller, snapshot, compiler, settle }
    runPending(project)
  })
}

function createProjectPreviews(ctx: ProjectContext): ProjectPreviews {
  const projectId = ctx.manifest?.projectId
  return {
    epoch: 0,
    cache: new Map(),
    ...(projectId === undefined ? {} : { disk: new V2DiskCache(projectId, log) })
  }
}

export function cancelV2(sessionId: string): void {
  const project = projects.get(sessionId)
  if (project === undefined) return
  project.epoch++
  project.pending?.controller.abort()
  delete project.pending
  project.running?.controller.abort()
}

export function revokeV2(sessionId: string): void {
  revokedSessions.add(sessionId)
  const project = projects.get(sessionId)
  cancelV2(sessionId)
  projects.delete(sessionId)
  if (project?.active) revokeV2Preview(project.active.url)
  if (project?.retiringUrl) revokeV2Preview(project.retiringUrl)
  project?.cache.clear()
}

function runPending(project: ProjectPreviews): void {
  if (project.running !== undefined || project.pending === undefined) return
  const job = project.pending
  delete project.pending
  if (job.controller.signal.aborted) return
  project.running = job
  void runRender(project, job)
}

async function runRender(project: ProjectPreviews, job: RenderJob): Promise<void> {
  const {
    snapshot,
    compiler,
    controller: { signal }
  } = job
  const started = Date.now()
  const key = JSON.stringify([compiler.identity, snapshot.digest])
  try {
    let cached = project.cache.get(key)
    if (cached === undefined || sha256(cached.pdf.bytes) !== cached.pdf.pdfDigest) {
      project.cache.delete(key)
      if (project.disk !== undefined)
        cached = await project.disk.read(snapshot, compiler.identity, signal)
    }
    signal.throwIfAborted()
    const cacheHit = cached !== undefined
    if (cached === undefined) {
      log?.info({ event: 'manuscript.editor_v2.render.started', inputDigest: snapshot.digest })
      const output = await compiler.compile(snapshot, signal)
      const pdf = await inspectV2Pdf(output, snapshot, signal)
      cached = { pdf, compilerIdentity: compiler.identity }
      await project.disk?.write(snapshot, cached, signal)
    }
    signal.throwIfAborted()
    remember(project.cache, key, cached)
    const { pdf } = cached
    const summary = [...pdf.warnings]
    if (cached.compilerIdentity !== compiler.identity) {
      summary.push('Showing a saved preview. The offline LaTeX compiler is unavailable.')
    }
    const binding = createPreview(snapshot, cached, grantV2Preview(pdf.bytes))
    if (project.retiringUrl !== undefined) revokeV2Preview(project.retiringUrl)
    if (project.active !== undefined) project.retiringUrl = project.active.url
    project.active = binding
    log?.info({
      event: 'manuscript.editor_v2.render.completed',
      inputDigest: snapshot.digest,
      bytes: pdf.bytes.length,
      cacheHit,
      durationMs: Date.now() - started
    })
    job.settle({
      status: 'ready',
      digest: snapshot.digest,
      previewUrl: binding.url,
      pages: binding.pages,
      ...(summary.length === 0 ? {} : { summary })
    })
  } catch (err) {
    log?.error({
      event: 'manuscript.editor_v2.render.failed',
      err,
      cancelled: signal.aborted,
      inputDigest: snapshot.digest,
      durationMs: Date.now() - started
    })
    job.settle(signal.aborted ? cancelled : compileFailure(err))
  } finally {
    delete project.running
    runPending(project)
  }
}

function remember(cache: Map<string, CachedV2Pdf>, key: string, cached: CachedV2Pdf): void {
  cache.delete(key)
  cache.set(key, cached)
  let bytes = [...cache.values()].reduce((total, entry) => total + entry.pdf.bytes.length, 0)
  for (const [oldKey, entry] of cache) {
    if (cache.size <= maxCacheEntries && bytes <= maxCacheBytes) break
    cache.delete(oldKey)
    bytes -= entry.pdf.bytes.length
  }
}

function compileFailure(err: unknown): V2Result {
  if (err instanceof V2CompileError) {
    if (err.code === 'cancelled') return cancelled
    if (err.code === 'unavailable') {
      return { status: 'unavailable', message: 'The offline LaTeX compiler is unavailable.' }
    }
    const line = err.line
    return {
      status: 'failed',
      message: err.message,
      ...(line !== undefined && Number.isSafeInteger(line) && line > 0 ? { line } : {})
    }
  }
  return { status: 'failed', message: 'The PDF preview could not be prepared.' }
}

function createPreview(snapshot: V2Snapshot, cached: CachedV2Pdf, url: string): Preview {
  const { digest, sections, map } = snapshot
  return { ...cached, snapshot: { digest, sections, map }, url, ...bindV2Pdf(cached.pdf, snapshot) }
}

export function rebindV2(ctx: ProjectContext, snapshot: V2Snapshot): void {
  const project = projects.get(ctx.projectSessionId)
  const preview = project?.active
  if (
    project === undefined ||
    preview === undefined ||
    preview.snapshot.digest !== snapshot.digest ||
    !sameSections(preview.snapshot, snapshot, false)
  ) {
    return
  }
  project.epoch++
  project.active = createPreview(snapshot, preview, preview.url)
}

export function locateV2(
  ctx: ProjectContext,
  request: Extract<V2Request, { action: 'locate' }>
): V2Result {
  const preview = projects.get(ctx.projectSessionId)?.active
  if (preview === undefined || preview.snapshot.digest !== request.digest) {
    return { status: 'conflict', message: 'This PDF page is out of date.' }
  }
  const selection = selectV2Source(
    preview.pdf,
    preview.snapshot,
    preview.pagesByLine,
    request.page,
    request.text
  )
  return selection === undefined
    ? { status: 'conflict', message: 'Choose a paragraph or section to locate this text.' }
    : { status: 'ready', ...selection }
}

export async function exportV2(
  ctx: ProjectContext,
  snapshot: V2Snapshot,
  approvedDigest?: string,
  sourceOptions?: V2SourceOptions
): Promise<V2Result> {
  const sessionId = ctx.projectSessionId
  if (revokedSessions.has(sessionId)) return cancelled
  const project = projects.get(sessionId) ?? createProjectPreviews(ctx)
  projects.set(sessionId, project)
  const preview = project.active
  const source = approvedDigest === undefined
  if (!source && approvedDigest !== snapshot.digest) {
    return { status: 'conflict', message: 'Review the current manuscript PDF before exporting.' }
  }
  const reviewed =
    preview !== undefined &&
    preview.snapshot.digest === snapshot.digest &&
    sameSections(preview.snapshot, snapshot, true) &&
    sha256(preview.pdf.bytes) === preview.pdf.pdfDigest
      ? preview
      : undefined
  if (!source && reviewed === undefined) {
    const result = await renderV2(ctx, snapshot, project.compiler ?? createV2Compiler())
    return result.status === 'ready'
      ? { ...result, message: 'Review the rebuilt PDF before exporting.' }
      : result
  }

  const epoch = project.epoch
  const controller = new AbortController()
  const release = ctx.operations?.track(controller)
  const current = () =>
    !controller.signal.aborted &&
    !revokedSessions.has(sessionId) &&
    projects.get(sessionId)?.epoch === epoch
  try {
    const options = {
      delivery: sourceOptions?.delivery ?? defaultSourceOptions.delivery,
      citationMode: sourceOptions?.citationMode ?? defaultSourceOptions.citationMode,
      includeBibtex: sourceOptions?.includeBibtex ?? defaultSourceOptions.includeBibtex,
      singleFile: sourceOptions?.singleFile ?? defaultSourceOptions.singleFile
    }
    const folder = source && options.delivery === 'folder'
    const target = await chooseV2ExportDestination(source, folder)
    if (target === undefined || !current()) return cancelled
    let bytes: number
    let verified = true
    if (source) {
      const prepared = prepareV2Source(
        snapshot,
        reviewed?.compilerIdentity ?? project.compiler?.identity ?? null,
        reviewed !== undefined && reviewed.compilerIdentity === project.compiler?.identity,
        options
      )
      verified = prepared.verified
      if (folder) {
        const published = await publishV2SourceFolder(target, prepared.files, current, (err) =>
          log?.error({ event: 'manuscript.editor_v2.export.cleanup_failed', err })
        )
        if (!published) return cancelled
        bytes = prepared.size
      } else {
        const zip = await zipV2Source(prepared.files)
        if (!(await publishV2File(target, zip, current))) return cancelled
        bytes = zip.length
      }
    } else {
      if (reviewed === undefined || !(await publishV2File(target, reviewed.pdf.bytes, current)))
        return cancelled
      bytes = reviewed.pdf.bytes.length
    }
    log?.info({
      event: 'manuscript.editor_v2.export.completed',
      inputDigest: snapshot.digest,
      format: source ? 'source' : 'pdf',
      bytes
    })
    return {
      status: 'exported',
      digest: snapshot.digest,
      ...(!verified ? { message: 'Unverified LaTeX source exported.' } : {})
    }
  } catch (err) {
    log?.error({ event: 'manuscript.editor_v2.export.failed', err, inputDigest: snapshot.digest })
    if (err instanceof V2ExportExistsError)
      return { status: 'failed', message: 'The export destination already exists.' }
    return { status: 'failed', message: 'The manuscript export could not be saved.' }
  } finally {
    release?.()
  }
}

async function chooseV2ExportDestination(source: boolean, folder: boolean) {
  const owner = BrowserWindow.getFocusedWindow()
  if (folder) {
    const options: Electron.OpenDialogOptions = {
      title: 'Choose a parent folder for the LaTeX project',
      properties: ['openDirectory', 'createDirectory']
    }
    const target =
      owner === null
        ? await dialog.showOpenDialog(options)
        : await dialog.showOpenDialog(owner, options)
    return target.canceled ? undefined : target.filePaths[0]
  }
  const options = {
    title: source ? 'Export LaTeX project' : 'Export PDF',
    defaultPath: source ? 'manuscript-source.zip' : 'manuscript.pdf',
    filters: source
      ? [{ name: 'ZIP archive', extensions: ['zip'] }]
      : [{ name: 'PDF', extensions: ['pdf'] }]
  }
  const target =
    owner === null
      ? await dialog.showSaveDialog(options)
      : await dialog.showSaveDialog(owner, options)
  return target.canceled ? undefined : target.filePath
}

async function publishV2File(target: string, bytes: Buffer, current: () => boolean) {
  const published = await writeAtomicFile(target, bytes, {
    shouldRename: current,
    publishWithoutReplacement: true
  })
  if (!published && current())
    throw new V2ExportExistsError('The export destination already exists')
  return published
}

function sameSections(before: BoundSnapshot, after: BoundSnapshot, revisions: boolean): boolean {
  return (
    before.sections.length === after.sections.length &&
    before.sections.every((section, index) => {
      const next = after.sections[index]
      if (next === undefined || section.sectionId !== next.sectionId) return false
      if (!revisions) {
        return (
          section.fragments.map(({ source }) => source).join('') ===
          next.fragments.map(({ source }) => source).join('')
        )
      }
      return (
        section.revisionId === next.revisionId &&
        section.fragments.length === next.fragments.length &&
        section.fragments.every((fragment, fragmentIndex) => {
          const other = next.fragments[fragmentIndex]
          return other?.source === fragment.source && other.fragmentId === fragment.fragmentId
        })
      )
    })
  )
}
