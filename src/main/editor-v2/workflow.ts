import type { Logger } from 'pino'
import type { V2Request, V2Result } from '../../shared/contracts/editor-v2'
import { pendingV2, decideV2 } from '../agent/v2-proposals'
import type { ProjectContext } from '../project/project-context'
import type { ProjectManager } from '../project/project-manager'
import { assembleV2 } from './assembly'
import { chooseSectionSource } from './import-source'
import { createV2Compiler, V2CompileError } from './compiler'
import { cancelV2Conversion, convertV2 } from './conversion'
import { renderV2, rebindV2, cancelV2, exportV2, locateV2, revokeV2 } from './rendering'
import { readV2View } from './read-view'
import { withV2Review, recordV2Diagnostic } from './review'
import {
  readV2Section,
  saveDraft,
  readDraft,
  undoTarget,
  splitFragments,
  commitV2Section,
  V2RevisionConflict
} from './revisions'
import { V2TexError } from './tex-grammar'
import type { V2Compiler, V2Section, V2Snapshot } from './types'

type Log = Pick<Logger, 'info' | 'warn' | 'error'>
type Manager = Pick<
  ProjectManager,
  'assertActiveSession' | 'assertMutationSession' | 'withV2Barrier'
>
type Submission = Extract<V2Request, { action: 'submit' | 'discard' | 'undo' }>
type Proposal = NonNullable<V2Result['proposal']>
const requests = new Map<string, symbol>()
const reviewed = new Map<string, { proposal: Proposal; digest: string }>()
const conflict: V2Result = {
  status: 'conflict',
  message: 'The manuscript changed. Reload the section before trying again.'
}
const cancelled: V2Result = { status: 'cancelled' }

export function revokeWorkflow(sessionId: string): void {
  requests.delete(sessionId)
  reviewed.delete(sessionId)
  cancelV2Conversion(sessionId)
  revokeV2(sessionId)
}

function load(ctx: ProjectContext, sectionId?: string): V2Result {
  const target = sectionId ?? ctx.manuscript.listSections()[0]?.sectionId
  const proposal = pendingV2(ctx)
  if (!target) return { status: 'empty', proposal }
  return ctx.database.read((db) => {
    const section = readV2Section(db, target)
    return {
      status: section.fragments.length ? 'ready' : 'empty',
      ...section,
      draft: readDraft(db, target),
      proposal
    }
  })
}

export function saveV2Draft(
  ctx: ProjectContext,
  request: Extract<V2Request, { action: 'save' }>
): V2Result {
  if (ctx.manifest.manuscriptFormat !== 'v2') throw new Error('Expected a V2 project')
  const draft = ctx.database.immediate((db) => saveDraft(db, request))
  return { status: 'saved', draft, sectionId: request.sectionId, revisionId: draft.baseRevisionId }
}

function discard(ctx: ProjectContext, request: Submission): void {
  ctx.database.immediate((db) => {
    const deleted = db
      .prepare(
        'DELETE FROM section_drafts WHERE section_id=? AND base_revision_id=? AND generation=?'
      )
      .run(request.sectionId, request.baseRevisionId, request.generation)
    if (deleted.changes !== 1) throw new V2RevisionConflict('Draft changed before discard')
  })
}

function manualTarget(ctx: ProjectContext, request: Submission) {
  return ctx.database.read((db) => {
    const { sectionId, baseRevisionId, generation } = request
    const section = readV2Section(db, sectionId)
    const draft = readDraft(db, sectionId)
    if (section.revisionId !== baseRevisionId)
      throw new V2RevisionConflict('Section changed before submission')
    if (request.action === 'undo') {
      if (draft || generation !== 0) throw new V2RevisionConflict('Undo requires a clean section')
      return { target: undoTarget(db, sectionId), draft: null }
    }
    if (!draft || draft.generation !== generation || draft.baseRevisionId !== baseRevisionId)
      throw new V2RevisionConflict('Draft changed before submission')
    return {
      target: { ...section, fragments: splitFragments(draft.source, section.fragments) },
      draft
    }
  })
}

function asSection(proposal: Proposal): V2Section {
  return {
    sectionId: proposal.sectionId,
    revisionId: proposal.baseRevisionId,
    fragments: proposal.fragments
  }
}

function assertProposal(ctx: ProjectContext, proposal: Proposal): void {
  const current = pendingV2(ctx, proposal.proposalId)
  if (!current || JSON.stringify(current) !== JSON.stringify(proposal))
    throw new V2RevisionConflict('Proposal changed')
  ctx.database.read((db) => {
    if (
      readV2Section(db, proposal.sectionId).revisionId !== proposal.baseRevisionId ||
      readDraft(db, proposal.sectionId)
    )
      throw new V2RevisionConflict('Resolve the section draft or changed revision before approval')
  })
}

