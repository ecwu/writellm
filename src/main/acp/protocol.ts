import { z } from 'zod'
import { acpError } from './errors'
import type {
  AcpAgentInfo,
  AcpAvailableCommand,
  AcpClientUpdateCapabilities,
  AcpDisplayContent,
  AcpMcpCapabilities,
  AcpPlanEntry,
  AcpPlanUpdateContent,
  AcpPromptCapabilities,
  AcpStopReason,
  AcpToolCallEvent,
  AcpToolCallLocation,
  AcpToolCallStatus,
  AcpTurnEvent
} from './types'

const identifierSchema = z.string().min(1).max(1_024)
const toolCallStatusSchema = z.enum(['pending', 'in_progress', 'completed', 'failed'])

const MAX_TEXT = 1_048_576
const MAX_TITLE = 4_096
const MAX_PATH = 4_096
const MAX_DESCRIPTION = 16_384
const MAX_TOOL_NAME = 256
const MAX_PLAN_ENTRIES = 128
const MAX_PLANS = 64
const MAX_TOOL_CALLS = 256
const MAX_DISPLAY_BLOCKS = 64
const MAX_TOOL_LOCATIONS = 64
const MAX_AVAILABLE_COMMANDS = 1_024
const MAX_SESSION_MODELS = 1_024

const planEntrySchema = z
  .object({
    content: z.string().min(1).max(65_536),
    priority: z.enum(['high', 'medium', 'low']),
    status: z.enum(['pending', 'in_progress', 'completed'])
  })
  .passthrough()

const sessionModeSchema = z
  .object({
    currentModeId: identifierSchema,
    availableModes: z
      .array(
        z
          .object({
            id: identifierSchema,
            name: z.string().max(1_024),
            description: z.string().max(MAX_DESCRIPTION).nullish()
          })
          .passthrough()
      )
      .max(128)
  })
  .passthrough()

const selectValueSchema = z
  .object({ value: identifierSchema, name: z.string().max(1_024) })
  .passthrough()
const selectValuesSchema = z.array(
  z.union([
    selectValueSchema,
    z
      .object({
        group: identifierSchema,
        name: z.string().max(1_024),
        options: z.array(selectValueSchema).max(1_024)
      })
      .passthrough()
  ])
)

const unknownConfigOptionSchema = z
  .object({
    type: z
      .string()
      .min(1)
      .max(128)
      .refine((type) => type !== 'select' && type !== 'boolean'),
    id: identifierSchema.optional(),
    name: z.string().max(1_024).optional(),
    description: z.string().max(MAX_DESCRIPTION).nullish(),
    category: z.string().max(128).nullish(),
    currentValue: z.unknown().optional()
  })
  .passthrough()

const configOptionSchema = z.union([
  z
    .object({
      type: z.literal('select'),
      id: identifierSchema,
      name: z.string().max(1_024),
      description: z.string().max(MAX_DESCRIPTION).nullish(),
      category: z.string().max(128).nullish(),
      currentValue: identifierSchema,
      options: selectValuesSchema
    })
    .passthrough(),
  z
    .object({
      type: z.literal('boolean'),
      id: identifierSchema,
      name: z.string().max(1_024),
      description: z.string().max(MAX_DESCRIPTION).nullish(),
      category: z.string().max(128).nullish(),
      currentValue: z.boolean()
    })
    .passthrough(),
  unknownConfigOptionSchema
])

const availableCommandSchema = z
  .object({
    name: z.string().min(1).max(256),
    description: z.string().max(MAX_DESCRIPTION),
    input: z
      .object({ hint: z.string().min(1).max(MAX_DESCRIPTION) })
      .passthrough()
      .nullish()
  })
  .passthrough()

const sessionModelInfoSchema = z
  .object({
    modelId: identifierSchema,
    name: z.string().min(1).max(1_024),
    description: z.string().max(MAX_DESCRIPTION).nullish()
  })
  .passthrough()

const sessionModelsSchema = z
  .object({
    currentModelId: identifierSchema,
    availableModels: z.array(sessionModelInfoSchema).max(MAX_SESSION_MODELS)
  })
  .passthrough()

