import { randomUUID } from 'node:crypto'
import type { Logger } from 'pino'
import { z } from 'zod'
import {
  agentEditorContextSchema,
  agentModelRequestIdSchema,
  agentRunIdSchema,
  agentSessionIdSchema,
  type AgentEditorContext
} from '../../shared/contracts/agent'
import {
  AGENT_TOOL_RESULT_BYTES,
  getWritingContextArgsSchema,
  writingContextResultSchema,
  type AgentReadToolName,
  type ReadCitationsResult,
  type ReadOutlineResult,
  type ReadSectionResult,
  type SearchKnowledgeResult,
  type SearchManuscriptResult,
  type WritingContextResult
} from '../../shared/contracts/agent-tools'
import { projectSessionIdSchema } from '../../shared/contracts/projects'
import type { ManuscriptService } from '../manuscript/manuscript-service'
import { AgentContextBuilder, type WritingSnapshot } from './context'
import { validateQuickActionSelection } from './quick-actions'
import type { AgentReadToolExecutor } from './read-tools'

/** Smallest optional projection budget that can still carry a useful manifest. */
export const ACP_CONTEXT_MIN_BYTES = 4_096

const MAX_ACTIVE_CAPTURES = 256
const MAX_CAPABILITY_TOMBSTONES = 512

/**
 * Identity of one Main-authorized Agent model request. The ACP transport
 * supplies these values; this adapter never derives or rewrites them.
 */
export const acpContextBindingSchema = z
  .object({
    projectSessionId: projectSessionIdSchema,
    agentSessionId: agentSessionIdSchema,
    agentRunId: agentRunIdSchema,
    modelRequestId: agentModelRequestIdSchema
  })
  .strict()
export type AcpContextBinding = z.infer<typeof acpContextBindingSchema>

export const acpContextProjectionSchema = getWritingContextArgsSchema
  .extend({
    maxBytes: z
      .number()
      .int()
      .min(ACP_CONTEXT_MIN_BYTES)
      .max(AGENT_TOOL_RESULT_BYTES)
      .default(AGENT_TOOL_RESULT_BYTES)
  })
  .strict()
export type AcpContextProjectionOptions = z.input<typeof acpContextProjectionSchema>

export type AcpContextErrorCode =
  | 'invalid_binding'
  | 'invalid_editor_context'
  | 'invalid_projection'
  | 'capability_mismatch'
  | 'invalid_capability'
  | 'superseded_capability'
  | 'expired_capability'
  | 'flush_unavailable'
  | 'flush_failed'
  | 'context_unavailable'
  | 'result_too_large'
  | 'read_unavailable'

export class AcpContextError extends Error {
  constructor(
    readonly code: AcpContextErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'AcpContextError'
  }
}

export interface AcpContextCapture {
  readonly capabilityId: string
  readonly binding: AcpContextBinding
  readonly snapshotId: string
  readonly observedAt: string
}

export interface AcpContextProjection {
  readonly capabilityId: string
  readonly snapshotId: string
  readonly observedAt: string
  readonly writingContext: WritingContextResult
  readonly bytes: number
}

/** Results are the existing read-tool contracts, not a parallel projection. */
export interface AcpContextReadResults {
  get_writing_context: WritingContextResult
  read_outline: ReadOutlineResult
  read_section: ReadSectionResult
  search_manuscript: SearchManuscriptResult
  search_knowledge: SearchKnowledgeResult
  read_citations: ReadCitationsResult
}

export interface AcpContextCaptureInput {
  binding: AcpContextBinding
  editorContext: AgentEditorContext
  /** Require the exact current text selection used by a quick action. */
  quickAction?: boolean
  /**
   * Persist the active editor section before the snapshot is captured. The
   * caller owns the flush dependency, so this never becomes a hidden write.
   */
  flushEditor?: boolean
}

interface ActiveCapture {
  readonly capabilityId: string
  readonly binding: AcpContextBinding
  readonly editorContext: AgentEditorContext
  readonly snapshot: WritingSnapshot
}

interface BoundedWritingContext {
  readonly writingContext: WritingContextResult
  readonly bytes: number
  readonly truncated: boolean
}

