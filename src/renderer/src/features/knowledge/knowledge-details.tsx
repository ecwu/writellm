import type { KnowledgeItem } from '../../../../shared/contracts/knowledge'
import type { ReferenceItem } from '../../../../shared/contracts/references'
import {
  AlertCircle,
  Circle,
  File,
  FolderOpen,
  Link2,
  MoreHorizontal,
  PanelLeft,
  Play,
  RefreshCw,
  Trash2,
  X,
  Zap
} from 'lucide-react'
import { reportRendererOperationError } from '../../diagnostics'
import { formatBytes } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Separator } from '@/components/ui/separator'
import { Spinner } from '@/components/ui/spinner'
import { isParseInProgress } from './knowledge-sidebar-model'
import { ParsedDocumentViewer } from './parsed-document-viewer'

async function copyCitation(
  citationKey: string,
  onError: (message: string) => void,
  v2 = false
): Promise<void> {
  try {
    await navigator.clipboard.writeText(v2 ? `\\cite{${citationKey}}` : `[@${citationKey}]`)
  } catch (err) {
    reportRendererOperationError(err, 'knowledge-manager')
    onError('The citation could not be copied.')
  }
}

export function ReferenceDetails(props: {
  v2?: boolean
  reference: ReferenceItem
  onInsertCitation?(citationKey: string): void
  onError(message: string): void
  onClose(): void
}): React.JSX.Element {
  const authors = props.reference.creators
    .filter((creator) => creator.role === 'author')
    .map((creator) => creator.literal ?? [creator.given, creator.family].filter(Boolean).join(' '))
    .filter(Boolean)
    .join(', ')
  return (
    <section className='mx-auto w-full max-w-4xl py-8'>
      <div className='flex items-start justify-between gap-4 border-b pb-6'>
        <div className='min-w-0'>
          <div className='mb-2 flex flex-wrap items-center gap-2'>
            <Badge variant={props.reference.evidenceAvailable ? 'default' : 'secondary'}>
              {props.reference.evidenceAvailable
                ? 'Evidence ready'
                : props.reference.knowledgeItemIds.length > 0
                  ? 'PDF processing'
                  : 'Citation only'}
            </Badge>
            <Badge variant='outline'>{props.reference.metadataCompleteness}</Badge>
            <Badge variant='outline'>{props.reference.syncStatus.replace('_', ' ')}</Badge>
          </div>
          <h1 className='text-2xl font-semibold tracking-tight'>{props.reference.title}</h1>
          <p className='mt-2 text-sm text-muted-foreground'>
            {[authors, props.reference.containerTitle, props.reference.issuedYear]
              .filter((value) => value !== null && value !== '')
              .join(' · ') || 'Citation details are incomplete.'}
          </p>
        </div>
        <Button variant='ghost' size='icon-sm' aria-label='Close reference' onClick={props.onClose}>
          <X />
        </Button>
      </div>
      <div className='grid gap-6 py-6 md:grid-cols-[minmax(0,1fr)_auto]'>
        <div className='grid gap-6'>
          <div>
            <h2 className='text-sm font-semibold'>Citation details</h2>
            <dl className='mt-3 grid gap-4 text-sm sm:grid-cols-2'>
              <MetadataField label='Citation key' value={`@${props.reference.citationKey}`} />
              <MetadataField label='Type' value={props.reference.cslType} />
              <MetadataField label='DOI' value={props.reference.doi ?? '—'} />
              <MetadataField label='ISBN' value={props.reference.isbn ?? '—'} />
              <MetadataField label='URL' value={props.reference.url ?? '—'} />
            </dl>
          </div>
          <div>
            <h2 className='text-sm font-semibold'>Files</h2>
            <dl className='mt-3 grid gap-4 text-sm sm:grid-cols-2'>
              <MetadataField
                label='Primary PDF and supplementary files'
                value={
                  props.reference.knowledgeItemIds.length === 0
                    ? 'No PDF attached'
                    : `${props.reference.knowledgeItemIds.length} linked file${props.reference.knowledgeItemIds.length === 1 ? '' : 's'}`
                }
              />
            </dl>
          </div>
        </div>
        <div className='flex flex-wrap content-start gap-2 md:w-48 md:flex-col'>
          <Button
            onClick={() => void copyCitation(props.reference.citationKey, props.onError, props.v2)}
          >
            <Link2 /> Copy citation
          </Button>
          <Button
            variant='outline'
            disabled={!props.onInsertCitation}
            title={props.v2 ? 'Copy the citation to paste into LaTeX source' : undefined}
            onClick={() => props.onInsertCitation?.(props.reference.citationKey)}
          >
            Insert in editor
          </Button>
          <p className='text-xs text-muted-foreground'>
            Citation-only references can be used manually and exported, but are never offered to the
            Agent as evidence.
          </p>
        </div>
      </div>
    </section>
  )
}

function MetadataField(props: { label: string; value: string }): React.JSX.Element {
  return (
    <div className='min-w-0'>
      <dt className='text-xs font-medium text-muted-foreground'>{props.label}</dt>
      <dd className='mt-1 break-words'>{props.value}</dd>
    </div>
  )
}

