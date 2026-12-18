import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, dialog } from 'electron'
import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sha256 } from '../../shared/hash'
import type { ProjectContext } from '../project/project-context'
import { V2CompileError } from './compiler'
import { serveV2Preview } from './preview-protocol'
import { cancelV2, exportV2, locateV2, rebindV2, renderV2, revokeV2 } from './rendering'
import { output } from './rendering-test-support'
import type { V2Compiler, V2Output, V2Snapshot } from './types'

vi.mock('electron', () => ({
  app: { getPath: vi.fn() },
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  protocol: { handle: vi.fn() }
}))

const sessions: string[] = []
const directories: string[] = []

afterEach(async () => {
  for (const id of sessions.splice(0)) revokeV2(id)
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
  vi.resetAllMocks()
})

describe('Editor V2 rendering', () => {
  it('only preflights blank section bodies when explicitly requested', async () => {
    const ctx = project()
    const emptyBody = snapshot({ source: '' })
    const engine = compiler()
    await expect(renderV2(ctx, emptyBody, engine)).resolves.toEqual({ status: 'empty' })
    await expect(renderV2(ctx, { ...emptyBody, sections: [] }, engine, true)).resolves.toEqual({
      status: 'empty'
    })
    expect(engine.compile).not.toHaveBeenCalled()
    await expect(renderV2(ctx, emptyBody, engine, true)).resolves.toMatchObject({ status: 'ready' })
  })

  it('reuses reviewed bytes by input and compiler identity and binds the resulting revision', async () => {
    const ctx = project()
    const before = snapshot()
    const engine = compiler()
    const rendered = await renderV2(ctx, before, engine)
    expect(rendered).toMatchObject({
      status: 'ready',
      digest: before.digest,
      pages: [{ sectionId: before.sections[0]?.sectionId, page: 1 }]
    })

    const after = snapshot({
      sectionId: before.sections[0]?.sectionId,
      digest: before.digest
    })
    rebindV2(ctx, after)
    const located = locateV2(ctx, {
      action: 'locate',
      digest: after.digest,
      page: 1,
      text: 'reviewed paragraph'
    })
    expect(located).toEqual({
      status: 'ready',
      selection: {
        sectionId: after.sections[0]?.sectionId,
        revisionId: after.sections[0]?.revisionId,
        fragmentId: after.sections[0]?.fragments[0]?.fragmentId,
        start: 5,
        end: 23
      }
    })

    const unavailable = vi.fn(async () => {
      throw new V2CompileError('unavailable')
    })
    const reused = await renderV2(ctx, after, { identity: engine.identity, compile: unavailable })
    expect(reused.status).toBe('ready')
    expect(unavailable).not.toHaveBeenCalled()
    expect(engine.compile).toHaveBeenCalledTimes(1)
  })

  it('settles cancelled requests immediately and compiles only the newest queued request', async () => {
    const ctx = project()
    const engine = compiler()
    const old = Promise.withResolvers<V2Output>()
    const first = snapshot({ digest: '1'.repeat(64) })
    const middle = snapshot({ digest: '2'.repeat(64) })
    const last = snapshot({ digest: '3'.repeat(64) })
    engine.compile.mockReturnValueOnce(old.promise)
    const firstResult = renderV2(ctx, first, engine)
    const middleResult = renderV2(ctx, middle, engine)
    const lastResult = renderV2(ctx, last, engine)
    await expect(firstResult).resolves.toEqual({ status: 'cancelled' })
    await expect(middleResult).resolves.toEqual({ status: 'cancelled' })
    expect(engine.compile).toHaveBeenCalledTimes(1)
    expect(engine.compile.mock.calls[0]?.[1].aborted).toBe(true)
    old.resolve(output())
    await expect(lastResult).resolves.toMatchObject({ status: 'ready', digest: last.digest })
    expect(engine.compile).toHaveBeenCalledTimes(2)
    expect(engine.compile.mock.calls[1]?.[0]).toBe(last)
  })

  it('restores a cached PDF after reopen without the toolchain and rejects corrupted entries', async () => {
    const root = await temporaryRoot()
    vi.mocked(app.getPath).mockReturnValue(root)
    const projectId = randomUUID()
    const initial = project(projectId)
    const qualified = snapshot({ digest: 'd'.repeat(64) })
    qualified.files.set('manifest.json', Buffer.from('{"toolchain":{"identity":"fixture-tex"}}'))
    const first = await renderV2(initial, qualified, compiler())
    expect(first.status).toBe('ready')
    revokeV2(initial.projectSessionId)
    expect(serveV2Preview(new Request(requiredUrl(first.previewUrl))).status).toBe(404)

    const reopened = project(projectId)
    const offline = snapshot({
      sectionId: qualified.sections[0]?.sectionId,
      digest: 'e'.repeat(64)
    })
    offline.files.set(
      'manifest.json',
      Buffer.from('{"toolchain":{"identity":"editor-v2:unavailable"}}')
    )
    const unavailable = {
      identity: 'editor-v2:unavailable',
      compile: vi.fn(async () => {
        throw new V2CompileError('unavailable')
      })
    }
    const restored = await renderV2(reopened, offline, unavailable)
    expect(restored).toMatchObject({ status: 'ready', digest: offline.digest })
    expect(unavailable.compile).not.toHaveBeenCalled()
    expect(
      await serveV2Preview(new Request(requiredUrl(restored.previewUrl))).arrayBuffer()
    ).toEqual(new Uint8Array(output().pdf).buffer)

    const divergent = snapshot({ digest: 'f'.repeat(64), source: 'New manuscript content.' })
    divergent.files.set('manifest.json', offline.files.get('manifest.json') ?? Buffer.alloc(0))
    expect(await renderV2(reopened, divergent, unavailable)).toMatchObject({
      status: 'unavailable'
    })
    revokeV2(reopened.projectSessionId)

    const cache = join(root, 'editor-v2-cache', sha256(projectId))
    const [cached] = await readdir(cache)
    if (cached === undefined) throw new Error('Expected a persisted preview')
    await writeFile(join(cache, cached), 'This cache entry is corrupt.')
    await expect(renderV2(project(projectId), offline, unavailable)).resolves.toMatchObject({
      status: 'unavailable'
    })
  })

  it('keeps the previous page after failure and offers verified repeated matches', async () => {
    const ctx = project()
    const original = snapshot()
    const engine = compiler()
    const ready = await renderV2(ctx, original, engine)
    const malformed = snapshot({ digest: 'b'.repeat(64) })
    engine.compile.mockResolvedValueOnce({ ...output(), pdf: Buffer.from('%PDF-1.4\n') })
    await expect(renderV2(ctx, malformed, engine)).resolves.toMatchObject({ status: 'failed' })
    expect(serveV2Preview(new Request(requiredUrl(ready.previewUrl))).status).toBe(200)
    expect(
      locateV2(ctx, {
        action: 'locate',
        digest: original.digest,
        page: 7,
        text: 'reviewed paragraph'
      }).status
    ).toBe('conflict')
    const ambiguous = snapshot({
      source: 'The reviewed paragraph. The reviewed paragraph.',
      digest: 'c'.repeat(64)
    })
    await expect(renderV2(ctx, ambiguous, engine)).resolves.toMatchObject({ status: 'ready' })
    const result = locateV2(ctx, {
      action: 'locate',
      digest: ambiguous.digest,
      page: 1,
      text: 'reviewed paragraph'
    })
    expect(result.selection).toBeUndefined()
    expect(result.candidates).toMatchObject([
      { start: 4, end: 22 },
      { start: 28, end: 46 }
    ])
  })

  it('caps fallback choices and excludes comments without choosing a source', async () => {
    const ctx = project()
    const source = `% reviewed paragraph\n${'reviewed paragraph '.repeat(60)}`
    const preview = snapshot({ source })
    const engine = compiler()
    engine.compile.mockResolvedValueOnce({ ...output(), positions: [] })
    await renderV2(ctx, preview, engine)
    const result = locateV2(ctx, {
      action: 'locate',
      digest: preview.digest,
      page: 1,
      text: 'reviewed paragraph'
    })
    expect(result.selection).toBeUndefined()
    expect(result.candidates).toHaveLength(50)
    expect(result.candidates?.[0].start).toBe(source.indexOf('\n') + 1)
    expect(result.candidates?.every((item) => item.cue.length <= 200)).toBe(true)
  })

  it('narrows repeated matches to mapped lines but still requires confirmation', async () => {
    const ctx = project()
    const preview = snapshot({ source: 'reviewed paragraph\nreviewed paragraph' })
    const line = preview.map[0]
    preview.map = [
      { ...line, end: 18 },
      { ...line, line: 2, start: 19 }
    ]
    await renderV2(ctx, preview, compiler())
    const result = locateV2(ctx, {
      action: 'locate',
      digest: preview.digest,
      page: 1,
      text: 'reviewed paragraph'
    })
    expect(result.selection).toBeUndefined()
    expect(result.candidates).toMatchObject([{ start: 0, end: 18 }])
  })

  it('serves range reads and revokes capabilities on close', async () => {
    const ctx = project()
    const ready = await renderV2(ctx, snapshot(), compiler())
    const url = requiredUrl(ready.previewUrl)
    const response = serveV2Preview(new Request(url, { headers: { range: 'bytes=0-4' } }))
    expect(response.status).toBe(206)
    expect(await response.text()).toBe('%PDF-')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(serveV2Preview(new Request(url, { headers: { range: 'bytes=9999-' } })).status).toBe(416)
    expect(
      serveV2Preview(new Request(url, { headers: { origin: 'https://other.invalid' } })).status
    ).toBe(404)
    expect(serveV2Preview(new Request(url, { method: 'PUT' })).status).toBe(405)
    revokeV2(ctx.projectSessionId)
    expect(serveV2Preview(new Request(url)).status).toBe(404)
    await expect(renderV2(ctx, snapshot(), compiler())).resolves.toEqual({ status: 'cancelled' })
  })

  it('exports exact reviewed bytes and requests review when the preview is missing', async () => {
    const ctx = project()
    const accepted = snapshot()
    const engine = compiler()
    await renderV2(ctx, accepted, engine)
    const destination = await choosePath('manuscript.pdf')
    const result = await exportV2(ctx, accepted, accepted.digest)
    expect(result.status).toBe('exported')
    expect(await readFile(destination)).toEqual(output().pdf)

    vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({
      canceled: false,
      filePath: destination
    })
    await expect(exportV2(ctx, accepted, accepted.digest)).resolves.toMatchObject({
      status: 'failed',
      message: expect.stringContaining('already exists')
    })
    expect(await readFile(destination)).toEqual(output().pdf)

    const changed = snapshot({ digest: '9'.repeat(64) })
    const fresh = await exportV2(ctx, changed, changed.digest)
    expect(fresh).toMatchObject({ status: 'ready', digest: changed.digest })
    expect(fresh.previewUrl).toBeDefined()
    expect(dialog.showSaveDialog).toHaveBeenCalledTimes(2)
  })

  it('exports controlled source inventory without a compiler and marks it unverified', async () => {
    const ctx = project()
    const accepted = snapshot()
    accepted.files.set('manifest.json', Buffer.from('{"profile":"ctexart"}'))
    const destination = await choosePath('manuscript.zip')
    expect(await exportV2(ctx, accepted)).toMatchObject({
      status: 'exported',
      message: expect.stringContaining('Unverified')
    })
    const zip = await JSZip.loadAsync(await readFile(destination))
    expect(Object.keys(zip.files).sort()).toEqual([
      'README.txt',
      'main.tex',
      'manifest.json',
      'references.bib'
    ])
    expect(JSON.parse((await zip.file('manifest.json')?.async('string')) ?? '')).toMatchObject({
      verified: false
    })
    expect(await zip.file('README.txt')?.async('string')).toContain('--only-cached')
  })

  it('publishes the selected folder and refuses a second export to the same target', async () => {
    const ctx = project()
    const accepted = snapshot()
    const parent = await temporaryRoot()
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [parent] })
    await expect(exportV2(ctx, accepted, undefined, { delivery: 'folder' })).resolves.toMatchObject(
      {
        status: 'exported'
      }
    )
    const destination = join(parent, 'manuscript-source')
    expect(await readdir(parent)).toEqual(['manuscript-source'])
    expect(await readFile(join(destination, 'main.tex'))).toEqual(accepted.files.get('main.tex'))
    await expect(
      exportV2(ctx, snapshot({ source: 'Changed' }), undefined, { delivery: 'folder' })
    ).resolves.toMatchObject({
      status: 'failed',
      message: expect.stringContaining('already exists')
    })
    expect(await readFile(join(destination, 'main.tex'))).toEqual(accepted.files.get('main.tex'))
  })

  it('preserves an existing ZIP and drops a folder export when the session is revoked', async () => {
    const ctx = project()
    const accepted = snapshot()
    const zip = await choosePath('existing.zip')
    await writeFile(zip, 'existing export')
    await expect(exportV2(ctx, accepted)).resolves.toMatchObject({
      status: 'failed',
      message: expect.stringContaining('already exists')
    })
    expect(await readFile(zip, 'utf8')).toBe('existing export')

    const parent = await temporaryRoot()
    const selection = Promise.withResolvers<Electron.OpenDialogReturnValue>()
    vi.mocked(dialog.showOpenDialog).mockReturnValueOnce(selection.promise)
    const exportResult = exportV2(ctx, accepted, undefined, { delivery: 'folder' })
    revokeV2(ctx.projectSessionId)
    selection.resolve({ canceled: false, filePaths: [parent] })
    await expect(exportResult).resolves.toEqual({ status: 'cancelled' })
    expect(await readdir(parent)).toEqual([])
  })

  it('cancels publication while a save dialog is pending', async () => {
    const ctx = project()
    const accepted = snapshot()
    await renderV2(ctx, accepted, compiler())
    const destination = await choosePath('cancelled.pdf')
    vi.mocked(dialog.showSaveDialog).mockReset()
    const selection = Promise.withResolvers<Electron.SaveDialogReturnValue>()
    vi.mocked(dialog.showSaveDialog).mockReturnValueOnce(selection.promise)
    const writing = exportV2(ctx, accepted, accepted.digest)
    cancelV2(ctx.projectSessionId)
    selection.resolve({ canceled: false, filePath: destination })
    await expect(writing).resolves.toEqual({ status: 'cancelled' })
    await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

function project(projectId?: string): ProjectContext {
  const projectSessionId = randomUUID()
  sessions.push(projectSessionId)
  return {
    projectSessionId,
    ...(projectId === undefined ? {} : { manifest: { projectId } })
  } as ProjectContext
}

function snapshot(
  options: { sectionId?: string; digest?: string; source?: string } = {}
): V2Snapshot {
  const sectionId = options.sectionId ?? randomUUID()
  const revisionId = randomUUID()
  const fragmentId = randomUUID()
  const source = options.source ?? 'The  reviewed paragraph.'
  return {
    files: new Map([['main.tex', Buffer.from(source)]]),
    digest: options.digest ?? 'a'.repeat(64),
    sections: [{ sectionId, revisionId, fragments: [{ fragmentId, source }] }],
    map: [
      { file: 'main.tex', line: 1, sectionId, revisionId, fragmentId, start: 0, end: source.length }
    ]
  }
}

function compiler() {
  const compile = vi.fn<V2Compiler['compile']>(async () => output())
  return { identity: 'fixture-tex', compile }
}

async function choosePath(name: string): Promise<string> {
  const filePath = join(await temporaryRoot(), name)
  vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: false, filePath })
  return filePath
}

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'writellm-v2-rendering-'))
  directories.push(root)
  return root
}

function requiredUrl(value: string | undefined): string {
  if (value === undefined) throw new Error('Expected a preview capability')
  return value
}