const sessionSetupSchema = z
  .object({
    sessionId: identifierSchema.optional(),
    modes: sessionModeSchema.nullish(),
    configOptions: z.array(configOptionSchema).max(128).nullish(),
    models: sessionModelsSchema.nullish(),
    availableCommands: z.array(availableCommandSchema).max(MAX_AVAILABLE_COMMANDS).nullish()
  })
  .passthrough()

const implementationSchema = z
  .object({
    name: z.string().min(1).max(256),
    title: z.string().max(256).nullish(),
    version: z.string().max(128).optional()
  })
  .passthrough()

const capabilityMarkerSchema = z.object({}).passthrough().nullish()

const agentSessionCapabilitiesSchema = z
  .object({
    resume: capabilityMarkerSchema,
    close: capabilityMarkerSchema,
    systemPrompt: z
      .object({
        mode: z.object({ override: capabilityMarkerSchema }).passthrough().nullish()
      })
      .passthrough()
      .nullish()
  })
  .passthrough()
  .optional()

const initializeResponseSchema = z
  .object({
    protocolVersion: z.number().int(),
    agentCapabilities: z
      .object({
        loadSession: z.boolean().optional(),
        promptCapabilities: z
          .object({
            image: z.boolean().optional(),
            audio: z.boolean().optional(),
            embeddedContext: z.boolean().optional()
          })
          .passthrough()
          .optional(),
        mcpCapabilities: z
          .object({
            http: z.boolean().optional(),
            sse: z.boolean().optional(),
            acp: z.boolean().optional()
          })
          .passthrough()
          .optional(),
        sessionCapabilities: agentSessionCapabilitiesSchema
      })
      .passthrough()
      .optional(),
    agentInfo: implementationSchema.optional(),
    authMethods: z
      .array(z.object({ id: identifierSchema }).passthrough())
      .max(64)
      .optional()
  })
  .passthrough()

