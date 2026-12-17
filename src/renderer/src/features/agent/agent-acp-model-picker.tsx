import { Check, ChevronDown, LoaderCircle, RotateCw } from 'lucide-react'
import { useState } from 'react'
import type {
  AcpConfigAssignment,
  AcpConfigModelSelection,
  AcpModelCatalog,
  AcpModelOption,
  AcpModelSelection
} from '../../../../shared/contracts/acp-harness'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmptyOption,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { InputGroupButton } from '@/components/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { focusModelSearch } from './agent-model-picker-panel'

type AcpConfigCatalog = Extract<AcpModelCatalog, { method: 'config' }>

const CHOOSE_MODEL_LABEL = 'Choose a model'

function optionName(options: readonly AcpModelOption[], value: string): string {
  return options.find((option) => option.id === value)?.name ?? value
}

function selectedModelValue(catalog: AcpModelCatalog): string {
  return catalog.selection.method === 'config'
    ? catalog.selection.model.value
    : catalog.selection.modelId
}

export function acpSelectedModelLabel(catalog: AcpModelCatalog): string {
  return optionName(catalog.models, selectedModelValue(catalog))
}

export function acpSelectedEffortLabel(catalog: AcpModelCatalog): string | null {
  if (catalog.method !== 'config' || catalog.selection.effort === undefined) return null
  return optionName(catalog.effortOptions, catalog.selection.effort.value)
}

/** Native model name, with the independent config effort kept as a separate value. */
export function acpModelPickerLabel(catalog: AcpModelCatalog | null): string {
  if (catalog === null) return CHOOSE_MODEL_LABEL
  const modelLabel = acpSelectedModelLabel(catalog)
  const effortLabel = acpSelectedEffortLabel(catalog)
  const base = effortLabel === null ? modelLabel : `${modelLabel} · ${effortLabel}`
  return catalog.selectionStale ? `${base} (unavailable)` : base
}

export function acpModelPickerTriggerLabel(
  catalog: AcpModelCatalog | null,
  loading: boolean,
  error: string | null | undefined
): string {
  if (catalog !== null) return acpModelPickerLabel(catalog)
  if (loading) return 'Loading models…'
  if (error !== null && error !== undefined) return 'Models unavailable'
  return CHOOSE_MODEL_LABEL
}

function preservedEffort(catalog: AcpConfigCatalog): AcpConfigAssignment | undefined {
  const current = catalog.current.effort
  if (
    current !== undefined &&
    catalog.effortOptions.some((option) => option.id === current.value)
  ) {
    const saved = catalog.selection.effort
    if (saved !== undefined && catalog.effortOptions.some((option) => option.id === saved.value)) {
      return { configId: current.configId, value: saved.value }
    }
    return current
  }
  return undefined
}

/** Picking a model keeps the selected config effort; a legacy pick carries its exact model ID. */
export function acpModelSelectionFor(
  catalog: AcpModelCatalog,
  option: AcpModelOption
): AcpModelSelection {
  if (catalog.method === 'model') return { method: 'model', modelId: option.id }
  const effort = preservedEffort(catalog)
  return {
    method: 'config',
    model: { configId: catalog.current.model.configId, value: option.id },
    ...(effort === undefined ? {} : { effort })
  }
}

/** Picking an effort keeps the selected model value and changes only the effort assignment. */
export function acpEffortSelectionFor(
  catalog: AcpModelCatalog,
  option: AcpModelOption
): AcpConfigModelSelection | null {
  if (catalog.method !== 'config') return null
  const effortConfigId = catalog.current.effort?.configId ?? catalog.selection.effort?.configId
  if (effortConfigId === undefined) return null
  const model = catalog.models.some((option) => option.id === catalog.selection.model.value)
    ? catalog.selection.model
    : catalog.models.some((option) => option.id === catalog.current.model.value)
      ? catalog.current.model
      : null
  if (model === null) return null
  return {
    method: 'config',
    model: { configId: catalog.current.model.configId, value: model.value },
    effort: { configId: effortConfigId, value: option.id }
  }
}

