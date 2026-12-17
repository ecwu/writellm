import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pino from 'pino'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentEditorContext } from '../../shared/contracts/agent'
import { ACP_CONTEXT_MIN_BYTES } from './acp-context'
import { AcpContextDelivery, AcpContextError, type AcpContextBinding } from './acp-context'
import { AgentQuickActionSelectionError } from './quick-actions'
import { MainAgentReadTools, type AgentReadToolExecutor } from './read-tools'
import { initializeProjectDatabase, type ProjectDatabase } from '../project/project-database'
import { ManuscriptService } from '../manuscript/manuscript-service'

const temporaryDirectories: string[] = []
const log = pino({ level: 'silent' })
const projectId = '019c6a5c-8d34-7a8e-a602-3d37a52dc521'
const projectSessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc522'
const otherProjectSessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc526'
const agentSessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc523'
const otherAgentSessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc527'
const agentRunId = '019c6a5c-8d34-7a8e-a602-3d37a52dc524'
const otherAgentRunId = '019c6a5c-8d34-7a8e-a602-3d37a52dc528'
const modelRequestId = '019c6a5c-8d34-7a8e-a602-3d37a52dc525'
const otherModelRequestId = '019c6a5c-8d34-7a8e-a602-3d37a52dc529'

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true }))
  )
})

