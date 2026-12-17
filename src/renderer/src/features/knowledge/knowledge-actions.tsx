import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type {
  BibliographySnapshot,
  LegacyCitationConversionPlan
} from '../../../../shared/contracts/references'
import { Link2, MoreHorizontal, RefreshCw, Upload, Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { ReferenceImportDialog } from './reference-import-dialog'
import type { useKnowledgeLibrary } from './use-knowledge-library'

export function KnowledgeActions(props: {
  projectSessionId: string
  library: Pick<
    ReturnType<typeof useKnowledgeLibrary>,
    | 'busy'
    | 'embeddingInProgress'
    | 'connectorQuery'
    | 'run'
    | 'loadBibliography'
    | 'onImported'
    | 'reparseAll'
    | 'refreshEmbeddings'
  >
  parsingInProgress: boolean
  stats: { stored: number; parsed: number }
  onError(message: string): void
}): React.JSX.Element {
  const { projectSessionId, parsingInProgress, stats } = props
  const {
    busy,
    embeddingInProgress,
    connectorQuery,
    run,
    loadBibliography,
    onImported,
    reparseAll,
    refreshEmbeddings
  } = props.library
  const snapshot = connectorQuery.data
  const api = window.desktop.knowledge
  const queryClient = useQueryClient()
  const [importSnapshot, setImportSnapshot] = useState<BibliographySnapshot | null>(null)
  const [conversionPlan, setConversionPlan] = useState<LegacyCitationConversionPlan | null>(null)

  const exportBibliography = (
    format: 'bibtex' | 'csl-json',
    scope: 'cited-only' | 'all-project'
  ): void => {
    void run(
      () => api.exportBibliography({ projectSessionId, format, scope }),
      'The bibliography could not be exported.'
    )
  }
  const setCitationStyle = (styleId: 'apa' | 'ieee' | 'vancouver'): void => {
    void run(
      () => api.setReferenceSettings({ projectSessionId, styleId, locale: 'en-US' }),
      'The citation style could not be changed.'
    )
  }
  const chooseCustomStyle = (): void => {
    void run(
      () => api.chooseCustomReferenceStyle({ projectSessionId }),
      'The CSL file is invalid or is not an in-text citation style.'
    )
  }
  const planLegacyConversion = (): void => {
    void run(async () => {
      setConversionPlan(await api.planLegacyCitationConversion({ projectSessionId }))
    }, 'Legacy citations could not be analyzed.')
  }
  const applyLegacyConversion = (): void => {
    if (conversionPlan === null) return
    void run(async () => {
      const result = await api.applyLegacyCitationConversion({
        projectSessionId,
        planId: conversionPlan.planId
      })
      setConversionPlan(null)
      if (result.sectionsChanged > 0) {
        const affected = [
          'manuscript-workspace',
          'manuscript-section',
          'manuscript-references',
          'manuscript-preview',
          'publication-preview'
        ]
        await Promise.all(
          affected.map((key) =>
            queryClient.invalidateQueries({ queryKey: [key, projectSessionId] })
          )
        )
      }
      if (result.status === 'stale_plan') {
        props.onError(
          'The manuscript changed or the plan expired. Create and review a new conversion plan.'
        )
      } else if (result.status === 'failed') {
        const failureMessage =
          result.sectionsChanged > 0
            ? `Conversion stopped after ${result.sectionsChanged} sections. Committed changes remain saved. Review a new plan for the remaining citations.`
            : 'Legacy citations could not be converted. Try again or open Diagnostics.'
        props.onError(
          result.pendingRepairSectionIds.length > 0
            ? `${failureMessage} ${result.pendingRepairSectionIds.length} section mirrors also need repair.`
            : failureMessage
        )
      } else if (result.pendingRepairSectionIds.length > 0) {
        props.onError(
          `${result.pendingRepairSectionIds.length} converted section mirrors need repair. The database changes remain saved.`
        )
      }
    }, 'Legacy citation conversion could not finish. Reload the manuscript before trying again.')
  }

  return (
    <>
      <div className='ml-auto flex min-w-0 items-center justify-end gap-2'>
        <Button
          variant='outline'
          size='sm'
          disabled={busy}
          aria-label='Connect Zotero export…'
          title='Connect Zotero export…'
          onClick={() => loadBibliography('chooseBibliography', setImportSnapshot)}
        >
          <Link2 /> <span className='hidden truncate 2xl:inline'>Connect Zotero export…</span>
          <span className='2xl:hidden'>Zotero</span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant='ghost' size='icon-sm' disabled={busy} aria-label='Knowledge actions'>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end'>
            <DropdownMenuGroup>
              <DropdownMenuItem
                data-testid='knowledge-reparse-all-action'
                disabled={busy || parsingInProgress || stats.stored === 0}
                onClick={reparseAll}
              >
                {parsingInProgress ? <Spinner /> : <RefreshCw />}
                {parsingInProgress ? 'MinerU processing in progress' : 'Reprocess all with MinerU'}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={busy || (!snapshot && !connectorQuery.isError)}
                onClick={() => loadBibliography('refreshBibliography', setImportSnapshot)}
              >
                <RefreshCw /> Refresh bibliography
              </DropdownMenuItem>
              {snapshot ? (
                <DropdownMenuItem disabled={busy} onClick={() => setImportSnapshot(snapshot)}>
                  <Upload /> Import available references
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => exportBibliography('bibtex', 'cited-only')}>
                Export cited references (.bib)
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => exportBibliography('csl-json', 'all-project')}>
                Export all references (CSL JSON)
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setCitationStyle('apa')}>
                Use APA style
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setCitationStyle('ieee')}>
                Use IEEE style
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setCitationStyle('vancouver')}>
                Use Vancouver style
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => chooseCustomStyle()}>
                Import custom CSL style…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => planLegacyConversion()}>
                Convert legacy title citations…
              </DropdownMenuItem>
              <DropdownMenuItem
                data-testid='knowledge-reembed-all-action'
                disabled={busy || embeddingInProgress || stats.parsed === 0}
                onClick={() => refreshEmbeddings()}
              >
                {embeddingInProgress ? <Spinner /> : <Zap />}
                {embeddingInProgress ? 'Embedding in progress' : 'Recalculate all embeddings'}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {importSnapshot !== null ? (
        <ReferenceImportDialog
          projectSessionId={projectSessionId}
          snapshot={importSnapshot}
          onClose={() => setImportSnapshot(null)}
          onImported={onImported}
        />
      ) : null}
      <LegacyConversionDialog
        plan={conversionPlan}
        busy={busy}
        onClose={() => setConversionPlan(null)}
        onApply={applyLegacyConversion}
      />
    </>
  )
}

