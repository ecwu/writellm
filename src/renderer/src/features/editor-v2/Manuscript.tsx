import { ChevronLeft, ChevronRight } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'

import type { ActiveProject } from '../../../../shared/contracts/projects'
import type { V2Passage } from '../../../../shared/contracts/editor-v2'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from '@/components/ui/dialog'
import { semanticDiff } from './semantic-diff'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTheme } from '../../theme-provider'
import { ProposalDiff } from '../agent/proposal-diff'
import { SectionCopy } from '../manuscript/section-copy'
import { ManuscriptLayoutControls } from '../project/manuscript-layout-controls'
import { Comments } from './Comments'
import { PdfViewer } from './PdfViewer'
import { ReadingView } from './ReadingView'
import { selectionRange } from './selection'
import { useManuscript } from './use-manuscript'

const SourceEditor = lazy(async () => ({
  default: (await import('./SourceEditor')).SourceEditor
}))

type Props = {
  project: ActiveProject
  sectionId?: string
  onAgent(text: string, passage?: V2Passage): void
}

export function Manuscript(props: Props): React.JSX.Element {
  return <ManuscriptSession key={props.project.projectSessionId} {...props} />
}

function ManuscriptSession({ project, sectionId, onAgent }: Props): React.JSX.Element {
  const view = useManuscript(project.projectSessionId, sectionId)
  const { resolvedTheme } = useTheme()
  const [zoom, setZoom] = useState(1)
  const [query, setQuery] = useState('')
  const [shownPdf, setShownPdf] = useState<string>()
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const { section, activity, review, diagnostic, selection, visible } = view
  const draft = section?.draft
  const draftPresent = !!(draft?.saved || draft?.dirty)
  const rendering =
    activity === 'render' ||
    activity === 'submit' ||
    activity === 'candidate' ||
    activity === 'load' ||
    activity === 'undo'
  const original = review?.original
  const before =
    review?.proposal.outline?.before ??
    original?.fragments.map((fragment) => fragment.source).join('') ??
    ''
  const after =
    review?.proposal.outline?.after ??
    review?.proposal.fragments.map((fragment) => fragment.source).join('') ??
    ''
  const sameSectionDraft =
    !!review && review.proposal.sectionId === draft?.sectionId && draftPresent
  const blocksAcceptance =
    sameSectionDraft || (draft?.sectionId !== review?.proposal.sectionId && !!original?.draft.saved)
  const proposalOutdated = !!review && original?.draft.revisionId !== review.proposal.baseRevisionId
  const selectionMatch =
    section &&
    draft &&
    selection &&
    selectionRange(section.fragments, draft.sectionId, draft.revisionId, selection)
  const projectSessionId = project.projectSessionId
  const unavailable = view.compilerUnavailable
  const digest =
    !unavailable &&
    !view.stale &&
    !view.candidate &&
    !rendering &&
    view.preview?.previewUrl === shownPdf
      ? view.preview?.digest
      : undefined
  useEffect(() => {
    function publishPdf(): void {
      window.dispatchEvent(
        new CustomEvent('writellm:pdf', {
          detail: { projectSessionId, ...(digest ? { digest } : {}), unavailable }
        })
      )
    }
    publishPdf()
    window.addEventListener('writellm:query-pdf', publishPdf)
    return () => window.removeEventListener('writellm:query-pdf', publishPdf)
  }, [projectSessionId, digest, unavailable])

  function askAgent(): void {
    if (selectionMatch && selection) {
      onAgent(selectionMatch.text, { ...selection, text: selectionMatch.text })
    } else if (draft) {
      onAgent(`Work on section ${draft.sectionId} at revision ${draft.revisionId}.`)
    } else {
      onAgent('')
    }
  }

  function showSource(target?: { line: number } | { from: number; to: number }): void {
    view.setReveal(target)
    view.setSourceOpen(true)
  }

  function askRepair(): void {
    if (!diagnostic) return
    const target = review?.proposal.sectionId ?? draft?.sectionId
    onAgent(
      `Investigate the LaTeX rendering error${target ? ` in section ${target}` : ''}${diagnostic.line ? ` at line ${diagnostic.line}` : ''}. ${diagnostic.message ?? ''}`
    )
  }

  return (
    <div className='flex h-full min-h-0 min-w-0 flex-col'>
      <section
        className='flex shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b p-2'
        aria-label='Manuscript controls'
      >
        <Popover>
          <PopoverTrigger asChild>
            <Button size='sm' variant='outline'>
              Layout
            </Button>
          </PopoverTrigger>
          <PopoverContent align='start'>
            <ManuscriptLayoutControls projectSessionId={projectSessionId} />
          </PopoverContent>
        </Popover>
        <Button
          size='sm'
          variant='outline'
          disabled={!!activity || !draft}
          aria-expanded={view.sourceOpen && !view.candidate}
          onClick={() => {
            if (view.sourceOpen && !view.candidate) {
              view.save()
              view.setSourceOpen(false)
            } else {
              view.toggleCandidate(false)
              showSource()
            }
          }}
        >
          Source
        </Button>
        {draft && (
          <SectionCopy
            projectSessionId={projectSessionId}
            sectionId={draft.sectionId}
            format='v2'
          />
        )}
        <Button
          size='sm'
          variant='outline'
          disabled={!!activity || view.candidate || (view.empty && !draft)}
          onClick={view.rerender}
        >
          Re-render
        </Button>
        <Button
          size='sm'
          variant='outline'
          disabled={!!activity || view.empty}
          onClick={() => window.dispatchEvent(new Event('writellm:export'))}
        >
          Export…
        </Button>
        {visible && (
          <>
            <Button
              size='icon-sm'
              variant='ghost'
              aria-label='Previous page'
              disabled={view.page <= 1}
              onClick={() => view.setPage(view.page - 1)}
            >
              <ChevronLeft />
            </Button>
            <span className='text-sm tabular-nums' aria-live='polite'>
              Page {view.page}
              {view.total > 0 ? ` of ${view.total}` : ''}
            </span>
            <Button
              size='icon-sm'
              variant='ghost'
              aria-label='Next page'
              disabled={view.total <= view.page}
              onClick={() => view.setPage(view.page + 1)}
            >
              <ChevronRight />
            </Button>
            <Select value={String(zoom)} onValueChange={(value) => setZoom(Number(value))}>
              <SelectTrigger size='sm' aria-label='Zoom'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[0.75, 1, 1.25, 1.5, 2].map((scale) => (
                  <SelectItem key={scale} value={String(scale)}>
                    {scale * 100}%
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              className='h-8 w-28 shrink-0'
              type='search'
              aria-label='Find in PDF'
              placeholder='Find in PDF'
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </>
        )}
        {rendering && (
          <Button size='sm' variant='ghost' onClick={view.cancel}>
            Cancel rendering
          </Button>
        )}
      </section>

      {(rendering || (view.stale && view.preview) || (view.sourceOpen && draftPresent)) && (
        <p role='status' className='border-b px-3 py-1 text-sm text-muted-foreground'>
          {rendering
            ? 'Rendering…'
            : view.stale && view.preview
              ? 'Showing previous PDF.'
              : draft?.dirty
                ? 'Saving draft…'
                : 'Draft saved.'}
        </p>
      )}

      {view.notice && (
        <p role='status' className='border-b px-3 py-1 text-sm'>
          {view.notice}
        </p>
      )}
      {!!visible?.summary?.length && (
        <p role='status' className='border-b px-3 py-1 text-sm'>
          {visible.summary.join(' ')}
        </p>
      )}

      {view.saveError && (
        <div className='flex flex-wrap items-center gap-2 border-b px-3 py-2'>
          <p role='alert' className='text-sm text-destructive'>
            {view.saveError}
          </p>
          <Button size='sm' variant='outline' onClick={view.save}>
            Retry save
          </Button>
        </div>
      )}
      {diagnostic && (
        <div className='flex flex-wrap items-center gap-2 border-b px-3 py-2'>
          <p role='alert' className='text-sm text-destructive'>
            {diagnostic.message ?? 'The manuscript operation failed.'}
          </p>
          {!!diagnostic.line && draft && !view.candidate && (
            <Button
              size='sm'
              variant='ghost'
              onClick={() => showSource({ line: diagnostic.line ?? 1 })}
            >
              Go to line {diagnostic.line}
            </Button>
          )}
          {diagnostic.status === 'failed' && (review || draft) && (
            <Button size='sm' variant='ghost' disabled={!!activity} onClick={askRepair}>
              Ask Agent to fix
            </Button>
          )}
        </div>
      )}

      {review && (
        <section
          className='flex max-h-2/5 shrink-0 flex-col overflow-auto border-b p-2'
          aria-label='Review proposal'
        >
          <div className='flex flex-wrap items-center gap-2'>
            <ToggleGroup
              type='single'
              size='sm'
              variant='outline'
              aria-label='Preview version'
              value={view.candidate ? 'candidate' : 'original'}
              onValueChange={(value) => {
                if (value) view.toggleCandidate(value === 'candidate')
              }}
            >
              <ToggleGroupItem value='original'>Original</ToggleGroupItem>
              <ToggleGroupItem value='candidate' disabled={!review.preview}>
                Candidate
              </ToggleGroupItem>
            </ToggleGroup>
            {review.preview ? (
              <Button
                size='sm'
                disabled={!!activity || blocksAcceptance || proposalOutdated}
                onClick={() => view.decide('accept')}
              >
                Accept
              </Button>
            ) : (
              <Button
                size='sm'
                variant='outline'
                disabled={!!activity}
                onClick={view.refreshReview}
              >
                Render candidate
              </Button>
            )}
            <Button
              size='sm'
              variant='outline'
              disabled={!!activity}
              aria-expanded={feedbackOpen}
              onClick={() => setFeedbackOpen(!feedbackOpen)}
            >
              Request changes
            </Button>
            <Button
              size='sm'
              variant='ghost'
              disabled={!!activity}
              onClick={() => view.decide('reject')}
            >
              Reject
            </Button>
          </div>
          {proposalOutdated && (
            <p className='text-sm text-muted-foreground'>
              The section changed after this proposal. Request an updated proposal.
            </p>
          )}
          {blocksAcceptance && (
            <p className='text-sm text-muted-foreground'>
              Submit or discard this section’s draft before accepting.
            </p>
          )}
          {feedbackOpen && (
            <ReviewFeedback
              key={review.proposal.proposalId}
              busy={!!activity}
              onSubmit={(feedback) => {
                setFeedbackOpen(false)
                view.decide('requestChanges', feedback)
              }}
            />
          )}
          {original && !review.proposal.outline && <ChangeSummary before={before} after={after} />}
          {original && (
            <details className='mt-2 text-sm'>
              <summary className='cursor-pointer'>
                {review.proposal.outline ? 'Outline changes' : 'Source changes'}
              </summary>
              <ProposalDiff
                beforeText={before.slice(0, 32000)}
                afterText={after.slice(0, 32000)}
                beforeTextTruncated={before.length > 32000}
                afterTextTruncated={after.length > 32000}
                dark={resolvedTheme === 'dark'}
              />
            </details>
          )}
        </section>
      )}

      <div className='flex min-h-0 min-w-0 flex-1'>
        <div className='flex min-h-0 min-w-0 flex-1 flex-col'>
          {visible ? (
            <PdfViewer
              url={visible.previewUrl}
              page={view.page}
              zoom={zoom}
              query={query}
              onPage={(page, total) => {
                view.setPage(page)
                view.setTotal(total)
              }}
              onSelect={view.select}
              onReady={setShownPdf}
              onUnavailable={view.discardPdf}
            />
          ) : view.reading &&
            view.reading.sections.length > 0 &&
            (!view.empty || !!review || draftPresent) ? (
            <ReadingView
              projectSessionId={projectSessionId}
              view={view.reading}
              sectionId={sectionId}
              onSelect={view.selectReading}
            />
          ) : (
            !rendering && (
              <div className='m-auto flex flex-col items-center gap-2 p-4'>
                {view.empty && !draftPresent && !review ? (
                  <Button onClick={() => onAgent('')}>Start with Agent</Button>
                ) : view.readingError ? (
                  <p role='alert' className='text-sm text-muted-foreground'>
                    Could not load the manuscript.
                  </p>
                ) : (
                  !view.reading && (
                    <p role='status' className='text-sm text-muted-foreground'>
                      Loading manuscript…
                    </p>
                  )
                )}
              </div>
            )
          )}
        </div>
        {view.sourceOpen && draft && !view.candidate && (
          <section aria-label='Source editor' className='flex w-1/2 min-w-0 flex-col border-l'>
            <div className='flex flex-wrap items-center gap-2 border-b p-2'>
              <Button
                size='sm'
                variant='outline'
                disabled={!!activity || !draft.dirty}
                onClick={view.save}
              >
                Save draft
              </Button>
              <Button size='sm' variant='outline' disabled={!!activity} onClick={view.appendTex}>
                Append LaTeX file…
              </Button>
              {draftPresent && (
                <SectionCopy
                  projectSessionId={projectSessionId}
                  sectionId={draft.sectionId}
                  format='v2'
                  includeDraft
                />
              )}
              {draftPresent && (
                <DiscardDraft
                  disabled={!!activity}
                  onDiscard={() => view.changeRevision('discard')}
                />
              )}
            </div>
            <div className='min-h-0 flex-1'>
              <Suspense
                fallback={
                  <p role='status' className='p-2 text-sm'>
                    Loading source…
                  </p>
                }
              >
                <SourceEditor
                  key={view.editorVersion}
                  source={draft.source}
                  onChange={view.changeSource}
                  onSave={view.save}
                  onSubmit={view.rerender}
                  reveal={view.reveal}
                  readOnly={
                    activity === 'appendTex' ||
                    activity === 'discard' ||
                    activity === 'undo' ||
                    activity === 'accept' ||
                    activity === 'load'
                  }
                />
              </Suspense>
            </div>
          </section>
        )}
      </div>
      {view.candidates && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) view.clearSelection()
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Choose a passage</DialogTitle>
              <DialogDescription>Which occurrence did you mean?</DialogDescription>
            </DialogHeader>
            <div className='flex max-h-80 flex-col gap-2 overflow-auto p-1'>
              {view.candidates.map((item, index) => (
                <Button
                  key={`${item.sectionId}:${item.fragmentId}:${item.start}`}
                  variant='outline'
                  className='h-auto justify-start whitespace-normal text-left break-all'
                  onClick={() => view.chooseOccurrence(index)}
                >
                  {item.cue}
                </Button>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      )}
      {section && draft && !view.candidate && (
        <div className='flex flex-wrap items-center gap-2 border-t p-2'>
          {!review && (
            <Button
              size='sm'
              variant='ghost'
              disabled={!!activity || draftPresent}
              onClick={() => view.changeRevision('undo')}
            >
              Undo revision
            </Button>
          )}
          {selectionMatch && (
            <span className='max-w-72 truncate text-sm' title={selectionMatch.text}>
              {selectionMatch.text}
            </span>
          )}
          <Button size='sm' variant='outline' disabled={!!activity} onClick={askAgent}>
            {selectionMatch ? 'Send passage to Agent' : 'Send section to Agent'}
          </Button>
          {selectionMatch && !draftPresent && (
            <Button size='sm' variant='ghost' onClick={() => showSource(selectionMatch)}>
              Show passage in source
            </Button>
          )}
          {selectionMatch && (
            <Button size='sm' variant='ghost' onClick={view.clearSelection}>
              Clear passage
            </Button>
          )}
          <Comments
            project={project}
            sectionId={draft.sectionId}
            revisionId={draft.revisionId}
            fragments={section.fragments}
            selection={selectionMatch ? selection : undefined}
          />
        </div>
      )}
    </div>
  )
}

function ReviewFeedback({
  busy,
  onSubmit
}: {
  busy: boolean
  onSubmit(feedback: string): void
}): React.JSX.Element {
  const [feedback, setFeedback] = useState('')
  return (
    <form
      className='mt-2 flex items-start gap-2'
      onSubmit={(event) => {
        event.preventDefault()
        if (!busy && feedback.trim()) onSubmit(feedback.trim())
      }}
    >
      <Textarea
        value={feedback}
        maxLength={8000}
        aria-label='Requested changes'
        placeholder='What should the Agent change?'
        onChange={(event) => setFeedback(event.target.value)}
      />
      <Button size='sm' type='submit' disabled={busy || !feedback.trim()}>
        Send feedback
      </Button>
    </form>
  )
}

function DiscardDraft({
  disabled,
  onDiscard
}: {
  disabled: boolean
  onDiscard(): void
}): React.JSX.Element {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size='sm' variant='ghost' disabled={disabled}>
          Discard draft
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard this draft?</AlertDialogTitle>
          <AlertDialogDescription>Your saved source edits will be deleted.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep draft</AlertDialogCancel>
          <AlertDialogAction variant='destructive' onClick={onDiscard}>
            Discard draft
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function ChangeSummary({
  before,
  after
}: {
  before: string
  after: string
}): React.JSX.Element {
  const counts = useMemo(() => semanticDiff(before, after), [before, after])
  const labels = { text: 'Text', formula: 'Formulas', citation: 'Citations', figure: 'Figures' }
  const kinds = (['text', 'formula', 'citation', 'figure'] as const).filter(
    (kind) => counts[kind].added || counts[kind].removed
  )
  return (
    <div className='mt-2 flex flex-wrap gap-2 text-sm'>
      {kinds.length === 0
        ? 'No semantic text, formula, citation, or figure changes'
        : kinds.map((kind) => (
            <Badge variant='secondary' key={kind}>
              {labels[kind]} +{counts[kind].added} / -{counts[kind].removed}
            </Badge>
          ))}
    </div>
  )
}
