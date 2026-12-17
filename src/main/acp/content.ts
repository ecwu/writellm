import { z } from 'zod'
import {
  AGENT_IMAGES_MAX_BASE64,
  agentImagesSchema,
  imageDataBytes,
  type AgentImageContent
} from '../../shared/contracts/agent-attachments'
import {
  AGENT_TOOL_RESULT_BYTES,
  writingContextResultSchema,
  type WritingContextResult
} from '../../shared/contracts/agent-tools'

/** Matches the existing single-turn prompt ceiling used by the ACP transport. */
export const ACP_PROMPT_TEXT_MAX_BYTES = 1_048_576
/** Keep embedded writing context within one existing Agent read-tool result. */
export const ACP_EMBEDDED_CONTEXT_MAX_BYTES = AGENT_TOOL_RESULT_BYTES
/**
 * A non-fetchable URI. Agents cannot resolve this as a filesystem path and it
 * never carries the project root or any other absolute path.
 */
export const ACP_EMBEDDED_CONTEXT_URI = 'writellm://context/writing-snapshot'
export const ACP_EMBEDDED_CONTEXT_MIME_TYPE = 'application/json'

/** Prompt capabilities normalized from the ACP v1 initialize response. */
export interface AcpPromptCapabilities {
  readonly image: boolean
  readonly audio: boolean
  readonly embeddedContext: boolean
}

export interface AcpTextContentBlock {
  readonly type: 'text'
  readonly text: string
}

export interface AcpImageContentBlock {
  readonly type: 'image'
  readonly data: string
  readonly mimeType: string
}

export interface AcpAudioContentBlock {
  readonly type: 'audio'
  readonly data: string
  readonly mimeType: string
}

export interface AcpTextResourceContents {
  readonly uri: string
  readonly mimeType?: string
  readonly text: string
}

export interface AcpBlobResourceContents {
  readonly uri: string
  readonly mimeType?: string
  readonly blob: string
}

export interface AcpResourceContentBlock {
  readonly type: 'resource'
  readonly resource: AcpTextResourceContents | AcpBlobResourceContents
}

export interface AcpResourceLinkContentBlock {
  readonly type: 'resource_link'
  readonly uri: string
  readonly name: string
  readonly mimeType?: string
  readonly title?: string
  readonly description?: string
  readonly size?: number
}

export type AcpContentBlock =
  | AcpTextContentBlock
  | AcpImageContentBlock
  | AcpAudioContentBlock
  | AcpResourceContentBlock
  | AcpResourceLinkContentBlock

/**
 * A writing-context projection already authorized and produced by Main's
 * AcpContextDelivery for the exact run and model request. This helper only
 * validates, bounds, and embeds it; it never reads the context source itself.
 */
export interface AcpEmbeddedContextProjection {
  readonly capabilityId: string
  readonly snapshotId: string
  readonly observedAt: string
  readonly writingContext: WritingContextResult
}

export interface BuildAcpPromptContentOptions {
  /** Prompt capabilities negotiated during ACP v1 initialization. */
  readonly promptCapabilities: AcpPromptCapabilities
  /** The user's prompt text. Omit for an image-only prompt. */
  readonly text?: string
  readonly images?: readonly AgentImageContent[]
  readonly embeddedContext?: AcpEmbeddedContextProjection
}

export type AcpPromptContentErrorCode =
  | 'ACP_PROMPT_EMPTY'
  | 'ACP_PROMPT_TEXT_INVALID'
  | 'ACP_PROMPT_IMAGE_INVALID'
  | 'ACP_PROMPT_IMAGE_UNSUPPORTED'
  | 'ACP_PROMPT_AUDIO_UNSUPPORTED'
  | 'ACP_PROMPT_EMBEDDED_CONTEXT_INVALID'
  | 'ACP_PROMPT_EMBEDDED_CONTEXT_UNSUPPORTED'
  | 'ACP_PROMPT_EMBEDDED_CONTEXT_TOO_LARGE'
  | 'ACP_PROMPT_CAPABILITIES_INVALID'
  | 'ACP_PROMPT_CONTENT_INVALID'

export class AcpPromptContentError extends Error {
  readonly code: AcpPromptContentErrorCode

  constructor(code: AcpPromptContentErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'AcpPromptContentError'
    this.code = code
  }
}

const promptCapabilitiesSchema = z
  .object({
    image: z.boolean().optional(),
    audio: z.boolean().optional(),
    embeddedContext: z.boolean().optional()
  })
  .passthrough()

