import { z } from 'zod'
import type { AcpModelSelection } from '../../shared/contracts/acp-harness'
import { acpError } from './errors'
import { parseSetConfigOptionsResult, type AcpConfigOption, type AcpSessionSetup } from './protocol'
import type { AcpHarnessId } from './types'

const identifierSchema = z.string().min(1).max(1_024)
const legacyModelStateSchema = z
  .object({
    currentModelId: identifierSchema,
    availableModels: z
      .array(
        z.object({ modelId: identifierSchema, name: z.string().min(1).max(1_024) }).passthrough()
      )
      .min(1)
      .max(1_024)
  })
  .passthrough()

const LEGACY_MODEL_AGENTS: ReadonlySet<AcpHarnessId> = new Set(['opencode', 'codex'])

export interface AcpModelStateSource {
  readonly configOptions?: readonly AcpConfigOption[] | null
  readonly models?: unknown
}

export interface ApplyAcpModelSelectionInput {
  readonly harnessId: AcpHarnessId
  readonly sessionId: string
  readonly selection: AcpModelSelection
  readonly setup: AcpModelStateSource
  readonly request: (method: string, params: unknown) => Promise<unknown>
}

export interface AppliedAcpModelSelection {
  readonly configOptions?: readonly AcpConfigOption[]
  readonly models?: AcpSessionSetup['models']
}

type SelectOption = Extract<AcpConfigOption, { type: 'select' }>

function selectValues(option: SelectOption): string[] {
  const values: string[] = []
  for (const entry of option.options) {
    if ('value' in entry && typeof entry.value === 'string') values.push(entry.value)
    if ('options' in entry && Array.isArray(entry.options)) {
      for (const value of entry.options) values.push(value.value)
    }
  }
  return values
}

function configOption(
  source: AcpModelStateSource,
  category: 'model' | 'thought_level',
  configId: string
): SelectOption | undefined {
  return source.configOptions?.find(
    (option): option is SelectOption =>
      option.type === 'select' && option.category === category && option.id === configId
  )
}

function selectionError(changed: boolean): AcpTurnError {
  return acpError(changed ? 'ACP_MODEL_SELECTION_CHANGED' : 'ACP_MODEL_SELECTION_UNAVAILABLE')
}

function assertConfigAssignment(
  source: AcpModelStateSource,
  assignment: { configId: string; value: string },
  category: 'model' | 'thought_level',
  changed: boolean
): SelectOption {
  const option = configOption(source, category, assignment.configId)
  if (option === undefined || !selectValues(option).includes(assignment.value)) {
    throw selectionError(changed)
  }
  if (changed && option.currentValue !== assignment.value) throw selectionError(true)
  return option
}

function legacyState(source: AcpModelStateSource): z.infer<typeof legacyModelStateSchema> {
  const parsed = legacyModelStateSchema.safeParse(source.models)
  if (!parsed.success) throw selectionError(false)
  return parsed.data
}

/** Validate a complete native state update without accepting a silent model substitution. */
export function assertAcpModelSelectionCurrent(
  selection: AcpModelSelection,
  source: AcpModelStateSource
): void {
  if (selection.method === 'config') {
    assertConfigAssignment(source, selection.model, 'model', true)
    if (selection.effort !== undefined) {
      assertConfigAssignment(source, selection.effort, 'thought_level', true)
    }
    return
  }
  const state = legacyState(source)
  if (
    state.currentModelId !== selection.modelId ||
    !state.availableModels.some((model) => model.modelId === selection.modelId)
  ) {
    throw selectionError(true)
  }
}

/**
 * Apply an immutable selection after session setup and before prompting. Config
 * model precedes effort because the model response can replace effort options.
 */
export async function applyAcpModelSelection(
  input: ApplyAcpModelSelectionInput
): Promise<AppliedAcpModelSelection> {
  const selection = input.selection
  if (selection.method === 'model') {
    if (!LEGACY_MODEL_AGENTS.has(input.harnessId)) throw selectionError(false)
    let state = legacyState(input.setup)
    if (!state.availableModels.some((model) => model.modelId === selection.modelId)) {
      throw selectionError(false)
    }
    if (state.currentModelId !== selection.modelId) {
      // This adapter-specific legacy method may return {}. Without a returned
      // authoritative state, selection success is unverifiable and must fail.
      const response = await input.request('session/set_model', {
        sessionId: input.sessionId,
        modelId: selection.modelId
      })
      input = { ...input, setup: { models: response } }
      state = legacyState(input.setup)
    }
    assertAcpModelSelectionCurrent(selection, { models: state })
    return { models: state }
  }

  let configOptions = input.setup.configOptions ?? undefined
  let source: AcpModelStateSource = { configOptions }
  const model = assertConfigAssignment(source, selection.model, 'model', false)
  if (model.currentValue !== selection.model.value) {
    const updated = parseSetConfigOptionsResult(
      await input.request('session/set_config_option', {
        sessionId: input.sessionId,
        configId: selection.model.configId,
        value: selection.model.value
      })
    )
    configOptions = updated
    source = { configOptions }
  }
  assertConfigAssignment(source, selection.model, 'model', true)

  if (selection.effort !== undefined) {
    const effort = assertConfigAssignment(source, selection.effort, 'thought_level', false)
    if (effort.currentValue !== selection.effort.value) {
      const updated = parseSetConfigOptionsResult(
        await input.request('session/set_config_option', {
          sessionId: input.sessionId,
          configId: selection.effort.configId,
          value: selection.effort.value
        })
      )
      configOptions = updated
      source = { configOptions }
    }
    assertConfigAssignment(source, selection.effort, 'thought_level', true)
    assertConfigAssignment(source, selection.model, 'model', true)
  }
  assertAcpModelSelectionCurrent(selection, source)
  return { configOptions }
}

type AcpTurnError = ReturnType<typeof acpError>