/**
 * Captures the same Main-authored writing snapshot used by Agent runs and
 * exposes it under a run-bound capability. This adapter owns no manuscript
 * queries, proposal writes, transport types, or provider access.
 */
export class AcpContextDelivery {
  readonly #context: AgentContextBuilder
  readonly #captures = new Map<string, ActiveCapture>()
  readonly #capturesByModelRequest = new Map<string, ActiveCapture>()
  readonly #tombstones = new Map<string, 'superseded' | 'expired'>()

  constructor(
    private readonly options: {
      projectSessionId: string
      manuscript: ManuscriptService
      /** Existing Main read tools, wired to the same project session. */
      readTools?: Pick<AgentReadToolExecutor, 'execute'>
      /** Existing Main editor flush, invoked only when capture requests it. */
      flushEditor?: (
        projectSessionId: string,
        affectedSectionIds: readonly string[]
      ) => Promise<void>
      log: Pick<Logger, 'info' | 'warn' | 'error'>
    }
  ) {
    this.#context = new AgentContextBuilder(options.manuscript)
  }

  /**
   * The ACP integration must call this only after Main authorizes the session,
   * run, and model request. The adapter then enforces binding consistency and
   * keeps the model request ID as the snapshot identity.
   */
  async capture(input: AcpContextCaptureInput): Promise<AcpContextCapture> {
    const binding = this.#parseBinding(input.binding)
    this.#assertProjectSession(binding)
    const editorContext = this.#parseEditorContext(input.editorContext)
    if (input.flushEditor === true) {
      await this.#flushActiveSection(binding, editorContext)
    }
    const snapshot = this.#captureSnapshot(binding, editorContext)
    this.#validateExactSelection(editorContext, input.quickAction === true)
    const capabilityId = randomUUID()
    this.#supersede(binding)
    const capture: ActiveCapture = {
      capabilityId,
      binding: Object.freeze({ ...binding }),
      editorContext: freezeEditorContext(editorContext),
      snapshot
    }
    this.#captures.set(capabilityId, capture)
    this.#capturesByModelRequest.set(binding.modelRequestId, capture)
    this.#evictCaptures()
    this.options.log.info(
      {
        event: 'agent.acp_context.captured',
        projectSessionId: binding.projectSessionId,
        agentSessionId: binding.agentSessionId,
        agentRunId: binding.agentRunId,
        modelRequestId: binding.modelRequestId,
        sectionId: editorContext.activeSectionId,
        selectedBlockCount: editorContext.selectedBlockIds.length,
        outlineSections: snapshot.workspace.sections.length,
        flushed: input.flushEditor === true
      },
      'Captured ACP editor context'
    )
    return {
      capabilityId,
      binding: capture.binding,
      snapshotId: snapshot.snapshotId,
      observedAt: snapshot.observedAt
    }
  }

  /** Deliver the bounded, snapshot-bound writing context manifest. */
  deliver(input: {
    capabilityId: string
    binding: AcpContextBinding
    projection?: AcpContextProjectionOptions
  }): AcpContextProjection {
    const capture = this.#requireCapability(input.capabilityId, input.binding)
    const projection = acpContextProjectionSchema.safeParse(input.projection ?? {})
    if (!projection.success) {
      this.options.log.warn(
        {
          event: 'agent.acp_context.projection_rejected',
          err: projection.error,
          ...safeBinding(capture.binding)
        },
        'Rejected an invalid ACP context projection'
      )
      throw new AcpContextError(
        'invalid_projection',
        'ACP context projection options are invalid',
        { cause: projection.error }
      )
    }
    const { maxBytes, ...args } = projection.data
    let writingContext: WritingContextResult
    try {
      writingContext = this.#context.getWritingContext(args, capture.snapshot)
    } catch (err) {
      this.options.log.error(
        {
          event: 'agent.acp_context.projection_failed',
          err,
          ...safeBinding(capture.binding)
        },
        'Failed to project the captured ACP writing context'
      )
      throw new AcpContextError(
        'context_unavailable',
        'The captured writing context could not be projected',
        { cause: err }
      )
    }
    const bounded = boundWritingContext(writingContext, maxBytes)
    if (bounded === null) {
      this.options.log.warn(
        {
          event: 'agent.acp_context.result_too_large',
          ...safeBinding(capture.binding),
          bytes: serializedBytes(writingContext),
          maxBytes
        },
        'ACP writing context exceeds the requested delivery budget'
      )
      throw new AcpContextError(
        'result_too_large',
        'The captured writing context exceeds the delivery byte limit'
      )
    }
    if (bounded.truncated) {
      this.options.log.info(
        {
          event: 'agent.acp_context.projection_truncated',
          ...safeBinding(capture.binding),
          outlineSections: writingContext.outline.length,
          deliveredOutlineSections: bounded.writingContext.outline.length,
          bytes: bounded.bytes,
          maxBytes
        },
        'Trimmed the ACP writing context outline to its delivery budget'
      )
    }
    return {
      capabilityId: capture.capabilityId,
      snapshotId: capture.snapshot.snapshotId,
      observedAt: capture.snapshot.observedAt,
      writingContext: bounded.writingContext,
      bytes: bounded.bytes
    }
  }

