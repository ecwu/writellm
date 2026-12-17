import { isAbsolute } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  AGENT_IMAGE_MAX_BASE64,
  type AgentImageContent
} from '../../shared/contracts/agent-attachments'
import type { WritingContextResult } from '../../shared/contracts/agent-tools'
import {
  ACP_EMBEDDED_CONTEXT_MAX_BYTES,
  ACP_EMBEDDED_CONTEXT_MIME_TYPE,
  ACP_EMBEDDED_CONTEXT_URI,
  ACP_PROMPT_TEXT_MAX_BYTES,
  AcpPromptContentError,
  type AcpContentBlock,
  type AcpEmbeddedContextProjection,
  type AcpPromptCapabilities,
  type AcpPromptContentErrorCode,
  type AcpResourceContentBlock,
  assertAcpPromptCapabilities,
  buildAcpPromptContent,
  parseAcpPromptCapabilities
} from './content'

const SNAPSHOT_ID = '019c6a5c-8d34-7a8e-a602-3d37a52dc530'
const SECTION_ID = '019c6a5c-8d34-7a8e-a602-3d37a52dc531'
const REVISION_ID = '019c6a5c-8d34-7a8e-a602-3d37a52dc532'
const CAPABILITY_ID = '019c6a5c-8d34-7a8e-a602-3d37a52dc533'
const OTHER_SNAPSHOT_ID = '019c6a5c-8d34-7a8e-a602-3d37a52dc534'
const OBSERVED_AT = '2026-12-08T10:00:00.000Z'
const IMAGE_DATA = Buffer.from('png-image').toString('base64')

const ALL_CAPABILITIES: AcpPromptCapabilities = {
  image: true,
  audio: true,
  embeddedContext: true
}
const NO_CAPABILITIES: AcpPromptCapabilities = {
  image: false,
  audio: false,
  embeddedContext: false
}

function section(
  overrides: Partial<WritingContextResult['outline'][number]> = {}
): WritingContextResult['outline'][number] {
  return {
    sectionId: SECTION_ID,
    parentSectionId: null,
    position: 0,
    level: 1,
    title: 'Chapter One',
    objective: 'Establish the opening scene',
    status: 'drafting',
    currentRevisionId: REVISION_ID,
    wordCount: 2,
    characterCount: 12,
    ...overrides
  }
}

function writingContext(overrides: Partial<WritingContextResult> = {}): WritingContextResult {
  return {
    snapshotId: SNAPSHOT_ID,
    observedAt: OBSERVED_AT,
    manuscriptId: 'manuscript-1',
    outlineVersion: 3,
    brief: null,
    outline: [section()],
    outlineTruncated: false,
    activeSection: section(),
    editorSelection: {
      capturedAt: 1_000,
      capturedRevisionId: REVISION_ID,
      currentRevisionId: REVISION_ID,
      stale: false,
      selectedBlockIds: ['block-1'],
      activeBlockId: 'block-1',
      selectedText: 'Opening line'
    },
    warnings: [],
    totalWordCount: 2,
    totalCharacterCount: 12,
    ...overrides
  }
}

function projection(
  overrides: Partial<AcpEmbeddedContextProjection> = {}
): AcpEmbeddedContextProjection {
  const context = writingContext()
  return {
    capabilityId: CAPABILITY_ID,
    snapshotId: context.snapshotId,
    observedAt: context.observedAt,
    writingContext: context,
    ...overrides
  }
}

function image(overrides: Partial<AgentImageContent> = {}): AgentImageContent {
  return {
    type: 'image',
    data: IMAGE_DATA,
    mimeType: 'image/png',
    sha256: 'a'.repeat(64),
    width: 320,
    height: 200,
    ...overrides
  }
}

function expectContentError(
  callback: () => unknown,
  code: AcpPromptContentErrorCode
): AcpPromptContentError {
  try {
    callback()
  } catch (error) {
    expect(error).toBeInstanceOf(AcpPromptContentError)
    const contentError = error as AcpPromptContentError
    expect(contentError.code).toBe(code)
    return contentError
  }
  throw new Error(`Expected ${code}`)
}

function expectResource(block: AcpContentBlock | undefined): AcpResourceContentBlock {
  if (block === undefined || block.type !== 'resource') {
    throw new Error('Expected an ACP resource content block')
  }
  return block
}

