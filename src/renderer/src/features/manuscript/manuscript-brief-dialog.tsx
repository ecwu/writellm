import { briefPreviewGroups, previewGroupsToText } from './metadata-preview'
import { briefTextFields, type BriefFields } from './brief-fields'
import type { ManuscriptBrief } from '../../../../shared/contracts/manuscript'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ClipboardList } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { useManuscriptCopy } from './copy-manuscript-text'

function editableFields(brief: ManuscriptBrief): BriefFields {
  const {
    manuscriptBriefId: _manuscriptBriefId,
    manuscriptId: _manuscriptId,
    version: _version,
    schemaVersion: _schemaVersion,
    createdAt: _createdAt,
    ...fields
  } = brief
  return fields
}

export function ManuscriptBriefDialog(props: {
  open: boolean
  brief: ManuscriptBrief
  saving: boolean
  error: string | null
  onOpenChange(open: boolean): void
  onReload(): void
  onSave(fields: BriefFields): Promise<void>
}): React.JSX.Element {
  const [fields, setFields] = useState<BriefFields>(() => editableFields(props.brief))
  const canonicalFieldsRef = useRef(editableFields(props.brief))
  const canonicalVersionRef = useRef(props.brief.version)
  const fieldsRef = useRef(fields)
  fieldsRef.current = fields
  const [externalConflict, setExternalConflict] = useState(false)
  const { copy, copying } = useManuscriptCopy(
    'manuscript.brief.copy',
    props.brief.manuscriptBriefId
  )

  useEffect(() => {
    const next = editableFields(props.brief)
    const locallyDirty =
      JSON.stringify(fieldsRef.current) !== JSON.stringify(canonicalFieldsRef.current)
    const matchesNext = JSON.stringify(fieldsRef.current) === JSON.stringify(next)
    if (locallyDirty && !matchesNext && props.brief.version !== canonicalVersionRef.current) {
      setExternalConflict(true)
      return
    }
    canonicalFieldsRef.current = next
    canonicalVersionRef.current = props.brief.version
    setFields(next)
    setExternalConflict(false)
  }, [props.brief])

  const dirty = useMemo(
    () => JSON.stringify(fields) !== JSON.stringify(editableFields(props.brief)),
    [fields, props.brief]
  )

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className='max-h-[88vh] overflow-y-auto sm:max-w-3xl'>
        <DialogHeader>
          <div className='flex items-center gap-2'>
            <DialogTitle className='flex items-center gap-2'>
              <ClipboardList className='size-4 text-muted-foreground' aria-hidden='true' />
              Manuscript brief
            </DialogTitle>
            <Badge
              variant={
                props.error || externalConflict ? 'destructive' : dirty ? 'secondary' : 'outline'
              }
            >
              {externalConflict
                ? 'Version conflict'
                : props.error
                  ? 'Save failed'
                  : dirty
                    ? 'Unsaved'
                    : 'Saved'}
            </Badge>
          </div>
          <DialogDescription>
            Keep the purpose, audience, constraints, and writing direction explicit.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup className='grid gap-4 sm:grid-cols-2'>
          {briefTextFields.map((field) => {
            const value = fields[field.key]
            return (
              <Field
                key={field.key}
                data-invalid={props.error ? true : undefined}
                className={field.multiline ? 'sm:col-span-2' : undefined}
              >
                <FieldLabel htmlFor={`brief-${field.key}`}>{field.label}</FieldLabel>
                {field.multiline ? (
                  <Textarea
                    id={`brief-${field.key}`}
                    aria-invalid={props.error ? true : undefined}
                    value={String(value)}
                    placeholder={field.placeholder}
                    onChange={(event) =>
                      setFields((current) => ({
                        ...current,
                        [field.key]: event.target.value
                      }))
                    }
                  />
                ) : (
                  <Input
                    id={`brief-${field.key}`}
                    aria-invalid={props.error ? true : undefined}
                    value={String(value)}
                    placeholder={field.placeholder}
                    onChange={(event) =>
                      setFields((current) => ({
                        ...current,
                        [field.key]: event.target.value
                      }))
                    }
                  />
                )}
              </Field>
            )
          })}
        </FieldGroup>
        {props.error ? <p className='text-sm text-destructive'>{props.error}</p> : null}
        {externalConflict ? (
          <p className='text-sm text-destructive'>
            The Agent updated the Brief while this draft had unsaved changes. Your draft was
            preserved.
          </p>
        ) : null}
        <DialogFooter>
          <Button
            type='button'
            variant='outline'
            className='sm:mr-auto'
            disabled={copying}
            onClick={() =>
              void copy(() => ({
                text: previewGroupsToText(briefPreviewGroups({ ...props.brief, ...fields })),
                success: 'Brief copied.'
              }))
            }
          >
            Copy brief
          </Button>
          {props.error || externalConflict ? (
            <Button
              variant='outline'
              disabled={props.saving}
              onClick={() => {
                const next = editableFields(props.brief)
                canonicalFieldsRef.current = next
                canonicalVersionRef.current = props.brief.version
                setFields(next)
                setExternalConflict(false)
                props.onReload()
              }}
            >
              Reload latest
            </Button>
          ) : null}
          <Button variant='outline' onClick={() => props.onOpenChange(false)}>
            Close
          </Button>
          <Button
            disabled={!dirty || props.saving || fields.title.trim().length === 0}
            onClick={() => void props.onSave(fields)}
          >
            {props.saving ? <Spinner data-icon='inline-start' /> : null}
            {props.saving ? 'Saving…' : 'Save brief'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
