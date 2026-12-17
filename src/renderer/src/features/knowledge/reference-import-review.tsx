import { useState } from 'react'
import { FileText, Upload } from 'lucide-react'
import type {
  BibliographyConfirmImportSelection,
  BibliographyImportAttachmentsPage,
  BibliographyImportPlan
} from '../../../../shared/contracts/references'
import { reportRendererOperationError } from '../../diagnostics'
import { formatBytes } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DialogFooter } from '@/components/ui/dialog'
import { Separator } from '@/components/ui/separator'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import {
  appendAttachmentPage,
  candidateMetadata,
  changePrimary,
  changeTarget,
  referenceImportNeedsAttention,
  reviewEntries,
  type ReviewEntry
} from './reference-import-model'

export function ReferenceImportReview(props: {
  projectSessionId: string
  plan: BibliographyImportPlan
  busy: boolean
  onBack(): void
  onConfirm(selections: BibliographyConfirmImportSelection[]): void
}): React.JSX.Element {
  const [entries, setEntries] = useState(() => reviewEntries(props.plan.items))
  const attention: ReviewEntry[] = []
  const ready: ReviewEntry[] = []
  for (const entry of entries) {
    if (referenceImportNeedsAttention(entry.item)) attention.push(entry)
    else ready.push(entry)
  }

  const updateSelection = (selection: BibliographyConfirmImportSelection): void => {
    setEntries((current) =>
      current.map((entry) =>
        entry.item.candidateId === selection.candidateId ? { ...entry, selection } : entry
      )
    )
  }
  const renderReviewItem = ({ item, selection }: ReviewEntry, needsAttention: boolean) => (
    <ReferenceImportReviewItem
      key={item.candidateId}
      projectSessionId={props.projectSessionId}
      previewId={props.plan.previewId}
      item={item}
      selection={selection}
      eligibleTargets={props.plan.eligibleTargets}
      needsAttention={needsAttention}
      onSelectionChange={updateSelection}
    />
  )

  return (
    <>
      <fieldset
        disabled={props.busy}
        className='min-w-0 min-h-0 overflow-y-auto overscroll-contain overflow-x-hidden border-y'
      >
        <div className='py-2'>
          {attention.length > 0 ? (
            <section
              aria-labelledby='reference-import-attention-heading'
              data-testid='reference-import-needs-attention'
            >
              <div className='px-3 pt-2 pb-3'>
                <div className='flex items-center gap-2'>
                  <h3 id='reference-import-attention-heading' className='text-sm font-semibold'>
                    Needs attention
                  </h3>
                  <Badge variant='secondary'>{attention.length}</Badge>
                </div>
                <p className='mt-1 text-xs text-muted-foreground'>
                  Multiple PDF files were found. The first is selected by default.
                </p>
              </div>
              <div className='divide-y'>
                {attention.map((item) => renderReviewItem(item, true))}
              </div>
            </section>
          ) : null}
          {attention.length > 0 && ready.length > 0 ? <Separator className='my-3' /> : null}
          {ready.length > 0 ? (
            <section
              aria-labelledby='reference-import-ready-heading'
              data-testid='reference-import-ready'
            >
              <div className='px-3 pt-2 pb-3'>
                <div className='flex items-center gap-2'>
                  <h3 id='reference-import-ready-heading' className='text-sm font-semibold'>
                    Ready to import
                  </h3>
                  <Badge variant='outline'>{ready.length}</Badge>
                </div>
                <p className='mt-1 text-xs text-muted-foreground'>
                  Defaults are ready. Expand an item only when you need to change them.
                </p>
              </div>
              <div className='divide-y'>{ready.map((item) => renderReviewItem(item, false))}</div>
            </section>
          ) : null}
        </div>
      </fieldset>
      <DialogFooter>
        <Button variant='outline' disabled={props.busy} onClick={props.onBack}>
          Back
        </Button>
        <Button
          disabled={props.busy}
          onClick={() => props.onConfirm(entries.map(({ selection }) => selection))}
        >
          {props.busy ? <Spinner /> : <Upload />}
          Import {entries.length} references
        </Button>
      </DialogFooter>
    </>
  )
}

