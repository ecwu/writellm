import { z } from 'zod'

export const ACP_AGENT_IDS = ['opencode', 'codex', 'claude-code', 'antigravity'] as const
export const acpAgentIdSchema = z.enum(ACP_AGENT_IDS)
export type AcpAgentId = z.infer<typeof acpAgentIdSchema>

export const PI_HARNESS_LABEL = 'Pi'
export const ACP_AGENT_LABELS = Object.freeze({
  opencode: 'OpenCode',
  codex: 'Codex',
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity'
} satisfies Record<AcpAgentId, string>)
export const HARNESS_LABELS = Object.freeze({
  pi: PI_HARNESS_LABEL,
  ...ACP_AGENT_LABELS
} satisfies Record<'pi' | AcpAgentId, string>)

export const harnessSelectionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('pi') }).strict(),
  z.object({ type: z.literal('acp'), agent: acpAgentIdSchema }).strict()
])
export type HarnessSelection = z.infer<typeof harnessSelectionSchema>
export type AcpHarness = HarnessSelection
export type HarnessSelectionType = HarnessSelection['type']
export type PiHarnessSelection = Extract<HarnessSelection, { type: 'pi' }>
export type AcpHarnessSelection = Extract<HarnessSelection, { type: 'acp' }>
export type HarnessRunSnapshot = Readonly<PiHarnessSelection> | Readonly<AcpHarnessSelection>

export const DEFAULT_HARNESS_SELECTION: Readonly<PiHarnessSelection> = Object.freeze({
  type: 'pi'
})

export function defaultHarnessSelection(): PiHarnessSelection {
  return { type: 'pi' }
}

/** Strict parser for IPC and other trusted boundaries. Absent values are rejected. */
export function parseHarnessSelection(value: unknown): HarnessSelection {
  return harnessSelectionSchema.parse(value)
}

export function isHarnessSelection(value: unknown): value is HarnessSelection {
  return harnessSelectionSchema.safeParse(value).success
}

/**
 * Reads a stored selection. A missing legacy value means Pi, but any present value
 * that does not match the strict selection shape is rejected instead of rewritten.
 */
export const persistedHarnessSelectionSchema = z.preprocess(
  (value) => (value === undefined || value === null ? DEFAULT_HARNESS_SELECTION : value),
  harnessSelectionSchema
)

export function parsePersistedHarnessSelection(value: unknown): HarnessSelection {
  return persistedHarnessSelectionSchema.parse(value)
}

/** Freezes a fresh selection so one run cannot observe a later conversation change. */
export function snapshotHarnessSelection(selection: HarnessSelection): HarnessRunSnapshot {
  const parsed = harnessSelectionSchema.parse(selection)
  return Object.freeze(parsed.type === 'pi' ? { type: 'pi' } : { type: 'acp', agent: parsed.agent })
}

export function serializeHarnessSelection(selection: HarnessSelection): string {
  return JSON.stringify(harnessSelectionSchema.parse(selection))
}

export function deserializeHarnessSelection(serialized: string): HarnessSelection {
  return harnessSelectionSchema.parse(JSON.parse(serialized) as unknown)
}

const acpConfigIdSchema = z.string().min(1).max(1_024)
const acpModelValueSchema = z.string().min(1).max(200)

/** One exact value in an ACP session config option. IDs and values remain native and opaque. */
export const acpConfigAssignmentSchema = z
  .object({ configId: acpConfigIdSchema, value: acpModelValueSchema })
  .strict()
export type AcpConfigAssignment = z.infer<typeof acpConfigAssignmentSchema>

export const acpConfigModelSelectionSchema = z
  .object({
    method: z.literal('config'),
    model: acpConfigAssignmentSchema,
    effort: acpConfigAssignmentSchema.optional()
  })
  .strict()
export const acpLegacyModelSelectionSchema = z
  .object({ method: z.literal('model'), modelId: acpModelValueSchema })
  .strict()

/** The complete native model choice for one ACP turn. Effort is not mapped to Pi Thinking. */
export const acpModelSelectionSchema = z.discriminatedUnion('method', [
  acpConfigModelSelectionSchema,
  acpLegacyModelSelectionSchema
])
export type AcpModelSelection = z.infer<typeof acpModelSelectionSchema>
export type AcpConfigModelSelection = Extract<AcpModelSelection, { method: 'config' }>
export type AcpLegacyModelSelection = Extract<AcpModelSelection, { method: 'model' }>

/** Independent choices are retained for every ACP harness used by one conversation. */
export const acpModelSelectionsSchema = z
  .object({
    opencode: acpModelSelectionSchema.optional(),
    codex: acpModelSelectionSchema.optional(),
    'claude-code': acpModelSelectionSchema.optional(),
    antigravity: acpModelSelectionSchema.optional()
  })
  .strict()
export type AcpModelSelections = z.infer<typeof acpModelSelectionsSchema>

export const acpModelOptionSchema = z
  .object({
    id: acpModelValueSchema,
    name: z.string().min(1).max(1_024),
    description: z.string().max(4_096).optional()
  })
  .strict()