  /**
   * Run a Main-only operation with this capability's exact snapshot. The ACP
   * integration uses this to feed the reviewed writing-tool path instead of
   * capturing a second snapshot. The snapshot must never cross the transport.
   */
  async withSnapshot<TResult>(input: {
    capabilityId: string
    binding: AcpContextBinding
    operation: (
      snapshot: WritingSnapshot,
      editorContext: AgentEditorContext
    ) => TResult | Promise<TResult>
  }): Promise<TResult> {
    const capture = this.#requireCapability(input.capabilityId, input.binding)
    return input.operation(capture.snapshot, capture.editorContext)
  }

  /**
   * Execute an existing Main read tool against this capability's snapshot.
   * The read executor owns tool validation, snapshot reads, and result bounds.
   */
  async executeRead<TName extends AgentReadToolName>(input: {
    capabilityId: string
    binding: AcpContextBinding
    toolName: TName
    args: unknown
    signal: AbortSignal
  }): Promise<AcpContextReadResults[TName]> {
    const capture = this.#requireCapability(input.capabilityId, input.binding)
    const readTools = this.options.readTools
    if (readTools === undefined) {
      throw new AcpContextError(
        'read_unavailable',
        'Agent read tools are not available for this ACP context'
      )
    }
    return readTools.execute({
      toolName: input.toolName,
      args: input.args,
      editorContext: capture.editorContext,
      snapshot: capture.snapshot,
      signal: input.signal
    })
  }

  /** Release one capability. Returns false when it is already gone. */
  release(input: { capabilityId: string; binding: AcpContextBinding }): boolean {
    const binding = this.#parseBinding(input.binding)
    const capture = this.#captures.get(input.capabilityId)
    if (capture === undefined) return false
    if (!sameBinding(capture.binding, binding)) {
      this.#rejectMismatch(capture, binding)
    }
    this.#deleteCapture(capture, 'expired')
    this.options.log.info(
      { event: 'agent.acp_context.released', ...safeBinding(capture.binding) },
      'Released ACP editor context'
    )
    return true
  }

  /** Release every capability for a finished run. */
  releaseRun(agentRunId: string): number {
    let released = 0
    for (const capture of [...this.#captures.values()]) {
      if (capture.binding.agentRunId !== agentRunId) continue
      this.#deleteCapture(capture, 'expired')
      released += 1
    }
    if (released > 0) {
      this.options.log.info(
        { event: 'agent.acp_context.run_released', agentRunId, released },
        'Released ACP editor context for a completed run'
      )
    }
    return released
  }

  /** Release every capability owned by a closing project session. */
  revokeSession(projectSessionId: string): number {
    if (projectSessionId !== this.options.projectSessionId) return 0
    let released = 0
    for (const capture of [...this.#captures.values()]) {
      this.#deleteCapture(capture, 'expired')
      released += 1
    }
    if (released > 0) {
      this.options.log.info(
        { event: 'agent.acp_context.session_released', projectSessionId, released },
        'Released ACP editor context for a closed project session'
      )
    }
    return released
  }

  #parseBinding(raw: AcpContextBinding): AcpContextBinding {
    const parsed = acpContextBindingSchema.safeParse(raw)
    if (!parsed.success) {
      this.options.log.warn(
        {
          event: 'agent.acp_context.binding_rejected',
          err: parsed.error,
          reason: 'invalid_binding'
        },
        'Rejected an invalid ACP context binding'
      )
      throw new AcpContextError('invalid_binding', 'ACP context binding is invalid', {
        cause: parsed.error
      })
    }
    return parsed.data
  }

  #assertProjectSession(binding: AcpContextBinding): void {
    if (binding.projectSessionId !== this.options.projectSessionId) {
      this.options.log.warn(
        {
          event: 'agent.acp_context.binding_rejected',
          reason: 'capability_mismatch',
          ...safeBinding(binding)
        },
        'Rejected an ACP context binding for another project session'
      )
      throw new AcpContextError(
        'capability_mismatch',
        'ACP context binding does not match the active project session'
      )
    }
  }

