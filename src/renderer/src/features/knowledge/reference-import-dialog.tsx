import { useMemo, useState } from 'react'
import { applyImportOutcomes, canRetryImport } from '../../../../shared/bibliography-import'
import { AlertCircle, CheckCircle2, RefreshCw, Upload } from 'lucide-react'
import {
  BIBLIOGRAPHY_IMPORT_MAX_ITEMS,
  type BibliographyConfirmImportResult,
  type BibliographyConfirmImportSelection,
  type BibliographyImportOutcome,
  type BibliographyImportPlan,
  type BibliographySnapshot,
  type ReferenceItem
} from '../../../../shared/contracts/references'
import { reportRendererOperationError } from '../../diagnostics'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import {
  candidateMetadata,
  initialCandidateIds,
  retryableCandidateIds
} from './reference-import-model'
import { ReferenceImportReview } from './reference-import-review'

type ImportResult = BibliographyImportOutcome & { title: string }

type ImportStep =
  | { kind: 'select' }
  | { kind: 'review'; plan: BibliographyImportPlan }
  | { kind: 'results'; outcomes: ImportResult[]; retryIds: Set<string> }

export function ReferenceImportDialog(props: {
  projectSessionId: string
  snapshot: BibliographySnapshot
  onImported(references: ReferenceItem[], snapshot: BibliographySnapshot): void
  onClose(): void
}): React.JSX.Element {
  const [snapshot, setSnapshot] = useState(props.snapshot)
  const available = useMemo(
    () => snapshot.candidates.filter((candidate) => candidate.alreadyImportedReferenceId === null),
    [snapshot]
  )
  const [selectedIds, setSelectedIds] = useState(() => initialCandidateIds(available))
  const [includePdf, setIncludePdf] = useState(true)
  const [step, setStep] = useState<ImportStep>({ kind: 'select' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const toggle = (candidateId: string): void => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(candidateId)) next.delete(candidateId)
      else next.add(candidateId)
      return next
    })
  }

  const prepare = async (ids: Set<string>): Promise<void> => {
    setBusy(true)
    setError(null)
    setSelectedIds(ids)
    try {
      const plan = await window.desktop.knowledge.prepareReferenceImport({
        projectSessionId: props.projectSessionId,
        connectorId: snapshot.connector.connectorId,
        candidateIds: [...ids],
        includePdf
      })
      setStep({ kind: 'review', plan })
    } catch (err) {
      reportRendererOperationError(err, 'knowledge-manager')
      setStep({ kind: 'select' })
      setError(
        'The references could not be prepared. Refresh the bibliography and review the list again.'
      )
    } finally {
      setBusy(false)
    }
  }

  const confirm = async (
    plan: BibliographyImportPlan,
    selections: BibliographyConfirmImportSelection[]
  ): Promise<void> => {
    setBusy(true)
    setError(null)
    let result: BibliographyConfirmImportResult
    try {
      result = await window.desktop.knowledge.confirmReferenceImport({
        projectSessionId: props.projectSessionId,
        previewId: plan.previewId,
        selections
      })
    } catch (err) {
      reportRendererOperationError(err, 'knowledge-manager')
      setStep({ kind: 'select' })
      setError(
        'The import review expired or the bibliography changed. Review your selection again.'
      )
      return
    } finally {
      setBusy(false)
    }
    const updated = applyImportOutcomes(snapshot, result.outcomes)
    props.onImported(result.references, updated)
    setSnapshot(updated)
    const titles = new Map(plan.items.map((item) => [item.candidateId, item.title]))
    const outcomes = result.outcomes.map((outcome) => ({
      ...outcome,
      title: titles.get(outcome.candidateId) ?? 'Reference'
    }))
    setStep({ kind: 'results', outcomes, retryIds: retryableCandidateIds(outcomes) })
  }

  const confirming = busy && step.kind === 'review'
  return (
    <Dialog open onOpenChange={(open) => !open && !confirming && props.onClose()}>
      <DialogContent
        showCloseButton={!confirming}
        className='max-h-[85dvh] min-h-0 w-[min(94vw,72rem)] max-w-none grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-none'
      >
        <DialogHeader>
          <DialogTitle>
            {step.kind === 'results'
              ? step.retryIds.size > 0
                ? 'Import needs attention'
                : 'References imported'
              : step.kind === 'review'
                ? 'Review references and PDFs'
                : 'Import references from Zotero'}
          </DialogTitle>
          <DialogDescription>
            {step.kind === 'results'
              ? 'Each result belongs to one project Reference. PDF processing continues in Knowledge.'
              : step.kind === 'review'
                ? 'Review exceptions first, then confirm the references and files ready to import.'
                : `Choose references from ${snapshot.connector.sourceName}. PDF lookup starts only when you review this selection.`}
          </DialogDescription>
          {error !== null ? (
            <p role='alert' className='text-sm text-destructive'>
              {error}
            </p>
          ) : null}
        </DialogHeader>
        {step.kind === 'review' ? (
          <ReferenceImportReview
            key={step.plan.previewId}
            projectSessionId={props.projectSessionId}
            plan={step.plan}
            busy={busy}
            onBack={() => setStep({ kind: 'select' })}
            onConfirm={(selections) => void confirm(step.plan, selections)}
          />
        ) : step.kind === 'results' ? (
          <>
            <ImportResults outcomes={step.outcomes} />
            <DialogFooter>
              {step.retryIds.size > 0 ? (
                <Button
                  variant='outline'
                  disabled={busy}
                  onClick={() => void prepare(step.retryIds)}
                >
                  {busy ? <Spinner /> : <RefreshCw />} Review again
                </Button>
              ) : null}
              <Button onClick={props.onClose}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <div className='min-h-0 overscroll-contain overflow-x-hidden overflow-y-auto border-y'>
              {available.length > BIBLIOGRAPHY_IMPORT_MAX_ITEMS ? (
                <p className='px-3 py-2 text-sm text-muted-foreground'>
                  Select up to {BIBLIOGRAPHY_IMPORT_MAX_ITEMS} references per import.
                </p>
              ) : null}
              {available.map((candidate) => (
                <label
                  key={candidate.candidateId}
                  htmlFor={`reference-candidate-${candidate.candidateId}`}
                  className='flex cursor-pointer items-start gap-3 px-3 py-3 hover:bg-muted/50'
                >
                  <Checkbox
                    id={`reference-candidate-${candidate.candidateId}`}
                    className='mt-0.5'
                    checked={selectedIds.has(candidate.candidateId)}
                    disabled={
                      busy ||
                      (selectedIds.size >= BIBLIOGRAPHY_IMPORT_MAX_ITEMS &&
                        !selectedIds.has(candidate.candidateId))
                    }
                    onCheckedChange={() => toggle(candidate.candidateId)}
                  />
                  <span className='min-w-0 flex-1'>
                    <span className='block text-sm font-medium'>{candidate.title}</span>
                    <span className='mt-0.5 block text-xs text-muted-foreground'>
                      {candidateMetadata(candidate)}
                    </span>
                    <span className='mt-1 block text-xs text-muted-foreground'>
                      @{candidate.proposedCitationKey}
                    </span>
                  </span>
                </label>
              ))}

              {available.length === 0 ? (
                <p className='px-3 py-8 text-center text-sm text-muted-foreground'>
                  No new references are available in this export.
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <label
                htmlFor='reference-import-pdf'
                className='mr-auto flex items-start gap-2 text-left text-xs'
              >
                <Checkbox
                  id='reference-import-pdf'
                  disabled={busy}
                  checked={includePdf}
                  onCheckedChange={(checked) => setIncludePdf(checked === true)}
                />
                <span>
                  Include one primary PDF when available
                  <span className='block text-muted-foreground'>
                    Zotero is queried only after you click Review.
                  </span>
                </span>
              </label>
              <Button variant='outline' onClick={props.onClose}>
                Cancel
              </Button>
              <Button
                disabled={busy || selectedIds.size === 0}
                onClick={() => void prepare(selectedIds)}
              >
                {busy ? <Spinner /> : <Upload />}
                {includePdf ? 'Review references and PDFs' : 'Review references'}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function ImportResults({ outcomes }: { outcomes: ImportResult[] }): React.JSX.Element {
  return (
    <div className='min-h-0 overscroll-contain overflow-x-hidden overflow-y-auto border-y'>
      {outcomes.map((outcome) => (
        <div key={outcome.candidateId} className='flex items-start gap-3 px-3 py-4'>
          {!canRetryImport(outcome) ? (
            <CheckCircle2 className='mt-0.5 size-4 shrink-0 text-success' />
          ) : (
            <AlertCircle className='mt-0.5 size-4 shrink-0 text-destructive' />
          )}
          <div className='min-w-0 flex-1'>
            <div className='flex flex-wrap items-center gap-2'>
              <p className='text-sm font-medium'>{outcome.title}</p>
              <Badge variant='outline'>{importOutcomeLabel(outcome)}</Badge>
            </div>
            <p className='mt-1 text-xs text-muted-foreground'>
              {importOutcomeDescription(outcome)}
            </p>
          </div>
        </div>
      ))}
    </div>
  )
}

function importOutcomeLabel(outcome: BibliographyImportOutcome): string {
  if (outcome.state === 'complete') return 'PDF processing'
  if (outcome.state === 'citation_only') return 'Citation only'
  if (outcome.state === 'partial') return 'Partially imported'
  return 'Not imported'
}

function importOutcomeDescription(outcome: BibliographyImportOutcome): string {
  if (outcome.errorCode === 'pdf_already_linked') {
    return 'The selected PDF already belongs to another Reference. Choose that project Reference explicitly or import citation details only.'
  }
  if (outcome.errorCode === 'attachment_unavailable') {
    return 'Citation details were retained, but one or more PDF files were unavailable.'
  }
  if (outcome.errorCode === 'target_unavailable') {
    return 'The selected project Reference is no longer available for completion or reconnection.'
  }
  if (outcome.errorCode === 'candidate_stale') {
    return 'The Zotero export changed. Review the current bibliography before trying again.'
  }
  if (outcome.state === 'complete') {
    return `${outcome.importedKnowledgeItemIds.length} PDF file${outcome.importedKnowledgeItemIds.length === 1 ? '' : 's'} added to Knowledge.`
  }
  if (outcome.state === 'citation_only') {
    return 'Citation details are available for writing and export. Agent evidence requires a parsed PDF.'
  }
  return 'The Reference could not be imported. Review the source and try again.'
}