const promptResponseSchema = z
  .object({
    stopReason: z.enum(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled'])
  })
  .passthrough()

export interface AcpInitializeResult {
  protocolVersion: 1
  loadSession: boolean
  systemPrompt: boolean
  systemPromptOverride: boolean
  resume: boolean
  close: boolean
  promptCapabilities: AcpPromptCapabilities
  mcpCapabilities: AcpMcpCapabilities
  mcpOverAcp: boolean
  agentInfo?: AcpAgentInfo
}

export type AcpSessionSetup = z.infer<typeof sessionSetupSchema> & { sessionId: string }

export type AcpConfigOption = z.infer<typeof configOptionSchema>

export type AcpSelectConfigOption = Extract<AcpConfigOption, { type: 'select' }>

function isSelectConfigOption(option: AcpConfigOption): option is AcpSelectConfigOption {
  return option.type === 'select'
}

export type AcpSafeModeSelection =
  | {
      method: 'config'
      configId: string
      currentValue: string
      value: string
      needsChange: boolean
    }
  | {
      method: 'mode'
      currentValue: string
      value: string
      needsChange: boolean
    }

function invalidProtocol(details: unknown): never {
  throw acpError('ACP_PROTOCOL_ERROR', details)
}

export function parseInitializeResult(value: unknown): AcpInitializeResult {
  const parsed = initializeResponseSchema.safeParse(value)
  if (!parsed.success) return invalidProtocol(parsed.error)
  if (parsed.data.protocolVersion !== 1) throw acpError('ACP_PROTOCOL_UNSUPPORTED')
  const capabilities = parsed.data.agentCapabilities
  const sessionCapabilities = capabilities?.sessionCapabilities
  const promptCapabilities = capabilities?.promptCapabilities
  const mcpCapabilities = capabilities?.mcpCapabilities
  const agentInfo = parsed.data.agentInfo
  return {
    protocolVersion: 1,
    loadSession: capabilities?.loadSession === true,
    systemPrompt: sessionCapabilities?.systemPrompt != null,
    systemPromptOverride: sessionCapabilities?.systemPrompt?.mode?.override != null,
    resume: sessionCapabilities?.resume != null,
    close: sessionCapabilities?.close != null,
    promptCapabilities: {
      image: promptCapabilities?.image === true,
      audio: promptCapabilities?.audio === true,
      embeddedContext: promptCapabilities?.embeddedContext === true
    },
    mcpCapabilities: {
      stdio: true,
      http: mcpCapabilities?.http === true,
      sse: mcpCapabilities?.sse === true,
      acp: mcpCapabilities?.acp === true
    },
    mcpOverAcp: mcpCapabilities?.acp === true,
    ...(agentInfo === undefined
      ? {}
      : {
          agentInfo: {
            name: agentInfo.name,
            ...(agentInfo.title == null ? {} : { title: agentInfo.title }),
            ...(agentInfo.version === undefined ? {} : { version: agentInfo.version })
          }
        })
  }
}

export function parseSessionSetup(value: unknown, resumedSessionId?: string): AcpSessionSetup {
  const parsed = sessionSetupSchema.safeParse(value)
  if (!parsed.success) return invalidProtocol(parsed.error)
  const sessionId = parsed.data.sessionId ?? resumedSessionId
  if (sessionId === undefined) return invalidProtocol('Missing ACP session ID')
  if (resumedSessionId !== undefined && sessionId !== resumedSessionId) {
    return invalidProtocol('ACP session identity mismatch')
  }
  return { ...parsed.data, sessionId }
}

export function parseSetConfigOptionsResult(value: unknown): AcpConfigOption[] {
  const parsed = z
    .object({ configOptions: z.array(configOptionSchema).max(128) })
    .passthrough()
    .safeParse(value)
  if (!parsed.success) return invalidProtocol(parsed.error)
  return parsed.data.configOptions
}

export function parsePromptResult(value: unknown): { stopReason: AcpStopReason } {
  const parsed = promptResponseSchema.safeParse(value)
  if (!parsed.success) return invalidProtocol(parsed.error)
  return parsed.data
}

function modeConfigOption(configOptions: AcpConfigOption[] | null | undefined) {
  return configOptions?.find(
    (option): option is AcpSelectConfigOption =>
      isSelectConfigOption(option) && (option.id === 'mode' || option.category === 'mode')
  )
}

function configValues(option: AcpSelectConfigOption): string[] {
  const values: string[] = []
  for (const entry of option.options) {
    if ('value' in entry && typeof entry.value === 'string') {
      values.push(entry.value)
      continue
    }
    if ('options' in entry && Array.isArray(entry.options)) {
      for (const value of entry.options) {
        if (typeof value.value === 'string') values.push(value.value)
      }
    }
  }
  return values
}

export function selectSafeMode(
  setup: Pick<AcpSessionSetup, 'modes' | 'configOptions'>,
  preferredModeIds: readonly string[]
): AcpSafeModeSelection | null {
  const config = modeConfigOption(setup.configOptions)
  if (config !== undefined) {
    const available = new Set(configValues(config))
    const value =
      preferredModeIds.includes(config.currentValue) && available.has(config.currentValue)
        ? config.currentValue
        : preferredModeIds.find((candidate) => available.has(candidate))
    if (value === undefined) return null
    return {
      method: 'config',
      configId: config.id,
      currentValue: config.currentValue,
      value,
      needsChange: config.currentValue !== value
    }
  }
  if (setup.modes != null) {
    const available = new Set(setup.modes.availableModes.map((mode) => mode.id))
    const value =
      preferredModeIds.includes(setup.modes.currentModeId) &&
      available.has(setup.modes.currentModeId)
        ? setup.modes.currentModeId
        : preferredModeIds.find((candidate) => available.has(candidate))
    if (value === undefined) return null
    return {
      method: 'mode',
      currentValue: setup.modes.currentModeId,
      value,
      needsChange: setup.modes.currentModeId !== value
    }
  }
  return null
}

export function assertCurrentModeSafe(
  setup: Pick<AcpSessionSetup, 'modes' | 'configOptions'>,
  preferredModeIds: readonly string[]
): void {
  if (preferredModeIds.length === 0) return
  const selection = selectSafeMode(setup, preferredModeIds)
  if (selection === null || selection.currentValue !== selection.value) {
    throw acpError('ACP_SAFE_MODE_UNAVAILABLE')
  }
}

const sessionNotificationSchema = z
  .object({ sessionId: identifierSchema, update: z.record(z.string(), z.unknown()) })
  .passthrough()

const planSchema = z
  .object({ entries: z.array(planEntrySchema).max(MAX_PLAN_ENTRIES) })
  .passthrough()

const planUpdateContentSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('items'),
      planId: identifierSchema,
      entries: z.array(planEntrySchema).max(MAX_PLAN_ENTRIES)
    })
    .passthrough(),
  z
    .object({
      type: z.literal('markdown'),
      planId: identifierSchema,
      content: z.string().max(MAX_TEXT),
      path: z.string().min(1).max(MAX_PATH).nullish()
    })
    .passthrough()
])

