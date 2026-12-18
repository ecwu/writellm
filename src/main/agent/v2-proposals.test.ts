import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { sha256 } from '../../shared/hash'
import type { V2Fragment } from '../../shared/contracts/editor-v2'
import type { ProjectContext } from '../project/project-context'
import { withV2Review } from '../editor-v2/review'
import { commitV2Section, readV2Section, saveDraft } from '../editor-v2/revisions'
import { ManuscriptAssetService } from '../manuscript/asset-service'
import { MutationProposalService } from './mutation-service'
import { MainAgentReadTools } from './read-tools'
import { MainAgentTools } from './tools'
import {
  agentSessionId,
  fixture,
  imageModelRequestId,
  log,
  png,
  projectSessionId,
  seedImageModelRequest
} from './mutation-service.test-support'
import { decideV2, pendingV2 } from './v2-proposals'

async function setup(withImages = false) {
  const project = await fixture('v2')
  const service = withImages
    ? new MutationProposalService({
        projectId: project.manifest.projectId,
        projectSessionId,
        database: project.database,
        manuscript: project.manuscript,
        editorPersistence: project.persistence,
        manuscriptAssets: new ManuscriptAssetService({
          projectRoot: project.projectRoot,
          database: project.database,
          projectId: project.manifest.projectId,
          log
        }),
        modelExecution: {
          generateImage: async () => {
            seedImageModelRequest(project.database)
            return {
              dataBase64: png(80, 45).toString('base64'),
              mimeType: 'image/png',
              effectiveImageSize: '1K',
              modelRequestId: imageModelRequestId,
              metadata: { providerModelId: 'gemini-3.1-flash-image' }
            }
          }
        } as never,
        log
      })
    : project.service
  const sectionId = project.manuscript.getWorkspace().sections[0].section.sectionId
  const readTools = new MainAgentReadTools({
    projectSessionId,
    manuscript: project.manuscript,
    references: {} as never,
    retrieval: null,
    log
  })
  const tools = new MainAgentTools(readTools, service)
  const editorContext = { activeSectionId: sectionId, activeBlockId: null, selectedBlockIds: [] }
  const recordApprovalDecision = vi.fn(async () => undefined)
  const ctx = {
    projectSessionId,
    database: project.database,
    agentMutations: service,
    manuscript: project.manuscript,
    agentSessions: { recordApprovalDecision }
  } as unknown as ProjectContext
  const read = () => project.database.read((db) => readV2Section(db, sectionId))
  const commit = (fragments: V2Fragment[]) =>
    project.database.immediate((db) =>
      commitV2Section(db, { ...readV2Section(db, sectionId), fragments }, 'manual')
    )
  const snapshot = () => readTools.contextBuilder().capture(randomUUID(), editorContext)
  const toolRead = async (args: object) => {
    const result = await readTools.execute({
      toolName: 'read_section',
      args: { sectionId, ...args },
      editorContext,
      snapshot: snapshot(),
      signal: new AbortController().signal
    })
    project.sectionRead(result)
    return result
  }
  const propose = (operations: unknown[]) =>
    tools.execute({
      toolName: 'submit_section_change',
      args: { format: 'v2', sectionId, baseRevisionId: read().revisionId, operations },
      editorContext,
      snapshot: snapshot(),
      ...project.toolCall('submit_section_change')
    })
  const accept = (id: string) =>
    withV2Review(
      project.database,
      id,
      () => undefined,
      () => decideV2(ctx, id, 'accept')
    )
  const proposeImage = () =>
    tools.execute({
      toolName: 'generate_image',
      args: {
        mode: 'insert',
        sectionId,
        baseRevisionId: read().revisionId,
        placement: 'start',
        prompt: 'Generate an evidence flow diagram.',
        caption: 'Evidence flow',
        altText: 'Evidence flow diagram',
        aspectRatio: '16:9',
        imageSize: '1K'
      },
      editorContext,
      snapshot: snapshot(),
      ...project.toolCall('generate_image')
    })
  const proposeOutline = (title: string) =>
    tools.execute({
      toolName: 'submit_outline_change',
      args: {
        operations: [{ type: 'updateSection', section: { kind: 'existing', sectionId }, title }]
      },
      editorContext,
      snapshot: snapshot(),
      ...project.toolCall('submit_outline_change')
    })
  return {
    ...project,
    service,
    ctx,
    read,
    commit,
    toolRead,
    propose,
    proposeImage,
    proposeOutline,
    accept,
    recordApprovalDecision
  }
}

