import type { V2Result } from '../../shared/contracts/editor-v2'
import { readV2Section } from '../editor-v2/revisions'
import { projectOutline } from '../editor-v2/outline'
import { manuscriptFormat } from '../manuscript/section-repository'
import type { ProjectContext } from '../project/project-context'
import type { MutationProposalTable } from '../project/database-types'
import { MutationProposalError } from './mutation-errors'
import { proposalFromRow } from './mutation-storage'
import { buildRejectedProposalRevisionPrompt } from './prompts/task-prompts'
import { formatPromptBlock } from './prompts/prompt-block'
import { applyV2Operations } from './v2-fragment-mutations'

export function pendingV2(ctx: ProjectContext, proposalId?: string): V2Result['proposal'] {
  const row = ctx.database.read((database) => {
    if (manuscriptFormat(database) !== 'v2') return undefined
    const filter =
      proposalId === undefined
        ? "AND proposal.status = 'pending'"
        : 'AND proposal.mutation_proposal_id = ?'
    return database
      .prepare(
        `SELECT proposal.* FROM mutation_proposals proposal
       JOIN agent_sessions session USING (agent_session_id)
       JOIN agent_effective_events event ON event.agent_event_id = proposal.tool_call_event_id
       WHERE session.status = 'active' AND (
         (proposal.kind = 'section_patch' AND json_type(proposal.payload_json, '$.mutation.v2') = 'object')
         OR (proposal.kind='outline_patch' AND EXISTS (
           SELECT 1 FROM sections JOIN section_revisions ON section_revision_id=current_revision_id
           WHERE deleted_at IS NULL AND content_json <> '[]'
         )))
         ${filter}
       ORDER BY proposal.created_at, proposal.mutation_proposal_id LIMIT 1`
      )
      .get(...(proposalId === undefined ? [] : [proposalId])) as MutationProposalTable | undefined
  })
  if (row === undefined || row.status !== 'pending') return undefined
  if (row.kind === 'outline_patch') return projectOutline(ctx, row)
  const refreshed = ctx.agentMutations.refreshV2(row.agent_session_id, row.mutation_proposal_id)
  const payload = refreshed.payload
  if (
    refreshed.status !== 'pending' ||
    payload.kind !== 'section_patch' ||
    !('v2' in payload.mutation)
  )
    return undefined
  const mutation = payload.mutation
  return ctx.database.read((database) => {
    const section = readV2Section(database, mutation.sectionId)
    if (section.revisionId !== mutation.baseRevisionId) return undefined
    return {
      proposalId: refreshed.proposalId,
      sectionId: section.sectionId,
      baseRevisionId: section.revisionId,
      fragments: applyV2Operations(section.fragments, mutation.v2.operations)
    }
  })
}

export async function decideV2(
  ctx: ProjectContext,
  proposalId: string,
  action: 'accept' | 'reject' | 'requestChanges',
  feedback?: string
): Promise<void> {
  const proposal = ctx.database.read((database) => {
    if (manuscriptFormat(database) !== 'v2') return undefined
    const row = database
      .prepare(
        `SELECT proposal.* FROM mutation_proposals proposal
       JOIN agent_sessions session USING (agent_session_id)
       JOIN agent_effective_events event ON event.agent_event_id = proposal.tool_call_event_id
       WHERE proposal.mutation_proposal_id = ? AND session.status = 'active'`
      )
      .get(proposalId) as MutationProposalTable | undefined
    return row === undefined ? undefined : proposalFromRow(row)
  })
  if (
    proposal === undefined ||
    (proposal.payload.kind !== 'outline_patch' &&
      (proposal.payload.kind !== 'section_patch' || !('v2' in proposal.payload.mutation)))
  ) {
    throw new MutationProposalError('proposal_not_found', 'The LaTeX proposal is unavailable')
  }
  const { agentSessionId, agentRunId } = proposal
  if (action === 'accept' && ['applied', 'satisfied'].includes(proposal.status)) return
  if (action !== 'accept' && proposal.status === 'rejected') return
  if (proposal.status !== 'pending') {
    throw new MutationProposalError('proposal_not_pending', 'The proposal is no longer pending')
  }
  if (action === 'accept') {
    const result = await ctx.agentMutations.approveV2(agentSessionId, proposalId)
    if (result.outcome === 'refresh_required') {
      throw new MutationProposalError(
        'stale_base',
        'Review the refreshed proposal before accepting it'
      )
    }
    if (result.outcome === 'conflict')
      throw new MutationProposalError('stale_base', result.conflict.message)
    await ctx.agentSessions.recordApprovalDecision({
      agentSessionId,
      agentRunId,
      proposalId,
      decision: 'approved',
      continueRequested: false
    })
    return
  }

  const requestChanges = action === 'requestChanges'
  const reason =
    feedback?.trim().slice(0, 4_096) ||
    (requestChanges ? 'Revise the proposed LaTeX change.' : 'Rejected in the manuscript.')
  const rejected = ctx.agentMutations.reject({
    projectSessionId: ctx.projectSessionId,
    agentSessionId,
    proposalId,
    reason,
    continueRequested: requestChanges
  })
  await ctx.agentSessions.recordApprovalDecision({
    agentSessionId,
    agentRunId,
    proposalId,
    decision: 'rejected',
    continueRequested: requestChanges
  })
  if (requestChanges) {
    await ctx.agentSessions.startRun({
      agentSessionId,
      interactionMode: 'write',
      prompt: [
        buildRejectedProposalRevisionPrompt(rejected.proposal),
        formatPromptBlock({
          tag: 'PREVIOUS_CANDIDATE',
          content: proposal.payload.preview.afterText,
          instructionSemantics: 'false'
        })
      ].join('\n\n'),
      editorContext: {
        activeSectionId:
          proposal.payload.kind === 'section_patch' ? proposal.payload.mutation.sectionId : null,
        activeBlockId: null,
        selectedBlockIds: []
      },
      presentation: {
        kind: 'review_feedback',
        displayContent: reason,
        revisionOfProposalId: proposalId
      }
    })
  }
}