const planUpdateSchema = z.object({ plan: planUpdateContentSchema }).passthrough()
const planRemovedSchema = z.object({ planId: identifierSchema }).passthrough()

const toolCallLocationSchema = z
  .object({
    path: z.string().min(1).max(MAX_PATH),
    line: z.number().int().positive().max(4_294_967_295).nullish()
  })
  .passthrough()

const toolCallSchema = z
  .object({
    toolCallId: identifierSchema,
    title: z.string().max(MAX_TITLE),
    name: z.string().min(1).max(MAX_TOOL_NAME).nullish(),
    kind: z.string().min(1).max(128).nullish(),
    status: toolCallStatusSchema.optional(),
    content: z.unknown().optional(),
    locations: z.unknown().optional()
  })
  .passthrough()

const toolCallUpdateSchema = z
  .object({
    toolCallId: identifierSchema,
    title: z.string().max(MAX_TITLE).nullish(),
    name: z.string().min(1).max(MAX_TOOL_NAME).nullish(),
    kind: z.string().min(1).max(128).nullish(),
    status: toolCallStatusSchema.nullish(),
    content: z.unknown().nullish(),
    locations: z.unknown().nullish()
  })
  .passthrough()

const usageUpdateSchema = z
  .object({
    used: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    cost: z
      .object({
        amount: z.number().finite().nonnegative(),
        currency: z.string().min(1).max(32)
      })
      .passthrough()
      .nullish()
  })
  .passthrough()

const sessionInfoUpdateSchema = z
  .object({
    title: z.string().max(MAX_TITLE).nullish(),
    updatedAt: z.string().max(64).nullish()
  })
  .passthrough()

const noticeUpdateSchema = z
  .object({
    severity: z.string().min(1).max(64),
    title: z.string().min(1).max(MAX_TITLE),
    description: z.string().max(MAX_DESCRIPTION).nullish()
  })
  .passthrough()

const compactionUpdateSchema = z
  .object({
    compactionId: identifierSchema,
    status: z.string().min(1).max(64),
    summary: z.array(z.unknown()).max(MAX_DISPLAY_BLOCKS).nullish(),
    error: z.string().max(MAX_DESCRIPTION).nullish()
  })
  .passthrough()

const compactionSummaryChunkSchema = z
  .object({ compactionId: identifierSchema, content: z.unknown() })
  .passthrough()

const subagentStateSchema = z
  .object({
    state: z.string().min(1).max(64),
    stopReason: z.string().min(1).max(64).nullish()
  })
  .passthrough()

const subagentUpdateSchema = z
  .object({
    sessionId: identifierSchema,
    title: z.string().max(MAX_TITLE).nullish(),
    description: z.string().max(MAX_DESCRIPTION).nullish(),
    cwd: z.string().min(1).max(MAX_PATH).nullish(),
    state: subagentStateSchema.nullish()
  })
  .passthrough()

const sessionMessageSchema = z
  .object({
    messageId: identifierSchema,
    senderSessionId: identifierSchema.nullish(),
    recipientSessionId: identifierSchema.nullish(),
    senderMessageId: identifierSchema.nullish(),
    recipientMessageId: identifierSchema.nullish(),
    content: z.array(z.unknown()).max(MAX_DISPLAY_BLOCKS).nullish()
  })
  .passthrough()

const sessionMessageChunkSchema = z
  .object({ messageId: identifierSchema, content: z.unknown() })
  .passthrough()