  #parseEditorContext(raw: AgentEditorContext): AgentEditorContext {
    const parsed = agentEditorContextSchema.safeParse(raw)
    if (!parsed.success) {
      this.options.log.warn(
        { event: 'agent.acp_context.editor_context_rejected', err: parsed.error },
        'Rejected invalid ACP editor context'
      )
      throw new AcpContextError('invalid_editor_context', 'Editor context is invalid', {
        cause: parsed.error
      })
    }
    return parsed.data
  }

  async #flushActiveSection(
    binding: AcpContextBinding,
    editorContext: AgentEditorContext
  ): Promise<void> {
    const flushEditor = this.options.flushEditor
    if (flushEditor === undefined) {
      throw new AcpContextError(
        'flush_unavailable',
        'Editor flush is not available for this ACP context capture'
      )
    }
    const sectionIds = editorContext.activeSectionId === null ? [] : [editorContext.activeSectionId]
    try {
      await flushEditor(binding.projectSessionId, sectionIds)
    } catch (err) {
      this.options.log.error(
        {
          event: 'agent.acp_context.flush_failed',
          err,
          ...safeBinding(binding),
          sectionId: editorContext.activeSectionId
        },
        'Failed to flush the active editor before ACP context capture'
      )
      throw new AcpContextError(
        'flush_failed',
        'The active editor could not be flushed before context capture',
        { cause: err }
      )
    }
  }

  #captureSnapshot(binding: AcpContextBinding, editorContext: AgentEditorContext): WritingSnapshot {
    try {
      return this.#context.capture(binding.modelRequestId, editorContext)
    } catch (err) {
      this.options.log.error(
        { event: 'agent.acp_context.capture_failed', err, ...safeBinding(binding) },
        'Failed to capture authoritative ACP writing context'
      )
      throw new AcpContextError(
        'context_unavailable',
        'Authoritative writing context could not be captured',
        { cause: err }
      )
    }
  }

  #validateExactSelection(editorContext: AgentEditorContext, quickAction: boolean): void {
    if (!quickAction) return
    // Reuse the quick-action rule: an exact text selection must still match the
    // section revision, block order, and text in Main. Never rebind it silently.
    validateQuickActionSelection(this.options.manuscript, editorContext, this.options.log)
  }

  #requireCapability(capabilityId: string, rawBinding: AcpContextBinding): ActiveCapture {
    const binding = this.#parseBinding(rawBinding)
    const capture = this.#captures.get(capabilityId)
    if (capture === undefined) {
      const tombstone = this.#tombstones.get(capabilityId)
      this.options.log.warn(
        {
          event: 'agent.acp_context.capability_rejected',
          reason: tombstone ?? 'invalid_capability',
          ...safeBinding(binding)
        },
        'Rejected an inactive ACP context capability'
      )
      if (tombstone === 'superseded') {
        throw new AcpContextError(
          'superseded_capability',
          'ACP context capability was replaced by a newer snapshot'
        )
      }
      if (tombstone === 'expired') {
        throw new AcpContextError(
          'expired_capability',
          'ACP context capability is no longer active'
        )
      }
      throw new AcpContextError('invalid_capability', 'ACP context capability is unknown')
    }
    if (!sameBinding(capture.binding, binding)) {
      this.#rejectMismatch(capture, binding)
    }
    return capture
  }

  #rejectMismatch(capture: ActiveCapture, binding: AcpContextBinding): never {
    this.options.log.warn(
      {
        event: 'agent.acp_context.capability_rejected',
        reason: 'capability_mismatch',
        ...safeBinding(capture.binding),
        presentedAgentSessionId: binding.agentSessionId,
        presentedAgentRunId: binding.agentRunId,
        presentedModelRequestId: binding.modelRequestId
      },
      'Rejected an ACP context capability for another session or run'
    )
    throw new AcpContextError(
      'capability_mismatch',
      'ACP context capability does not match this session and run'
    )
  }

  #supersede(binding: AcpContextBinding): void {
    const previous = this.#capturesByModelRequest.get(binding.modelRequestId)
    if (previous === undefined) return
    if (
      previous.binding.agentSessionId !== binding.agentSessionId ||
      previous.binding.agentRunId !== binding.agentRunId
    ) {
      this.options.log.warn(
        {
          event: 'agent.acp_context.capture_rejected',
          reason: 'capability_mismatch',
          ...safeBinding(previous.binding),
          presentedAgentSessionId: binding.agentSessionId,
          presentedAgentRunId: binding.agentRunId
        },
        'Rejected an ACP context snapshot identity owned by another run'
      )
      throw new AcpContextError(
        'capability_mismatch',
        'ACP context snapshot identity belongs to another session or run'
      )
    }
    this.#deleteCapture(previous, 'superseded')
  }

  #deleteCapture(capture: ActiveCapture, reason: 'superseded' | 'expired'): void {
    this.#captures.delete(capture.capabilityId)
    if (this.#capturesByModelRequest.get(capture.binding.modelRequestId) === capture) {
      this.#capturesByModelRequest.delete(capture.binding.modelRequestId)
    }
    this.#tombstones.set(capture.capabilityId, reason)
    while (this.#tombstones.size > MAX_CAPABILITY_TOMBSTONES) {
      const oldest = this.#tombstones.keys().next().value
      if (oldest === undefined) break
      this.#tombstones.delete(oldest)
    }
  }

  #evictCaptures(): void {
    while (this.#captures.size > MAX_ACTIVE_CAPTURES) {
      const oldest = this.#captures.values().next().value
      if (oldest === undefined) break
      this.#deleteCapture(oldest, 'expired')
    }
  }
}

