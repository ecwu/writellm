import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { KnowledgeItem } from '../../../../shared/contracts/knowledge'
import type { BibliographySnapshot, ReferenceItem } from '../../../../shared/contracts/references'
import { reportRendererOperationError } from '../../diagnostics'
import { hasActiveKnowledgeWorkForItem, loadJobs } from './knowledge-sidebar-model'

export function useKnowledgeLibrary(projectSessionId: string, onError: (message: string) => void) {
  const client = useQueryClient()
  const api = window.desktop.knowledge
  const session = { projectSessionId }
  const keys = useMemo(
    () =>
      ({
        items: ['knowledge-items', projectSessionId],
        references: ['reference-items', projectSessionId],
        jobs: ['knowledge-jobs', projectSessionId],
        index: ['knowledge-index-status', projectSessionId],
        snapshot: ['bibliography-snapshot', projectSessionId]
      }) as const,
    [projectSessionId]
  )
  const itemsQuery = useQuery({
    queryKey: keys.items,
    queryFn: () => api.list(session),
    refetchInterval: ({ state }) =>
      state.data?.some(hasActiveKnowledgeWorkForItem) ? 1_000 : false
  })
  const connectorQuery = useQuery({
    queryKey: keys.snapshot,
    queryFn: () => api.bibliographySnapshot(session),
    retry: false
  })
  const referencesQuery = useQuery({
    queryKey: keys.references,
    // Reopening can synchronize titles. A missing export must still allow local reads.
    enabled: connectorQuery.isFetched,
    queryFn: () => api.listReferences({ projectSessionId, query: '' })
  })
  const jobsQuery = useQuery({
    queryKey: keys.jobs,
    queryFn: () => loadJobs({ projectSessionId, limit: 100 }),
    retry: false
  })
  const indexStatusQuery = useQuery({
    queryKey: keys.index,
    queryFn: () => api.indexStatus(session),
    retry: false
  })
  const [busy, setBusy] = useState(false)
  const items = itemsQuery.data ?? []
  const jobs = jobsQuery.data ?? []
  const embeddingInProgress = jobs.some(
    (job) =>
      job.type === 'build_embedding_generation' &&
      (job.state === 'queued' || job.state === 'running')
  )

  // Background imports and parsing can change file links and evidence after the initial response.
  const previousItems = useRef(itemsQuery.data)
  useEffect(() => {
    const previous = previousItems.current
    previousItems.current = itemsQuery.data
    if (previous?.some(hasActiveKnowledgeWorkForItem) && previous !== itemsQuery.data) {
      void client.invalidateQueries({ queryKey: keys.references }, { cancelRefetch: false })
    }
  }, [itemsQuery.data, keys, client])

  const run = async (
    operation: () => Promise<unknown>,
    failureMessage: string,
    recover?: () => Promise<unknown>
  ): Promise<void> => {
    setBusy(true)
    try {
      await operation()
    } catch (err) {
      reportRendererOperationError(err, 'knowledge-manager')
      onError(failureMessage)
      await recover?.()
    } finally {
      setBusy(false)
    }
  }
  const refreshProcessing = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: keys.items }),
      client.invalidateQueries({ queryKey: keys.jobs })
    ])
  const updateItems = (operation: () => Promise<KnowledgeItem[]>): void => {
    void run(
      async () => {
        client.setQueryData(keys.items, await operation())
        await Promise.all([
          client.invalidateQueries({ queryKey: keys.jobs }),
          client.invalidateQueries({ queryKey: keys.references })
        ])
      },
      'One or more knowledge files could not be imported or updated.',
      () => itemsQuery.refetch()
    )
  }

  const changeParse = (action: 'startParse' | 'cancelParse', knowledgeItemId: string): void => {
    void run(
      async () => {
        await api[action]({ projectSessionId, knowledgeItemId })
        await Promise.all([
          refreshProcessing(),
          client.invalidateQueries({
            queryKey: ['parsed-knowledge', projectSessionId, knowledgeItemId]
          })
        ])
      },
      action === 'startParse'
        ? 'MinerU parsing could not be started. Check the MinerU provider settings.'
        : 'MinerU parsing could not be stopped. Please try again.'
    )
  }

  const reparseAll = (): void => {
    const sources = items.filter((item) => item.state === 'stored')
    if (sources.length === 0) return
    void run(async () => {
      let failedCount = 0
      for (const { knowledgeItemId } of sources) {
        try {
          await api.startParse({ projectSessionId, knowledgeItemId })
        } catch (err) {
          reportRendererOperationError(err, 'knowledge-manager')
          failedCount += 1
        }
      }
      await refreshProcessing()
      if (failedCount > 0) {
        onError(
          `${failedCount} ${failedCount === 1 ? 'source' : 'sources'} could not be submitted to MinerU.`
        )
      }
    }, 'The MinerU processing queue could not be refreshed. Please try again.')
  }

  const refreshEmbeddings = (knowledgeItemId?: string): void => {
    void run(
      async () => {
        await api.refreshEmbeddings(
          knowledgeItemId === undefined ? session : { projectSessionId, knowledgeItemId }
        )
        await client.invalidateQueries({ queryKey: keys.jobs })
      },
      embeddingInProgress
        ? 'Embedding is already running. Wait for the current task to finish.'
        : 'Embedding could not be started. Check the embedding provider and search index status.'
    )
  }

  const loadBibliography = (
    action: 'chooseBibliography' | 'refreshBibliography',
    onOpen: (snapshot: BibliographySnapshot) => void
  ): void => {
    void run(
      async () => {
        const snapshot = await api[action](session)
        if (snapshot === null && action === 'chooseBibliography') return
        client.setQueryData(keys.snapshot, snapshot)
        if (snapshot !== null) onOpen(snapshot)
        await client.invalidateQueries({ queryKey: keys.references })
      },
      action === 'chooseBibliography'
        ? 'The Zotero bibliography could not be connected or parsed.'
        : 'Zotero sync failed. The last valid project metadata was preserved.'
    )
  }

  const onImported = (references: ReferenceItem[], snapshot: BibliographySnapshot): void => {
    client.setQueryData(keys.references, references)
    client.setQueryData(keys.snapshot, snapshot)
    void refreshProcessing()
  }

  return {
    itemsQuery,
    referencesQuery,
    jobsQuery,
    indexStatusQuery,
    connectorQuery,
    items,
    references: referencesQuery.data ?? [],
    jobs,
    busy,
    embeddingInProgress,
    run,
    loadBibliography,
    onImported,
    reparseAll,
    refreshEmbeddings,
    importFiles: () => updateItems(() => api.chooseAndImport(session)),
    importDropped: (files: File[]) => {
      if (files.length > 0 && !busy)
        updateItems(() => api.importDropped({ projectSessionId, files }))
    },
    deleteItem: (knowledgeItemId: string) =>
      updateItems(() => api.delete({ projectSessionId, knowledgeItemId })),
    parseItem: (id: string) => changeParse('startParse', id),
    cancelParse: (id: string) => changeParse('cancelParse', id),
    openItem: (knowledgeItemId: string) =>
      void run(
        () => api.openOriginal({ projectSessionId, knowledgeItemId }),
        'The original file could not be opened.'
      ),
    revealItem: (knowledgeItemId: string) =>
      void run(
        () => api.reveal({ projectSessionId, knowledgeItemId }),
        'The file location could not be shown.'
      )
  }
}