describe('LaTeX Agent proposals', () => {
  it('requires an empty-section read and a one-use rendered review grant for the first body', async () => {
    const value = await setup()
    try {
      const operations = [
        { type: 'insertFragment', anchor: null, placement: 'start', source: 'First body.' }
      ]
      await expect(value.propose(operations)).rejects.toThrow('Read the empty section')
      await value.toolRead({ view: 'summary' })
      const proposal = await value.propose(operations)
      const id = proposal.proposalId
      expect(pendingV2(value.ctx, id)).toMatchObject({
        proposalId: id,
        baseRevisionId: value.read().revisionId,
        fragments: [{ source: 'First body.' }]
      })
      expect((await value.service.approveAutomatically(agentSessionId, id, true)).outcome).toBe(
        'pending_review'
      )
      await expect(
        value.service.approve({ projectSessionId, agentSessionId, proposalId: id })
      ).rejects.toThrow('Review the rendered proposal')
      await expect(decideV2(value.ctx, id, 'accept')).rejects.toThrow(
        'Review the rendered proposal'
      )
      expect(value.read().fragments).toEqual([])
      await value.accept(id)
      const committed = value.read()
      expect(committed.fragments).toMatchObject([{ source: 'First body.' }])
      await value.accept(id)
      expect(value.read()).toEqual(committed)
      expect(value.recordApprovalDecision).toHaveBeenCalledTimes(1)
    } finally {
      value.database.close()
    }
  })

  it('requires complete source reads and refreshes independent stale changes for fresh review', async () => {
    const value = await setup()
    try {
      const first = { fragmentId: randomUUID(), source: `${'a'.repeat(16_384)}\n\n` }
      const second = { fragmentId: randomUUID(), source: 'Unrelated.' }
      const base = value.commit([first, second])
      const operations = [
        {
          type: 'replaceFragment',
          target: { fragmentId: first.fragmentId, expectedHash: sha256(first.source) },
          source: 'Shorter.\n\n'
        }
      ]
      await value.toolRead({ view: 'summary' })
      await value.toolRead({ view: 'source', fragmentId: first.fragmentId })
      await expect(value.propose(operations)).rejects.toThrow('Read the complete target fragment')
      await value.toolRead({ view: 'source', fragmentId: first.fragmentId, offset: 16_384 })
      const proposal = await value.propose(operations)
      expect(value.read().revisionId).toBe(base.revisionId)
      const current = value.commit([first, { ...second, source: 'Independent edit.' }])
      const refreshed = pendingV2(value.ctx, proposal.proposalId)
      expect(refreshed).toMatchObject({
        baseRevisionId: current.revisionId,
        fragments: [{ source: 'Shorter.\n\n' }, { source: 'Independent edit.' }]
      })
      const replacementId = refreshed?.proposalId ?? ''
      expect(replacementId).not.toBe(proposal.proposalId)
      expect(
        value.service.list(agentSessionId).find(({ proposalId }) => proposalId === replacementId)
      ).toMatchObject({ replacesProposalId: proposal.proposalId, status: 'pending' })
      await expect(value.accept(proposal.proposalId)).rejects.toThrow('no longer pending')
      await value.accept(replacementId)
      expect(value.read().fragments).toEqual(refreshed?.fragments)
    } finally {
      value.database.close()
    }
  })

  it('keeps the reviewed candidate pending while a draft exists and rejects unsupported citation evidence', async () => {
    const value = await setup()
    try {
      const base = value.read()
      await value.toolRead({ view: 'summary' })
      const insertion = { type: 'insertFragment', anchor: null, placement: 'start' }
      await expect(
        value.propose([{ ...insertion, source: 'New claim \\cite{unregistered}.' }])
      ).rejects.toThrow('Read and cite evidence')
      const { proposalId } = await value.propose([{ ...insertion, source: 'Proposed text.' }])
      value.database.immediate((db) =>
        saveDraft(db, {
          action: 'save',
          baseRevisionId: base.revisionId,
          sectionId: base.sectionId,
          generation: 0,
          source: 'Private draft.'
        })
      )
      await expect(value.accept(proposalId)).rejects.toThrow('Submit or discard the section draft')
      expect(value.read()).toEqual(base)
      expect(value.service.list(agentSessionId)).toMatchObject([{ proposalId, status: 'pending' }])
    } finally {
      value.database.close()
    }
  })

  it('creates an image candidate after generation and writes the figure only after rendered review', async () => {
    const value = await setup(true)
    try {
      await value.toolRead({ view: 'summary' })
      const request = await value.proposeImage()
      const approve = (proposalId: string) =>
        value.service.approve({
          projectSessionId,
          agentSessionId,
          proposalId
        })
      const generated = await approve(request.proposalId)
      expect(generated.outcome).toBe('refresh_required')
      expect(generated.proposal).toMatchObject({
        replacesProposalId: request.proposalId,
        status: 'pending'
      })
      const candidateId = generated.proposal.proposalId
      expect(pendingV2(value.ctx, candidateId)?.fragments[0]?.source).toMatch(
        /\\writellmfigure\{[a-f0-9-]+\}\{Evidence flow\}\{Evidence flow diagram\}\{0\.8\}/u
      )
      expect(value.read().fragments).toEqual([])
      await expect(approve(candidateId)).rejects.toThrow('Review the rendered proposal')
      await value.accept(candidateId)
      expect(value.read().fragments[0]?.source).toContain('\\writellmfigure')
    } finally {
      value.database.close()
    }
  })

  it('keeps invalid LaTeX available for review or rejection without granting revision authority', async () => {
    const value = await setup()
    try {
      const base = value.read()
      await value.toolRead({ view: 'summary' })
      const { proposalId } = await value.propose([
        { type: 'insertFragment', anchor: null, placement: 'start', source: 'Broken $x + ' }
      ])
      expect(pendingV2(value.ctx, proposalId)?.fragments).toMatchObject([
        { source: 'Broken $x + ' }
      ])
      await expect(value.accept(proposalId)).rejects.toThrow('Invalid LaTeX')
      expect(value.read()).toEqual(base)
      await decideV2(value.ctx, proposalId, 'reject')
      expect(value.service.list(agentSessionId)).toMatchObject([{ proposalId, status: 'rejected' }])
    } finally {
      value.database.close()
    }
  })

  it('allows reviewed outlines without a body and blocks layout changes without a preview', async () => {
    const value = await setup()
    try {
      const first = await value.proposeOutline('Reviewed outline')
      const approve = (proposalId: string) =>
        value.service.approve({
          projectSessionId,
          agentSessionId,
          proposalId
        })
      expect(
        (await value.service.approveAutomatically(agentSessionId, first.proposalId, true)).outcome
      ).toBe('pending_review')
      expect((await approve(first.proposalId)).outcome).toBe('applied')
      expect(value.manuscript.getSection(value.read().sectionId).title).toBe('Reviewed outline')
      value.commit([{ fragmentId: randomUUID(), source: 'Accepted body.' }])
      const second = await value.proposeOutline('Unreviewed layout')
      const candidate = pendingV2(value.ctx, second.proposalId)
      expect(candidate?.outline?.after).toContain('Unreviewed layout')
      await expect(approve(second.proposalId)).rejects.toThrow('Review the rendered proposal')
      expect(value.manuscript.getSection(value.read().sectionId).title).toBe('Reviewed outline')
      await value.accept(second.proposalId)
      expect(value.manuscript.getSection(value.read().sectionId).title).toBe('Unreviewed layout')
    } finally {
      value.database.close()
    }
  })
})