function sameBinding(left: AcpContextBinding, right: AcpContextBinding): boolean {
  return (
    left.projectSessionId === right.projectSessionId &&
    left.agentSessionId === right.agentSessionId &&
    left.agentRunId === right.agentRunId &&
    left.modelRequestId === right.modelRequestId
  )
}

function safeBinding(binding: AcpContextBinding) {
  return {
    projectSessionId: binding.projectSessionId,
    agentSessionId: binding.agentSessionId,
    agentRunId: binding.agentRunId,
    modelRequestId: binding.modelRequestId
  }
}

function freezeEditorContext(editorContext: AgentEditorContext): AgentEditorContext {
  Object.freeze(editorContext.selectedBlockIds)
  return Object.freeze(editorContext)
}

/**
 * Keep the fixed manifest fields and trim only the outline suffix. The active
 * section stays present even when the outline is heavily truncated.
 */
function boundWritingContext(
  writingContext: WritingContextResult,
  maxBytes: number
): BoundedWritingContext | null {
  const fullBytes = serializedBytes(writingContext)
  if (fullBytes <= maxBytes) {
    return { writingContext, bytes: fullBytes, truncated: false }
  }
  let low = 0
  let high = writingContext.outline.length - 1
  let best = -1
  while (low <= high) {
    const count = Math.floor((low + high) / 2)
    const candidate = withOutline(writingContext, count)
    if (serializedBytes(candidate) <= maxBytes) {
      best = count
      low = count + 1
    } else {
      high = count - 1
    }
  }
  if (best < 0) return null
  const bounded = writingContextResultSchema.parse(withOutline(writingContext, best))
  return {
    writingContext: bounded,
    bytes: serializedBytes(bounded),
    truncated: true
  }
}

function withOutline(writingContext: WritingContextResult, count: number): WritingContextResult {
  return {
    ...writingContext,
    outline: writingContext.outline.slice(0, count),
    outlineTruncated: true
  }
}

function serializedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}