const initializePromptCapabilitiesSchema = z
  .object({
    agentCapabilities: z
      .object({ promptCapabilities: promptCapabilitiesSchema.nullish() })
      .passthrough()
      .nullish()
  })
  .passthrough()

const embeddedContextProjectionSchema = z
  .object({
    capabilityId: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => !value.includes('\0'), 'Capability ID must not contain NUL'),
    snapshotId: z.uuid(),
    observedAt: z.iso.datetime(),
    writingContext: z.unknown()
  })
  .strict()

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

const EMPTY_PROMPT_CAPABILITIES: AcpPromptCapabilities = Object.freeze({
  image: false,
  audio: false,
  embeddedContext: false
})

function invalidContent(
  code: AcpPromptContentErrorCode,
  message: string,
  cause?: unknown
): AcpPromptContentError {
  return new AcpPromptContentError(code, message, cause === undefined ? undefined : { cause })
}

function normalizePromptCapabilities(value: unknown): AcpPromptCapabilities {
  if (value === undefined || value === null) return EMPTY_PROMPT_CAPABILITIES
  const parsed = promptCapabilitiesSchema.safeParse(value)
  if (!parsed.success) {
    throw invalidContent(
      'ACP_PROMPT_CAPABILITIES_INVALID',
      'ACP prompt capabilities are invalid.',
      parsed.error
    )
  }
  return {
    image: parsed.data.image === true,
    audio: parsed.data.audio === true,
    embeddedContext: parsed.data.embeddedContext === true
  }
}

/**
 * Read the prompt capabilities advertised by the Agent in its ACP v1
 * initialize result. Missing flags are unsupported, as required by ACP.
 */
export function parseAcpPromptCapabilities(initializeResult: unknown): AcpPromptCapabilities {
  const parsed = initializePromptCapabilitiesSchema.safeParse(initializeResult)
  if (!parsed.success) {
    throw invalidContent(
      'ACP_PROMPT_CAPABILITIES_INVALID',
      'ACP prompt capabilities are invalid.',
      parsed.error
    )
  }
  const capabilities = parsed.data.agentCapabilities?.promptCapabilities
  if (capabilities === undefined || capabilities === null) {
    return EMPTY_PROMPT_CAPABILITIES
  }
  return {
    image: capabilities.image === true,
    audio: capabilities.audio === true,
    embeddedContext: capabilities.embeddedContext === true
  }
}

/**
 * Fail closed when prompt content requires a capability the Agent did not
 * advertise. Text and resource_link are the ACP v1 baseline and need no flag.
 */
export function assertAcpPromptCapabilities(
  blocks: readonly AcpContentBlock[],
  capabilities: AcpPromptCapabilities | null | undefined
): void {
  assertBlockCapabilities(blocks, normalizePromptCapabilities(capabilities))
}

function assertBlockCapabilities(
  blocks: readonly AcpContentBlock[],
  capabilities: AcpPromptCapabilities
): void {
  for (const block of blocks) {
    switch (block.type) {
      case 'text':
      case 'resource_link':
        break
      case 'image':
        if (!capabilities.image) {
          throw invalidContent(
            'ACP_PROMPT_IMAGE_UNSUPPORTED',
            'The selected harness does not accept image prompts.'
          )
        }
        break
      case 'audio':
        if (!capabilities.audio) {
          throw invalidContent(
            'ACP_PROMPT_AUDIO_UNSUPPORTED',
            'The selected harness does not accept audio prompts.'
          )
        }
        break
      case 'resource':
        if (!capabilities.embeddedContext) {
          throw invalidContent(
            'ACP_PROMPT_EMBEDDED_CONTEXT_UNSUPPORTED',
            'The selected harness does not accept embedded context prompts.'
          )
        }
        break
      default:
        throw invalidContent(
          'ACP_PROMPT_CONTENT_INVALID',
          'ACP prompt contains an unsupported content block type.'
        )
    }
  }
}

function buildTextBlock(text: string | undefined): AcpTextContentBlock | undefined {
  if (text === undefined) return undefined
  if (typeof text !== 'string' || text.includes('\0')) {
    throw invalidContent('ACP_PROMPT_TEXT_INVALID', 'ACP prompt text is invalid.')
  }
  // An image-only prompt may pass an empty string. Whitespace carries no user
  // request, so it is absent rather than a separate dropped content block.
  if (text.trim().length === 0) return undefined
  if (Buffer.byteLength(text, 'utf8') > ACP_PROMPT_TEXT_MAX_BYTES) {
    throw invalidContent('ACP_PROMPT_TEXT_INVALID', 'ACP prompt text is too large.')
  }
  return { type: 'text', text }
}

