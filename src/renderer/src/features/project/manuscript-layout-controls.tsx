import { useId } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import {
  type ManuscriptLayout,
  manuscriptLayoutMarginsMm,
  manuscriptLayoutSchema
} from '../../../../shared/contracts/manuscript-layout'
import { reportRendererOperationError } from '../../diagnostics'

export function useManuscriptLayout(projectSessionId: string) {
  const queryClient = useQueryClient()
  const queryKey = ['manuscript-layout', projectSessionId] as const
  const query = useQuery({
    queryKey,
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      try {
        return await window.desktop.manuscript.getLayout({ projectSessionId })
      } catch (err) {
        reportRendererOperationError(err, 'manuscript.layout.load')
        throw err
      }
    }
  })
  const save = useMutation({
    mutationFn: (layout: ManuscriptLayout) =>
      window.desktop.manuscript.updateLayout({ projectSessionId, layout }),
    onSuccess: (layout) => {
      queryClient.setQueryData(queryKey, layout)
      window.dispatchEvent(new Event('writellm:layout-changed'))
    },
    onError: (err) => reportRendererOperationError(err, 'manuscript.layout.save')
  })
  return { query, save }
}

export function ManuscriptLayoutFields({
  controller: { query, save },
  disabled
}: {
  controller: ReturnType<typeof useManuscriptLayout>
  disabled?: boolean
}): React.JSX.Element {
  const id = useId()
  const layout = query.data
  const locked = Boolean(disabled || save.isPending)
  const update = (changes: Partial<ManuscriptLayout>): void => {
    if (layout && !locked) save.mutate({ ...layout, ...changes })
  }
  return (
    <FieldSet className='gap-3' disabled={locked} aria-busy={query.isPending || save.isPending}>
      <FieldLegend>Manuscript layout</FieldLegend>
      {layout ? (
        <>
          <div className='grid grid-cols-2 gap-3'>
            <Field className='gap-1.5'>
              <FieldLabel htmlFor={`${id}-page`}>Page size</FieldLabel>
              <Select
                value={layout.pageSize}
                disabled={locked}
                onValueChange={(value) =>
                  update({ pageSize: manuscriptLayoutSchema.shape.pageSize.parse(value) })
                }
              >
                <SelectTrigger id={`${id}-page`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='A4'>A4</SelectItem>
                  <SelectItem value='letter'>Letter</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <Field className='gap-1.5'>
              <FieldLabel htmlFor={`${id}-margins`}>Margins</FieldLabel>
              <Select
                value={layout.margins}
                disabled={locked}
                onValueChange={(value) =>
                  update({ margins: manuscriptLayoutSchema.shape.margins.parse(value) })
                }
              >
                <SelectTrigger id={`${id}-margins`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(['standard', 'compact', 'wide'] as const).map((value) => (
                    <SelectItem key={value} value={value} className='capitalize'>
                      {value} ({manuscriptLayoutMarginsMm(value)} mm)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <div className='flex flex-wrap gap-x-5 gap-y-2'>
            <Field orientation='horizontal' className='w-auto gap-2'>
              <Checkbox
                id={`${id}-contents`}
                checked={layout.includeTableOfContents}
                disabled={locked}
                onCheckedChange={(checked) => update({ includeTableOfContents: checked === true })}
              />
              <FieldLabel htmlFor={`${id}-contents`}>Table of contents</FieldLabel>
            </Field>
            <Field orientation='horizontal' className='w-auto gap-2'>
              <Checkbox
                id={`${id}-references`}
                checked={layout.includeReferences}
                disabled={locked}
                onCheckedChange={(checked) => update({ includeReferences: checked === true })}
              />
              <FieldLabel htmlFor={`${id}-references`}>References</FieldLabel>
            </Field>
          </div>
        </>
      ) : query.isError ? (
        <div className='flex flex-wrap items-center gap-2'>
          <p role='alert' className='text-sm text-destructive'>
            Could not load manuscript layout.
          </p>
          <Button type='button' variant='outline' size='sm' onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <p role='status' className='text-sm text-muted-foreground'>
          Loading manuscript layout…
        </p>
      )}
      {save.isError ? (
        <p role='alert' className='text-sm text-destructive'>
          Could not save layout. Try again.
        </p>
      ) : null}
    </FieldSet>
  )
}

export function ManuscriptLayoutControls({
  projectSessionId
}: {
  projectSessionId: string
}): React.JSX.Element {
  return <ManuscriptLayoutPanel key={projectSessionId} projectSessionId={projectSessionId} />
}

function ManuscriptLayoutPanel({
  projectSessionId
}: {
  projectSessionId: string
}): React.JSX.Element {
  return <ManuscriptLayoutFields controller={useManuscriptLayout(projectSessionId)} />
}