export type AcpModelOption = z.infer<typeof acpModelOptionSchema>

const acpConfigNativeModelCatalogSchema = z
  .object({
    agent: acpAgentIdSchema,
    method: z.literal('config'),
    models: z.array(acpModelOptionSchema).min(1).max(1_024),
    effortOptions: z.array(acpModelOptionSchema).max(128),
    current: acpConfigModelSelectionSchema
  })
  .strict()
const acpLegacyNativeModelCatalogSchema = z
  .object({
    agent: acpAgentIdSchema,
    method: z.literal('model'),
    models: z.array(acpModelOptionSchema).min(1).max(1_024),
    effortOptions: z.array(acpModelOptionSchema).length(0),
    current: acpLegacyModelSelectionSchema
  })
  .strict()

export function acpModelSelectionAvailable(
  catalog: AcpNativeModelCatalog,
  selection: AcpModelSelection
): boolean {
  if (catalog.method === 'config') {
    if (selection.method !== 'config') return false
    if (
      selection.model.configId !== catalog.current.model.configId ||
      !catalog.models.some((option) => option.id === selection.model.value)
    ) {
      return false
    }
    if (selection.effort === undefined) return true
    return (
      selection.effort.configId === catalog.current.effort?.configId &&
      catalog.effortOptions.some((option) => option.id === selection.effort?.value)
    )
  }
  if (selection.method !== 'model') return false
  return catalog.models.some((option) => option.id === selection.modelId)
}

function validateAcpCatalog(
  catalog: AcpNativeModelCatalog | AcpModelCatalog,
  context: z.RefinementCtx
): void {
  const modelIds = new Set<string>()
  for (const [index, option] of catalog.models.entries()) {
    if (modelIds.has(option.id)) {
      context.addIssue({
        code: 'custom',
        path: ['models', index, 'id'],
        message: 'ACP model IDs must be unique'
      })
    }
    modelIds.add(option.id)
  }
  const effortIds = new Set<string>()
  for (const [index, option] of catalog.effortOptions.entries()) {
    if (effortIds.has(option.id)) {
      context.addIssue({
        code: 'custom',
        path: ['effortOptions', index, 'id'],
        message: 'ACP effort IDs must be unique'
      })
    }
    effortIds.add(option.id)
  }
  if (
    'selection' in catalog &&
    !catalog.selectionStale &&
    !acpModelSelectionAvailable(catalog, catalog.selection)
  ) {
    context.addIssue({
      code: 'custom',
      path: ['selection'],
      message: 'An available ACP selection must be advertised'
    })
  }
}

/** Provider-neutral capabilities returned by prompt-free native session discovery. */
export const acpNativeModelCatalogSchema = z
  .discriminatedUnion('method', [
    acpConfigNativeModelCatalogSchema,
    acpLegacyNativeModelCatalogSchema
  ])
  .superRefine(validateAcpCatalog)
export type AcpNativeModelCatalog = z.infer<typeof acpNativeModelCatalogSchema>

/** Renderer-safe catalog: native current state plus the effective or stale saved selection. */
export const acpModelCatalogSchema = z
  .discriminatedUnion('method', [
    acpConfigNativeModelCatalogSchema.extend({
      selection: acpConfigModelSelectionSchema,
      selectionStale: z.boolean()
    }),
    acpLegacyNativeModelCatalogSchema.extend({
      selection: acpLegacyModelSelectionSchema,
      selectionStale: z.boolean()
    })
  ])
  .superRefine(validateAcpCatalog)
export type AcpModelCatalog = z.infer<typeof acpModelCatalogSchema>

export function acpModelSelectionId(selection: AcpModelSelection): string {
  return selection.method === 'config' ? selection.model.value : selection.modelId
}

export function snapshotAcpModelSelection(selection: AcpModelSelection): AcpModelSelection {
  const parsed = acpModelSelectionSchema.parse(selection)
  if (parsed.method === 'model') return Object.freeze({ method: 'model', modelId: parsed.modelId })
  return Object.freeze({
    method: 'config',
    model: Object.freeze({ ...parsed.model }),
    ...(parsed.effort === undefined ? {} : { effort: Object.freeze({ ...parsed.effort }) })
  })
}

export const HARNESS_IDENTITIES = [
  'pi',
  'acp:opencode',
  'acp:codex',
  'acp:claude-code',
  'acp:antigravity'
] as const
export const harnessIdentitySchema = z.enum(HARNESS_IDENTITIES)
export type HarnessIdentity = z.infer<typeof harnessIdentitySchema>

export function harnessIdentity(selection: HarnessSelection): HarnessIdentity {
  const parsed = harnessSelectionSchema.parse(selection)
  return parsed.type === 'pi' ? 'pi' : `acp:${parsed.agent}`
}