describe('ACP context delivery', () => {
  it('captures and delivers snapshot-bound writing and editor context', async () => {
    const { database, manuscript } = await createManuscript()
    const section = requireRootSection(manuscript)
    const revision = appendRevision(manuscript, section.sectionId, 'block-1', 'Selected opening')
    const editorContext: AgentEditorContext = {
      activeSectionId: section.sectionId,
      activeBlockId: 'block-1',
      selectedBlockIds: ['block-1'],
      selectedText: 'Selected opening',
      capturedAt: 1_234,
      capturedRevisionId: revision.sectionRevisionId
    }
    const delivery = createDelivery(manuscript)

    const capture = await delivery.capture({ binding: binding(), editorContext })

    expect(capture.snapshotId).toBe(modelRequestId)
    expect(capture.observedAt).not.toBe('')
    expect(capture.binding).toEqual(binding())

    const projection = delivery.deliver({ capabilityId: capture.capabilityId, binding: binding() })

    expect(projection.snapshotId).toBe(modelRequestId)
    expect(projection.writingContext.snapshotId).toBe(modelRequestId)
    expect(projection.writingContext.activeSection?.sectionId).toBe(section.sectionId)
    expect(projection.writingContext.activeSection?.currentRevisionId).toBe(
      revision.sectionRevisionId
    )
    expect(projection.writingContext.editorSelection).toEqual({
      capturedAt: 1_234,
      capturedRevisionId: revision.sectionRevisionId,
      currentRevisionId: revision.sectionRevisionId,
      stale: false,
      selectedBlockIds: ['block-1'],
      activeBlockId: 'block-1',
      selectedText: 'Selected opening'
    })
    expect(projection.bytes).toBe(Buffer.byteLength(JSON.stringify(projection.writingContext)))

    editorContext.selectedBlockIds.push('block-mutated')
    editorContext.selectedText = 'Changed after capture'
    const afterMutation = delivery.deliver({
      capabilityId: capture.capabilityId,
      binding: binding()
    })
    expect(afterMutation.writingContext.editorSelection.selectedBlockIds).toEqual(['block-1'])
    expect(afterMutation.writingContext.editorSelection.selectedText).toBe('Selected opening')

    database.close()
  })

  it('keeps delivery and read tools on the captured snapshot after a newer revision exists', async () => {
    const { database, manuscript } = await createManuscript()
    const section = requireRootSection(manuscript)
    const captured = appendRevision(manuscript, section.sectionId, 'block-old', 'Original body')
    const delivery = createDelivery(manuscript)
    const capture = await delivery.capture({
      binding: binding(),
      editorContext: {
        activeSectionId: section.sectionId,
        activeBlockId: 'block-old',
        selectedBlockIds: ['block-old'],
        capturedAt: 10,
        capturedRevisionId: captured.sectionRevisionId
      }
    })

    const newer = appendRevision(manuscript, section.sectionId, 'block-new', 'Newer body')
    expect(newer.sectionRevisionId).not.toBe(captured.sectionRevisionId)

    const projection = delivery.deliver({ capabilityId: capture.capabilityId, binding: binding() })
    expect(projection.writingContext.activeSection?.currentRevisionId).toBe(
      captured.sectionRevisionId
    )
    expect(projection.writingContext.editorSelection.stale).toBe(false)

    const read = await delivery.executeRead({
      capabilityId: capture.capabilityId,
      binding: binding(),
      toolName: 'read_section',
      args: { sectionId: section.sectionId, view: 'summary' },
      signal: new AbortController().signal
    })
    expect(read.revisionId).toBe(captured.sectionRevisionId)
    expect(read.blocks.map((block) => block.text)).toContain('Original body')
    expect(read.blocks.map((block) => block.text)).not.toContain('Newer body')

    const snapshotRevisionId = await delivery.withSnapshot({
      capabilityId: capture.capabilityId,
      binding: binding(),
      operation: (snapshot) =>
        snapshot.workspace.sections.find((entry) => entry.section.sectionId === section.sectionId)
          ?.section.currentRevisionId
    })
    expect(snapshotRevisionId).toBe(captured.sectionRevisionId)

    database.close()
  })

  it('marks ordinary stale editor scope stale without rebinding it to newer content', async () => {
    const { database, manuscript } = await createManuscript()
    const section = requireRootSection(manuscript)
    const older = appendRevision(manuscript, section.sectionId, 'block-old', 'Older text')
    const newer = appendRevision(manuscript, section.sectionId, 'block-new', 'Newer text')
    const delivery = createDelivery(manuscript)

    const capture = await delivery.capture({
      binding: binding(),
      editorContext: {
        activeSectionId: section.sectionId,
        activeBlockId: 'block-old',
        selectedBlockIds: ['block-old'],
        selectedText: 'Older text',
        capturedAt: 20,
        capturedRevisionId: older.sectionRevisionId
      }
    })
    const projection = delivery.deliver({ capabilityId: capture.capabilityId, binding: binding() })

    expect(projection.writingContext.activeSection?.currentRevisionId).toBe(newer.sectionRevisionId)
    expect(projection.writingContext.editorSelection).toEqual({
      capturedAt: 20,
      capturedRevisionId: older.sectionRevisionId,
      currentRevisionId: newer.sectionRevisionId,
      stale: true,
      selectedBlockIds: [],
      activeBlockId: null,
      selectedText: null
    })

    database.close()
  })

  it('rejects a stale exact selection instead of rebinding it', async () => {
    const { database, manuscript } = await createManuscript()
    const section = requireRootSection(manuscript)
    const older = appendRevision(manuscript, section.sectionId, 'block-old', 'Old exact text')
    appendRevision(manuscript, section.sectionId, 'block-new', 'New exact text')
    const delivery = createDelivery(manuscript)

    const rejection = await rejected(
      delivery.capture({
        binding: binding(),
        editorContext: {
          activeSectionId: section.sectionId,
          activeBlockId: 'block-old',
          selectedBlockIds: ['block-old'],
          selectedText: 'Old exact text',
          capturedAt: 30,
          capturedRevisionId: older.sectionRevisionId
        },
        quickAction: true
      })
    )

    expect(rejection).toBeInstanceOf(AgentQuickActionSelectionError)
    expect(rejection).toMatchObject({ code: 'quick_action_selection_stale' })
    database.close()
  })

  it('flushes and recaptures only when the caller explicitly requests it', async () => {
    const { database, manuscript } = await createManuscript()
    const section = requireRootSection(manuscript)
    const initialRevisionId = manuscript.getSection(section.sectionId).currentRevisionId
    const calls: Array<{ projectSessionId: string; sectionIds: readonly string[] }> = []
    let flushedRevisionId: string | null = null
    const delivery = createDelivery(manuscript, {
      flushEditor: async (sessionId, sectionIds) => {
        calls.push({ projectSessionId: sessionId, sectionIds })
        flushedRevisionId = appendRevision(
          manuscript,
          section.sectionId,
          'block-flushed',
          'Flushed body'
        ).sectionRevisionId
      }
    })
    const editorContext: AgentEditorContext = {
      activeSectionId: section.sectionId,
      activeBlockId: null,
      selectedBlockIds: [],
      capturedAt: 40,
      capturedRevisionId: initialRevisionId
    }

    await delivery.capture({
      binding: binding({ modelRequestId: otherModelRequestId }),
      editorContext
    })
    expect(calls).toEqual([])

    const capture = await delivery.capture({ binding: binding(), editorContext, flushEditor: true })
    expect(calls).toEqual([{ projectSessionId, sectionIds: [section.sectionId] }])

    const projection = delivery.deliver({ capabilityId: capture.capabilityId, binding: binding() })
    expect(projection.writingContext.activeSection?.currentRevisionId).toBe(flushedRevisionId)
    expect(flushedRevisionId).not.toBe(initialRevisionId)
    expect(projection.writingContext.editorSelection.stale).toBe(true)
    expect(projection.writingContext.editorSelection.selectedBlockIds).toEqual([])
    database.close()
  })

  it('fails closed when a requested editor flush is unavailable or fails', async () => {
    const { database, manuscript } = await createManuscript()
    const section = requireRootSection(manuscript)
    const editorContext: AgentEditorContext = {
      activeSectionId: section.sectionId,
      activeBlockId: null,
      selectedBlockIds: []
    }
    const noFlushDelivery = createDelivery(manuscript)
    expect(
      await rejected(
        noFlushDelivery.capture({ binding: binding(), editorContext, flushEditor: true })
      )
    ).toMatchObject({ code: 'flush_unavailable' })

    const cause = new Error('Editor flush failed')
    const failingDelivery = createDelivery(manuscript, {
      flushEditor: async () => {
        throw cause
      }
    })
    const failure = await rejected(
      failingDelivery.capture({
        binding: binding({ agentRunId: otherAgentRunId }),
        editorContext,
        flushEditor: true
      })
    )
    expect(failure).toBeInstanceOf(AcpContextError)
    expect(failure).toMatchObject({ code: 'flush_failed' })
    expect((failure as AcpContextError).cause).toBe(cause)
    database.close()
  })

  it('rejects malformed, foreign, and unknown context bindings', async () => {
    const { database, manuscript } = await createManuscript()
    const editorContext = emptyEditorContext()
    const delivery = createDelivery(manuscript)

    expect(
      await rejected(
        delivery.capture({
          binding: binding({ projectSessionId: otherProjectSessionId }),
          editorContext
        })
      )
    ).toMatchObject({ code: 'capability_mismatch' })

    expect(
      await rejected(
        delivery.capture({
          binding: {
            ...binding(),
            modelRequestId: 'not-a-uuid'
          } as unknown as AcpContextBinding,
          editorContext
        })
      )
    ).toMatchObject({ code: 'invalid_binding' })

    expect(
      await rejected(
        delivery.capture({
          binding: binding(),
          editorContext: {
            ...editorContext,
            selectedBlockIds: 'invalid'
          } as unknown as AgentEditorContext
        })
      )
    ).toMatchObject({ code: 'invalid_editor_context' })

    expect(
      rejectedSync(() =>
        delivery.deliver({ capabilityId: 'unknown-capability', binding: binding() })
      )
    ).toMatchObject({ code: 'invalid_capability' })

    const contextOnly = new AcpContextDelivery({ projectSessionId, manuscript, log })
    const capture = await contextOnly.capture({ binding: binding(), editorContext })
    expect(
      await rejected(
        contextOnly.executeRead({
          capabilityId: capture.capabilityId,
          binding: binding(),
          toolName: 'get_writing_context',
          args: {},
          signal: new AbortController().signal
        })
      )
    ).toMatchObject({ code: 'read_unavailable' })

    database.close()
  })

  it('rejects superseded, released, and run-mismatched capabilities', async () => {
    const { database, manuscript } = await createManuscript()
    const execute = vi.fn()
    const delivery = new AcpContextDelivery({
      projectSessionId,
      manuscript,
      readTools: { execute } as unknown as AgentReadToolExecutor,
      log
    })
    const editorContext = emptyEditorContext()

    const first = await delivery.capture({ binding: binding(), editorContext })
    const second = await delivery.capture({ binding: binding(), editorContext })
    expect(
      await rejected(
        delivery.capture({
          binding: binding({ agentRunId: otherAgentRunId }),
          editorContext
        })
      )
    ).toMatchObject({ code: 'capability_mismatch' })
    expect(
      rejectedSync(() => delivery.deliver({ capabilityId: first.capabilityId, binding: binding() }))
    ).toMatchObject({ code: 'superseded_capability' })
    expect(() =>
      delivery.deliver({ capabilityId: second.capabilityId, binding: binding() })
    ).not.toThrow()

    expect(
      await rejected(
        delivery.executeRead({
          capabilityId: second.capabilityId,
          binding: binding({ agentRunId: otherAgentRunId }),
          toolName: 'get_writing_context',
          args: {},
          signal: new AbortController().signal
        })
      )
    ).toMatchObject({ code: 'capability_mismatch' })
    expect(execute).not.toHaveBeenCalled()

    expect(delivery.releaseRun(agentRunId)).toBe(1)
    expect(
      rejectedSync(() =>
        delivery.deliver({ capabilityId: second.capabilityId, binding: binding() })
      )
    ).toMatchObject({ code: 'expired_capability' })

    const third = await delivery.capture({
      binding: binding({ agentRunId: otherAgentRunId, modelRequestId: otherModelRequestId }),
      editorContext
    })
    expect(third.binding.agentSessionId).toBe(agentSessionId)
    expect(delivery.release({ capabilityId: third.capabilityId, binding: third.binding })).toBe(
      true
    )
    expect(delivery.release({ capabilityId: third.capabilityId, binding: third.binding })).toBe(
      false
    )
    expect(
      rejectedSync(() =>
        delivery.deliver({ capabilityId: third.capabilityId, binding: third.binding })
      )
    ).toMatchObject({ code: 'expired_capability' })

    const fourth = await delivery.capture({
      binding: binding({
        agentSessionId: otherAgentSessionId,
        modelRequestId: otherModelRequestId
      }),
      editorContext
    })
    expect(delivery.revokeSession(otherProjectSessionId)).toBe(0)
    expect(delivery.revokeSession(projectSessionId)).toBe(1)
    expect(
      rejectedSync(() =>
        delivery.deliver({ capabilityId: fourth.capabilityId, binding: fourth.binding })
      )
    ).toMatchObject({ code: 'expired_capability' })

    database.close()
  })
})