function ReferenceImportReviewItem(
  props: ReviewEntry & {
    projectSessionId: string
    previewId: string
    eligibleTargets: BibliographyImportPlan['eligibleTargets']
    needsAttention: boolean
    onSelectionChange(selection: BibliographyConfirmImportSelection): void
  }
): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [page, setPage] = useState<BibliographyImportAttachmentsPage>(props.item)
  const loadMore = async (): Promise<void> => {
    const cursor = page.nextAttachmentCursor
    if (cursor === null || loading) return
    setLoading(true)
    setLoadFailed(false)
    try {
      const next = await window.desktop.knowledge.referenceImportAttachmentsPage({
        projectSessionId: props.projectSessionId,
        previewId: props.previewId,
        candidateId: props.item.candidateId,
        cursor
      })
      setPage((current) => appendAttachmentPage(current, next))
    } catch (err) {
      reportRendererOperationError(err, 'knowledge-manager')
      setLoadFailed(true)
    } finally {
      setLoading(false)
    }
  }

  const selectedTarget =
    props.selection.targetReferenceId === null
      ? undefined
      : props.eligibleTargets.find(
          (target) => target.referenceId === props.selection.targetReferenceId
        )
  const selectedAttachment = page.attachments.find(
    (attachment) => attachment.attachmentId === props.selection.primaryAttachmentId
  )
  const metadata = candidateMetadata(props.item)
  const identitySummary =
    selectedTarget === undefined
      ? 'New Reference'
      : `${selectedTarget.kind === 'relink' ? 'Reconnect' : 'Use project Reference'} · @${selectedTarget.citationKey}`
  const attachmentSummary =
    selectedAttachment !== undefined
      ? `${selectedAttachment.fileName} · ${formatBytes(selectedAttachment.byteSize)}`
      : selectedTarget !== undefined && selectedTarget.knowledgeItemIds.length > 0
        ? 'Keep existing project PDF'
        : props.item.pdfStatus === 'not_requested'
          ? 'Citation only · PDF import not requested'
          : props.item.pdfStatus === 'unavailable'
            ? 'Citation only · No PDF found'
            : 'Citation only · No PDF selected'
  const hasConfigurableOptions = props.needsAttention
    ? props.eligibleTargets.length > 0
    : page.attachments.length > 0 || props.eligibleTargets.length > 0

  const attachmentSettings =
    !props.needsAttention && !expanded ? null : (
      <div className='grid gap-3 pt-3'>
        <div className='grid gap-1.5 text-xs font-medium'>
          <span>Primary PDF</span>
          <Select
            value={props.selection.primaryAttachmentId ?? 'none'}
            onValueChange={(value) =>
              props.onSelectionChange(
                changePrimary(props.selection, value === 'none' ? null : value)
              )
            }
          >
            <SelectTrigger
              size='sm'
              className='w-full min-w-0'
              aria-label={`Primary PDF for ${props.item.title}`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='none'>
                {selectedTarget !== undefined && selectedTarget.knowledgeItemIds.length > 0
                  ? 'Keep existing project PDF'
                  : 'Citation only — no PDF'}
              </SelectItem>
              {page.attachments.map((attachment) => (
                <SelectItem key={attachment.attachmentId} value={attachment.attachmentId}>
                  {attachment.fileName} · {formatBytes(attachment.byteSize)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {page.attachments.some(
          (attachment) => attachment.attachmentId !== props.selection.primaryAttachmentId
        ) ? (
          <div className='grid gap-2'>
            <p className='text-xs font-medium'>Supplementary files</p>
            {page.attachments
              .filter(
                (attachment) => attachment.attachmentId !== props.selection.primaryAttachmentId
              )
              .map((attachment) => (
                <label
                  key={attachment.attachmentId}
                  htmlFor={`supplement-${attachment.attachmentId}`}
                  className='flex min-w-0 items-center gap-2 text-xs text-muted-foreground'
                >
                  <Checkbox
                    id={`supplement-${attachment.attachmentId}`}
                    checked={props.selection.supplementAttachmentIds.includes(
                      attachment.attachmentId
                    )}
                    disabled={props.selection.primaryAttachmentId === null}
                    onCheckedChange={(checked) =>
                      props.onSelectionChange({
                        ...props.selection,
                        supplementAttachmentIds:
                          checked === true
                            ? [...props.selection.supplementAttachmentIds, attachment.attachmentId]
                            : props.selection.supplementAttachmentIds.filter(
                                (id) => id !== attachment.attachmentId
                              )
                      })
                    }
                  />
                  <span className='min-w-0 flex-1 truncate'>{attachment.fileName}</span>
                  <span className='shrink-0 tabular-nums'>{formatBytes(attachment.byteSize)}</span>
                </label>
              ))}
          </div>
        ) : null}
        {page.nextAttachmentCursor !== null ? (
          <Button
            type='button'
            variant='outline'
            size='sm'
            className='w-fit'
            disabled={loading}
            onClick={() => void loadMore()}
          >
            {loading ? 'Loading attachments…' : 'Load more attachments'}
          </Button>
        ) : null}
        {loadFailed ? (
          <p role='alert' className='text-sm text-destructive'>
            More PDF attachments could not be loaded. Review the import again.
          </p>
        ) : null}
      </div>
    )

  return (
    <Collapsible open={expanded} onOpenChange={setExpanded}>
      <div className={props.needsAttention ? 'px-3 py-4' : 'px-3 py-3'}>
        <div className='flex min-w-0 items-start justify-between gap-3'>
          <div className='min-w-0 flex-1'>
            <p className='text-sm font-medium'>{props.item.title}</p>
            {metadata.length > 0 ? (
              <p className='mt-1 truncate text-xs text-muted-foreground' title={metadata}>
                {metadata}
              </p>
            ) : null}
            <p className='mt-1 text-xs text-muted-foreground'>@{props.item.proposedCitationKey}</p>
          </div>
          {hasConfigurableOptions ? (
            <CollapsibleTrigger asChild>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                className='shrink-0'
                aria-label={`${expanded ? 'Hide' : 'Change'} import settings for ${props.item.title}`}
              >
                {expanded ? 'Hide' : 'Change'}
              </Button>
            </CollapsibleTrigger>
          ) : null}
        </div>
        <div className='mt-2 grid gap-x-6 gap-y-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr))]'>
          <div className='min-w-0'>
            <p className='text-xs font-medium text-muted-foreground'>Reference</p>
            <p className='mt-0.5 truncate text-xs' title={identitySummary}>
              {identitySummary}
            </p>
          </div>
          <div className='min-w-0'>
            <p className='text-xs font-medium text-muted-foreground'>PDF</p>
            <p
              className='mt-0.5 flex min-w-0 items-center gap-1.5 text-xs'
              title={attachmentSummary}
            >
              <FileText className='size-3.5 shrink-0 text-muted-foreground' />
              <span className='truncate'>{attachmentSummary}</span>
            </p>
          </div>
        </div>
        <CollapsibleContent>
          <div className='mt-3 border-t pt-3'>
            {expanded && props.eligibleTargets.length > 0 ? (
              <div className='grid gap-1.5 text-xs font-medium'>
                <span>Reference identity</span>
                <Select
                  value={props.selection.targetReferenceId ?? 'new'}
                  onValueChange={(value) =>
                    props.onSelectionChange(
                      changeTarget(
                        props.selection,
                        props.eligibleTargets.find((target) => target.referenceId === value)
                      )
                    )
                  }
                >
                  <SelectTrigger
                    size='sm'
                    className='w-full min-w-0'
                    aria-label={`Reference identity for ${props.item.title}`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='new'>Create a new Reference</SelectItem>
                    {props.eligibleTargets.map((target) => (
                      <SelectItem key={target.referenceId} value={target.referenceId}>
                        {target.kind === 'relink' ? 'Reconnect' : 'Use project PDF'}: {target.title}{' '}
                        · @{target.citationKey}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {!props.needsAttention ? attachmentSettings : null}
          </div>
        </CollapsibleContent>
        {props.needsAttention ? attachmentSettings : null}
      </div>
    </Collapsible>
  )
}
