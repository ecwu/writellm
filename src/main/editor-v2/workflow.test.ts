import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import pino from 'pino'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { editorV2ResultSchema, type V2Request } from '../../shared/contracts/editor-v2'
import { ManuscriptAssetService } from '../manuscript/asset-service'
import { EditorPersistenceService } from '../manuscript/editor-persistence-service'
import { updateManuscriptLayout } from '../manuscript/manuscript-layout'
import { copySection } from '../manuscript/section-copy'
import { ManuscriptService } from '../manuscript/manuscript-service'
import type { ProjectContext } from '../project/project-context'
import { initializeProjectDatabase } from '../project/project-database'
import { temporaryTestDirectory } from '../project/project-database.test-support'
import { ProjectFilesystem } from '../project/project-filesystem'
import { createProjectManifest } from '../project/project-manifest'
import { ReferenceLibraryService } from '../references/reference-library-service'
import { V2CompileError } from './compiler'
import { output } from './rendering-test-support'
import { withV2Passage } from './passage'
import { commitV2Section, splitFragments } from './revisions'
import { assertV2Reviewed, withV2Review } from './review'
import type { V2Compiler, V2Output } from './types'
import { revokeWorkflow, runV2 } from './workflow'

const getPath = vi.hoisted(() => vi.fn())
const showOpenDialog = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  app: { getPath },
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showOpenDialog },
  protocol: {}
}))

async function fixture() {
  const projectRoot = await temporaryTestDirectory('v2-workflow')
  getPath.mockReturnValue(projectRoot)
  const manifest = createProjectManifest({ manuscriptFormat: 'v2' })
  const log = pino({ level: 'silent' })
  const database = await initializeProjectDatabase({
    projectRoot,
    manifest,
    log,
    applicationVersion: 'test'
  })
  const { projectId } = manifest
  const manuscript = new ManuscriptService({ database, projectId, log })
  const projectSessionId = randomUUID()
  const ctx = {
    projectRoot,
    manifest,
    database,
    manuscript,
    projectSessionId,
    filesystem: new ProjectFilesystem(projectRoot, log),
    references: new ReferenceLibraryService({ database, log }),
    manuscriptAssets: new ManuscriptAssetService({ projectRoot, projectId, database, log }),
    editorPersistence: new EditorPersistenceService({
      projectRoot,
      database,
      manuscript,
      projectId,
      log
    })
  } as ProjectContext
  onTestFinished(() => {
    revokeWorkflow(projectSessionId)
    database.close()
  })
  const manager = {
    assertActiveSession: () => ctx,
    assertMutationSession: () => ctx,
    withV2Barrier: <T>(_id: string, run: (context: ProjectContext) => Promise<T>) => run(ctx)
  }
  const compile = vi.fn<V2Compiler['compile']>(async () => output())
  const call = (request: V2Request) =>
    runV2(manager, ctx, request, log, { identity: 'test', compile })
  const first = manuscript.listSections()[0]
  const base = { sectionId: first.sectionId, baseRevisionId: first.currentRevisionId }
  const count = () =>
    database.read((db) => db.prepare('SELECT count(*) FROM section_revisions').pluck().get())
  return { call, compile, base, count, database, ctx }
}

