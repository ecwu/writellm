import type { IpcMainInvokeEvent } from 'electron'
import pino from 'pino'
import { describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../../shared/contracts/channels'
import { knowledgeIpcEndpoints } from '../../shared/contracts/ipc-endpoints-knowledge'
import type {
  ParsedKnowledgeBlockPage,
  ParsedKnowledgeMarkdown,
  ParsedKnowledgeMetadata
} from '../../shared/contracts/knowledge'
import { registerKnowledgeIpc, type KnowledgeIpcMain } from './knowledge-ipc'
import { registerSearchIpc } from './search-ipc'

const projectSessionId = '11111111-1111-4111-8111-111111111111'
const knowledgeItemId = '22222222-2222-4222-8222-222222222222'
const parseRevisionId = '33333333-3333-4333-8333-333333333333'
const normalizationRunId = '44444444-4444-4444-8444-444444444444'
const assetRef = `images/${'a'.repeat(64)}.png`

const metadata: ParsedKnowledgeMetadata = {
  knowledgeItemId,
  parseState: 'succeeded',
  normalizationState: 'published',
  active: {
    parseRevisionId,
    normalizationRunId,
    normalizerVersion: 1,
    sourceSha256: 'b'.repeat(64),
    remoteTaskId: 'remote-task',
    providerId: 'mineru',
    modelVersion: 'pipeline',
    blockCount: 1,
    documentByteSize: 4,
    activatedAt: '2026-07-16T00:00:00.000Z'
  }
}
const blockPage: ParsedKnowledgeBlockPage = {
  parseRevisionId,
  blocks: [
    {
      id: `kb_${'c'.repeat(32)}`,
      ordinal: 0,
      type: 'image',
      text: 'Figure',
      headingPath: [],
      page: 0,
      bbox: [0, 0, 1000, 1000],
      sourceProviderBlockId: 'provider-block',
      assetRefs: [assetRef],
      contentHash: 'd'.repeat(64)
    }
  ],
  nextCursor: 100,
  hasMore: false,
  returnedBytes: 512
}
const markdown: ParsedKnowledgeMarkdown = {
  state: 'ready',
  parseRevisionId,
  byteSize: 4,
  markdown: 'Body'
}

function harness() {
  const handlers = new Map<string, (...args: never[]) => unknown>()
  const ipc: KnowledgeIpcMain = {
    handle: (channel, handler) => handlers.set(channel, handler as never),
    removeHandler: (channel) => {
      handlers.delete(channel)
    }
  }
  const mineruWorkflow = {
    start: vi.fn(async () => undefined),
    cancelForKnowledgeItem: vi.fn(() => ({
      parseTaskIds: [],
      parseRevisionIds: [],
      normalizationRunIds: []
    })),
    cleanupCancelledArtifacts: vi.fn(async () => undefined),
    cleanupAllArtifacts: vi.fn(async () => undefined)
  }
  const knowledgeNormalization = {
    metadata: vi.fn(async () => metadata),
    blockPage: vi.fn(async () => blockPage),
    markdown: vi.fn(async () => markdown),
    asset: vi.fn(async () => ({ mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' }))
  }
  const projectIndex = {
    readiness: vi.fn<() => 'preparing' | 'available' | 'unavailable'>(() => 'available'),
    requestEmbeddingRefresh: vi.fn(async () => undefined),
    isCurrentGenerationIndexed: vi.fn(async () => true),
    currentIndexedSources: vi.fn(async () => ({
      state: 'ready' as const,
      generationId: 'generation-current',
      sources: [{ knowledgeItemId, displayName: 'Fixture', extension: 'pdf' }]
    }))
  }
  const releaseOperation = vi.fn()
  const bibliographyConnectors = {
    prepareImport: vi.fn(async () => ({
      previewId: '88888888-8888-4888-8888-888888888888',
      includePdf: false,
      items: [
        {
          candidateId: 'a'.repeat(64),
          upstreamKey: 'paper',
          proposedCitationKey: 'paper',
          title: 'Paper',
          authors: [],
          containerTitle: null,
          issuedYear: null,
          alreadyImportedReferenceId: null,
          attachmentCount: 0,
          pdfStatus: 'not_requested' as const,
          attachments: [],
          nextAttachmentCursor: null
        }
      ],
      eligibleTargets: [],
      expiresAt: '2026-08-31T01:00:00.000Z'
    })),
    importAttachmentsPage: vi.fn(async () => ({
      attachments: [],
      nextAttachmentCursor: null
    })),
    confirmImport: vi.fn(async () => ({
      references: [],
      outcomes: [
        {
          candidateId: 'a'.repeat(64),
          referenceId: '99999999-9999-4999-8999-999999999999',
          state: 'citation_only' as const,
          errorCode: null,
          importedKnowledgeItemIds: []
        }
      ]
    }))
  }
  const context = {
    projectSessionId,
    manifest: { projectId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    references: {
      list: vi.fn(() => [
        {
          referenceId: knowledgeItemId,
          citationKey: 'fixture2026',
          title: 'Fixture',
          evidenceAvailable: true,
          knowledgeItemIds: [knowledgeItemId],
          updatedAt: '2026-09-01T00:00:00.000Z'
        }
      ]),
      search: vi.fn(() => ({
        items: [
          {
            referenceId: knowledgeItemId,
            citationKey: 'fixture2026',
            title: 'Fixture',
            authors: [],
            issuedYear: 2026
          }
        ],
        hasReferences: true
      }))
    },
    projectRoot: '/private/project.writellm',
    mineruWorkflow,
    jobs: {
      requestCancellationForPayload: vi.fn(() => [])
    },
    runtime: { cancel: vi.fn() },
    knowledgeNormalization,
    projectIndex,
    operations: { track: vi.fn(() => releaseOperation) },
    manuscript: {
      assemble: vi.fn(() => ({
        manuscriptId: '55555555-5555-4555-8555-555555555555',
        outlineVersion: 1,
        brief: {},
        sections: [
          {
            section: { sectionId: '66666666-6666-4666-8666-666666666666' },
            revision: {
              sectionRevisionId: '77777777-7777-4777-8777-777777777777',
              contentHash: 'a'.repeat(64),
              content: [
                {
                  id: 'block-1',
                  type: 'paragraph',
                  props: {},
                  content: [{ type: 'text', text: '[Source: Fixture, p. 2]', styles: {} }],
                  children: []
                }
              ]
            }
          }
        ],
        wordCount: 0,
        characterCount: 0
      }))
    },
    knowledgeImports: {
      list: vi.fn(() => []),
      startImportPaths: vi.fn(async () => []),
      cancel: vi.fn(),
      delete: vi.fn(),
      originalRelativePath: vi.fn()
    }
  }
  let active = true
  const assertSession = (value: string) => {
    if (!active || value !== projectSessionId) throw new Error('stale project session')
    return context
  }
  const manager = {
    assertActiveSession: vi.fn(assertSession),
    assertMutationSession: vi.fn(assertSession)
  }
  const unregister = registerKnowledgeIpc({
    manager: manager as never,
    getWindow: () => null,
    logger: pino({ level: 'silent' }),
    developmentUrl: 'http://localhost:5173',
    ipc,
    selectBibliographyForTest: async () => null,
    selectFilesForTest: async () => ['fixture.pdf'],
    bibliographyConnectors: bibliographyConnectors as never
  })
  const event = {
    senderFrame: { url: 'http://localhost:5173/' }
  } as unknown as IpcMainInvokeEvent
  return {
    unregister,
    ipc,
    handlers,
    manager,
    mineruWorkflow,
    knowledgeNormalization,
    projectIndex,
    bibliographyConnectors,
    context,
    releaseOperation,
    revoke: () => {
      active = false
    },
    invoke: (channel: string, input: unknown) =>
      handlers.get(channel)?.(event as never, input as never)
  }
}

describe('knowledge IPC', () => {
  it('can release Knowledge without removing the search handlers in the same contract table', () => {
    const { ipc, handlers, manager, unregister } = harness()
    const releaseSearch = registerSearchIpc({
      ipc,
      manager: manager as never,
      logger: pino({ level: 'silent' })
    })
    expect([...handlers.keys()].sort()).toEqual(
      Object.values(knowledgeIpcEndpoints)
        .map(({ channel }) => channel)
        .sort()
    )
    unregister()
    expect(new Set(handlers.keys())).toEqual(
      new Set([
        IPC_CHANNELS.knowledgeSearch,
        IPC_CHANNELS.knowledgeExpandCitations,
        IPC_CHANNELS.knowledgeResolveReadableCitation
      ])
    )
    releaseSearch()
    expect(handlers.size).toBe(0)
  })

  it('does not reopen the previous bibliography when the file picker is cancelled', async () => {
    const { invoke } = harness()
    await expect(
      invoke(IPC_CHANNELS.referenceChooseBibliography, { projectSessionId })
    ).resolves.toBeNull()
  })

  it('routes unified Reference prepare, attachment paging, and confirm requests', async () => {
    const { invoke, bibliographyConnectors } = harness()
    await expect(
      invoke(IPC_CHANNELS.referencePrepareImport, {
        projectSessionId,
        connectorId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        candidateIds: ['a'.repeat(64)],
        includePdf: false
      })
    ).resolves.toMatchObject({ includePdf: false })
    expect(bibliographyConnectors.prepareImport).toHaveBeenLastCalledWith(
      expect.objectContaining({ candidateIds: expect.any(Set) })
    )

    const cursor = '77777777-7777-4777-8777-777777777777'
    await expect(
      invoke(IPC_CHANNELS.referenceImportAttachmentsPage, {
        projectSessionId,
        previewId: '88888888-8888-4888-8888-888888888888',
        candidateId: 'a'.repeat(64),
        cursor
      })
    ).resolves.toEqual({ attachments: [], nextAttachmentCursor: null })
    expect(bibliographyConnectors.importAttachmentsPage).toHaveBeenCalledWith({
      projectId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      projectSessionId,
      previewId: '88888888-8888-4888-8888-888888888888',
      candidateId: 'a'.repeat(64),
      cursor
    })
    expect(bibliographyConnectors.prepareImport).toHaveBeenCalledWith({
      projectId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      projectSessionId,
      connectorId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      candidateIds: new Set(['a'.repeat(64)]),
      includePdf: false
    })

    await expect(
      invoke(IPC_CHANNELS.referenceConfirmImport, {
        projectSessionId,
        previewId: '88888888-8888-4888-8888-888888888888',
        selections: [
          {
            candidateId: 'a'.repeat(64),
            targetReferenceId: null,
            primaryAttachmentId: null,
            supplementAttachmentIds: []
          }
        ]
      })
    ).resolves.toMatchObject({ outcomes: [{ state: 'citation_only' }] })
    expect(bibliographyConnectors.confirmImport).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        projectId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        projectSessionId
      })
    )

    await expect(
      invoke(IPC_CHANNELS.referencePrepareImport, {
        projectSessionId,
        connectorId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        candidateIds: Array.from({ length: 51 }, (_, index) =>
          index.toString(16).padStart(64, '0')
        ),
        includePdf: true
      })
    ).resolves.toMatchObject({ includePdf: false })
  })

  it('returns the batch snapshot once for picked and dropped files', async () => {
    const { invoke, context } = harness()
    await expect(
      invoke(IPC_CHANNELS.knowledgeChooseAndImport, { projectSessionId })
    ).resolves.toEqual([])
    await expect(
      invoke(IPC_CHANNELS.knowledgeImportDropped, { projectSessionId, paths: ['other.pdf'] })
    ).resolves.toEqual([])
    expect(context.knowledgeImports.startImportPaths.mock.calls).toEqual([
      [['fixture.pdf']],
      [['other.pdf']]
    ])
    expect(context.knowledgeImports.list).not.toHaveBeenCalled()
  })

  it('discards a batch snapshot if the project closes during admission', async () => {
    const { invoke, context, revoke } = harness()
    context.knowledgeImports.startImportPaths.mockImplementationOnce(async () => {
      revoke()
      return []
    })
    await expect(
      invoke(IPC_CHANNELS.knowledgeImportDropped, { projectSessionId, paths: ['other.pdf'] })
    ).rejects.toThrow('One or more dropped files could not be imported')
  })

  it('routes a bounded, session-authorized Reference search', async () => {
    const { invoke, context } = harness()

    await expect(
      Promise.resolve().then(() =>
        invoke(IPC_CHANNELS.referenceSearch, { projectSessionId, query: 'fixture' })
      )
    ).resolves.toEqual({
      items: [
        {
          referenceId: knowledgeItemId,
          citationKey: 'fixture2026',
          title: 'Fixture',
          authors: [],
          issuedYear: 2026
        }
      ],
      hasReferences: true
    })
    expect(context.references.search).toHaveBeenCalledWith('fixture')

    await expect(
      Promise.resolve().then(() =>
        invoke(IPC_CHANNELS.referenceSearch, {
          projectSessionId,
          query: 'x'.repeat(513)
        })
      )
    ).rejects.toThrow()
    expect(context.references.search).toHaveBeenCalledOnce()
  })

  it('rejects a stale Reference search after the service returns', async () => {
    const { invoke, context, revoke } = harness()
    context.references.search.mockImplementationOnce(() => {
      revoke()
      return { items: [], hasReferences: false }
    })

    await expect(
      Promise.resolve().then(() =>
        invoke(IPC_CHANNELS.referenceSearch, { projectSessionId, query: '' })
      )
    ).rejects.toThrow('References could not be searched')
  })

  it('starts parsing and returns bounded metadata, block, Markdown, and asset data', async () => {
    const { invoke, mineruWorkflow, knowledgeNormalization, projectIndex } = harness()
    await invoke(IPC_CHANNELS.knowledgeStartParse, { projectSessionId, knowledgeItemId })
    expect(mineruWorkflow.start).toHaveBeenCalledWith(knowledgeItemId)

    await expect(
      invoke(IPC_CHANNELS.knowledgeParsedMetadata, { projectSessionId, knowledgeItemId })
    ).resolves.toEqual(metadata)
    await expect(
      invoke(IPC_CHANNELS.knowledgeParsedBlocks, {
        projectSessionId,
        knowledgeItemId,
        parseRevisionId,
        cursor: 0
      })
    ).resolves.toEqual(blockPage)
    await expect(
      invoke(IPC_CHANNELS.knowledgeParsedMarkdown, {
        projectSessionId,
        knowledgeItemId,
        parseRevisionId
      })
    ).resolves.toEqual(markdown)
    await expect(
      invoke(IPC_CHANNELS.knowledgeParsedAsset, {
        projectSessionId,
        knowledgeItemId,
        parseRevisionId,
        assetRef
      })
    ).resolves.toEqual({ mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' })
    expect(knowledgeNormalization.metadata).toHaveBeenCalledWith(knowledgeItemId)
    expect(knowledgeNormalization.asset).toHaveBeenCalledWith(
      knowledgeItemId,
      parseRevisionId,
      assetRef
    )
    await expect(invoke(IPC_CHANNELS.knowledgeIndexStatus, { projectSessionId })).resolves.toEqual({
      readiness: 'available',
      indexed: true
    })
    expect(projectIndex.isCurrentGenerationIndexed).toHaveBeenCalledOnce()
  })

  it('reports index preparation without waiting for the index utility', async () => {
    const { invoke, projectIndex } = harness()
    projectIndex.readiness.mockReturnValue('preparing')

    await expect(invoke(IPC_CHANNELS.knowledgeIndexStatus, { projectSessionId })).resolves.toEqual({
      readiness: 'preparing',
      indexed: false
    })
    expect(projectIndex.isCurrentGenerationIndexed).not.toHaveBeenCalled()
  })

  it('returns a bounded, session-authorized citation coverage page', async () => {
    const { invoke, projectIndex, context, releaseOperation } = harness()

    await expect(
      invoke(IPC_CHANNELS.knowledgeCitationCoveragePage, {
        projectSessionId,
        filter: 'all',
        query: '',
        limit: 100
      })
    ).resolves.toMatchObject({
      state: 'ready',
      summary: { indexedSourceCount: 1, citedSourceCount: 1, coverageRatio: 1 },
      items: [
        {
          kind: 'source',
          knowledgeItemId,
          displayName: 'Fixture',
          extension: 'pdf',
          status: 'cited',
          citationCount: 1
        }
      ],
      nextCursor: null
    })
    expect(projectIndex.currentIndexedSources).toHaveBeenCalledTimes(2)
    expect(context.operations.track).toHaveBeenCalledWith(expect.any(AbortController))
    expect(releaseOperation).toHaveBeenCalledOnce()
    await expect(
      invoke(IPC_CHANNELS.knowledgeCitationCoveragePage, {
        projectSessionId,
        filter: 'all',
        query: '',
        limit: 101
      })
    ).rejects.toThrow()
    await expect(
      invoke(IPC_CHANNELS.knowledgeCitationCoveragePage, {
        projectSessionId,
        filter: 'all',
        query: '',
        limit: 10,
        privatePath: '/private/project.writellm'
      })
    ).rejects.toThrow()
  })

  it('cancels parsing through a session-authorized knowledge action', async () => {
    const { invoke, mineruWorkflow } = harness()

    await invoke(IPC_CHANNELS.knowledgeCancelParse, { projectSessionId, knowledgeItemId })

    expect(mineruWorkflow.cancelForKnowledgeItem).toHaveBeenCalledWith(knowledgeItemId)
    expect(mineruWorkflow.cleanupCancelledArtifacts).toHaveBeenCalledWith(
      knowledgeItemId,
      expect.any(Object)
    )
  })

  it('queues session-authorized embedding refreshes for one parsed source or the whole project', async () => {
    const { invoke, projectIndex } = harness()

    await invoke(IPC_CHANNELS.knowledgeRefreshEmbeddings, {
      projectSessionId,
      knowledgeItemId
    })
    await invoke(IPC_CHANNELS.knowledgeRefreshEmbeddings, { projectSessionId })

    expect(projectIndex.requestEmbeddingRefresh).toHaveBeenNthCalledWith(1, knowledgeItemId)
    expect(projectIndex.requestEmbeddingRefresh).toHaveBeenNthCalledWith(2, undefined)
    await expect(
      invoke(IPC_CHANNELS.knowledgeRefreshEmbeddings, {
        projectSessionId,
        knowledgeItemId,
        force: true
      })
    ).rejects.toThrow()
  })

  it('rejects stale sessions both before and after privileged asynchronous work', async () => {
    const first = harness()
    await expect(
      first.invoke(IPC_CHANNELS.knowledgeParsedMetadata, {
        projectSessionId: '55555555-5555-4555-8555-555555555555',
        knowledgeItemId
      })
    ).rejects.toThrow('stale project session')
    expect(first.knowledgeNormalization.metadata).not.toHaveBeenCalled()

    const second = harness()
    second.knowledgeNormalization.metadata.mockImplementationOnce(async () => {
      second.revoke()
      return metadata
    })
    await expect(
      second.invoke(IPC_CHANNELS.knowledgeParsedMetadata, { projectSessionId, knowledgeItemId })
    ).rejects.toThrow('Parsed knowledge metadata could not be loaded')

    const third = harness()
    third.projectIndex.isCurrentGenerationIndexed.mockImplementationOnce(async () => {
      third.revoke()
      return true
    })
    await expect(
      third.invoke(IPC_CHANNELS.knowledgeIndexStatus, { projectSessionId })
    ).rejects.toThrow('Knowledge index status could not be loaded')

    const fourth = harness()
    fourth.projectIndex.currentIndexedSources
      .mockResolvedValueOnce({
        state: 'ready',
        generationId: 'generation-current',
        sources: [{ knowledgeItemId, displayName: 'Fixture', extension: 'pdf' }]
      })
      .mockImplementationOnce(async () => {
        fourth.revoke()
        return {
          state: 'ready',
          generationId: 'generation-current',
          sources: [{ knowledgeItemId, displayName: 'Fixture', extension: 'pdf' }]
        }
      })
    await expect(
      fourth.invoke(IPC_CHANNELS.knowledgeCitationCoveragePage, {
        projectSessionId,
        filter: 'all',
        query: '',
        limit: 10
      })
    ).rejects.toThrow('Knowledge citation coverage could not be loaded')
  })

  it('authorizes the sender and rejects renderer-only fields at the strict asset boundary', async () => {
    const { handlers, invoke, knowledgeNormalization } = harness()
    const unauthorized = {
      senderFrame: { url: 'https://attacker.invalid/' }
    } as unknown as IpcMainInvokeEvent
    await expect(
      Promise.resolve(
        handlers.get(IPC_CHANNELS.knowledgeParsedMetadata)?.(
          unauthorized as never,
          { projectSessionId, knowledgeItemId } as never
        )
      )
    ).rejects.toThrow('Unauthorized IPC sender')

    await expect(
      invoke(IPC_CHANNELS.knowledgeParsedAsset, {
        projectSessionId,
        knowledgeItemId,
        assetRef,
        alt: 'must not cross IPC'
      })
    ).rejects.toThrow()
    expect(knowledgeNormalization.asset).not.toHaveBeenCalled()
  })
})