export function AgentAcpModelPicker({
  catalog,
  loading = false,
  error = null,
  disabled = false,
  onSelect,
  onRetry
}: {
  catalog: AcpModelCatalog | null
  loading?: boolean
  error?: string | null
  disabled?: boolean
  onSelect: (selection: AcpModelSelection) => Promise<boolean>
  onRetry: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const label = acpModelPickerTriggerLabel(catalog, loading, error)
  const hasEffortChoices = catalog?.method === 'config' && catalog.effortOptions.length > 0

  const chooseModel = async (option: AcpModelOption): Promise<void> => {
    if (catalog === null) return
    const applied = await onSelect(acpModelSelectionFor(catalog, option))
    if (applied && !hasEffortChoices) setOpen(false)
  }

  const chooseEffort = async (option: AcpModelOption): Promise<void> => {
    if (catalog === null) return
    const selection = acpEffortSelectionFor(catalog, option)
    if (selection === null) return
    const applied = await onSelect(selection)
    if (applied) setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <InputGroupButton
          size='sm'
          className='min-w-0 max-w-56 flex-1 justify-start'
          aria-label={`${catalog?.method === 'config' && catalog.selection.effort !== undefined ? 'ACP model and effort' : 'ACP model'}: ${label}`}
          aria-busy={loading ? true : undefined}
          title={label}
          data-testid='agent-acp-model-selector'
          disabled={disabled}
        >
          <span className='min-w-0 flex-1 truncate text-left'>{label}</span>
          {loading ? (
            <LoaderCircle className='animate-spin' aria-hidden='true' />
          ) : (
            <ChevronDown data-icon='inline-end' />
          )}
        </InputGroupButton>
      </PopoverTrigger>
      <PopoverContent
        aria-label='ACP model settings'
        align='end'
        side='top'
        className={`${hasEffortChoices ? 'w-xl' : 'w-md'} max-w-[calc(100vw-2rem)] overflow-hidden p-0`}
        onOpenAutoFocus={focusModelSearch}
      >
        <AgentAcpModelPickerPanel
          catalog={catalog}
          loading={loading}
          error={error}
          disabled={disabled}
          onModelSelect={chooseModel}
          onEffortSelect={chooseEffort}
          onRetry={onRetry}
        />
      </PopoverContent>
    </Popover>
  )
}

export function AgentAcpModelPickerPanel({
  catalog,
  loading = false,
  error = null,
  disabled = false,
  onModelSelect,
  onEffortSelect,
  onRetry
}: {
  catalog: AcpModelCatalog | null
  loading?: boolean
  error?: string | null
  disabled?: boolean
  onModelSelect: (option: AcpModelOption) => void
  onEffortSelect: (option: AcpModelOption) => void
  onRetry: () => void
}): React.JSX.Element {
  const errorMessage =
    error === null || error === undefined
      ? null
      : error.trim().length > 0
        ? error
        : 'Models could not be loaded.'

  if (catalog === null) {
    return (
      <div data-testid='agent-acp-model-picker'>
        {loading ? (
          <div
            role='status'
            className='flex h-40 items-center justify-center gap-2 px-6 text-sm text-muted-foreground'
          >
            <LoaderCircle className='size-4 animate-spin' aria-hidden='true' />
            Loading models…
          </div>
        ) : (
          <div
            role={errorMessage === null ? 'status' : 'alert'}
            className='flex h-40 flex-col items-center justify-center gap-3 px-6 text-center'
          >
            <p className='text-sm text-muted-foreground'>
              {errorMessage ?? 'No models are available.'}
            </p>
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={disabled}
              onClick={onRetry}
              data-testid='agent-acp-model-retry'
            >
              <RotateCw aria-hidden='true' /> Retry
            </Button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className='flex flex-col' data-testid='agent-acp-model-picker'>
      {loading ? (
        <div
          role='status'
          className='flex items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground'
        >
          <LoaderCircle className='size-3 animate-spin' aria-hidden='true' />
          Refreshing models…
        </div>
      ) : null}
      {errorMessage === null ? null : (
        <div
          role='alert'
          className='flex items-center gap-2 border-b bg-destructive/5 px-3 py-2 text-xs text-destructive'
        >
          <span className='min-w-0 flex-1'>{errorMessage}</span>
          <Button
            type='button'
            variant='ghost'
            size='sm'
            className='h-6 px-2 text-xs'
            disabled={disabled}
            onClick={onRetry}
            data-testid='agent-acp-model-retry'
          >
            Retry
          </Button>
        </div>
      )}
      {catalog.selectionStale ? (
        <div
          role='status'
          className='border-b px-3 py-1.5 text-xs text-muted-foreground'
          data-testid='agent-acp-selection-stale'
        >
          {catalog.method === 'config' && catalog.effortOptions.length > 0
            ? 'Saved selection is unavailable. Choose a model or effort.'
            : 'Saved selection is unavailable. Choose a model.'}
        </div>
      ) : null}
      <div className='flex h-80 min-h-0 min-w-0'>
        <Command label='ACP models' className='min-w-0 flex-1 rounded-none'>
          <CommandInput
            placeholder='Search models…'
            aria-label='Search ACP models'
            disabled={disabled}
          />
          <CommandList className='max-h-none flex-1'>
            <CommandEmptyOption>No matching models.</CommandEmptyOption>
            <CommandGroup>
              {catalog.models.map((model) => {
                const isSelected =
                  catalog.selection.method === 'config'
                    ? catalog.selection.model.value === model.id
                    : catalog.selection.modelId === model.id
                return (
                  <CommandItem
                    key={model.id}
                    value={`model:${model.id}`}
                    keywords={[model.name, model.id]}
                    title={model.id}
                    data-model-id={model.id}
                    data-checked={isSelected}
                    disabled={disabled}
                    onSelect={() => onModelSelect(model)}
                  >
                    <span className='flex min-w-0 flex-1 flex-col'>
                      <span className='truncate'>{model.name}</span>
                      {model.description === undefined ? null : (
                        <span className='truncate text-xs text-muted-foreground'>
                          {model.description}
                        </span>
                      )}
                    </span>
                    {isSelected ? <Check aria-hidden='true' /> : null}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
        </Command>
        {catalog.method === 'config' && catalog.effortOptions.length > 0 ? (
          <EffortColumn catalog={catalog} disabled={disabled} onSelect={onEffortSelect} />
        ) : null}
      </div>
    </div>
  )
}

function EffortColumn({
  catalog,
  disabled,
  onSelect
}: {
  catalog: AcpConfigCatalog
  disabled: boolean
  onSelect: (option: AcpModelOption) => void
}): React.JSX.Element {
  const selectedValue = catalog.selection.effort?.value
  return (
    <div
      className='flex w-44 shrink-0 flex-col border-l bg-muted/30'
      data-testid='agent-acp-effort-options'
    >
      <div className='flex h-9 shrink-0 items-center border-b px-3'>
        <span className='text-sm font-medium'>Effort</span>
      </div>
      <Command
        key={catalog.effortOptions.map((option) => option.id).join(',')}
        label='ACP effort'
        defaultValue={selectedValue}
        tabIndex={0}
        className='rounded-none bg-transparent'
      >
        <CommandList className='max-h-none flex-1'>
          <CommandGroup>
            {catalog.effortOptions.map((option) => {
              const isSelected = option.id === selectedValue
              return (
                <CommandItem
                  key={option.id}
                  value={`effort:${option.id}`}
                  keywords={[option.name, option.id]}
                  title={option.id}
                  data-effort-id={option.id}
                  data-checked={isSelected}
                  disabled={disabled}
                  onSelect={() => onSelect(option)}
                >
                  <span className='flex min-w-0 flex-1 flex-col'>
                    <span className='truncate'>{option.name}</span>
                    {option.description === undefined ? null : (
                      <span className='truncate text-xs text-muted-foreground'>
                        {option.description}
                      </span>
                    )}
                  </span>
                  {isSelected ? <Check aria-hidden='true' /> : null}
                </CommandItem>
              )
            })}
          </CommandGroup>
        </CommandList>
      </Command>
    </div>
  )
}