function objectType(value: unknown): string | undefined {
  const parsed = z
    .object({ type: z.string().min(1).max(64) })
    .passthrough()
    .safeParse(value)
  if (!parsed.success) return invalidProtocol(parsed.error)
  return parsed.data.type
}

function displayContentBlock(value: unknown): AcpDisplayContent | undefined {
  const type = objectType(value)
  if (type !== 'text') return undefined
  const parsed = z
    .object({ text: z.string().max(MAX_TEXT) })
    .passthrough()
    .safeParse(value)
  if (!parsed.success) return invalidProtocol(parsed.error)
  return { type: 'text', text: parsed.data.text }
}

function displayToolCallContent(value: unknown, subagents: boolean): AcpDisplayContent | undefined {
  const type = objectType(value)
  switch (type) {
    case 'content': {
      const parsed = z.object({ content: z.unknown() }).passthrough().safeParse(value)
      if (!parsed.success) return invalidProtocol(parsed.error)
      return displayContentBlock(parsed.data.content)
    }
    case 'diff': {
      const parsed = z
        .object({
          path: z.string().min(1).max(MAX_PATH),
          oldText: z.string().max(MAX_TEXT).nullish(),
          newText: z.string().max(MAX_TEXT)
        })
        .passthrough()
        .safeParse(value)
      if (!parsed.success) return invalidProtocol(parsed.error)
      return {
        type: 'diff',
        path: parsed.data.path,
        newText: parsed.data.newText,
        ...(parsed.data.oldText === undefined ? {} : { oldText: parsed.data.oldText })
      }
    }
    case 'terminal': {
      const parsed = z.object({ terminalId: identifierSchema }).passthrough().safeParse(value)
      if (!parsed.success) return invalidProtocol(parsed.error)
      return { type: 'terminal', terminalId: parsed.data.terminalId }
    }
    case 'session': {
      if (!subagents) return invalidProtocol('ACP agent used an unadvertised capability')
      const parsed = z.object({ sessionId: identifierSchema }).passthrough().safeParse(value)
      if (!parsed.success) return invalidProtocol(parsed.error)
      return { type: 'session', sessionId: parsed.data.sessionId }
    }
    default:
      return undefined
  }
}

function displayContentBlocks(value: unknown): AcpDisplayContent[] {
  const parsed = z.array(z.unknown()).max(MAX_DISPLAY_BLOCKS).safeParse(value)
  if (!parsed.success) return invalidProtocol(parsed.error)
  const blocks: AcpDisplayContent[] = []
  for (const block of parsed.data) {
    const display = displayContentBlock(block)
    if (display !== undefined) blocks.push(display)
  }
  return blocks
}

function displayToolCallContents(value: unknown, subagents: boolean): AcpDisplayContent[] {
  const parsed = z.array(z.unknown()).max(MAX_DISPLAY_BLOCKS).safeParse(value)
  if (!parsed.success) return invalidProtocol(parsed.error)
  const blocks: AcpDisplayContent[] = []
  for (const block of parsed.data) {
    const display = displayToolCallContent(block, subagents)
    if (display !== undefined) blocks.push(display)
  }
  return blocks
}

function toolCallLocations(value: unknown): AcpToolCallLocation[] {
  const parsed = z.array(toolCallLocationSchema).max(MAX_TOOL_LOCATIONS).safeParse(value)
  if (!parsed.success) return invalidProtocol(parsed.error)
  return parsed.data.map((location) => ({
    path: location.path,
    ...(location.line == null ? {} : { line: location.line })
  }))
}

function availableCommands(value: readonly z.infer<typeof availableCommandSchema>[]) {
  return value.map((command): AcpAvailableCommand => {
    return {
      name: command.name,
      description: command.description,
      ...(command.input == null ? {} : { input: { hint: command.input.hint } })
    }
  })
}

function parsePlanUpdateContent(value: unknown): AcpPlanUpdateContent {
  const parsed = planUpdateContentSchema.safeParse(value)
  if (!parsed.success) return invalidProtocol(parsed.error)
  if (parsed.data.type === 'items') {
    return {
      type: 'items',
      planId: parsed.data.planId,
      entries: parsed.data.entries
    }
  }
  return {
    type: 'markdown',
    planId: parsed.data.planId,
    content: parsed.data.content,
    ...(parsed.data.path === undefined ? {} : { path: parsed.data.path })
  }
}