describe('V2 manual submission barrier', () => {
  it('returns accepted reading content with fragment-local citation offsets and verified passage data', async () => {
    const { call, ctx, database, base, compile } = await fixture()
    ctx.references.setSettings('ieee', 'en-US')
    const createdAt = '2026-07-14T00:00:00.000Z'
    vi.spyOn(ctx.references, 'list').mockReturnValue([
      {
        referenceId: randomUUID(),
        citationKey: 'rivera',
        cslType: 'article-journal',
        title: 'Reading studies',
        containerTitle: null,
        issuedYear: 2023,
        doi: null,
        isbn: null,
        url: null,
        csl: {
          id: 'rivera',
          type: 'article-journal',
          title: 'Reading studies',
          author: [{ family: 'Rivera', given: 'Tania' }],
          issued: { 'date-parts': [[2023]] }
        },
        creators: [],
        metadataCompleteness: 'complete',
        syncStatus: 'unbound',
        evidenceAvailable: false,
        knowledgeItemIds: [],
        createdAt,
        updatedAt: createdAt
      }
    ])
    const figure = await ctx.manuscriptAssets.store({
      bytes: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbugAAAABJRU5ErkJggg==',
        'base64'
      ),
      mimeType: 'image/png',
      sourceType: 'upload'
    })
    const quote = 'Reading '
    const body = `${quote}\\cite[7]{rivera}\n\\writellmfigure{${figure.assetId}}{Caption}{Alt}{1}`
    const fragments = splitFragments(`Earlier paragraph.\n\n${body}`, [])
    const accepted = database.immediate((db) =>
      commitV2Section(
        db,
        { sectionId: base.sectionId, revisionId: base.baseRevisionId, fragments },
        'manual'
      )
    )
    const layout = updateManuscriptLayout(ctx, {
      pageSize: 'letter',
      margins: 'wide',
      includeTableOfContents: true,
      includeReferences: false
    })
    await call({
      action: 'save',
      sectionId: accepted.sectionId,
      baseRevisionId: accepted.revisionId,
      generation: 0,
      source: 'Private draft'
    })
    const result = editorV2ResultSchema.parse(await call({ action: 'readView' }))
    const { fragmentId } = fragments[1]
    expect(result).toMatchObject({
      status: 'ready',
      readView: {
        sections: [expect.objectContaining(accepted)],
        citations: { [`${fragmentId}:${quote.length}`]: '[1], p. 7' },
        bibliography: [expect.objectContaining({ citationKey: 'rivera' })],
        assets: { [figure.assetId]: { logicalUrl: figure.logicalUrl, width: 1, height: 1 } },
        brief: { title: ctx.manuscript.getBrief().title, author: '' },
        layout,
        hasUncommittedDrafts: true
      }
    })
    expect(result.digest).toBeUndefined()
    expect(result.previewUrl).toBeUndefined()
    expect(compile).not.toHaveBeenCalled()
    const passage = {
      sectionId: accepted.sectionId,
      revisionId: accepted.revisionId,
      fragmentId,
      start: 0,
      end: quote.length,
      text: quote
    }
    expect(withV2Passage(ctx, 'Review', passage)).toContain(JSON.stringify(passage))
    expect(() => withV2Passage(ctx, 'Review', { ...passage, text: 'Private draft' })).toThrow()
  })

  it('copies accepted V2 text by default and includes incomplete drafts only by request', async () => {
    const { call, ctx, database, base } = await fixture()
    const source = 'A \\textbf{bold} result at 50\\% with $\\alpha^2$.'
    const accepted = database.immediate((db) =>
      commitV2Section(
        db,
        {
          sectionId: base.sectionId,
          revisionId: base.baseRevisionId,
          fragments: splitFragments(source, [])
        },
        'manual'
      )
    )
    const request = { projectSessionId: ctx.projectSessionId, sectionId: base.sectionId }
    expect(() => copySection(ctx, { ...request, format: 'latex', includeDraft: true })).toThrow(
      'There is no saved draft'
    )
    const draft = '\\textit{unfinished'
    await call({
      action: 'save',
      sectionId: base.sectionId,
      baseRevisionId: accepted.revisionId,
      generation: 0,
      source: draft
    })
    expect(copySection(ctx, { ...request, format: 'latex' })).toEqual({
      text: source,
      source: 'accepted'
    })
    expect(copySection(ctx, { ...request, format: 'plain' })).toEqual({
      text: 'A bold result at 50% with $\\alpha^2$.',
      source: 'accepted'
    })
    expect(copySection(ctx, { ...request, format: 'latex', includeDraft: true })).toEqual({
      text: draft,
      source: 'draft'
    })
  })

  it('binds the chosen occurrence to the accepted revision for Agent handoff', async () => {
    const { call, ctx, base } = await fixture()
    const text = 'reviewed paragraph'
    const source = `The ${text}. The ${text}.`
    await call({ action: 'save', ...base, generation: 0, source })
    const accepted = await call({ action: 'submit', ...base, generation: 1 })
    if (!accepted.digest) throw new Error('Expected approved preview')
    const result = editorV2ResultSchema.parse(
      await call({ action: 'locate', digest: accepted.digest, page: 1, text })
    )
    expect(result.selection).toBeUndefined()
    expect(result.candidates).toHaveLength(2)
    const choice = result.candidates?.[1]
    if (!choice) throw new Error('Expected second occurrence')
    const { sectionId, revisionId, fragmentId, start, end } = choice
    expect(start).toBe(source.lastIndexOf(text))
    expect(revisionId).toBe(accepted.revisionId)
    const passage = { sectionId, revisionId, fragmentId, start, end, text }
    expect(withV2Passage(ctx, 'Edit', passage)).toContain(JSON.stringify(passage))
  })
  it('appends only inert supported TeX from a Main dialog without changing the head', async () => {
    const { ctx, base, call, count, compile } = await fixture()
    const path = join(ctx.projectRoot, 'section.tex')
    showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path] })
    await writeFile(path, '\\input{outside}')
    expect(await call({ action: 'appendTex', ...base, generation: 0 })).toMatchObject({
      status: 'failed'
    })
    await writeFile(path, 'A $b$\r\n')
    expect(await call({ action: 'appendTex', ...base, generation: 0 })).toMatchObject({
      draft: { source: 'A $b$\n', generation: 1 }
    })
    expect(await call({ action: 'appendTex', ...base, generation: 0 })).toMatchObject({
      status: 'conflict'
    })
    expect(compile).not.toHaveBeenCalled()
    expect(count()).toBe(1)
  })
  it('rejects stale selections, changed quotes and UTF-16 ranges that split a character', async () => {
    const { call, ctx, base } = await fixture()
    const source = 'A 🧪 sample'
    await call({ action: 'save', ...base, generation: 0, source })
    const accepted = await call({ action: 'submit', ...base, generation: 1 })
    const fragment = accepted.fragments?.[0]
    if (!fragment || !accepted.revisionId) throw new Error('Expected accepted fragment')
    const passage = {
      sectionId: base.sectionId,
      revisionId: accepted.revisionId,
      fragmentId: fragment.fragmentId,
      start: 2,
      end: 4,
      text: source.slice(2, 4)
    }
    expect(withV2Passage(ctx, 'Edit', passage)).toContain(JSON.stringify(passage))
    expect(() => withV2Passage(ctx, 'Edit', { ...passage, text: 'a' })).toThrow()
    expect(() =>
      withV2Passage(ctx, 'Edit', { ...passage, end: 3, text: source.slice(2, 3) })
    ).toThrow()
    expect(() =>
      withV2Passage(ctx, 'Edit', { ...passage, revisionId: base.baseRevisionId })
    ).toThrow()
    const undone = await call({
      action: 'undo',
      ...base,
      baseRevisionId: accepted.revisionId,
      generation: 0
    })
    expect(undone.fragments).toEqual([])
    expect(() => withV2Passage(ctx, 'Edit', passage)).toThrow()
  })
  it('saves privately, publishes once, retains identity for no-ops and appends Undo', async () => {
    const { call, base, count, compile } = await fixture()
    expect(await call({ action: 'render' })).toMatchObject({ status: 'empty' })
    const source = 'The reviewed paragraph.'
    expect(await call({ action: 'save', ...base, generation: 0, source })).toMatchObject({
      status: 'saved',
      draft: { generation: 1 }
    })
    expect(compile).not.toHaveBeenCalled()
    expect(count()).toBe(1)
    const submit = { action: 'submit', ...base, generation: 1 } as const
    const result = await call(submit)
    expect(result).toMatchObject({ status: 'ready', draft: null, fragments: [{ source }] })
    expect(count()).toBe(2)
    expect((await call(submit)).status).toBe('conflict')
    if (!result.revisionId) throw new Error('Missing accepted revision')
    const next = { ...base, baseRevisionId: result.revisionId }
    await call({ action: 'save', ...next, generation: 0, source })
    expect(await call({ ...submit, ...next })).toMatchObject({
      revisionId: result.revisionId,
      fragments: result.fragments
    })
    expect(count()).toBe(2)
    await call({ action: 'save', ...next, generation: 0, source: 'Updated paragraph.' })
    const second = await call({ ...submit, ...next })
    if (!second.revisionId) throw new Error('Missing second revision')
    expect(
      await call({ action: 'undo', ...base, baseRevisionId: second.revisionId, generation: 0 })
    ).toMatchObject({ fragments: result.fragments, status: 'ready' })
    expect(count()).toBe(4)
  })
  it('keeps new typing when an earlier submission finishes', async () => {
    const { call, base, count, compile } = await fixture()
    const entered = Promise.withResolvers<void>()
    const deferred = Promise.withResolvers<V2Output>()
    compile.mockImplementationOnce(() => {
      entered.resolve()
      return deferred.promise
    })
    await call({ action: 'save', ...base, generation: 0, source: 'First draft' })
    const pending = call({ action: 'submit', ...base, generation: 1 })
    await Promise.race([
      entered.promise,
      pending.then((result) => {
        throw new Error(result.status)
      })
    ])
    await call({ action: 'save', ...base, generation: 1, source: 'Second draft' })
    deferred.resolve(output())
    expect((await pending).status).toBe('conflict')
    expect(count()).toBe(1)
    expect(await call({ action: 'load' })).toMatchObject({
      draft: { source: 'Second draft', generation: 2 }
    })
  })
  it('retains failed drafts, blocks unsafe input before invoking the compiler', async () => {
    const { call, base, count, compile } = await fixture()
    await call({ action: 'save', ...base, generation: 0, source: '\\input{private}' })
    expect(await call({ action: 'submit', ...base, generation: 1 })).toMatchObject({
      status: 'failed',
      line: 1
    })
    expect(compile).not.toHaveBeenCalled()
    await call({ action: 'save', ...base, generation: 1, source: 'Safe text' })
    compile.mockRejectedValueOnce(new V2CompileError('unavailable'))
    expect((await call({ action: 'submit', ...base, generation: 2 })).status).toBe('unavailable')
    expect(await call({ action: 'load' })).toMatchObject({
      draft: { source: 'Safe text', generation: 2 },
      fragments: []
    })
    expect(count()).toBe(1)
  })
  it('restricts review grants to one proposal and transaction', async () => {
    const { database } = await fixture()
    const check = vi.fn()
    const accept = () => database.read((db) => assertV2Reviewed(db, 'proposal'))
    expect(() => database.immediate(accept)).toThrow()
    await withV2Review(database, 'proposal', check, async () => {
      expect(accept).toThrow()
      database.immediate((db) => {
        expect(() => assertV2Reviewed(db, 'other')).toThrow()
        accept()
        expect(accept).toThrow()
      })
    })
    expect(check).toHaveBeenCalledTimes(1)
  })
})
