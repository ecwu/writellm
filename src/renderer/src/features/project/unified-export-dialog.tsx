import { useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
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
import { Field, FieldLabel } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import type { V2Request } from '../../../../shared/contracts/editor-v2'
import { reportRendererOperationError } from '../../diagnostics'
import { ManuscriptLayoutFields, useManuscriptLayout } from './manuscript-layout-controls'
import { useProjectSessionGeneration } from './project-session-generation'
import type { ManuscriptExportController } from './use-manuscript-export-controller'

interface UnifiedExportDialogProps {
  projectSessionId: string
  format: 'v1' | 'v2'
  exportManuscript: ManuscriptExportController['exportManuscript']
}

type ExportFormat = 'pdf' | 'docx' | 'markdown' | 'latex'
type PdfStatus = { projectSessionId: string; digest?: string; unavailable: boolean }
type SourceExport = Extract<V2Request, { action: 'exportSource' }>

const formats = {
  v1: ['pdf', 'docx', 'markdown'],
  v2: ['pdf', 'latex']
} as const
const formatLabels = {
  pdf: 'PDF',
  docx: 'Word (.docx)',
  markdown: 'Markdown (.md)',
  latex: 'LaTeX Project'
}

export function approvedPdfDigest(
  pdf: PdfStatus | undefined,
  projectSessionId: string,
  invalidDigest?: string
): string | undefined {
  if (
    pdf?.projectSessionId !== projectSessionId ||
    pdf.unavailable ||
    pdf.digest === invalidDigest
  ) {
    return undefined
  }
  return pdf.digest
}

export function sourceExportRequest(options: Required<SourceExport>): SourceExport {
  return { ...options, includeBibtex: options.citationMode === 'cite' || options.includeBibtex }
}

export function UnifiedExportDialog(props: UnifiedExportDialogProps): React.JSX.Element {
  return <ExportEntry key={`${props.projectSessionId}:${props.format}`} {...props} />
}

function ExportEntry(props: UnifiedExportDialogProps): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const show = (): void => setOpen(true)
    window.addEventListener('writellm:export', show)
    return () => window.removeEventListener('writellm:export', show)
  }, [])
  return open ? <ExportOptions {...props} close={() => setOpen(false)} /> : null
}