function LegacyConversionDialog(props: {
  plan: LegacyCitationConversionPlan | null
  busy: boolean
  onClose(): void
  onApply(): void
}): React.JSX.Element {
  const occurrenceCount =
    props.plan?.replacements.reduce((total, item) => total + item.occurrenceCount, 0) ?? 0
  return (
    <Dialog open={props.plan !== null} onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent className='sm:max-w-xl'>
        <DialogHeader>
          <DialogTitle>Convert legacy citations</DialogTitle>
          <DialogDescription>
            This creates normal manuscript revisions. Only unique exact title matches are converted;
            ambiguous and unmatched citations stay unchanged.
          </DialogDescription>
        </DialogHeader>
        <div className='grid gap-3 border-y py-4 text-sm'>
          <p>
            <strong>{occurrenceCount}</strong> citations can be converted to stable citekeys.
          </p>
          <p className='text-muted-foreground'>
            {props.plan?.ambiguousTitles.length ?? 0} ambiguous ·{' '}
            {props.plan?.unmatchedTitles.length ?? 0} unmatched
          </p>
          <div className='max-h-52 overflow-y-auto'>
            {props.plan?.replacements.map((entry) => (
              <div key={entry.title} className='flex gap-3 py-1.5'>
                <span className='min-w-0 flex-1 truncate'>{entry.title}</span>
                <code className='text-xs text-muted-foreground'>@{entry.citationKey}</code>
              </div>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button variant='outline' onClick={props.onClose}>
            Cancel
          </Button>
          <Button
            disabled={props.busy || (props.plan?.replacements.length ?? 0) === 0}
            onClick={props.onApply}
          >
            {props.busy ? <Spinner /> : <RefreshCw />} Convert confirmed matches
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
