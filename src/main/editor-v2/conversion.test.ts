import { randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import pino from 'pino'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BlockNoteBlockValue } from '../../shared/contracts/manuscript'
import { sha256 } from '../../shared/hash'
import { ManuscriptAssetService } from '../manuscript/asset-service'
import type { ProjectContext } from '../project/project-context'
import {
  initializeProjectDatabase,
  openProjectDatabase,
  type ProjectDatabase
} from '../project/project-database'
import { ProjectFilesystem } from '../project/project-filesystem'
import {
  createProjectManifest,
  readProjectManifest,
  writeProjectManifest
} from '../project/project-manifest'
import { ProjectOperationRegistry } from '../project/project-operations'
import { ManuscriptService } from '../manuscript/manuscript-service'
import { cancelV2Conversion, convertV2 } from './conversion'
import { convertBlocks } from './conversion-source'
import { V2CompileError } from './compiler'
import { output } from './rendering-test-support'
import type { V2Compiler } from './types'

const log = pino({ level: 'silent' })
const roots: string[] = []
const databases: ProjectDatabase[] = []

afterEach(async () => {
  for (const db of databases.splice(0)) db.close()
  for (const root of roots.splice(0)) {
    if (dirname(root) !== tmpdir()) throw new Error('Unexpected fixture root')
    await rm(root, { force: true, recursive: true })
  }
})

const body = 'The accepted paragraph.'
const options = { applicationVersion: 'conversion-test', log }
const paragraph: BlockNoteBlockValue = {
  id: 'legacy-block',
  type: 'paragraph',
  props: { textAlignment: 'left', textColor: 'default', backgroundColor: 'default' },
  content: [{ type: 'text', text: body, styles: {} }],
  children: []
}

async function fixture() {
  const parent = await mkdtemp(join(tmpdir(), 'writellm-v2-'))
  roots.push(parent)
  const projectRoot = join(parent, 'Original.writellm')
  await mkdir(projectRoot)
  const manifest = createProjectManifest()
  await writeProjectManifest(projectRoot, manifest)
  const database = await initializeProjectDatabase({
    projectRoot,
    manifest,
    ...options,
    initialTitle: 'Original brief'
  })
  databases.push(database)
  const manuscript = new ManuscriptService({ database, projectId: manifest.projectId, log })
  const section = manuscript.listSections()[0]
  manuscript.appendRevision({
    sectionId: section.sectionId,
    baseRevisionId: section.currentRevisionId,
    baseContentHash: database.read(
      (db) => db.prepare('SELECT content_hash FROM section_revisions').pluck().get() as string
    ),
    source: 'manual',
    content: [structuredClone(paragraph)]
  })
  const ctx = {
    projectRoot,
    manifest,
    database,
    manuscript,
    filesystem: new ProjectFilesystem(projectRoot, log),
    projectSessionId: randomUUID(),
    displayName: 'Original',
    operations: new ProjectOperationRegistry()
  } as ProjectContext
  const destination = join(parent, 'Copy.writellm')
  const selected = vi.fn(async () => destination)
  return { ctx, destination, selected, parent, sectionId: section.sectionId }
}

function engine() {
  return { identity: 'test-compiler', compile: vi.fn<V2Compiler['compile']>(async () => output()) }
}

async function approve(ctx: ProjectContext, compiler: V2Compiler) {
  const plan = await convertV2(ctx, { action: 'conversionPlan' }, compiler, options)
  expect(plan).toMatchObject({ status: 'ready' })
  if (!plan.digest || !plan.losses) throw new Error('Expected conversion plan')
  return { action: 'convert' as const, digest: plan.digest, acceptedLosses: plan.losses }
}