export function harnessSelectionFromIdentity(identity: HarnessIdentity): HarnessSelection {
  const parsed = harnessIdentitySchema.parse(identity)
  if (parsed === 'pi') return { type: 'pi' }
  return { type: 'acp', agent: acpAgentIdSchema.parse(parsed.slice('acp:'.length)) }
}

export function parseHarnessIdentity(value: unknown): HarnessSelection {
  return harnessSelectionFromIdentity(harnessIdentitySchema.parse(value))
}

export const ACP_UNAVAILABLE_REASONS = [
  'not_installed',
  'not_authenticated',
  'unsupported_platform',
  'launch_failed',
  'configuration_invalid'
] as const
export const acpUnavailableReasonSchema = z.enum(ACP_UNAVAILABLE_REASONS)
export type AcpUnavailableReason = z.infer<typeof acpUnavailableReasonSchema>

export const harnessAvailabilitySchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('available') }).strict(),
  z.object({ status: z.literal('unavailable'), reason: acpUnavailableReasonSchema }).strict()
])
export const acpAgentAvailabilitySchema = harnessAvailabilitySchema
export type HarnessAvailability = z.infer<typeof harnessAvailabilitySchema>
export type AcpAgentAvailability = HarnessAvailability

export const acpAgentStatusSchema = z
  .object({
    agent: acpAgentIdSchema,
    availability: acpAgentAvailabilitySchema
  })
  .strict()
export type AcpAgentStatus = z.infer<typeof acpAgentStatusSchema>

function refineUniqueAcpAgents(statuses: AcpAgentStatus[], context: z.RefinementCtx): void {
  const seen = new Set<AcpAgentId>()
  for (const [index, status] of statuses.entries()) {
    if (seen.has(status.agent)) {
      context.addIssue({
        code: 'custom',
        path: [index, 'agent'],
        message: 'ACP agent statuses must name each agent at most once'
      })
      continue
    }
    seen.add(status.agent)
  }
}

export const acpAgentStatusesSchema = z
  .array(acpAgentStatusSchema)
  .max(ACP_AGENT_IDS.length)
  .superRefine(refineUniqueAcpAgents)
export type AcpAgentStatuses = z.infer<typeof acpAgentStatusesSchema>

/** Complete status projection for the picker: exactly one entry per ACP agent. */
export const acpHarnessStatusProjectionSchema = z
  .object({
    agents: z
      .array(acpAgentStatusSchema)
      .length(ACP_AGENT_IDS.length)
      .superRefine(refineUniqueAcpAgents)
  })
  .strict()
export type AcpHarnessStatusProjection = z.infer<typeof acpHarnessStatusProjectionSchema>

export function harnessSelectionLabel(selection: HarnessSelection): string {
  const parsed = harnessSelectionSchema.parse(selection)
  return parsed.type === 'pi' ? HARNESS_LABELS.pi : HARNESS_LABELS[parsed.agent]
}

export const harnessPickerOptionSchema = z
  .object({
    selection: harnessSelectionSchema,
    label: z.string().trim().min(1).max(64),
    availability: harnessAvailabilitySchema
  })
  .strict()
  .superRefine((option, context) => {
    if (option.label !== harnessSelectionLabel(option.selection)) {
      context.addIssue({
        code: 'custom',
        path: ['label'],
        message: 'Harness picker labels are fixed'
      })
    }
    if (option.selection.type === 'pi' && option.availability.status !== 'available') {
      context.addIssue({
        code: 'custom',
        path: ['availability'],
        message: 'The Pi harness is always available'
      })
    }
  })
export type HarnessPickerOption = z.infer<typeof harnessPickerOptionSchema>

export const harnessPickerOptionsSchema = z
  .array(harnessPickerOptionSchema)
  .length(ACP_AGENT_IDS.length + 1)
  .superRefine((options, context) => {
    const seen = new Set<HarnessIdentity>()
    for (const [index, option] of options.entries()) {
      const identity = harnessIdentity(option.selection)
      if (seen.has(identity)) {
        context.addIssue({
          code: 'custom',
          path: [index, 'selection'],
          message: 'Harness picker options must be unique'
        })
      }
      seen.add(identity)
    }
  })
export type HarnessPickerOptions = z.infer<typeof harnessPickerOptionsSchema>

export function buildHarnessPickerOptions(
  projection: AcpHarnessStatusProjection
): HarnessPickerOptions {
  const parsed = acpHarnessStatusProjectionSchema.parse(projection)
  const availabilityByAgent = new Map(
    parsed.agents.map((status) => [status.agent, status.availability] as const)
  )
  const options: HarnessPickerOption[] = [
    {
      selection: { type: 'pi' },
      label: PI_HARNESS_LABEL,
      availability: { status: 'available' }
    }
  ]
  for (const agent of ACP_AGENT_IDS) {
    const availability = availabilityByAgent.get(agent)
    if (availability === undefined) {
      throw new Error(`Missing ACP agent status for ${agent}`)
    }
    options.push({
      selection: { type: 'acp', agent },
      label: ACP_AGENT_LABELS[agent],
      availability
    })
  }
  return options
}