export function KnowledgeDetails(props: {
  v2?: boolean
  projectSessionId: string
  item: KnowledgeItem
  reference: ReferenceItem | undefined
  busy: boolean
  embeddingInProgress: boolean
  onParse(): void
  onRefreshEmbeddings(): void
  onCancelParse(): void
  onOpen(): void
  onReveal(): void
  onDelete(): void
  onInsertCitation?(citationKey: string): void
  onClose(): void
  onError(message: string): void
}): React.JSX.Element {
  const { reference } = props
  const parseInProgress = isParseInProgress(props.item.parseState)
  const normalizationInProgress =
    props.item.parseState === 'succeeded' && props.item.normalizationState === 'staging'
  const hasActiveRevision = props.item.activeParseRevisionId !== null
  return (
    <section className='flex h-[calc(100dvh-6.5rem)] max-h-full min-h-0 flex-col overflow-hidden'>
      <div className='grid gap-4 border-b py-5'>
        <div className='flex flex-wrap items-start justify-between gap-4'>
          <div className='flex min-w-0 items-start gap-3'>
            <div className='mt-0.5 rounded-lg bg-muted p-2'>
              <File className='size-5 text-muted-foreground' />
            </div>
            <div className='min-w-0'>
              <h2 className='truncate text-2xl font-semibold tracking-tight'>
                {props.reference?.title ?? props.item.displayName}
              </h2>
              <p className='mt-1 text-sm text-muted-foreground'>
                {props.reference === undefined ? '' : `@${props.reference.citationKey} · `}
                {props.item.extension?.toUpperCase() ?? 'FILE'} ·{' '}
                {formatBytes(props.item.byteSize ?? props.item.bytesCopied)}
                {props.item.mimeType ? ` · ${props.item.mimeType}` : ''}
              </p>
            </div>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            {reference !== undefined ? (
              <>
                <Button
                  variant='outline'
                  size='sm'
                  onClick={() => void copyCitation(reference.citationKey, props.onError, props.v2)}
                >
                  Copy citation
                </Button>
                <Button
                  size='sm'
                  disabled={!props.onInsertCitation}
                  title={props.v2 ? 'Copy the citation to paste into LaTeX source' : undefined}
                  onClick={() => props.onInsertCitation?.(reference.citationKey)}
                >
                  Insert in editor
                </Button>
              </>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant='outline' size='icon-sm' aria-label='More file actions'>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end'>
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    data-testid='knowledge-reparse-file-action'
                    disabled={
                      props.busy ||
                      parseInProgress ||
                      normalizationInProgress ||
                      props.item.state !== 'stored'
                    }
                    onClick={props.onParse}
                  >
                    {parseInProgress || normalizationInProgress ? <Spinner /> : <RefreshCw />}
                    {parseInProgress || normalizationInProgress
                      ? 'Processing in progress'
                      : 'Reprocess with MinerU'}
                  </DropdownMenuItem>
                  {hasActiveRevision ? (
                    <DropdownMenuItem
                      data-testid='knowledge-reembed-file-action'
                      disabled={props.busy || props.embeddingInProgress}
                      onClick={props.onRefreshEmbeddings}
                    >
                      {props.embeddingInProgress ? <Spinner /> : <Zap />}
                      {props.embeddingInProgress
                        ? 'Embedding in progress'
                        : 'Recalculate embeddings'}
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem disabled={props.item.state !== 'stored'} onClick={props.onOpen}>
                    <FolderOpen /> Open file
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={props.item.state !== 'stored'}
                    onClick={props.onReveal}
                  >
                    <PanelLeft /> Show in Finder
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    className='text-destructive focus:text-destructive'
                    onClick={props.onDelete}
                  >
                    <Trash2 /> Delete source
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Separator orientation='vertical' className='mx-1 data-[orientation=vertical]:h-5' />
            <Button
              variant='ghost'
              size='icon-sm'
              aria-label='Close document'
              onClick={props.onClose}
            >
              <X />
            </Button>
          </div>
        </div>
        <div className='flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground'>
          <span>Added {new Date(props.item.createdAt).toLocaleString()}</span>
          {props.item.sha256 ? (
            <span className='max-w-full truncate'>SHA-256 {props.item.sha256.slice(0, 12)}…</span>
          ) : null}
          {props.item.errorCode ? (
            <span className='text-destructive'>{props.item.errorCode}</span>
          ) : null}
        </div>
      </div>
      <div className='min-h-0 flex-1 overflow-hidden'>
        {hasActiveRevision ? (
          <ParsedDocumentViewer
            inline
            projectSessionId={props.projectSessionId}
            knowledgeItemId={props.item.knowledgeItemId}
            activeRevisionId={props.item.activeParseRevisionId}
            displayName={props.item.displayName}
            extension={props.item.extension}
            onOpenChange={() => undefined}
            onError={props.onError}
          />
        ) : (
          <div className='flex min-h-64 flex-col items-center justify-center gap-3 p-8 text-center'>
            {parseInProgress || normalizationInProgress ? (
              <Spinner className='size-8 text-primary' />
            ) : props.item.parseState === 'failed' ? (
              <AlertCircle className='size-8 text-destructive' />
            ) : (
              <Circle className='size-8 text-muted-foreground' />
            )}
            <div>
              <p className='font-medium'>
                {parseInProgress
                  ? 'Parsing in progress'
                  : normalizationInProgress
                    ? 'Preparing parsed result'
                    : props.item.parseState === 'failed'
                      ? 'Parsing failed'
                      : 'Not parsed yet'}
              </p>
              <p className='mt-1 text-sm text-muted-foreground'>
                {parseInProgress
                  ? `Current stage: ${props.item.parseState}`
                  : normalizationInProgress
                    ? 'The raw result is ready and is being normalized.'
                    : 'Run parsing to turn this source into searchable project knowledge.'}
              </p>
            </div>
            {parseInProgress ? (
              <Button variant='outline' onClick={props.onCancelParse} disabled={props.busy}>
                <X /> Stop parsing
              </Button>
            ) : normalizationInProgress ? null : (
              <Button
                onClick={props.onParse}
                disabled={props.busy || props.item.state !== 'stored'}
              >
                <Play /> {props.item.parseState === 'failed' ? 'Retry parsing' : 'Start parsing'}
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