interface ToolState {
  title: string
  kind?: string
  name?: string
  status: AcpToolCallStatus
}

function toolCallEvent(
  toolCallId: string,
  state: ToolState,
  content: AcpDisplayContent[] | undefined,
  locations: AcpToolCallLocation[] | undefined
): AcpToolCallEvent {
  return {
    type: 'tool_call',
    toolCallId,
    title: state.title,
    status: state.status,
    ...(state.kind === undefined ? {} : { kind: state.kind }),
    ...(state.name === undefined ? {} : { name: state.name }),
    ...(content === undefined ? {} : { content }),
    ...(locations === undefined ? {} : { locations })
  }
}

export class AcpUpdateNormalizer {
  readonly #tools = new Map<string, ToolState>()
  readonly #planIds = new Set<string>()
  readonly #preferredModeIds: readonly string[]
  readonly #advertised: Required<AcpClientUpdateCapabilities>

  /**
   * @param preferredModeIds safe-mode IDs required by the selected harness profile
   * @param advertised client update capabilities that were sent during `initialize`
   */
  constructor(preferredModeIds: readonly string[], advertised: AcpClientUpdateCapabilities = {}) {
    this.#preferredModeIds = preferredModeIds
    this.#advertised = {
      plan: advertised.plan === true,
      notices: advertised.notices === true,
      compaction: advertised.compaction === true,
      subagents: advertised.subagents === true
    }
  }

  #requireAdvertised(enabled: boolean): void {
    if (!enabled) invalidProtocol('ACP agent used an unadvertised capability')
  }

  normalize(params: unknown, expectedSessionId: string): AcpTurnEvent | undefined {
    const notification = sessionNotificationSchema.safeParse(params)
    if (!notification.success) return invalidProtocol(notification.error)
    if (notification.data.sessionId !== expectedSessionId) {
      return invalidProtocol('ACP update session identity mismatch')
    }
    const update = notification.data.update
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const content = z
          .object({
            content: z.object({ type: z.string().min(1).max(64) }).passthrough(),
            messageId: identifierSchema.nullish()
          })
          .passthrough()
          .safeParse(update)
        if (!content.success) return invalidProtocol(content.error)
        if (content.data.content.type !== 'text') return undefined
        const text = z
          .object({ text: z.string().max(MAX_TEXT) })
          .passthrough()
          .safeParse(content.data.content)
        if (!text.success) return invalidProtocol(text.error)
        const messageId = content.data.messageId == null ? undefined : content.data.messageId
        return {
          type: update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thought',
          text: text.data.text,
          ...(messageId === undefined ? {} : { messageId })
        }
      }
      case 'tool_call': {
        const call = toolCallSchema.safeParse(update)
        if (!call.success) return invalidProtocol(call.error)
        if (this.#tools.size >= MAX_TOOL_CALLS && !this.#tools.has(call.data.toolCallId)) {
          return invalidProtocol('ACP tool-call capacity exceeded')
        }
        const state: ToolState = {
          title: call.data.title,
          status: call.data.status ?? 'pending',
          ...(call.data.kind == null ? {} : { kind: call.data.kind }),
          ...(call.data.name == null ? {} : { name: call.data.name })
        }
        this.#tools.set(call.data.toolCallId, state)
        const content =
          call.data.content === undefined
            ? undefined
            : displayToolCallContents(call.data.content, this.#advertised.subagents)
        const locations =
          call.data.locations === undefined ? undefined : toolCallLocations(call.data.locations)
        return toolCallEvent(call.data.toolCallId, state, content, locations)
      }
      case 'tool_call_update': {
        const call = toolCallUpdateSchema.safeParse(update)
        if (!call.success) return invalidProtocol(call.error)
        const previous = this.#tools.get(call.data.toolCallId)
        // Some agents suppress the initial report during replay or send a final
        // update after cancellation. Never fail the turn for an unseen tool ID.
        if (previous === undefined) return undefined
        const hasChange =
          call.data.title != null ||
          call.data.kind != null ||
          call.data.status != null ||
          call.data.name != null ||
          call.data.content !== undefined ||
          call.data.locations !== undefined
        if (!hasChange) return undefined
        const state: ToolState = {
          title: call.data.title ?? previous.title,
          status: call.data.status ?? previous.status,
          kind: call.data.kind === null ? previous.kind : (call.data.kind ?? previous.kind),
          name: call.data.name === null ? previous.name : (call.data.name ?? previous.name)
        }
        this.#tools.set(call.data.toolCallId, state)
        const content =
          call.data.content === undefined
            ? undefined
            : call.data.content === null
              ? []
              : displayToolCallContents(call.data.content, this.#advertised.subagents)
        const locations =
          call.data.locations === undefined
            ? undefined
            : call.data.locations === null
              ? []
              : toolCallLocations(call.data.locations)
        return toolCallEvent(call.data.toolCallId, state, content, locations)
      }
      case 'plan': {
        const plan = planSchema.safeParse(update)
        if (!plan.success) return invalidProtocol(plan.error)
        return { type: 'plan', entries: plan.data.entries as AcpPlanEntry[] }
      }
      case 'plan_update': {
        this.#requireAdvertised(this.#advertised.plan)
        const parsed = planUpdateSchema.safeParse(update)
        if (!parsed.success) return invalidProtocol(parsed.error)
        const plan = parsePlanUpdateContent(parsed.data.plan)
        if (!this.#planIds.has(plan.planId) && this.#planIds.size >= MAX_PLANS) {
          return invalidProtocol('ACP plan capacity exceeded')
        }
        this.#planIds.add(plan.planId)
        return { type: 'plan_update', plan }
      }
      case 'plan_removed': {
        this.#requireAdvertised(this.#advertised.plan)
        const parsed = planRemovedSchema.safeParse(update)
        if (!parsed.success) return invalidProtocol(parsed.error)
        if (!this.#planIds.has(parsed.data.planId)) return undefined
        this.#planIds.delete(parsed.data.planId)
        return { type: 'plan_removed', planId: parsed.data.planId }
      }
      case 'current_mode_update': {
        const mode = z.object({ currentModeId: identifierSchema }).passthrough().safeParse(update)
        if (!mode.success) return invalidProtocol(mode.error)
        if (this.#preferredModeIds.length === 0) return undefined
        if (!this.#preferredModeIds.includes(mode.data.currentModeId)) {
          throw acpError('ACP_SAFE_MODE_UNAVAILABLE')
        }
        return undefined
      }
      case 'config_option_update': {
        const config = z
          .object({ configOptions: z.array(configOptionSchema).max(128) })
          .passthrough()
          .safeParse(update)
        if (!config.success) return invalidProtocol(config.error)
        if (
          this.#preferredModeIds.length > 0 &&
          modeConfigOption(config.data.configOptions) !== undefined
        ) {
          assertCurrentModeSafe(
            { configOptions: config.data.configOptions, modes: undefined },
            this.#preferredModeIds
          )
        }
        return undefined
      }
      case 'available_commands_update': {
        const parsed = z
          .object({
            availableCommands: z.array(availableCommandSchema).max(MAX_AVAILABLE_COMMANDS)
          })
          .passthrough()
          .safeParse(update)
        if (!parsed.success) return invalidProtocol(parsed.error)
        return {
          type: 'available_commands',
          commands: availableCommands(parsed.data.availableCommands)
        }
      }
      case 'session_info_update': {
        const parsed = sessionInfoUpdateSchema.safeParse(update)
        if (!parsed.success) return invalidProtocol(parsed.error)
        if (parsed.data.title === undefined && parsed.data.updatedAt === undefined) {
          return undefined
        }
        return {
          type: 'session_info',
          ...(parsed.data.title === undefined ? {} : { title: parsed.data.title }),
          ...(parsed.data.updatedAt === undefined ? {} : { updatedAt: parsed.data.updatedAt })
        }
      }
      case 'usage_update': {
        const parsed = usageUpdateSchema.safeParse(update)
        if (!parsed.success) return invalidProtocol(parsed.error)
        return {
          type: 'usage',
          used: parsed.data.used,
          size: parsed.data.size,
          ...(parsed.data.cost == null
            ? {}
            : {
                cost: {
                  amount: parsed.data.cost.amount,
                  currency: parsed.data.cost.currency
                }
              })
        }
      }
      case 'notice': {
        this.#requireAdvertised(this.#advertised.notices)
        const parsed = noticeUpdateSchema.safeParse(update)
        if (!parsed.success) return invalidProtocol(parsed.error)
        return {
          type: 'notice',
          severity: parsed.data.severity,
          title: parsed.data.title,
          ...(parsed.data.description === undefined ? {} : { description: parsed.data.description })
        }
      }
      case 'compaction_update': {
        this.#requireAdvertised(this.#advertised.compaction)
        const parsed = compactionUpdateSchema.safeParse(update)
        if (!parsed.success) return invalidProtocol(parsed.error)
        return {
          type: 'compaction',
          compactionId: parsed.data.compactionId,
          status: parsed.data.status,
          ...(parsed.data.summary === undefined
            ? {}
            : {
                summary:
                  parsed.data.summary === null ? null : displayContentBlocks(parsed.data.summary)
              }),
          ...(parsed.data.error === undefined ? {} : { error: parsed.data.error })
        }
      }
      case 'compaction_summary_chunk': {
        this.#requireAdvertised(this.#advertised.compaction)
        const parsed = compactionSummaryChunkSchema.safeParse(update)
        if (!parsed.success) return invalidProtocol(parsed.error)
        const content = displayContentBlock(parsed.data.content)
        if (content === undefined) return undefined
        return {
          type: 'compaction_summary',
          compactionId: parsed.data.compactionId,
          content
        }
      }
      case 'subagent_update': {
        this.#requireAdvertised(this.#advertised.subagents)
        const parsed = subagentUpdateSchema.safeParse(update)
        if (!parsed.success) return invalidProtocol(parsed.error)
        const state =
          parsed.data.state === undefined
            ? undefined
            : parsed.data.state === null
              ? null
              : {
                  state: parsed.data.state.state,
                  ...(parsed.data.state.stopReason === undefined
                    ? {}
                    : { stopReason: parsed.data.state.stopReason })
                }
        return {
          type: 'subagent',
          sessionId: parsed.data.sessionId,
          ...(parsed.data.title === undefined ? {} : { title: parsed.data.title }),
          ...(parsed.data.description === undefined
            ? {}
            : { description: parsed.data.description }),
          ...(parsed.data.cwd === undefined ? {} : { cwd: parsed.data.cwd }),
          ...(state === undefined ? {} : { state })
        }
      }
      case 'session_message': {
        this.#requireAdvertised(this.#advertised.subagents)
        const parsed = sessionMessageSchema.safeParse(update)
        if (!parsed.success) return invalidProtocol(parsed.error)
        return {
          type: 'session_message',
          messageId: parsed.data.messageId,
          ...(parsed.data.senderSessionId === undefined
            ? {}
            : { senderSessionId: parsed.data.senderSessionId }),
          ...(parsed.data.recipientSessionId === undefined
            ? {}
            : { recipientSessionId: parsed.data.recipientSessionId }),
          ...(parsed.data.senderMessageId === undefined
            ? {}
            : { senderMessageId: parsed.data.senderMessageId }),
          ...(parsed.data.recipientMessageId === undefined
            ? {}
            : { recipientMessageId: parsed.data.recipientMessageId }),
          ...(parsed.data.content === undefined
            ? {}
            : {
                content:
                  parsed.data.content === null ? null : displayContentBlocks(parsed.data.content)
              })
        }
      }
      case 'session_message_chunk': {
        this.#requireAdvertised(this.#advertised.subagents)
        const parsed = sessionMessageChunkSchema.safeParse(update)
        if (!parsed.success) return invalidProtocol(parsed.error)
        const content = displayContentBlock(parsed.data.content)
        if (content === undefined) return undefined
        return {
          type: 'session_message_chunk',
          messageId: parsed.data.messageId,
          content
        }
      }
      case 'user_message_chunk':
        return undefined
      default:
        if (typeof update.sessionUpdate === 'string' && update.sessionUpdate.startsWith('_')) {
          return undefined
        }
        return invalidProtocol('Unknown ACP session update')
    }
  }
}
