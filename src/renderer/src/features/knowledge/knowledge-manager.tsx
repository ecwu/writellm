import { useMemo, useState } from 'react'
import { AlertCircle, LibraryBig } from 'lucide-react'
import type { KnowledgeIndexStatus, KnowledgeItem } from '../../../../shared/contracts/knowledge'
import type { JobStatus } from '../../../../shared/contracts/jobs'
import { Separator } from '@/components/ui/separator'
import { PanelTitle, panelToolbarClassName } from '@/components/panel-header'
import { Sidebar, SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'
import { WorkspaceRail } from '@/components/app-sidebar'
import { KnowledgeSearch } from './knowledge-search'
import { KnowledgeSidebar } from './knowledge-sidebar'
import { hasActiveKnowledgeWorkForItem } from './knowledge-sidebar-model'
import { KnowledgeActions } from './knowledge-actions'
import { KnowledgeDetails, ReferenceDetails } from './knowledge-details'
import { useKnowledgeLibrary } from './use-knowledge-library'

export function KnowledgeManager(props: {
  projectSessionId: string
  onOpenManuscript(): void
  onInsertCitation?(citationKey: string): void
  v2?: boolean
  onOpenNotebook?(): void
  onOpenAssets(): void
  onOpenChecks(): void
  onOpenReferences(): void
  onOpenWritingRules(): void
  onOpenFind(): void
  onOpenSettings(): void
  onError(message: string): void
}): React.JSX.Element {
  const library = useKnowledgeLibrary(props.projectSessionId, props.onError)
  const {
    items,
    jobs,
    references,
    itemsQuery,
    referencesQuery,
    jobsQuery,
    indexStatusQuery,
    busy,
    embeddingInProgress
  } = library
  const [selection, setSelection] = useState<{
    itemId: string | null
    referenceId: string | null
  } | null>(null)
  const byId = useMemo(() => new Map(items.map((item) => [item.knowledgeItemId, item])), [items])
  const selectedReference = references.find(
    ({ referenceId }) => referenceId === selection?.referenceId
  )
  const selectedItemId =
    selection?.itemId && byId.has(selection.itemId)
      ? selection.itemId
      : (selectedReference?.knowledgeItemIds.find((id) => byId.has(id)) ?? null)
  const selectedItem = selectedItemId === null ? undefined : byId.get(selectedItemId)
  const stats = getStats(items, jobs)

  return (
    <SidebarProvider
      data-testid='knowledge-workspace'
      className='min-h-0 flex-1'
      defaultSidebarWidth={340}
    >
      <Sidebar
        collapsible='icon'
        resizable
        className='top-10 bottom-0 h-auto overflow-hidden *:data-[sidebar=sidebar]:flex-row'
      >
        <WorkspaceRail
          activeWorkspace='knowledge'
          onOpenKnowledge={() => undefined}
          onOpenNotebook={props.onOpenNotebook}
          onOpenAssets={props.onOpenAssets}
          onOpenChecks={props.onOpenChecks}
          onOpenManuscript={props.onOpenManuscript}
          onOpenReferences={props.onOpenReferences}
          onOpenWritingRules={props.onOpenWritingRules}
          onOpenFind={props.onOpenFind}
          onOpenSettings={props.onOpenSettings}
        />
        <KnowledgeSidebar
          key={props.projectSessionId}
          projectSessionId={props.projectSessionId}
          references={references}
          items={items}
          jobs={jobs}
          selectedItemId={selectedItemId}
          selectedReferenceId={selectedReference?.referenceId ?? null}
          busy={busy}
          loading={itemsQuery.isPending || referencesQuery.isPending}
          unavailable={itemsQuery.isError || referencesQuery.isError}
          jobsUnavailable={jobsQuery.isError}
          jobsLoading={jobsQuery.isPending}
          indexStatus={indexStatusQuery.data}
          indexUnavailable={indexStatusQuery.isError}
          onSelect={(itemId, referenceId) =>
            setSelection({
              itemId,
              referenceId:
                referenceId ??
                references.find((reference) => reference.knowledgeItemIds.includes(itemId))
                  ?.referenceId ??
                null
            })
          }
          onSelectReference={({ referenceId }) => setSelection({ itemId: null, referenceId })}
          onImport={library.importFiles}
          onRetry={library.parseItem}
          onRefresh={() => {
            void itemsQuery.refetch()
            void referencesQuery.refetch()
          }}
          onRefreshJobs={() => void jobsQuery.refetch()}
          onDrop={library.importDropped}
        />
      </Sidebar>
      <SidebarInset className='min-h-0 min-w-0 overflow-auto'>
        <header className={panelToolbarClassName}>
          <SidebarTrigger className='-ml-1' />
          <Separator orientation='vertical' className='mr-2 data-[orientation=vertical]:h-4' />
          <PanelTitle icon={LibraryBig} title='Knowledge' className='flex-none' />

          <KnowledgeActions
            projectSessionId={props.projectSessionId}
            library={library}
            stats={stats}
            parsingInProgress={items.some(hasActiveKnowledgeWorkForItem)}
            onError={props.onError}
          />
        </header>
        <div className='flex h-10 shrink-0 items-center border-b px-4'>
          <KnowledgeHeaderStats
            stats={stats}
            indexStatus={indexStatusQuery.data}
            indexStatusUnavailable={indexStatusQuery.isError}
          />
        </div>
        <main className='mx-auto flex min-h-0 min-w-0 w-full max-w-7xl flex-1 flex-col px-4 md:px-8'>
          {itemsQuery.isError ? (
            <div className='mt-6 flex items-center gap-2 border-y border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive'>
              <AlertCircle className='size-4' /> Knowledge files could not be loaded.
            </div>
          ) : null}
          {selectedReference !== undefined && selectedItem === undefined ? (
            <ReferenceDetails
              v2={props.v2}
              reference={selectedReference}
              onInsertCitation={props.onInsertCitation}
              onClose={() => setSelection(null)}
              onError={props.onError}
            />
          ) : selectedItem ? (
            <KnowledgeDetails
              v2={props.v2}
              projectSessionId={props.projectSessionId}
              item={selectedItem}
              reference={selectedReference}
              busy={busy}
              embeddingInProgress={embeddingInProgress}
              onParse={() => library.parseItem(selectedItem.knowledgeItemId)}
              onRefreshEmbeddings={() => library.refreshEmbeddings(selectedItem.knowledgeItemId)}
              onCancelParse={() => library.cancelParse(selectedItem.knowledgeItemId)}
              onOpen={() => library.openItem(selectedItem.knowledgeItemId)}
              onReveal={() => library.revealItem(selectedItem.knowledgeItemId)}
              onDelete={() => library.deleteItem(selectedItem.knowledgeItemId)}
              onInsertCitation={props.onInsertCitation}
              onClose={() => setSelection(null)}
              onError={props.onError}
            />
          ) : (
            <KnowledgeOverview
              items={items}
              projectSessionId={props.projectSessionId}
              indexStatus={indexStatusQuery.data}
              indexStatusUnavailable={indexStatusQuery.isError}
              onError={props.onError}
            />
          )}
        </main>
      </SidebarInset>
    </SidebarProvider>
  )
}

function KnowledgeOverview(props: {
  items: KnowledgeItem[]
  projectSessionId: string
  indexStatus: KnowledgeIndexStatus | undefined
  indexStatusUnavailable: boolean
  onError(message: string): void
}): React.JSX.Element {
  return (
    <section className='flex flex-1 justify-center py-6'>
      <div className='w-full max-w-3xl'>
        <KnowledgeSearch
          projectSessionId={props.projectSessionId}
          items={props.items}
          disabled={
            props.indexStatus?.readiness !== 'available' || props.indexStatus.indexed === false
          }
          unavailable={
            props.indexStatusUnavailable || props.indexStatus?.readiness === 'unavailable'
          }
          onError={props.onError}
        />
        {props.items.length === 0 ? (
          <p className='mt-8 border-y py-6 text-center text-sm text-muted-foreground'>
            Upload and parse a source to make it searchable.
          </p>
        ) : null}
      </div>
    </section>
  )
}

function KnowledgeHeaderStats(props: {
  stats: KnowledgeStats
  indexStatus: KnowledgeIndexStatus | undefined
  indexStatusUnavailable: boolean
}): React.JSX.Element {
  return (
    <dl
      className='flex min-w-0 items-center divide-x overflow-x-auto text-xs scrollbar-none'
      data-testid='knowledge-header-stats'
    >
      <CompactStatus value={props.stats.total.toLocaleString()} label='Files' />
      <CompactStatus value={props.stats.parsed.toLocaleString()} label='Parsed' />
      <CompactStatus value={props.stats.blocks.toLocaleString()} label='Blocks' />
      <CompactStatus
        value={
          props.indexStatusUnavailable
            ? 'Unavailable'
            : props.indexStatus === undefined
              ? '…'
              : props.indexStatus.readiness === 'preparing'
                ? 'Preparing'
                : props.indexStatus.readiness === 'unavailable'
                  ? 'Unavailable'
                  : props.indexStatus.indexed
                    ? 'Yes'
                    : 'No'
        }
        label='Indexed'
      />
      <CompactStatus value={props.stats.queue.toLocaleString()} label='Queue' />
    </dl>
  )
}

function CompactStatus(props: { value: string; label: string }): React.JSX.Element {
  return (
    <div
      className='flex items-baseline gap-1.5 px-2.5 first:pl-0 last:pr-0'
      data-testid={`knowledge-stat-${props.label.toLowerCase()}`}
    >
      <dd className='font-semibold tabular-nums'>{props.value}</dd>
      <dt className='text-muted-foreground'>{props.label}</dt>
    </div>
  )
}

type KnowledgeStats = {
  total: number
  stored: number
  parsed: number
  blocks: number
  queue: number
}

function getStats(items: KnowledgeItem[], jobs: JobStatus[]): KnowledgeStats {
  const parsed = items.filter((item) => item.activeParseRevisionId !== null).length
  return {
    total: items.length,
    stored: items.filter((item) => item.state === 'stored').length,
    parsed,
    blocks: items.reduce((total, item) => total + item.blockCount, 0),
    queue: jobs.filter((job) => job.state === 'queued' || job.state === 'running').length
  }
}