describe('ACP context projection bounds', () => {
  it('bounds the delivered outline and reports truncation', async () => {
    const { database, manuscript } = await createManuscript()
    for (let index = 0; index < 24; index += 1) {
      manuscript.createSection({
        baseOutlineVersion: manuscript.getWorkspace().outlineVersion,
        position: manuscript
          .getWorkspace()
          .sections.filter((entry) => entry.section.parentSectionId === null).length,
        title: `Large section ${index}`,
        objective: 'objective '.repeat(220)
      })
    }
    const delivery = createDelivery(manuscript)
    const capture = await delivery.capture({
      binding: binding(),
      editorContext: emptyEditorContext()
    })

    const unbounded = delivery.deliver({
      capabilityId: capture.capabilityId,
      binding: binding()
    })
    const maxBytes = 32_768
    expect(unbounded.bytes).toBeGreaterThan(maxBytes)

    const bounded = delivery.deliver({
      capabilityId: capture.capabilityId,
      binding: binding(),
      projection: { maxBytes }
    })
    expect(bounded.writingContext.outlineTruncated).toBe(true)
    expect(bounded.writingContext.outline.length).toBeLessThan(
      unbounded.writingContext.outline.length
    )
    expect(bounded.bytes).toBeLessThanOrEqual(maxBytes)
    expect(Buffer.byteLength(JSON.stringify(bounded.writingContext))).toBe(bounded.bytes)
    expect(bounded.writingContext.snapshotId).toBe(modelRequestId)
    database.close()
  })

  it('fails closed when the fixed context cannot fit the requested bound', async () => {
    const { database, manuscript } = await createManuscript()
    const brief = manuscript.getBrief()
    manuscript.updateBrief({
      baseVersion: brief.version,
      title: brief.title,
      description: 'd'.repeat(4_096),
      topic: 't'.repeat(4_096),
      targetAudience: 'a'.repeat(4_096),
      language: brief.language,
      styleTone: brief.styleTone,
      scopeExclusions: brief.scopeExclusions,
      targetLength: brief.targetLength,
      citationRequirements: brief.citationRequirements,
      additionalInstructions: brief.additionalInstructions,
      extensible: brief.extensible
    })
    const delivery = createDelivery(manuscript)
    const capture = await delivery.capture({
      binding: binding(),
      editorContext: emptyEditorContext()
    })

    expect(
      rejectedSync(() =>
        delivery.deliver({
          capabilityId: capture.capabilityId,
          binding: binding(),
          projection: {
            includeBrief: true,
            includeOutline: false,
            maxBytes: ACP_CONTEXT_MIN_BYTES
          }
        })
      )
    ).toMatchObject({ code: 'result_too_large' })
    database.close()
  })
})

