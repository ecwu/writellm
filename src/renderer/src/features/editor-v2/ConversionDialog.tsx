import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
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
import { reportRendererOperationError } from '../../diagnostics'
import type { V2Result } from '../../../../shared/contracts/editor-v2'

export function ConversionDialog(props: {
  projectSessionId: string
  busy: boolean
  onBusyChange(busy: boolean): void
  onClose(): void
  onConverted(): void
}): React.JSX.Element {
  const { projectSessionId, busy, onBusyChange, onClose, onConverted } = props
  const lossId = useId()
  const [acceptedLosses, setAcceptedLosses] = useState<Set<string>>(new Set())
  const [result, setResult] = useState<V2Result>()
  const [error, setError] = useState<string>()
  const [cancelling, setCancelling] = useState(false)
  const plan = useQuery({
    queryKey: ['v2-conversion-plan', projectSessionId],
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      try {
        return await window.desktop.editor.editorV2({
          projectSessionId,
          request: { action: 'conversionPlan' }
        })
      } catch (err) {
        reportRendererOperationError(err, 'editor-v2.conversion-plan')
        throw err
      }
    }
  })
  const losses = [...new Set(plan.data?.losses ?? [])]
  const digest = plan.data?.status === 'ready' ? plan.data.digest : undefined
  const confirmed = losses.every((loss) => acceptedLosses.has(loss))
  const converted = result?.status === 'exported'
  const message =
    error ??
    (plan.isError ? 'The conversion plan could not be loaded.' : undefined) ??
    result?.message ??
    plan.data?.message

  const refresh = (): void => {
    setAcceptedLosses(new Set())
    setResult(undefined)
    setError(undefined)
    void plan.refetch()
  }

  const convert = async (): Promise<void> => {
    if (!digest || !confirmed || plan.isFetching || busy || converted) return
    onBusyChange(true)
    setError(undefined)
    setResult(undefined)
    try {
      const next = await window.desktop.editor.editorV2({
        projectSessionId,
        request: { action: 'convert', digest, acceptedLosses: losses }
      })
      if (next.status === 'cancelled') return
      setResult(next)
      if (next.status === 'exported') onConverted()
    } catch (err) {
      reportRendererOperationError(err, 'editor-v2.convert')
      setError('The Editor V2 copy could not be created. Try again.')
    } finally {
      setCancelling(false)
      onBusyChange(false)
    }
  }

  const cancel = async (): Promise<void> => {
    if (!busy) {
      onClose()
      return
    }
    if (cancelling) return
    setCancelling(true)
    try {
      const cancellation = await window.desktop.editor.editorV2({
        projectSessionId,
        request: { action: 'cancel' }
      })
      if (cancellation.status !== 'cancelled') {
        setError(cancellation.message ?? 'The conversion could not be cancelled.')
        setCancelling(false)
      }
    } catch (err) {
      reportRendererOperationError(err, 'editor-v2.convert.cancel')
      setError('The conversion could not be cancelled.')
      setCancelling(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>Convert to an Editor V2 copy</DialogTitle>
          <DialogDescription>
            Choose a location for an independent project with your current manuscript and materials.
          </DialogDescription>
        </DialogHeader>
        {converted ? (
          <p role='status' className='text-sm'>
            Editor V2 copy created.
          </p>
        ) : plan.isFetching || busy ? (
          <p role='status' className='flex items-center gap-2 text-sm'>
            <Spinner />
            {cancelling
              ? 'Cancelling…'
              : busy
                ? 'Creating the copy…'
                : 'Checking what can be converted…'}
          </p>
        ) : (
          <div className='max-h-[50vh] space-y-3 overflow-auto text-sm'>
            {message ? (
              <p role={digest && !result && !error ? 'status' : 'alert'}>{message}</p>
            ) : null}
            {plan.data?.summary?.length ? (
              <ul className='list-disc space-y-1 pl-5'>
                {plan.data.summary.map((entry) => (
                  <li key={entry}>{entry}</li>
                ))}
              </ul>
            ) : null}
            {losses.length > 0 ? (
              <fieldset className='space-y-2'>
                <legend className='mb-2 font-medium'>Changes to review</legend>
                {losses.map((loss, index) => (
                  <label
                    key={loss}
                    htmlFor={`${lossId}-${index}`}
                    className='flex items-start gap-2'
                  >
                    <Checkbox
                      id={`${lossId}-${index}`}
                      className='mt-0.5'
                      checked={acceptedLosses.has(loss)}
                      disabled={!digest}
                      onCheckedChange={(checked) =>
                        setAcceptedLosses((previous) => {
                          const next = new Set(previous)
                          if (checked === true) next.add(loss)
                          else next.delete(loss)
                          return next
                        })
                      }
                    />
                    <span>{loss}</span>
                  </label>
                ))}
              </fieldset>
            ) : null}
          </div>
        )}
        {busy && error ? (
          <p role='alert' className='text-sm text-destructive'>
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            type='button'
            variant={converted ? 'default' : 'outline'}
            disabled={cancelling}
            onClick={() => void cancel()}
          >
            {converted ? 'Done' : 'Cancel'}
          </Button>
          {!converted &&
          !busy &&
          (plan.isError || (plan.data && !digest) || result?.status === 'conflict') ? (
            <Button type='button' variant='outline' disabled={plan.isFetching} onClick={refresh}>
              Refresh plan
            </Button>
          ) : null}
          {!converted ? (
            <Button
              type='button'
              disabled={
                !digest || !confirmed || plan.isFetching || busy || result?.status === 'conflict'
              }
              onClick={() => void convert()}
            >
              Choose location
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