describe('ACP prompt content', () => {
  it('builds text, images, and authorized writing context in order', () => {
    const context = writingContext()
    const prompt = buildAcpPromptContent({
      promptCapabilities: ALL_CAPABILITIES,
      text: 'Refine this opening.',
      images: [image()],
      embeddedContext: projection({ writingContext: context })
    })

    expect(prompt.map((block) => block.type)).toEqual(['text', 'image', 'resource'])
    expect(prompt[0]).toEqual({ type: 'text', text: 'Refine this opening.' })
    expect(prompt[1]).toEqual({ type: 'image', data: IMAGE_DATA, mimeType: 'image/png' })
    expect(prompt[1]).not.toHaveProperty('uri')

    const resource = expectResource(prompt[2])
    expect(resource.resource.uri).toBe(ACP_EMBEDDED_CONTEXT_URI)
    expect(resource.resource.mimeType).toBe(ACP_EMBEDDED_CONTEXT_MIME_TYPE)
    expect(resource.resource).not.toHaveProperty('blob')
    expect(new URL(resource.resource.uri).protocol).toBe('writellm:')
    expect(isAbsolute(resource.resource.uri)).toBe(false)
    if (!('text' in resource.resource)) throw new Error('Expected text resource contents')
    expect(JSON.parse(resource.resource.text)).toEqual(context)

    const serialized = JSON.stringify(prompt)
    expect(serialized).not.toContain('file:')
    expect(serialized).not.toContain('/Users/')
    expect(serialized).not.toContain('/tmp/')
    expect(serialized).not.toContain('resource_link')
  })

  it('supports image-only prompts when text is absent or empty', () => {
    const jpegData = Buffer.from('jpeg-image').toString('base64')
    const images = [image({ mimeType: 'image/jpeg', data: jpegData })]

    expect(
      buildAcpPromptContent({
        promptCapabilities: ALL_CAPABILITIES,
        images
      })
    ).toEqual([{ type: 'image', data: jpegData, mimeType: 'image/jpeg' }])
    expect(
      buildAcpPromptContent({
        promptCapabilities: ALL_CAPABILITIES,
        text: '   ',
        images
      })
    ).toEqual([{ type: 'image', data: jpegData, mimeType: 'image/jpeg' }])
  })

  it('fails closed when image prompts were not negotiated', () => {
    const error = expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: NO_CAPABILITIES,
          text: 'Describe this image.',
          images: [image()]
        }),
      'ACP_PROMPT_IMAGE_UNSUPPORTED'
    )
    expect(error.message).not.toContain(IMAGE_DATA)
  })

  it('fails closed when embedded context was not negotiated', () => {
    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: NO_CAPABILITIES,
          text: 'Refine this opening.',
          embeddedContext: projection()
        }),
      'ACP_PROMPT_EMBEDDED_CONTEXT_UNSUPPORTED'
    )
  })

  it('enforces audio capability and keeps text and resource_link baseline', () => {
    expect(() =>
      assertAcpPromptCapabilities(
        [
          { type: 'text', text: 'Hello' },
          { type: 'resource_link', uri: 'https://example.com/notes', name: 'notes' }
        ],
        NO_CAPABILITIES
      )
    ).not.toThrow()

    expectContentError(
      () =>
        assertAcpPromptCapabilities(
          [{ type: 'audio', data: 'AAAA', mimeType: 'audio/wav' }],
          NO_CAPABILITIES
        ),
      'ACP_PROMPT_AUDIO_UNSUPPORTED'
    )
    expectContentError(
      () =>
        assertAcpPromptCapabilities(
          [
            {
              type: 'resource',
              resource: { uri: 'writellm://context/x', text: '{}' }
            }
          ],
          NO_CAPABILITIES
        ),
      'ACP_PROMPT_EMBEDDED_CONTEXT_UNSUPPORTED'
    )
  })

  it('rejects an empty prompt instead of silently dropping embedded context', () => {
    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          text: '',
          images: [],
          embeddedContext: projection()
        }),
      'ACP_PROMPT_EMPTY'
    )
  })

  it('rejects invalid and oversized images with the shared attachment bounds', () => {
    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          images: Array.from({ length: 5 }, () => image())
        }),
      'ACP_PROMPT_IMAGE_INVALID'
    )

    const invalidDataError = expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          images: [image({ data: 'not base64!' })]
        }),
      'ACP_PROMPT_IMAGE_INVALID'
    )
    expect(invalidDataError.message).not.toContain('not base64!')

    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          images: [{ ...image(), mimeType: 'image/gif' } as unknown as AgentImageContent]
        }),
      'ACP_PROMPT_IMAGE_INVALID'
    )

    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          images: [image({ data: 'A'.repeat(AGENT_IMAGE_MAX_BASE64) })]
        }),
      'ACP_PROMPT_IMAGE_INVALID'
    )

    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          images: [
            {
              ...image(),
              uri: 'file:///Users/alice/writellm/secret.png'
            } as unknown as AgentImageContent
          ]
        }),
      'ACP_PROMPT_IMAGE_INVALID'
    )
  })

  it('rejects text that exceeds the turn bound or contains NUL', () => {
    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          text: 'a'.repeat(ACP_PROMPT_TEXT_MAX_BYTES + 1)
        }),
      'ACP_PROMPT_TEXT_INVALID'
    )
    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          text: 'hello\0world'
        }),
      'ACP_PROMPT_TEXT_INVALID'
    )
  })

  it('rejects embedded context that is malformed, mismatched, or carries paths', () => {
    const context = writingContext()
    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          text: 'Refine this opening.',
          embeddedContext: projection({
            writingContext: context,
            snapshotId: OTHER_SNAPSHOT_ID
          })
        }),
      'ACP_PROMPT_EMBEDDED_CONTEXT_INVALID'
    )

    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          text: 'Refine this opening.',
          embeddedContext: projection({
            writingContext: context,
            observedAt: '2026-12-08T11:00:00.000Z'
          })
        }),
      'ACP_PROMPT_EMBEDDED_CONTEXT_INVALID'
    )

    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          text: 'Refine this opening.',
          embeddedContext: projection({ capabilityId: 'bad\0capability' })
        }),
      'ACP_PROMPT_EMBEDDED_CONTEXT_INVALID'
    )

    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          text: 'Refine this opening.',
          embeddedContext: projection({
            writingContext: {
              ...context,
              projectRoot: '/Users/alice/writellm/project'
            } as unknown as WritingContextResult
          })
        }),
      'ACP_PROMPT_EMBEDDED_CONTEXT_INVALID'
    )

    expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          text: 'Refine this opening.',
          embeddedContext: projection({
            writingContext: { ...context, outlineVersion: 0 }
          })
        }),
      'ACP_PROMPT_EMBEDDED_CONTEXT_INVALID'
    )
  })

  it('bounds embedded writing context and never truncates it silently', () => {
    const large = writingContext({
      outline: Array.from({ length: 200 }, (_, index) =>
        section({
          sectionId: `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`,
          position: index,
          title: `Section ${index}`,
          objective: 'x'.repeat(2_000)
        })
      )
    })
    expect(Buffer.byteLength(JSON.stringify(large), 'utf8')).toBeGreaterThan(
      ACP_EMBEDDED_CONTEXT_MAX_BYTES
    )

    const error = expectContentError(
      () =>
        buildAcpPromptContent({
          promptCapabilities: ALL_CAPABILITIES,
          text: 'Summarize the outline.',
          embeddedContext: projection({ writingContext: large })
        }),
      'ACP_PROMPT_EMBEDDED_CONTEXT_TOO_LARGE'
    )
    expect(error.message).not.toContain('xxxx')
  })

  it('parses only explicitly advertised initialize capabilities', () => {
    expect(
      parseAcpPromptCapabilities({
        protocolVersion: 1,
        agentCapabilities: {
          promptCapabilities: { image: true, embeddedContext: true }
        }
      })
    ).toEqual({ image: true, audio: false, embeddedContext: true })
    expect(parseAcpPromptCapabilities({ protocolVersion: 1 })).toEqual(NO_CAPABILITIES)
    expect(
      parseAcpPromptCapabilities({
        protocolVersion: 1,
        agentCapabilities: { promptCapabilities: null }
      })
    ).toEqual(NO_CAPABILITIES)
    expectContentError(
      () =>
        parseAcpPromptCapabilities({
          protocolVersion: 1,
          agentCapabilities: { promptCapabilities: { image: 'yes' } }
        }),
      'ACP_PROMPT_CAPABILITIES_INVALID'
    )
  })

  it('rejects unknown content block types at runtime', () => {
    expectContentError(
      () =>
        assertAcpPromptCapabilities(
          [{ type: 'video', data: 'AAAA' }] as unknown as AcpContentBlock[],
          ALL_CAPABILITIES
        ),
      'ACP_PROMPT_CONTENT_INVALID'
    )
  })
})