function binding(overrides: Partial<AcpContextBinding> = {}): AcpContextBinding {
  return { projectSessionId, agentSessionId, agentRunId, modelRequestId, ...overrides }
}

function emptyEditorContext(): AgentEditorContext {
  return { activeSectionId: null, activeBlockId: null, selectedBlockIds: [] }
}

function createDelivery(
  manuscript: ManuscriptService,
  overrides: {
    flushEditor?: (projectSessionId: string, affectedSectionIds: readonly string[]) => Promise<void>
    readTools?: Pick<AgentReadToolExecutor, 'execute'>
  } = {}
): AcpContextDelivery {
  return new AcpContextDelivery({
    projectSessionId,
    manuscript,
    readTools: overrides.readTools ?? createTools(manuscript),
    ...(overrides.flushEditor === undefined ? {} : { flushEditor: overrides.flushEditor }),
    log
  })
}

function createTools(manuscript: ManuscriptService): MainAgentReadTools {
  return new MainAgentReadTools({
    projectSessionId,
    manuscript,
    references: { list: () => [] } as never,
    retrieval: null,
    log
  })
}

function requireRootSection(manuscript: ManuscriptService) {
  const section = manuscript.listSections()[0]
  if (section === undefined) throw new Error('Missing root section')
  return section
}