function buildImageBlocks(
  images: readonly AgentImageContent[] | undefined
): AcpImageContentBlock[] {
  if (images === undefined || images.length === 0) return []
  const parsed = agentImagesSchema.safeParse(images)
  if (!parsed.success) {
    throw invalidContent('ACP_PROMPT_IMAGE_INVALID', 'ACP prompt images are invalid.', parsed.error)
  }
  if (imageDataBytes(parsed.data) > AGENT_IMAGES_MAX_BASE64) {
    throw invalidContent('ACP_PROMPT_IMAGE_INVALID', 'ACP prompt images are too large.')
  }
  return parsed.data.map((image) => {
    if (!BASE64_PATTERN.test(image.data)) {
      throw invalidContent('ACP_PROMPT_IMAGE_INVALID', 'ACP prompt image data is invalid.')
    }
    // Emit exactly the validated bytes and MIME type. Never carry the
    // attachment hash, dimensions, or any caller-supplied URI.
    return { type: 'image', data: image.data, mimeType: image.mimeType }
  })
}

function buildEmbeddedContextBlock(
  projection: AcpEmbeddedContextProjection
): AcpResourceContentBlock {
  const parsedProjection = embeddedContextProjectionSchema.safeParse(projection)
  if (!parsedProjection.success) {
    throw invalidContent(
      'ACP_PROMPT_EMBEDDED_CONTEXT_INVALID',
      'ACP embedded writing context is invalid.',
      parsedProjection.error
    )
  }
  const parsedContext = writingContextResultSchema.safeParse(parsedProjection.data.writingContext)
  if (!parsedContext.success) {
    throw invalidContent(
      'ACP_PROMPT_EMBEDDED_CONTEXT_INVALID',
      'ACP embedded writing context is invalid.',
      parsedContext.error
    )
  }
  if (
    parsedProjection.data.snapshotId !== parsedContext.data.snapshotId ||
    parsedProjection.data.observedAt !== parsedContext.data.observedAt
  ) {
    throw invalidContent(
      'ACP_PROMPT_EMBEDDED_CONTEXT_INVALID',
      'ACP embedded writing context does not match its captured snapshot.'
    )
  }
  let text: string
  try {
    text = JSON.stringify(parsedContext.data)
  } catch (error) {
    throw invalidContent(
      'ACP_PROMPT_EMBEDDED_CONTEXT_INVALID',
      'ACP embedded writing context could not be serialized.',
      error
    )
  }
  if (Buffer.byteLength(text, 'utf8') > ACP_EMBEDDED_CONTEXT_MAX_BYTES) {
    throw invalidContent(
      'ACP_PROMPT_EMBEDDED_CONTEXT_TOO_LARGE',
      'ACP embedded writing context exceeds the delivery limit.'
    )
  }
  return {
    type: 'resource',
    resource: {
      uri: ACP_EMBEDDED_CONTEXT_URI,
      mimeType: ACP_EMBEDDED_CONTEXT_MIME_TYPE,
      text
    }
  }
}

/**
 * Build the exact `session/prompt` content for one ACP turn. Text and images
 * are the user-authored request; embedded writing context follows as a
 * `resource` block. Unsupported or invalid content throws instead of being
 * silently omitted.
 */
export function buildAcpPromptContent(options: BuildAcpPromptContentOptions): AcpContentBlock[] {
  const capabilities = normalizePromptCapabilities(options.promptCapabilities)
  const blocks: AcpContentBlock[] = []
  const text = buildTextBlock(options.text)
  if (text !== undefined) blocks.push(text)
  blocks.push(...buildImageBlocks(options.images))
  if (blocks.length === 0) {
    throw invalidContent('ACP_PROMPT_EMPTY', 'An ACP prompt requires text or at least one image.')
  }
  assertBlockCapabilities(blocks, capabilities)
  if (options.embeddedContext !== undefined) {
    const embedded = buildEmbeddedContextBlock(options.embeddedContext)
    assertBlockCapabilities([embedded], capabilities)
    blocks.push(embedded)
  }
  return blocks
}
