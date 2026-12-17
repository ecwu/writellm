import { mkdir, readFile, readdir, symlink, truncate, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Logger } from 'pino'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createTestProject } from '../project/project-database.test-support'
import { KnowledgeImportService } from './knowledge-import-service'

async function fixture(
  faults: ConstructorParameters<typeof KnowledgeImportService>[0]['faults'] = {},
  serviceLog?: Pick<Logger, 'info' | 'error'>
) {
  const { root, projectRoot, database, manifest, log } = await createTestProject('knowledge')
  const service = new KnowledgeImportService({
    projectRoot,
    projectId: manifest.projectId,
    database,
    log: serviceLog ?? log,
    faults
  })
  onTestFinished(() => service.cancelAll())
  return { root, projectRoot, database, service }
}

describe('KnowledgeImportService', () => {
  it('keeps a committed original stored when its follow-up work fails', async () => {
    const { root, projectRoot, database } = await fixture()
    const errorLog = vi.fn()
    const followUpFailure = new Error('reference placeholder failed')
    const service = new KnowledgeImportService({
      projectRoot,
      projectId: crypto.randomUUID(),
      database,
      log: { info: vi.fn(), error: errorLog },
      onStored: async () => {
        throw followUpFailure
      }
    })
    const source = join(root, 'follow-up.pdf')
    await writeFile(source, '%PDF-1.7\nfollow-up source')

    const [stored] = await service.importPaths([source])
    expect(stored).toMatchObject({ state: 'stored', errorCode: null })
    const states = database.immediate((connection) =>
      connection
        .prepare(
          `SELECT knowledge_items.state AS item_state, imports.state AS import_state
             FROM knowledge_items JOIN imports USING (knowledge_item_id)`
        )
        .get()
    )
    expect(states).toEqual({ item_state: 'stored', import_state: 'stored' })
    expect(errorLog).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'knowledge.import.stored_follow_up_failed',
        err: followUpFailure
      }),
      expect.any(String)
    )
    expect(errorLog).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: 'knowledge.import.failed' }),
      expect.any(String)
    )
  })

  it('accepts and completes batches larger than 50 files', async () => {
    const { root, service } = await fixture()
    const paths = await Promise.all(
      Array.from({ length: 51 }, async (_, index) => {
        const path = join(root, `source-${index}.pdf`)
        await writeFile(path, `%PDF-1.7\nsource ${index}`)
        return path
      })
    )
    const result = await service.importPaths(paths)
    expect(result).toHaveLength(51)
    expect(result.every((item) => item.state === 'stored')).toBe(true)
  })

  it('rejects an over-capacity batch before creating import records', async () => {
    const { root, service } = await fixture()
    const paths: string[] = []
    for (let index = 0; index < 5; index += 1) {
      const path = join(root, `sparse-${index}.pdf`)
      await writeFile(path, '%PDF-1.7\n')
      await truncate(path, 220 * 1024 * 1024)
      paths.push(path)
    }
    await expect(service.startImportPaths(paths)).rejects.toMatchObject({
      code: 'batch_too_large'
    })
    expect(service.list()).toHaveLength(0)
  })

  it('runs at most four imports and cancels queued records when the project closes', async () => {
    let active = 0
    let maximumActive = 0
    const releases: Array<() => void> = []
    const { root, service } = await fixture({
      beforeTempOpen: async () => {
        active += 1
        maximumActive = Math.max(maximumActive, active)
        await new Promise<void>((resolve) => releases.push(resolve))
        active -= 1
      }
    })
    const paths = await Promise.all(
      Array.from({ length: 8 }, async (_, index) => {
        const path = join(root, `queued-${index}.pdf`)
        await writeFile(path, `%PDF-1.7\nqueued ${index}`)
        return path
      })
    )
    const started = await service.startImportPaths(paths)
    expect(started).toHaveLength(8)
    await vi.waitFor(() => expect(active).toBe(4), { timeout: 2_000 })
    const closing = service.cancelAll()
    for (const release of releases) release()
    await closing
    expect(maximumActive).toBe(4)
    expect(service.list().every((item) => item.state === 'cancelled')).toBe(true)
  })

  it('publishes a Unicode original by content hash and deduplicates repeated bytes', async () => {
    const { root, projectRoot, database, service } = await fixture()
    const source = join(root, '研究 notes.pdf')
    const bytes = Buffer.from('%PDF-1.7\nUnicode source')
    await writeFile(source, bytes)

    const [stored] = await service.importPaths([source])
    expect(stored).toMatchObject({
      originalName: '研究 notes.pdf',
      displayName: '研究 notes.pdf',
      state: 'stored',
      byteSize: bytes.byteLength,
      mimeType: 'application/pdf'
    })
    expect(stored?.sha256).toMatch(/^[a-f0-9]{64}$/)
    if (!stored?.sha256) throw new Error('Stored source hash is missing')
    const [prefix, hash] = [stored.sha256.slice(0, 2), stored.sha256]
    await expect(
      readFile(
        join(
          projectRoot,
          'knowledge',
          'originals',
          'sha256',
          prefix as string,
          hash as string,
          '研究 notes.pdf'
        )
      )
    ).resolves.toEqual(bytes)

    const duplicates = await service.importPaths([source, source])
    expect(duplicates).toHaveLength(1)
    expect(duplicates[0]?.knowledgeItemId).toBe(stored?.knowledgeItemId)
    expect(service.list()).toHaveLength(1)
    expect(
      database.immediate((native) =>
        native.prepare('SELECT COUNT(*) FROM file_records').pluck().get()
      )
    ).toBe(1)
  })

  it('returns the original item when a Reference imports duplicate bytes under a new name', async () => {
    const { root, service } = await fixture()
    const original = join(root, 'original.pdf')
    const copy = join(root, 'renamed.pdf')
    const other = join(root, 'newer.pdf')
    await writeFile(original, '%PDF-1.7\nshared')
    await writeFile(copy, '%PDF-1.7\nshared')
    await writeFile(other, '%PDF-1.7\nother')
    const stored = await service.importPathWithIdentity(original)
    await service.importPathWithIdentity(other)

    await expect(service.importPathWithIdentity(copy)).resolves.toEqual(stored)
    expect(service.list()).toHaveLength(2)
  })

  it('does not enumerate the library to resolve individual imports', async () => {
    const { root, service } = await fixture()
    const list = vi.spyOn(service, 'list')
    const paths = [join(root, 'first.pdf'), join(root, 'second.pdf')]
    await Promise.all(paths.map((path, index) => writeFile(path, `%PDF-1.7\nfile ${index}`)))
    const items = await Promise.all(paths.map((path) => service.importPathWithIdentity(path)))
    expect(items.map((item) => item.originalName)).toEqual(['first.pdf', 'second.pdf'])
    expect(list).not.toHaveBeenCalled()
  })

  it('does not wait for another batch to finish', async () => {
    const held = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let holdFirst = true
    const { root, service } = await fixture({
      beforeTempOpen: async () => {
        if (!holdFirst) return
        holdFirst = false
        started.resolve()
        await held.promise
      }
    })
    const first = join(root, 'first.pdf')
    const second = join(root, 'second.pdf')
    await writeFile(first, '%PDF-1.7\nfirst')
    await writeFile(second, '%PDF-1.7\nsecond')
    onTestFinished(() => held.resolve())
    const pending = service.importPaths([first])
    try {
      await started.promise
      const finished = vi.fn()
      const current = service.importPaths([second]).then(finished)
      await vi.waitFor(() => expect(finished).toHaveBeenCalledOnce(), { timeout: 2_000 })
      await current
      expect(finished.mock.calls[0]?.[0]).toMatchObject([
        { originalName: 'second.pdf', state: 'stored' },
        { originalName: 'first.pdf', state: 'importing' }
      ])
    } finally {
      held.resolve()
      await pending
    }
  })

  it('rejects MIME mismatches, legacy formats, and symbolic-link sources with explicit states', async () => {
    const { root, service } = await fixture()
    const mismatch = join(root, 'pretend.pdf')
    const legacy = join(root, 'legacy.doc')
    const linked = join(root, 'linked.pdf')
    await writeFile(mismatch, 'not a pdf')
    await writeFile(legacy, Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))
    await symlink(mismatch, linked)

    await service.importPaths([mismatch, legacy, linked])
    expect(service.list().map((item) => item.errorCode)).toEqual([
      'source_not_regular',
      'legacy_format_unsupported',
      'mime_mismatch'
    ])
  })

  it('cancels an in-flight copy and deletes its partial record without publishing bytes', async () => {
    const { root, projectRoot, service } = await fixture()
    const source = join(root, 'large.pdf')
    await writeFile(
      source,
      Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(64 * 1024 * 1024)])
    )
    const importing = service.importPaths([source])
    await expect.poll(() => service.list()[0]?.state).toBe('importing')
    const item = service.list()[0]
    await service.cancelAll()
    await expect(importing).resolves.toEqual([
      expect.objectContaining({ state: 'cancelled', errorCode: 'cancelled' })
    ])
    expect(service.list()[0]).toMatchObject({ state: 'cancelled', errorCode: 'cancelled' })
    await service.delete(item?.knowledgeItemId as string)
    expect(service.list()).toEqual([])
    await expect(readdir(join(projectRoot, '.writellm', 'temp', 'imports'))).resolves.toEqual([])
  })

  it('records insufficient disk space without publishing a partial original', async () => {
    const diskError = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    const { root, projectRoot, service } = await fixture({
      beforeTempOpen: () => {
        throw diskError
      }
    })
    const longName = `${'source'.repeat(35)}.pdf`
    const source = join(root, longName)
    await writeFile(source, '%PDF-1.7\nsource')
    const result = await service.importPaths([source])
    expect(result[0]).toMatchObject({ state: 'failed', errorCode: 'insufficient_disk_space' })
    expect(result[0]?.displayName.length).toBeLessThanOrEqual(180)
    await expect(
      readdir(join(projectRoot, 'knowledge'), { recursive: true }).catch(() => [])
    ).resolves.not.toEqual(expect.arrayContaining([expect.stringMatching(/\.pdf$/)]))
  })

  it('logs and surfaces a per-file row-creation failure while the batch continues', async () => {
    const startError = new Error('row create exploded')
    const logger = { info: vi.fn(), error: vi.fn() }
    let failOnce = true
    const { root, service } = await fixture(
      {
        beforeImportRowCreate: () => {
          if (failOnce) {
            failOnce = false
            throw startError
          }
        }
      },
      logger
    )
    const broken = join(root, 'broken.pdf')
    const good = join(root, 'good.pdf')
    await writeFile(broken, '%PDF-1.7\nbroken')
    await writeFile(good, '%PDF-1.7\ngood')

    const result = await service.importPaths([broken, good])

    const startFailure = logger.error.mock.calls.find(
      ([payload]) => (payload as { event?: string }).event === 'knowledge.import.start_failed'
    )
    if (startFailure === undefined) throw new Error('Missing start_failed log record')
    const [payload, message] = startFailure as [{ err: unknown }, string]
    expect(payload.err).toBe(startError)
    expect(message).toBe('Failed to create a knowledge import record; continuing the batch')

    expect(result).toHaveLength(2)
    expect(result.find((item) => item.originalName === 'broken.pdf')).toMatchObject({
      state: 'failed',
      errorCode: 'start_failed'
    })
    expect(result.find((item) => item.originalName === 'good.pdf')).toMatchObject({
      state: 'stored'
    })
  })

  it('rejects symbolic-link publication and deletion targets without changing external files', async () => {
    const publication = await fixture()
    const publicationSource = join(publication.root, 'publication.pdf')
    const outsidePublication = join(publication.root, 'outside-publication')
    await mkdir(outsidePublication)
    await writeFile(join(outsidePublication, 'sentinel.txt'), 'safe')
    await symlink(outsidePublication, join(publication.projectRoot, 'knowledge'))
    await writeFile(publicationSource, '%PDF-1.7\npublication')

    await publication.service.importPaths([publicationSource])
    expect(publication.service.list()[0]).toMatchObject({
      state: 'failed',
      errorCode: 'copy_failed'
    })
    expect(await readFile(join(outsidePublication, 'sentinel.txt'), 'utf8')).toBe('safe')

    const deletion = await fixture()
    const deletionSource = join(deletion.root, 'deletion.pdf')
    const outsideFile = join(deletion.root, 'outside.pdf')
    await writeFile(deletionSource, '%PDF-1.7\ndeletion')
    await writeFile(outsideFile, 'external-safe')
    const [stored] = await deletion.service.importPaths([deletionSource])
    if (stored?.sha256 === null || stored?.sha256 === undefined) throw new Error('Import failed')
    const relativePath = deletion.service.originalRelativePath(stored.knowledgeItemId)
    const originalPath = join(deletion.projectRoot, relativePath)
    await unlink(originalPath)
    await symlink(outsideFile, originalPath)

    await expect(deletion.service.delete(stored.knowledgeItemId)).rejects.toMatchObject({
      code: 'path_symbolic_link'
    })
    expect(await readFile(outsideFile, 'utf8')).toBe('external-safe')
    expect(deletion.service.list()).toEqual([
      expect.objectContaining({ knowledgeItemId: stored.knowledgeItemId, state: 'stored' })
    ])
  })
})