function ExportOptions({
  projectSessionId,
  format,
  exportManuscript,
  close
}: UnifiedExportDialogProps & { close(): void }): React.JSX.Element {
  const id = useId()
  const v2 = format === 'v2'
  const [kind, setKind] = useState<ExportFormat>('pdf')
  const [pdf, setPdf] = useState<PdfStatus>()
  const [invalidDigest, setInvalidDigest] = useState<string>()
  const [layoutChanged, setLayoutChanged] = useState(false)
  const [source, setSource] = useState<Required<SourceExport>>({
    action: 'exportSource',
    delivery: 'zip',
    citationMode: 'formatted',
    includeBibtex: true,
    singleFile: false
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const layout = useManuscriptLayout(projectSessionId)
  const { begin, isCurrent } = useProjectSessionGeneration(projectSessionId)
  const digest = layoutChanged ? undefined : approvedPdfDigest(pdf, projectSessionId, invalidDigest)
  const layoutSaving = layout.save.isPending
  const includeReferences = layout.query.data?.includeReferences !== false
  const selectedFormats: readonly ExportFormat[] = formats[format]

  useEffect(() => {
    if (!v2) return
    const receive = (event: Event): void => {
      if (!(event instanceof CustomEvent)) return
      const state = event.detail as PdfStatus | undefined
      if (state?.projectSessionId === projectSessionId) setPdf(state)
    }
    window.addEventListener('writellm:pdf', receive)
    window.dispatchEvent(new Event('writellm:query-pdf'))
    return () => window.removeEventListener('writellm:pdf', receive)
  }, [projectSessionId, v2])

  useEffect(() => {
    if (!v2) return
    const invalidate = (): void => setLayoutChanged(true)
    window.addEventListener('writellm:layout-changed', invalidate)
    return () => window.removeEventListener('writellm:layout-changed', invalidate)
  }, [v2])

  const selectFormat = (value: string): void => {
    const selected = selectedFormats.find((option) => option === value)
    if (!selected) return
    setKind(selected)
    setError(undefined)
  }
  const canExport =
    !busy && !layoutSaving && (v2 ? kind === 'latex' || !!digest : !!layout.query.data)
  const runExport = async (): Promise<void> => {
    if (!canExport) return
    if (!v2) {
      close()
      await exportManuscript(kind, layout.query.data)
      return
    }
    const request =
      kind === 'latex'
        ? sourceExportRequest({
            ...source,
            includeBibtex: includeReferences && source.includeBibtex
          })
        : digest
          ? { action: 'exportPdf' as const, digest }
          : undefined
    if (!request) return
    const operation = begin()
    setBusy(true)
    setError(undefined)
    try {
      const result = await window.desktop.editor.editorV2({ projectSessionId, request })
      if (!isCurrent(operation)) return
      switch (result.status) {
        case 'exported':
          close()
          toast.success(
            result.message ?? (kind === 'pdf' ? 'PDF exported.' : 'LaTeX project exported.')
          )
          break
        case 'cancelled':
          break
        case 'unavailable':
          if (request.action === 'exportPdf') {
            setPdf({ projectSessionId, unavailable: true })
            break
          }
          setError(result.message ?? 'The manuscript could not be exported.')
          break
        case 'ready':
        case 'conflict':
          if (request.action === 'exportPdf') {
            setInvalidDigest(request.digest)
            break
          }
          setError(result.message ?? 'The manuscript could not be exported.')
          break
        default:
          setError(result.message ?? 'The manuscript could not be exported.')
      }
    } catch (err) {
      reportRendererOperationError(err, 'manuscript.editor-v2.export')
      if (isCurrent(operation)) setError('The manuscript could not be exported. Try again.')
    } finally {
      if (isCurrent(operation)) setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy && !layoutSaving) close()
      }}
    >
      <DialogContent showCloseButton={false} className='max-h-[90vh] overflow-y-auto'>
        <DialogHeader>
          <DialogTitle>Export manuscript</DialogTitle>
          <DialogDescription>
            Drafts, pending Agent changes, comments, and Agent history are excluded.
          </DialogDescription>
        </DialogHeader>
        <Field className='gap-1.5'>
          <FieldLabel htmlFor={`${id}-format`}>Format</FieldLabel>
          <Select value={kind} onValueChange={selectFormat} disabled={busy}>
            <SelectTrigger id={`${id}-format`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {selectedFormats.map((option) => (
                <SelectItem key={option} value={option}>
                  {formatLabels[option]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {!v2 ? (
          <p className='text-sm text-muted-foreground'>
            For LaTeX export, choose Convert to an Editor V2 copy from the Project menu.
          </p>
        ) : null}
        {v2 && kind === 'pdf' ? (
          <div className='space-y-2'>
            <p className='text-sm text-muted-foreground' role='status'>
              {pdf?.unavailable
                ? 'PDF export requires a local LaTeX compiler, which is unavailable.'
                : digest
                  ? 'Export the exact PDF shown in Manuscript.'
                  : pdf
                    ? 'Rebuild and review the current manuscript PDF before exporting.'
                    : 'Checking for an approved manuscript PDF…'}
            </p>
            {!digest ? (
              <div className='flex flex-wrap gap-2'>
                {pdf && !pdf.unavailable ? (
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    disabled={busy || layoutSaving}
                    onClick={() => {
                      close()
                      window.dispatchEvent(new Event('writellm:render'))
                    }}
                  >
                    Rebuild PDF
                  </Button>
                ) : null}
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={busy}
                  onClick={() => selectFormat('latex')}
                >
                  Switch to LaTeX Project
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
        {v2 && kind === 'latex' ? (
          <LatexOptions
            source={source}
            setSource={setSource}
            disabled={busy}
            includeReferences={includeReferences}
          />
        ) : null}
        <ManuscriptLayoutFields controller={layout} disabled={busy} />
        {error ? (
          <p role='alert' className='text-sm text-destructive'>
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type='button' variant='outline' disabled={busy || layoutSaving} onClick={close}>
            Close
          </Button>
          <Button
            type='button'
            disabled={!canExport}
            aria-busy={busy}
            onClick={() => void runExport()}
          >
            {busy ? 'Exporting…' : `Export ${formatLabels[kind]}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function LatexOptions({
  source,
  setSource,
  disabled,
  includeReferences
}: {
  source: Required<SourceExport>
  setSource(next: Required<SourceExport>): void
  disabled: boolean
  includeReferences: boolean
}): React.JSX.Element {
  const id = useId()
  const submission = source.citationMode === 'cite'
  return (
    <div className='space-y-3'>
      <div className='grid grid-cols-2 gap-3'>
        <Field className='gap-1.5'>
          <FieldLabel htmlFor={`${id}-delivery`}>Delivery</FieldLabel>
          <Select
            value={source.delivery}
            disabled={disabled}
            onValueChange={(value) =>
              setSource({ ...source, delivery: value === 'folder' ? 'folder' : 'zip' })
            }
          >
            <SelectTrigger id={`${id}-delivery`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='zip'>ZIP archive</SelectItem>
              <SelectItem value='folder'>Local folder</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field className='gap-1.5'>
          <FieldLabel htmlFor={`${id}-citations`}>Citations</FieldLabel>
          <Select
            value={source.citationMode}
            disabled={disabled}
            onValueChange={(value) =>
              setSource({ ...source, citationMode: value === 'cite' ? 'cite' : 'formatted' })
            }
          >
            <SelectTrigger id={`${id}-citations`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='formatted'>Direct compile</SelectItem>
              <SelectItem value='cite'>{'Submission (\\cite)'}</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>
      <Field orientation='horizontal' className='gap-2'>
        <Checkbox
          id={`${id}-bibtex`}
          checked={submission || (includeReferences && source.includeBibtex)}
          disabled={disabled || submission || !includeReferences}
          onCheckedChange={(checked) => setSource({ ...source, includeBibtex: checked === true })}
        />
        <FieldLabel htmlFor={`${id}-bibtex`}>Include references.bib</FieldLabel>
      </Field>
      <Field orientation='horizontal' className='gap-2'>
        <Checkbox
          id={`${id}-single`}
          checked={source.singleFile}
          disabled={disabled}
          onCheckedChange={(checked) => setSource({ ...source, singleFile: checked === true })}
        />
        <FieldLabel htmlFor={`${id}-single`}>Merge sections into main.tex</FieldLabel>
      </Field>
    </div>
  )
}