function appendRevision(
  manuscript: ManuscriptService,
  sectionId: string,
  blockId: string,
  text: string
) {
  const section = manuscript.getSection(sectionId)
  const current = manuscript.getRevision(section.currentRevisionId)
  return manuscript.appendRevision({
    sectionId,
    baseRevisionId: current.sectionRevisionId,
    baseContentHash: current.contentHash,
    content: [
      {
        id: blockId,
        type: 'paragraph',
        props: {
          textColor: 'default',
          backgroundColor: 'default',
          textAlignment: 'left'
        },
        content: [{ type: 'text', text, styles: {} }],
        children: []
      }
    ],
    source: 'manual',
    sourceClass: 'manual_checkpoint',
    agentRunId: null,
    agentToolCallId: null,
    agentProposalId: null
  })
}

async function rejected(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation
  } catch (err) {
    return err
  }
  throw new Error('Expected the operation to reject')
}

function rejectedSync(operation: () => unknown): unknown {
  try {
    operation()
  } catch (err) {
    return err
  }
  throw new Error('Expected the operation to throw')
}

async function createManuscript(): Promise<{
  database: ProjectDatabase
  manuscript: ManuscriptService
}> {
  const parent = await mkdtemp(join(tmpdir(), 'writellm-acp-context-'))
  temporaryDirectories.push(parent)
  const root = join(parent, 'AcpContext.writellm')
  await mkdir(root)
  const database = await initializeProjectDatabase({
    projectRoot: root,
    manifest: {
      format: 'writellm-project',
      formatVersion: 1,
      projectId,
      createdAt: '2026-07-21T00:00:00.000Z'
    },
    applicationVersion: '1.0.0-test',
    log
  })
  return { database, manuscript: new ManuscriptService({ database, projectId, log }) }
}