function addComment(ctx: ProjectContext, sectionId: string, anchorBlock: string) {
  const id = randomUUID()
  ctx.database.immediate((db) => {
    const revision = db
      .prepare('SELECT current_revision_id FROM sections WHERE section_id = ?')
      .pluck()
      .get(sectionId)
    const now = new Date().toISOString()
    db.prepare(`
      INSERT INTO manuscript_comment_threads
      (thread_id, section_id, status, anchor_status, quote, anchor_json, created_revision_id,
       current_revision_id, anchor_revision_id, created_at, updated_at)
      VALUES (?, ?, 'open', 'attached', ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      sectionId,
      'accepted',
      JSON.stringify([{ blockId: anchorBlock, from: 4, to: 12 }]),
      revision,
      revision,
      revision,
      now,
      now
    )
    db.prepare(`
      INSERT INTO manuscript_comment_messages (message_id, thread_id, author, body, created_at, updated_at)
      VALUES (?, ?, 'author', 'Review the wording.', ?, ?)
    `).run(randomUUID(), id, now, now)
  })
  return id
}

describe('V2 conversion copy', () => {
  const platformIt = process.platform === 'win32' || process.platform === 'linux' ? it : it.skip

  platformIt(
    'compiles a private copy and retains current material, anchors, and evidence IDs',
    async () => {
      const { ctx, destination, selected, parent, sectionId } = await fixture()
      const bytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbugAAAABJRU5ErkJggg==',
        'base64'
      )
      const assets = new ManuscriptAssetService({
        projectRoot: ctx.projectRoot,
        projectId: ctx.manifest.projectId,
        database: ctx.database,
        log
      })
      const asset = await assets.store({ bytes, mimeType: 'image/png', sourceType: 'upload' })
      const current = ctx.manuscript.listSections()[0]
      ctx.manuscript.appendRevision({
        sectionId,
        baseRevisionId: current.currentRevisionId,
        baseContentHash: ctx.manuscript.getRevision(current.currentRevisionId).contentHash,
        source: 'manual',
        content: [
          paragraph,
          {
            id: 'legacy-figure',
            type: 'image',
            children: [],
            props: {
              backgroundColor: 'default',
              textAlignment: 'left',
              name: 'Pixel',
              url: asset.logicalUrl,
              caption: 'An example & figure',
              altText: 'A single pixel',
              showPreview: true
            }
          }
        ]
      })
      const attached = addComment(ctx, sectionId, paragraph.id)
      const orphaned = addComment(ctx, sectionId, 'missing-block')
      const original = Buffer.from('Evidence')
      const item = randomUUID()
      const file = randomUUID()
      const reference = randomUUID()
      const path = 'knowledge/originals/evidence.txt'
      await mkdir(dirname(join(ctx.projectRoot, path)), { recursive: true })
      await writeFile(join(ctx.projectRoot, path), original)
      await writeFile(join(ctx.projectRoot, 'outside.txt'), 'unmanaged')
      ctx.database.immediate((db) => {
        const now = new Date().toISOString()
        db.prepare(`
        INSERT INTO file_records (file_record_id, sha256, byte_size, mime_type, extension, relative_path, created_at)
        VALUES (?, ?, ?, 'text/plain', 'txt', ?, ?)
      `).run(file, sha256(original), original.length, path, now)
        db.prepare(`
        INSERT INTO knowledge_items (knowledge_item_id, file_record_id, original_name, display_name, state, created_at, updated_at)
        VALUES (?, ?, 'evidence.txt', 'Evidence', 'stored', ?, ?)
      `).run(item, file, now, now)
        db.prepare(`
        INSERT INTO reference_items (reference_id, citation_key, csl_type, title, csl_json, metadata_completeness, created_at, updated_at)
        VALUES (?, 'evidence-key', 'document', 'Evidence', '{"id":"evidence-key","type":"document","title":"Evidence"}', 'incomplete', ?, ?)
      `).run(reference, now, now)
        db.prepare(`
        INSERT INTO knowledge_reference_links (reference_id, knowledge_item_id, relationship, created_at)
        VALUES (?, ?, 'primary', ?)
      `).run(reference, item, now)
      })
      const compiler = engine()
      compiler.compile.mockImplementation(async (snapshot) => {
        await expect(access(destination)).rejects.toMatchObject({ code: 'ENOENT' })
        expect(snapshot.sections[0]?.fragments[0]?.source).toContain(body)
        expect(snapshot.sections[0]?.fragments[1]?.source).toContain(
          `\\writellmfigure{${asset.assetId}}`
        )
        expect([...snapshot.files.values()]).toContainEqual(bytes)
        return output()
      })
      const request = await approve(ctx, compiler)
      expect(request.acceptedLosses).toEqual(
        expect.arrayContaining([
          'Earlier manuscript revisions stay in the original (2).',
          'One comment anchor needs relinking.'
        ])
      )
      const result = await convertV2(ctx, request, compiler, {
        ...options,
        chooseDestination: selected
      })
      expect(result).toMatchObject({ status: 'exported' })
      expect(compiler.compile).toHaveBeenCalledTimes(1)
      expect(await readdir(parent)).toEqual(
        expect.arrayContaining(['Original.writellm', 'Copy.writellm'])
      )
      expect(await readdir(parent)).toHaveLength(2)
      await expect(access(join(destination, 'outside.txt'))).rejects.toMatchObject({
        code: 'ENOENT'
      })
      await expect(
        access(join(destination, 'knowledge/originals/evidence.txt'))
      ).resolves.toBeUndefined()
      const manifest = await readProjectManifest(destination)
      expect(manifest.manuscriptFormat).toBe('v2')
      expect(manifest.projectId).not.toBe(ctx.manifest.projectId)
      const database = await openProjectDatabase({ projectRoot: destination, manifest, ...options })
      databases.push(database)
      database.read((db) => {
        expect(
          db.prepare('SELECT content_schema_version FROM section_revisions').pluck().all()
        ).toEqual([6])
        expect(db.prepare('SELECT section_id FROM sections').pluck().all()).toEqual([sectionId])
        expect(db.prepare('SELECT asset_id FROM section_revision_assets').pluck().all()).toEqual([
          asset.assetId
        ])
        expect(
          db.prepare('SELECT reference_id, knowledge_item_id FROM knowledge_reference_links').get()
        ).toEqual({ reference_id: reference, knowledge_item_id: item })
        const anchor = db.prepare(
          'SELECT anchor_status, anchor_json FROM manuscript_comment_threads WHERE thread_id = ?'
        )
        const fragmentId = compiler.compile.mock.calls[0][0].sections[0]?.fragments[0]?.fragmentId
        expect(anchor.get(attached)).toMatchObject({
          anchor_status: 'attached',
          anchor_json: JSON.stringify([{ blockId: fragmentId, from: 4, to: 12 }])
        })
        expect(anchor.get(orphaned)).toMatchObject({ anchor_status: 'orphaned' })
        expect(db.prepare('SELECT body FROM manuscript_comment_messages').pluck().all()).toEqual([
          'Review the wording.',
          'Review the wording.'
        ])
      })
      expect(
        ctx.database.read((db) =>
          db.prepare('SELECT content_schema_version FROM section_revisions').pluck().all()
        )
      ).toEqual([5, 5, 5])
    }
  )

  platformIt(
    'requires current approval and leaves no project after compiler failure, cancellation, or a collision',
    async () => {
      const { ctx, destination, selected, parent, sectionId } = await fixture()
      const compiler = engine()
      const request = await approve(ctx, compiler)
      const convert = (input = request) =>
        convertV2(ctx, input, compiler, { ...options, chooseDestination: selected })
      expect(await convert({ ...request, acceptedLosses: [] })).toMatchObject({
        status: 'conflict'
      })
      expect(selected).not.toHaveBeenCalled()
      ctx.database.immediate((db) =>
        db.prepare('UPDATE sections SET title = ? WHERE section_id = ?').run('Changed', sectionId)
      )
      expect(await convert()).toMatchObject({ status: 'conflict' })
      const beforeDialog = await approve(ctx, compiler)
      selected.mockImplementationOnce(async () => {
        ctx.database.immediate((db) =>
          db
            .prepare('UPDATE sections SET title = ? WHERE section_id = ?')
            .run('Changed again', sectionId)
        )
        return destination
      })
      expect(await convert(beforeDialog)).toMatchObject({ status: 'conflict' })
      expect(await readdir(parent)).toEqual(['Original.writellm'])
      const fresh = await approve(ctx, compiler)
      compiler.compile.mockRejectedValueOnce(new V2CompileError('unavailable'))
      expect(await convert(fresh)).toMatchObject({ status: 'unavailable' })
      expect(await readdir(parent)).toEqual(['Original.writellm'])
      compiler.compile.mockImplementationOnce(async () => {
        cancelV2Conversion(ctx.projectSessionId)
        return output()
      })
      expect(await convert(fresh)).toMatchObject({ status: 'cancelled' })
      expect(await readdir(parent)).toEqual(['Original.writellm'])

      compiler.compile.mockImplementationOnce(async () => {
        await mkdir(destination)
        return output()
      })
      expect(await convert(fresh)).toMatchObject({ status: 'failed' })
      expect(await readdir(destination)).toEqual([])
      expect(await readdir(parent)).toHaveLength(2)
    }
  )

  it('blocks an incomplete stored knowledge source before requesting a destination', async () => {
    const { ctx, selected } = await fixture()
    ctx.database.immediate((db) => {
      db.prepare(`
        INSERT INTO knowledge_items (knowledge_item_id, original_name, display_name, state, created_at, updated_at)
        VALUES (?, 'missing.pdf', 'Missing', 'stored', '2026-12-17', '2026-12-17')
      `).run(randomUUID())
    })
    expect(
      await convertV2(ctx, { action: 'conversionPlan' }, engine(), {
        ...options,
        chooseDestination: selected
      })
    ).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('Original file for knowledge source')
    })
    expect(selected).not.toHaveBeenCalled()
  })

  it('preserves managed citation clusters across inline text boundaries and lists format losses', () => {
    const result = convertBlocks(
      [
        {
          ...paragraph,
          children: [],
          content: [
            { type: 'text', text: 'Evidence [@first; ', styles: {} },
            { type: 'text', text: '@second] ', styles: { bold: true } },
            { type: 'text', text: 'and [@first, pp. 2-4]', styles: { strike: true } },
            { type: 'math', content: 'x^2' }
          ]
        }
      ],
      'Summary',
      new Set(['first', 'second'])
    )
    expect(result.blocks[0].source).toContain('\\cite{first,second}')
    expect(result.blocks[0].source).toContain('\\cite[2-4]{first}')
    expect(result.blocks[0].source).toContain('\\(x^2\\)')
    expect(result.losses).toEqual(
      expect.arrayContaining([
        'Summary, block 1: A citation uses the document citation style.',
        'Summary, block 1: Strikethrough is removed.'
      ])
    )
  })
})