async function materialize(ctx: ProjectContext, manager: Manager, section: V2Section, log: Log) {
  try {
    await ctx.editorPersistence.materializeV2(section, () =>
      manager.assertActiveSession(ctx.projectSessionId)
    )
  } catch (err) {
    log.error(
      { event: 'editor_v2.materialization.failed', err, sectionId: section.sectionId },
      'Accepted revision requires mirror repair'
    )
  }
}

export async function runV2(
  manager: Manager,
  ctx: ProjectContext,
  request: V2Request,
  log: Log,
  compiler?: V2Compiler
): Promise<V2Result> {
  const id = ctx.projectSessionId
  const { action } = request
  const active = () => manager.assertActiveSession(id)
  const mutate = () => manager.assertMutationSession(id)
  const capture = (target?: V2Section, flush = false, outline?: Proposal['outline']) =>
    manager.withV2Barrier(
      id,
      (current) =>
        assembleV2(current, outline ? undefined : target, engine().identity, outline?.sections),
      flush
    )
  const engine = () => (compiler ??= createV2Compiler(log))
  try {
    active()
    if (action === 'conversionPlan' || action === 'convert') {
      if (ctx.manifest.manuscriptFormat === 'v2') throw new Error('Conversion requires V1')
      return await manager.withV2Barrier(
        id,
        (current) =>
          convertV2(
            current,
            request.action === 'convert' ? request : { action: 'conversionPlan' },
            engine(),
            { log }
          ),
        true
      )
    }
    if (action === 'cancel') cancelV2Conversion(id)
    if (action !== 'cancel' && ctx.manifest.manuscriptFormat !== 'v2')
      throw new Error('Expected a V2 project')
    switch (action) {
      case 'load':
        return load(ctx, request.sectionId)
      case 'readView': {
        const readView = await readV2View(ctx)
        active()
        return { status: readView.sections.length ? 'ready' : 'empty', readView }
      }
      case 'appendTex': {
        mutate()
        const text = await chooseSectionSource()
        if (!text) return cancelled
        const current = mutate()
        const section = current.database.read((db) => readV2Section(db, request.sectionId))
        const draft = current.database.read((db) => readDraft(db, request.sectionId))
        if (
          section.revisionId !== request.baseRevisionId ||
          (draft?.generation ?? 0) !== request.generation
        )
          return conflict
        const prior = draft?.source ?? section.fragments.map((fragment) => fragment.source).join('')
        const source = prior ? `${prior}\n\n${text}` : text
        saveV2Draft(current, { ...request, action: 'save', source })
        return load(current, request.sectionId)
      }
      case 'save':
        return saveV2Draft(mutate(), request)
      case 'discard':
        discard(mutate(), request)
        return load(ctx, request.sectionId)
      case 'cancel':
        requests.delete(id)
        cancelV2(id)
        return cancelled
      case 'locate': {
        const result = locateV2(ctx, request)
        const targets = result.selection ? [result.selection] : result.candidates
        if (!targets) return result
        return ctx.database.read((db) => {
          const sections = new Map<string, V2Section>()
          for (const target of targets) {
            const section = sections.get(target.sectionId) ?? readV2Section(db, target.sectionId)
            sections.set(target.sectionId, section)
            const fragment = section.fragments.find((f) => f.fragmentId === target.fragmentId)
            if (
              section.revisionId !== target.revisionId ||
              !fragment ||
              fragment.source.slice(target.start, target.end).replace(/\s+/gu, ' ') !==
                request.text.trim().replace(/\s+/gu, ' ')
            )
              return conflict
          }
          return result
        })
      }
      case 'exportPdf':
      case 'exportSource': {
        const snapshot = await capture(undefined, true)
        return await exportV2(
          active(),
          snapshot,
          action === 'exportPdf' ? request.digest : undefined,
          action === 'exportSource' ? request : undefined
        )
      }
      case 'reject':
      case 'requestChanges': {
        const proposal = pendingV2(ctx, request.proposalId)
        if (!proposal) return conflict
        if (proposal.proposalId !== request.proposalId) return conflict
        await decideV2(mutate(), request.proposalId, action, request.feedback)
        reviewed.delete(id)
        return load(active(), proposal.sectionId)
      }
      case 'accept': {
        const approval = reviewed.get(id)
        if (!approval || approval.proposal.proposalId !== request.proposalId) return conflict
        const { proposal, digest } = approval
        mutate()
        await manager.withV2Barrier(
          id,
          async (current) => {
            assertProposal(current, proposal)
            const snapshot = await assembleV2(
              current,
              proposal.outline ? undefined : asSection(proposal),
              engine().identity,
              proposal.outline?.sections
            )
            if (snapshot.digest !== digest || reviewed.get(id) !== approval)
              throw new V2RevisionConflict('Review inputs changed')
            await withV2Review(
              current.database,
              proposal.proposalId,
              (db) => {
                if (reviewed.get(id) !== approval) throw new V2RevisionConflict('Preview revoked')
                active()
                if (
                  readDraft(db, proposal.sectionId) ||
                  readV2Section(db, proposal.sectionId).revisionId !== proposal.baseRevisionId
                )
                  throw new V2RevisionConflict('Section changed during review')
              },
              () => decideV2(current, proposal.proposalId, 'accept')
            )
            reviewed.delete(id)
          },
          true
        )
        return {
          ...load(active(), proposal.outline ? undefined : proposal.sectionId),
          ...(await renderV2(active(), await capture(), engine()))
        }
      }
    }
    const ticket = Symbol(action)
    requests.set(id, ticket)
    const current = () => requests.get(id) === ticket
    cancelV2(id)
    const proposal = action === 'candidate' ? pendingV2(ctx, request.proposalId) : undefined
    if (action === 'candidate' && !proposal) return conflict
    const submission =
      action === 'submit' || action === 'undo' ? manualTarget(ctx, request) : undefined
    const target = proposal ? asSection(proposal) : submission?.target
    const snapshot = await capture(target, false, proposal?.outline)
    if (!current()) return cancelled
    if (target && engine().identity === 'editor-v2:unavailable') {
      ctx.database.read((db) => recordV2Diagnostic(db, { code: 'unavailable' }))
      return {
        status: 'unavailable',
        message: 'The offline LaTeX compiler is unavailable.',
        proposal
      }
    }
    const result = await renderV2(active(), snapshot, engine(), target !== undefined)
    if (!current()) return cancelled
    active()
    ctx.database.read((db) =>
      recordV2Diagnostic(
        db,
        result.status === 'failed' || result.status === 'unavailable'
          ? { code: result.status, line: result.line }
          : null
      )
    )
    if (result.status !== 'ready') return { ...result, proposal }
    if (proposal) {
      reviewed.set(id, { proposal, digest: snapshot.digest })
      return { ...result, proposal }
    }
    if (!submission || (action !== 'submit' && action !== 'undo')) return result
    const committed = await manager.withV2Barrier(
      id,
      async (context) => {
        const recheck = await assembleV2(context, submission.target, engine().identity)
        active()
        if (!current() || recheck.digest !== snapshot.digest)
          throw new V2RevisionConflict('Render inputs changed')
        return context.database.immediate((db) => {
          const draft = readDraft(db, request.sectionId)
          if (
            draft?.generation !== submission.draft?.generation ||
            draft?.source !== submission.draft?.source ||
            draft?.baseRevisionId !== submission.draft?.baseRevisionId
          )
            throw new V2RevisionConflict('Draft changed during rendering')
          const accepted = commitV2Section(
            db,
            submission.target,
            action === 'undo' ? 'undo' : 'manual'
          )
          if (draft) {
            const deleted = db
              .prepare(
                'DELETE FROM section_drafts WHERE section_id=? AND base_revision_id=? AND generation=?'
              )
              .run(request.sectionId, request.baseRevisionId, request.generation)
            if (deleted.changes !== 1)
              throw new V2RevisionConflict('Submitted draft is no longer current')
          }
          return accepted
        })
      },
      false
    )
    reviewed.delete(id)
    rebindV2(ctx, rebind(snapshot, committed))
    await materialize(ctx, manager, committed, log)
    log.info(
      {
        event: 'editor_v2.revision.accepted',
        sectionId: committed.sectionId,
        revisionId: committed.revisionId
      },
      'Manuscript revision accepted'
    )
    return { ...result, ...load(active(), committed.sectionId), status: 'ready' }
  } catch (err) {
    log.error(
      { event: 'editor_v2.request.failed', err, action, projectSessionId: id },
      'Manuscript operation failed'
    )
    if (err instanceof V2RevisionConflict) return conflict
    if (err instanceof V2TexError || err instanceof V2CompileError) {
      if (action !== 'readView')
        active().database.read((db) => recordV2Diagnostic(db, { code: err.code, line: err.line }))
      return {
        status: err.code === 'unavailable' ? 'unavailable' : 'failed',
        line: err.line,
        message:
          err instanceof V2TexError
            ? err.message
            : 'The offline compiler could not render this manuscript.'
      }
    }
    return { status: 'failed', message: 'The manuscript operation could not be completed.' }
  }
}

function rebind(snapshot: V2Snapshot, accepted: V2Section): V2Snapshot {
  return {
    ...snapshot,
    sections: snapshot.sections.map((section) =>
      section.sectionId === accepted.sectionId ? accepted : section
    ),
    map: snapshot.map.map((entry) =>
      entry.sectionId === accepted.sectionId ? { ...entry, revisionId: accepted.revisionId } : entry
    )
  }
}
