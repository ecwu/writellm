import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { BibliographyConnector, CslItem } from '../../shared/contracts/references'
import { createReferenceProject } from './reference-library-service.test-support'
import { parseReferenceSource } from './reference-import-parser'

const connector = {
  connectorId: '019c6a5c-8d34-7a8e-a602-3d37a52dc100',
  sourceName: 'library.json',
  sourceFormat: 'better-csl-json',
  state: 'ready',
  lastSnapshotSha256: null,
  lastErrorCode: null,
  lastRefreshedAt: null,
  updatedAt: '2026-08-31T00:00:00.000Z'
} satisfies BibliographyConnector

function candidate(
  article: Pick<CslItem, 'id' | 'citation-key' | 'title' | 'author' | 'issued'>,
  targetReferenceId: string | null = null
) {
  const { connectorId, sourceFormat } = connector
  const source = parseReferenceSource(
    JSON.stringify([{ type: 'article-journal', ...article }]),
    sourceFormat
  )
  const [sourceItem] = source.items
  if (!sourceItem) throw new Error('Article fixture did not parse')
  return {
    snapshot: { connector, source, sourceFormat },
    selection: { connectorId, sourceFormat, sourceItem, targetReferenceId }
  }
}

describe('ReferenceLibraryService', () => {
  it('completes a local PDF with upstream metadata and keeps its stable project key', async () => {
    const { root, library, imports } = await createReferenceProject()
    const list = vi.spyOn(library, 'list')
    const source = join(root, 'New evidence.pdf')
    await writeFile(source, '%PDF-1.7\nnew evidence')
    const { knowledgeItemId } = await imports.importPathWithIdentity(source)
    const citationKey = `doc-${knowledgeItemId.replaceAll('-', '')}`

    expect(library.eligibleImportTargets()).toMatchObject([
      {
        referenceId: knowledgeItemId,
        kind: 'complete_incomplete',
        knowledgeItemIds: [knowledgeItemId]
      }
    ])
    expect(list).not.toHaveBeenCalled()
    expect(library.list()).toMatchObject([
      {
        referenceId: knowledgeItemId,
        citationKey,
        title: 'New evidence.pdf',
        metadataCompleteness: 'incomplete',
        knowledgeItemIds: [knowledgeItemId]
      }
    ])

    const completion = candidate(
      {
        id: 'completed-local',
        'citation-key': 'upstream-local-key',
        title: 'Completed local evidence',
        author: [{ family: 'Wu' }],
        issued: { 'date-parts': [[2026]] }
      },
      knowledgeItemId
    )
    expect(library.materializeCandidate(completion.selection)).toBe(knowledgeItemId)
    expect(library.eligibleImportTargets()).toEqual([])
    expect(library.list()).toMatchObject([
      {
        referenceId: knowledgeItemId,
        citationKey,
        title: 'Completed local evidence',
        metadataCompleteness: 'complete',
        syncStatus: 'synced',
        knowledgeItemIds: [knowledgeItemId]
      }
    ])
  })

  it('links one bibliography PDF without a placeholder or a transfer to another owner', async () => {
    const { root, library, imports } = await createReferenceProject()
    const path = join(root, 'Bibliography evidence.pdf')
    await writeFile(path, '%PDF-1.7\nbibliography evidence')
    const { knowledgeItemId } = await imports.importPathWithIdentity(path, {
      ensureIncompleteReference: false
    })
    expect(library.list()).toEqual([])
    const { selection } = candidate({
      id: 'unified-import',
      'citation-key': 'unified2026',
      title: 'Unified import',
      author: [{ family: 'Wu' }],
      issued: { 'date-parts': [[2026]] }
    })
    const referenceId = library.materializeCandidate(selection)
    const attach = (id: string) => library.attachKnowledgeFailClosed(id, knowledgeItemId, 'primary')
    expect(attach(referenceId).state).toBe('linked')
    expect(attach(referenceId).state).toBe('already')
    const other = library.materializeCandidate(candidate({ id: 'other', title: 'Other' }).selection)
    expect(attach(other)).toEqual({ state: 'conflict', conflictingReferenceId: referenceId })
    expect(() => library.materializeCandidate({ ...selection, targetReferenceId: other })).toThrow(
      'already bound'
    )
    expect(library.eligibleImportTargets()).toEqual([])
    expect(library.list()).toMatchObject([
      { referenceId: other, knowledgeItemIds: [] },
      {
        referenceId,
        citationKey: 'unified2026',
        title: 'Unified import',
        knowledgeItemIds: [knowledgeItemId]
      }
    ])
  })

  it('imports metadata once and preserves the citation key through an explicit relink', async () => {
    const { library } = await createReferenceProject()
    const initial = candidate({
      id: 'upstream-1',
      'citation-key': 'smith2024',
      title: 'Initial title',
      author: [{ family: 'Smith' }],
      issued: { 'date-parts': [[2024]] }
    })
    const snapshot = library.synchronizeSnapshot(initial.snapshot)
    expect(snapshot.candidates[0]?.candidateId).toBe(initial.selection.sourceItem.fingerprint)
    const referenceId = library.materializeCandidate(initial.selection)
    expect(library.materializeCandidate(initial.selection)).toBe(referenceId)
    expect(library.list()).toMatchObject([
      {
        citationKey: 'smith2024',
        title: 'Initial title',
        evidenceAvailable: false,
        knowledgeItemIds: []
      }
    ])

    const changed = candidate(
      {
        ...initial.selection.sourceItem.item,
        'citation-key': 'upstream-renamed-key',
        title: 'Synchronized title',
        issued: { 'date-parts': [[2025]] }
      },
      referenceId
    )
    library.synchronizeSnapshot(changed.snapshot)
    expect(library.list()).toMatchObject([
      { citationKey: 'smith2024', title: 'Initial title', syncStatus: 'relink_required' }
    ])
    expect(library.eligibleImportTargets()).toMatchObject([
      { referenceId, kind: 'relink', citationKey: 'smith2024', knowledgeItemIds: [] }
    ])
    library.materializeCandidate(changed.selection)
    expect(library.list()).toMatchObject([
      { referenceId, citationKey: 'smith2024', title: 'Synchronized title', syncStatus: 'synced' }
    ])
  })

  it('searches lightweight metadata, ranks before truncating, and preserves author order', async () => {
    const { library, database } = await createReferenceProject()
    const articles = [
      {
        id: 'exactcase2026',
        title: 'A paper about another topic',
        author: [{ given: 'Ada', family: 'Lovelace' }, { literal: '张伟' }],
        issued: { 'date-parts': [[2026]] }
      },
      { id: 'topic-two', title: 'A paper about topic two' },
      { id: 'topic-three', title: 'A paper about topic three', issued: { 'date-parts': [[2025]] } },
      { id: 'topic-four', title: 'A paper about topic four', issued: { 'date-parts': [[2024]] } }
    ]
    for (const article of articles) library.materializeCandidate(candidate(article).selection)

    const write = vi.spyOn(database, 'immediate')
    expect(library.list('lovelace')).toMatchObject([
      {
        citationKey: 'exactcase2026',
        creators: [
          { given: 'Ada', family: 'Lovelace', ordinal: 0 },
          { literal: '张伟', ordinal: 1 }
        ],
        knowledgeItemIds: []
      }
    ])
    expect(library.list('missing')).toEqual([])
    const list = vi.spyOn(library, 'list')
    expect(library.search('ada lovelace 2026')).toMatchObject({
      hasReferences: true,
      items: [
        {
          citationKey: 'exactcase2026',
          authors: ['Ada Lovelace', '张伟'],
          issuedYear: 2026
        }
      ]
    })
    expect(library.search('').items.map((item) => item.citationKey)).toEqual([
      'exactcase2026',
      'topic-four',
      'topic-three'
    ])
    expect(library.search('topic-two').items[0]?.citationKey).toBe('topic-two')
    expect(library.search('missing')).toMatchObject({ items: [], hasReferences: true })
    expect(list).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })
})
