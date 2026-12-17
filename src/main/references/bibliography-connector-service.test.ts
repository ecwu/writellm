import { realpath, symlink, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { BibliographyImportPlan } from '../../shared/contracts/references'
import { openAppDatabase } from '../app-db/connection'
import { BibliographyConnectorRepository } from '../app-db/repositories/bibliography-connectors'
import { temporaryTestDirectory } from '../project/project-database.test-support'
import { betterBibtexAttachmentPaths } from './bibliography-attachments'
import { createReferenceProject } from './reference-library-service.test-support'
import { BibliographyConnectorService } from './bibliography-connector-service'
import {
  inspectSelectedSource,
  readStableSource,
  shouldRefreshBibliographyWatch
} from './bibliography-source'

describe('bibliography connector source boundary', () => {
  it('rejects Better BibTeX JSON-RPC responses larger than 4 MiB', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn(
      async () => new Response('x', { headers: { 'content-length': String(4 * 1024 * 1024 + 1) } })
    ) as typeof fetch
    try {
      await expect(betterBibtexAttachmentPaths('large')).rejects.toThrow('4 MiB')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('accepts only bounded regular JSON/BibTeX files and reads stable content', async () => {
    const directory = await temporaryTestDirectory('bibliography')
    const source = join(directory, 'library.json')
    await writeFile(source, '[{"id":"key","type":"article","title":"Paper"}]')
    await expect(inspectSelectedSource(source)).resolves.toMatchObject({
      path: await realpath(source),
      format: 'better-csl-json'
    })
    await expect(readStableSource(source)).resolves.toContain('Paper')
  })

  it('rejects symlink sources and unknown extensions', async () => {
    const directory = await temporaryTestDirectory('bibliography')
    const source = join(directory, 'library.json')
    const linked = join(directory, 'linked.json')
    await writeFile(source, '[]')
    await symlink(source, linked)
    await expect(inspectSelectedSource(linked)).rejects.toThrow('non-symbolic-link')
    const unknown = join(directory, 'library.txt')
    await writeFile(unknown, '[]')
    await expect(inspectSelectedSource(unknown)).rejects.toThrow('unsupported')
  })

  it('refreshes exact-file change and rename events used for unlink/recreate replacement', () => {
    for (const event of ['change', 'rename']) {
      expect(shouldRefreshBibliographyWatch(event, 'library.json', 'library.json')).toBe(true)
      expect(
        shouldRefreshBibliographyWatch(event, Buffer.from('library.json'), 'library.json')
      ).toBe(true)
    }
    expect(shouldRefreshBibliographyWatch('rename', 'other.json', 'library.json')).toBe(false)
    expect(shouldRefreshBibliographyWatch('change', null, 'library.json')).toBe(false)
    expect(shouldRefreshBibliographyWatch('unknown', 'library.json', 'library.json')).toBe(false)
  })

  it('rejects a source whose size or mtime does not settle before reading', async () => {
    const directory = await temporaryTestDirectory('bibliography-changing')
    const source = join(directory, 'library.json')
    await writeFile(source, '[]')
    const reading = readStableSource(source)
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    await writeFile(source, '[{"id":"later"}]')
    await expect(reading).rejects.toThrow('still changing')
  })
})

const projectSessionId = '55555555-5555-4555-8555-555555555555'
const otherSessionId = '44444444-4444-4444-8444-444444444444'

function source(title: string, extension: 'json' | 'bib' = 'json'): string {
  if (extension === 'bib') {
    return `@article{paper2026,
  title = {${title}},
  author = {Wu, Zhenghao},
  year = {2026},
  file = {Paper:paper-0.pdf:application/pdf}
}`
  }
  return JSON.stringify([
    {
      id: 'paper',
      'citation-key': 'paper2026',
      type: 'article-journal',
      title,
      author: [{ family: 'Wu' }],
      issued: { 'date-parts': [[2026]] }
    }
  ])
}

async function fixture(pdfCount = 0, extension: 'json' | 'bib' = 'json') {
  const { root, projectId, library, imports, log } = await createReferenceProject()
  const appDatabase = await openAppDatabase({
    path: join(root, 'app.sqlite'),
    applicationVersion: '1.0.0-test',
    log
  })
  onTestFinished(() => appDatabase.close())
  const pdfPaths = await Promise.all(
    Array.from({ length: pdfCount }, async (_, index) => {
      const path = join(root, `paper-${index}.pdf`)
      await writeFile(path, `%PDF-1.7\nunified reference ${index}`)
      return path
    })
  )
  const sourcePath = join(root, `library.${extension}`)
  await writeFile(sourcePath, source('Unified Reference', extension))
  const resolveAttachmentPaths = vi.fn(async () => pdfPaths)
  const project = { projectSessionId, references: library, knowledgeImports: imports }
  const service = new BibliographyConnectorService({
    repository: new BibliographyConnectorRepository(appDatabase),
    log,
    resolveProject: (id) => (id === projectId ? project : null),
    resolveAttachmentPaths
  })
  onTestFinished(() => service.close())
  const snapshot = await service.connect(projectId, sourcePath)
  const connectorId = snapshot.connector.connectorId
  const candidateId = snapshot.candidates[0]?.candidateId
  if (candidateId === undefined) throw new Error('Missing bibliography candidate')
  const prepare = (includePdf = true) =>
    service.prepareImport({
      projectId,
      projectSessionId,
      connectorId,
      candidateIds: new Set([candidateId]),
      includePdf
    })
  return {
    service,
    projectId,
    project,
    library,
    imports,
    connectorId,
    candidateId,
    prepare,
    pdfPaths,
    sourcePath,
    resolveAttachmentPaths
  }
}

function confirmation(projectId: string, plan: BibliographyImportPlan) {
  return {
    projectId,
    projectSessionId,
    previewId: plan.previewId,
    selections: plan.items.map((item) => ({
      candidateId: item.candidateId,
      targetReferenceId: null,
      primaryAttachmentId: item.attachments[0]?.attachmentId ?? null,
      supplementAttachmentIds: item.attachments
        .slice(1)
        .map((attachment) => attachment.attachmentId)
    }))
  }
}

describe('bibliography import review', () => {
  it('reserves Better BibTeX for explicit PDF review and rejects a changed snapshot', async () => {
    const { service, projectId, prepare, sourcePath, connectorId, resolveAttachmentPaths } =
      await fixture()
    const plan = await prepare(false)
    expect(resolveAttachmentPaths).not.toHaveBeenCalled()
    await writeFile(sourcePath, source('Unified Reference Updated'))
    const refreshed = await service.refresh(connectorId, projectId)
    expect(refreshed.candidates[0]?.title).toBe('Unified Reference Updated')
    await expect(service.confirmImport(confirmation(projectId, plan))).rejects.toThrow(
      'snapshot changed'
    )
  })

  it('revokes a preview when an identical export moves to a different PDF directory', async () => {
    const { service, projectId, library, imports } = await fixture()
    const first = await temporaryTestDirectory('first-export')
    const second = await temporaryTestDirectory('second-export')
    for (const [directory, content] of [
      [first, 'first'],
      [second, 'second']
    ] as const) {
      await writeFile(join(directory, 'paper.pdf'), `%PDF-1.7\n${content}`)
      await writeFile(
        join(directory, 'library.bib'),
        '@article{paper2026, title={Paper},file={Paper:paper.pdf:application/pdf}}'
      )
    }
    const original = await service.connect(projectId, join(first, 'library.bib'))
    const request = {
      projectId,
      projectSessionId,
      connectorId: original.connector.connectorId,
      candidateIds: new Set(original.candidates.map((item) => item.candidateId)),
      includePdf: true
    }
    const plan = await service.prepareImport(request)
    expect(plan.items[0]?.attachments).toHaveLength(1)
    await service.connect(projectId, join(second, 'library.bib'))
    await expect(service.confirmImport(confirmation(projectId, plan))).rejects.toThrow(
      'unavailable'
    )
    expect(library.list()).toHaveLength(0)
    expect(imports.list()).toHaveLength(0)
    const replacement = await service.prepareImport(request)
    expect(replacement.items[0]?.attachments[0]?.byteSize).toBe(
      Buffer.byteLength('%PDF-1.7\nsecond')
    )
  })

  it('never pairs a failed replacement export with candidates from the previous directory', async () => {
    const { service, projectId, prepare, resolveAttachmentPaths } = await fixture()
    const replacement = join(await temporaryTestDirectory('failed-export'), 'library.json')
    await writeFile(replacement, '{invalid')
    await expect(service.connect(projectId, replacement)).rejects.toThrow('could not be refreshed')
    await expect(prepare()).rejects.toThrow('unavailable')
    expect(resolveAttachmentPaths).not.toHaveBeenCalled()
  })

  it('checks total PDF size again before importing any file', async () => {
    const { service, projectId, prepare, pdfPaths, library } = await fixture(6)
    const plan = await prepare()
    for (const path of pdfPaths) await truncate(path, 190 * 1024 * 1024)
    await expect(service.confirmImport(confirmation(projectId, plan))).rejects.toThrow('1 GiB')
    expect(library.list()).toHaveLength(0)
  })

  it('paginates all attachments and reuses the same page identities', async () => {
    const { service, projectId, prepare, candidateId, resolveAttachmentPaths } = await fixture(505)
    const plan = await prepare()
    expect(resolveAttachmentPaths).toHaveBeenCalledOnce()
    expect(plan.items[0]).toMatchObject({ pdfStatus: 'available' })
    expect(plan.items[0]?.attachments).toHaveLength(20)
    expect(plan.items[0]?.nextAttachmentCursor).not.toBeNull()
    const firstCursor = plan.items[0]?.nextAttachmentCursor ?? ''
    const nextPage = await service.importAttachmentsPage({
      projectId,
      projectSessionId,
      previewId: plan.previewId,
      candidateId,
      cursor: firstCursor
    })
    expect(nextPage.attachments).toHaveLength(20)
    await expect(
      service.importAttachmentsPage({
        projectId,
        projectSessionId,
        previewId: plan.previewId,
        candidateId,
        cursor: firstCursor
      })
    ).resolves.toEqual(nextPage)
    const attachmentIds = new Set([
      ...(plan.items[0]?.attachments.map((attachment) => attachment.attachmentId) ?? []),
      ...nextPage.attachments.map((attachment) => attachment.attachmentId)
    ])
    let nextCursor = nextPage.nextAttachmentCursor
    while (nextCursor !== null) {
      const page = await service.importAttachmentsPage({
        projectId,
        projectSessionId,
        previewId: plan.previewId,
        candidateId,
        cursor: nextCursor
      })
      for (const attachment of page.attachments) attachmentIds.add(attachment.attachmentId)
      nextCursor = page.nextAttachmentCursor
    }
    expect(attachmentIds).toHaveLength(505)
  })

  it('rejects unknown, misplaced and expired page cursors and expired confirmation', async () => {
    const { service, projectId, prepare, candidateId } = await fixture(21)
    const plan = await prepare()
    const request = {
      projectId,
      projectSessionId,
      previewId: plan.previewId,
      candidateId,
      cursor: plan.items[0]?.nextAttachmentCursor ?? ''
    }
    for (const mismatch of [
      { projectId: crypto.randomUUID() },
      { projectSessionId: otherSessionId },
      { cursor: crypto.randomUUID() },
      { candidateId: 'b'.repeat(64) }
    ]) {
      await expect(service.importAttachmentsPage({ ...request, ...mismatch })).rejects.toThrow(
        'unavailable, expired, or invalid'
      )
    }
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(plan.expiresAt) + 1)
    onTestFinished(() => now.mockRestore())
    await expect(service.importAttachmentsPage(request)).rejects.toThrow(
      'unavailable, expired, or invalid'
    )
    await expect(service.confirmImport(confirmation(projectId, plan))).rejects.toThrow('expired')
  })

  it('keeps the review for its original session and consumes it only once', async () => {
    const { service, projectId, prepare, library, candidateId } = await fixture(21)
    const plan = await prepare()
    const request = confirmation(projectId, plan)
    for (const selection of request.selections) selection.supplementAttachmentIds = []
    await expect(
      service.confirmImport({ ...request, projectSessionId: otherSessionId })
    ).rejects.toThrow('unavailable')
    expect(library.list()).toHaveLength(0)
    const result = await service.confirmImport(request)
    expect(result.outcomes).toMatchObject([{ state: 'complete', errorCode: null }])
    await expect(service.confirmImport(request)).rejects.toThrow('unavailable')
    await expect(
      service.importAttachmentsPage({
        projectId,
        projectSessionId,
        previewId: plan.previewId,
        candidateId,
        cursor: plan.items[0]?.nextAttachmentCursor ?? ''
      })
    ).rejects.toThrow('unavailable, expired, or invalid')
    expect(library.list()).toMatchObject([
      {
        citationKey: 'paper2026',
        title: 'Unified Reference',
        knowledgeItemIds: [expect.any(String)]
      }
    ])
    expect((await service.snapshot(projectId))?.candidates[0]?.alreadyImportedReferenceId).toBe(
      result.outcomes[0]?.referenceId
    )
  })

  it('revokes a review on project close even when the same project reopens', async () => {
    const { service, projectId, project, prepare, library } = await fixture()
    const plan = await prepare(false)
    service.revokeSession(projectSessionId)
    project.projectSessionId = otherSessionId
    await expect(
      service.confirmImport({ ...confirmation(projectId, plan), projectSessionId: otherSessionId })
    ).rejects.toThrow('unavailable')
    expect(library.list()).toHaveLength(0)
    const reopened = await service.snapshot(projectId)
    expect(reopened?.candidates[0]?.title).toBe('Unified Reference')
  })

  it.each(['json', 'bib'] as const)(
    'updates titles from .%s on reopen without changing keys or importing PDFs',
    async (extension) => {
      const {
        service,
        projectId,
        project,
        prepare,
        sourcePath,
        library,
        imports,
        resolveAttachmentPaths
      } = await fixture(1, extension)
      const { references } = await service.confirmImport(
        confirmation(projectId, await prepare(false))
      )
      const original = references[0]
      if (!original) throw new Error('Expected an imported Reference')
      service.revokeSession(projectSessionId)
      await writeFile(sourcePath, source('Revised title', extension))
      project.projectSessionId = otherSessionId
      const reopened = await service.snapshot(projectId)
      expect(reopened?.candidates[0]?.alreadyImportedReferenceId).toBe(original.referenceId)
      expect(reopened?.candidates[0]?.title).toBe('Revised title')
      expect(library.list()).toMatchObject([
        {
          referenceId: original.referenceId,
          citationKey: original.citationKey,
          title: 'Revised title'
        }
      ])
      expect(imports.list()).toEqual([])
      expect(resolveAttachmentPaths).not.toHaveBeenCalled()
    }
  )

  it('keeps a copied PDF unbound to upstream metadata if the export changes during the copy', async () => {
    const { service, projectId, prepare, imports, library } = await fixture(1)
    const replacement = join(await temporaryTestDirectory('other-export'), 'library.json')
    await writeFile(replacement, source('Replacement'))
    const importPdf = imports.importPathWithIdentity.bind(imports)
    vi.spyOn(imports, 'importPathWithIdentity').mockImplementationOnce(async (path, options) => {
      const item = await importPdf(path, options)
      await service.connect(projectId, replacement)
      return item
    })
    const result = await service.confirmImport(confirmation(projectId, await prepare()))
    expect(result.outcomes).toMatchObject([{ state: 'failed', errorCode: 'candidate_stale' }])
    expect(library.list()).toMatchObject([
      {
        metadataCompleteness: 'incomplete',
        syncStatus: 'unbound',
        knowledgeItemIds: [expect.any(String)]
      }
    ])
    expect((await service.snapshot(projectId))?.candidates[0]?.title).toBe('Replacement')
  })

  it('keeps the last valid snapshot if the same export fails to parse', async () => {
    const { service, projectId, sourcePath } = await fixture()
    await writeFile(sourcePath, '{invalid')
    await expect(service.refreshForProject(projectId)).rejects.toThrow('could not be refreshed')
    const retained = await service.snapshot(projectId)
    expect(retained?.candidates[0]?.title).toBe('Unified Reference')
    expect(retained?.connector.state).toBe('error')
  })

  it('discards a delayed attachment lookup after the session changes', async () => {
    const { prepare, resolveAttachmentPaths, project, library } = await fixture()
    resolveAttachmentPaths.mockImplementationOnce(async () => {
      project.projectSessionId = otherSessionId
      return []
    })
    await expect(prepare()).rejects.toThrow('not active')
    expect(library.list()).toHaveLength(0)
  })

  it('retries a failed supplement on the same Reference without creating a second primary', async () => {
    const { service, projectId, prepare, imports, library } = await fixture(2)
    const importPdf = imports.importPathWithIdentity.bind(imports)
    const attempt = vi
      .spyOn(imports, 'importPathWithIdentity')
      .mockImplementationOnce(importPdf)
      .mockRejectedValueOnce(new Error('Supplement is temporarily unavailable'))
    const first = await service.confirmImport(confirmation(projectId, await prepare()))
    expect(first.outcomes).toMatchObject([
      {
        state: 'partial',
        errorCode: 'attachment_unavailable',
        importedKnowledgeItemIds: [expect.any(String)]
      }
    ])
    const [primary] = first.outcomes[0]?.importedKnowledgeItemIds ?? []
    const referenceId = first.outcomes[0]?.referenceId
    expect(
      (await service.snapshot(projectId))?.candidates[0]?.alreadyImportedReferenceId
    ).toBeNull()
    attempt.mockRestore()
    const refreshed = await service.refreshForProject(projectId)
    expect(refreshed?.candidates[0]?.alreadyImportedReferenceId).toBeNull()
    const second = await service.confirmImport(confirmation(projectId, await prepare()))
    expect(second.outcomes).toMatchObject([
      {
        state: 'complete',
        referenceId,
        importedKnowledgeItemIds: [primary, expect.any(String)]
      }
    ])
    expect(library.list()).toMatchObject([
      { referenceId, knowledgeItemIds: [primary, expect.any(String)] }
    ])
    expect(imports.list()).toHaveLength(2)
    await expect(prepare()).rejects.toThrow('already imported')
  })

  it('keeps the existing primary and skips supplements if the new primary fails', async () => {
    const { service, projectId, prepare, imports, library, pdfPaths } = await fixture(2)
    const original = pdfPaths[1]
    if (original === undefined) throw new Error('Missing fixture PDF')
    const [existing] = await imports.importPaths([original])
    if (existing === undefined) throw new Error('Missing original PDF')
    const request = confirmation(projectId, await prepare())
    const submit = vi
      .spyOn(imports, 'importPathWithIdentity')
      .mockRejectedValueOnce(new Error('Primary failed'))
    const result = await service.confirmImport({
      ...request,
      selections: request.selections.map((selection) => ({
        ...selection,
        targetReferenceId: existing.knowledgeItemId
      }))
    })
    expect(result.outcomes).toMatchObject([
      {
        state: 'partial',
        referenceId: existing.knowledgeItemId,
        errorCode: 'attachment_unavailable',
        importedKnowledgeItemIds: []
      }
    ])
    expect(submit).toHaveBeenCalledTimes(1)
    expect(
      library.attachKnowledgeFailClosed(
        existing.knowledgeItemId,
        existing.knowledgeItemId,
        'primary'
      ).state
    ).toBe('already')
  })

  it('keeps one primary link when a supplement has the same contents', async () => {
    const { service, projectId, prepare, pdfPaths, library } = await fixture(2)
    for (const path of pdfPaths) await writeFile(path, '%PDF-1.7\nsame bytes')
    const result = await service.confirmImport(confirmation(projectId, await prepare()))
    expect(result.outcomes).toMatchObject([
      {
        state: 'complete',
        importedKnowledgeItemIds: [expect.any(String)]
      }
    ])
    const [reference] = library.list()
    if (reference === undefined) throw new Error('Missing imported Reference')
    const [id] = reference.knowledgeItemIds
    if (id === undefined) throw new Error('Missing primary PDF')
    expect(library.attachKnowledgeFailClosed(reference.referenceId, id, 'primary').state).toBe(
      'already'
    )
  })

  it('reports an existing PDF owner without adding another Reference', async () => {
    const { service, projectId, prepare, pdfPaths, library, imports } = await fixture(1)
    const [existing] = await imports.importPaths(pdfPaths)
    const result = await service.confirmImport(confirmation(projectId, await prepare()))
    expect(result.outcomes).toMatchObject([{ state: 'failed', errorCode: 'pdf_already_linked' }])
    expect(library.list()).toMatchObject([{ referenceId: existing?.knowledgeItemId }])
  })
})
