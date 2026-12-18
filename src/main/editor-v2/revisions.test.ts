import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pino from 'pino'
import { afterEach, describe, expect, it } from 'vitest'
import { manuscriptReferenceIndexSchema } from '../../shared/contracts/manuscript'
import { sha256 } from '../../shared/hash'
import { ManuscriptAssetService } from '../manuscript/asset-service'
import {
  EditorPersistenceService,
  sectionMaterializationPath
} from '../manuscript/editor-persistence-service'
import { ManuscriptService } from '../manuscript/manuscript-service'
import { pruneSectionRevisionBodies } from '../manuscript/revision-retention'
import { SectionRepository } from '../manuscript/section-repository'
import { initializeProjectDatabase, openProjectDatabase } from '../project/project-database'
import type { ProjectManifest } from '../project/project-manifest'
import {
  commitV2Section,
  readDraft,
  readV2Section,
  saveDraft,
  splitFragments,
  undoTarget,
  V2RevisionConflict
} from './revisions'
import type { V2Section } from './types'

const log = pino({ level: 'silent' })
const cleanup: Array<() => Promise<void>> = []

async function fixture() {
  const projectRoot = await mkdtemp(join(tmpdir(), 'writellm-v2-revisions-'))
  const projectId = randomUUID()
  const manifest: ProjectManifest = {
    format: 'writellm-project',
    formatVersion: 1,
    projectId,
    createdAt: new Date().toISOString(),
    manuscriptFormat: 'v2'
  }
  const database = await initializeProjectDatabase({
    projectRoot,
    manifest,
    applicationVersion: 'test',
    log
  })
  cleanup.push(async () => {
    database.close()
    await rm(projectRoot, { recursive: true, force: true })
  })
  const manuscript = new ManuscriptService({ database, projectId, log })
  const persistence = new EditorPersistenceService({
    projectRoot,
    projectId,
    database,
    manuscript,
    log
  })
  const assets = new ManuscriptAssetService({ projectRoot, projectId, database, log })
  const sectionId = manuscript.listSections()[0].sectionId
  const read = () => database.read((db) => readV2Section(db, sectionId))
  const commit = (source: string, before: V2Section = read()) =>
    database.immediate((db) =>
      commitV2Section(
        db,
        { ...before, fragments: splitFragments(source, before.fragments) },
        'manual'
      )
    )
  return {
    projectRoot,
    manifest,
    database,
    manuscript,
    persistence,
    assets,
    sectionId,
    read,
    commit
  }
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dispose) => dispose()))
})

function storeTestImage(assets: ManuscriptAssetService) {
  const bytes = Buffer.alloc(24)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes)
  bytes.write('IHDR', 12)
  bytes.writeUInt32BE(10, 16)
  bytes.writeUInt32BE(10, 20)
  return assets.store({ bytes, mimeType: 'image/png', sourceType: 'upload' })
}

describe('Editor V2 revision authority', () => {
  it('preserves line endings, source bytes, and unambiguous identities', () => {
    const before = splitFragments('First paragraph.\n\nSecond paragraph.\n', [])
    const next = splitFragments('First\r\nparagraph.\r\n\r\nSecond changed.\r\n', before)
    expect(next.map(({ fragmentId }) => fragmentId)).toEqual(
      before.map(({ fragmentId }) => fragmentId)
    )
    expect(next.map(({ source }) => source).join('')).toBe('First\nparagraph.\n\nSecond changed.\n')
    expect(
      splitFragments('First\n\nparagraph.\n\nSecond changed.\n', next).map(
        ({ fragmentId }) => fragmentId
      )
    ).not.toContain(next[0].fragmentId)
    expect(splitFragments('Second changed.\n', next)[0].fragmentId).toBe(next[1].fragmentId)
  })

  it('stores one versioned revision and leaves retries and stale bases separate', async () => {
    const { database, read, commit, sectionId } = await fixture()
    const initial = read()
    const saved = commit('An accepted line.  % comment\r\n')
    expect(saved).toEqual(read())
    const stored = database.read((db) =>
      db
        .prepare('SELECT * FROM section_revisions WHERE section_revision_id = ?')
        .get(saved.revisionId)
    )
    const content = JSON.stringify(saved.fragments)
    expect(stored).toMatchObject({
      content_json: content,
      content_hash: sha256(`v6:${content}`),
      content_schema_version: 6,
      prior_revision_id: initial.revisionId
    })
    expect(commit('An accepted line.  % comment\n')).toEqual(saved)
    expect(() => commit('Stale replacement.', initial)).toThrow(V2RevisionConflict)
    const restored = database.immediate((db) =>
      commitV2Section(db, undoTarget(db, sectionId), 'undo')
    )
    expect(restored).toMatchObject({ sectionId, fragments: initial.fragments })
    expect(restored.revisionId).not.toBe(initial.revisionId)
  })

  it('keeps generation-checked incomplete drafts out of accepted reads and mirrors', async () => {
    const { database, commit, manuscript, manifest, persistence, projectRoot, sectionId } =
      await fixture()
    const saved = commit('Accepted source.\n')
    const request = {
      action: 'save' as const,
      sectionId,
      baseRevisionId: saved.revisionId,
      generation: 0,
      source: '\\emph{unfinished\r\n'
    }
    const draft = database.read((db) => saveDraft(db, request))
    expect(draft).toMatchObject({ generation: 1, source: '\\emph{unfinished\n' })
    expect(database.read((db) => saveDraft(db, request))).toEqual(draft)
    expect(() =>
      database.read((db) => saveDraft(db, { ...request, source: 'Stale text.' }))
    ).toThrow(V2RevisionConflict)
    expect(manuscript.captureV2AgentSnapshot()?.sections).toEqual([saved])
    await persistence.repairAll()
    const path = join(projectRoot, sectionMaterializationPath(sectionId, 'v2'))
    expect(await readFile(path, 'utf8')).toBe('Accepted source.\n')
    await writeFile(path, 'External change.')
    await persistence.repairAll()
    expect(await readFile(path, 'utf8')).toBe('Accepted source.\n')
    database.close()
    const reopened = await openProjectDatabase({
      projectRoot,
      manifest,
      applicationVersion: 'test',
      log
    })
    try {
      expect(reopened.read((db) => readDraft(db, sectionId))).toEqual(draft)
      expect(reopened.read((db) => readV2Section(db, sectionId))).toEqual(saved)
    } finally {
      reopened.close()
    }
  })

  it('projects citation clusters and locators from the accepted TeX', async () => {
    const { manuscript, commit } = await fixture()
    const accepted = commit('Showing \\emph{text}. \\cite[3-5]{first,second}\n% \\cite{ignored}\n')
    const { entries } = manuscriptReferenceIndexSchema.parse(manuscript.getReferenceIndex())
    expect(entries.map(({ citationKey }) => citationKey)).toEqual(['first', 'second'])
    expect(entries[0].occurrences[0]).toMatchObject({
      blockId: accepted.fragments[0].fragmentId,
      sectionRevisionId: accepted.revisionId,
      pageIndex: 2,
      pageEndIndex: 4
    })
    expect(entries[0].occurrences[0].clusterId).toBe(entries[1].occurrences[0].clusterId)
    expect(manuscript.getWorkspace().wordCount).toBe(2)
  })

  it('creates LaTeX outline sections and rejects legacy writes', async () => {
    const { database, manuscript, read } = await fixture()
    const current = read()
    const workspace = manuscript.getWorkspace()
    expect(workspace.sections[0].revision.contentSchemaVersion).toBe(6)
    const child = manuscript.createSection({
      title: 'Child',
      parentSectionId: current.sectionId,
      position: 0,
      baseOutlineVersion: workspace.outlineVersion
    })
    expect(database.read((db) => readV2Section(db, child.sectionId)).fragments).toEqual([])
    expect(() =>
      database.immediate((db) =>
        SectionRepository.insertRevision(db, {
          revisionId: randomUUID(),
          sectionId: child.sectionId,
          revisionNumber: 2,
          priorRevisionId: child.currentRevisionId,
          source: 'manual',
          sourceClass: 'manual_checkpoint',
          content: [],
          agentRunId: null,
          agentToolCallId: null,
          agentProposalId: null,
          createdAt: new Date().toISOString()
        })
      )
    ).toThrow('BlockNote revisions require a BlockNote manuscript')
    expect(() => manuscript.assemble()).toThrow('Manuscript format')
    database.read((db) =>
      saveDraft(db, {
        action: 'save',
        sectionId: child.sectionId,
        baseRevisionId: child.currentRevisionId,
        generation: 0,
        source: 'Unsaved outline section text.'
      })
    )
    expect(() =>
      database.immediate((db) =>
        SectionRepository.tombstone(db, child.sectionId, new Date().toISOString())
      )
    ).toThrow('Discard or submit the section draft')
  })

  it('protects draft and Undo dependencies during revision pruning and asset deletion', async () => {
    const { assets, database, commit, sectionId } = await fixture()
    const asset = await storeTestImage(assets)
    const figure = `\\writellmfigure{${asset.assetId}}{Caption}{Description}{0.8}`
    const base = commit('Draft base.')
    database.read((db) =>
      saveDraft(db, {
        action: 'save',
        sectionId,
        baseRevisionId: base.revisionId,
        generation: 0,
        source: figure
      })
    )
    await expect(assets.deleteUnprotected(asset.assetId)).resolves.toMatchObject({
      outcome: 'protected',
      reasons: ['retained_draft']
    })
    const acceptedFigure = commit(figure)
    const workspace = await assets.listWorkspace({
      usage: 'used',
      source: 'all',
      limit: 20,
      projectSessionId: 'test'
    })
    expect(workspace.items[0].currentReferences[0].blockId).toBe(
      acceptedFigure.fragments[0].fragmentId
    )
    commit('Head.')
    const retained = (revisionId: string) =>
      database.read((db) =>
        db
          .prepare(
            'SELECT content_body_retained FROM section_revisions WHERE section_revision_id = ?'
          )
          .pluck()
          .get(revisionId)
      )
    database.immediate((db) => {
      db.prepare("UPDATE section_revisions SET created_at = '2020-01-01T00:00:00.000Z'").run()
      pruneSectionRevisionBodies(db, sectionId)
    })
    expect(retained(base.revisionId)).toBe(1)
    expect(retained(acceptedFigure.revisionId)).toBe(1)
    await expect(assets.deleteUnprotected(asset.assetId)).resolves.toMatchObject({
      outcome: 'protected',
      reasons: expect.arrayContaining(['retained_history', 'retained_draft'])
    })
    database.immediate((db) =>
      db.prepare('DELETE FROM section_drafts WHERE section_id = ?').run(sectionId)
    )
    commit('New head.')
    expect(retained(base.revisionId)).toBe(0)
    expect(retained(acceptedFigure.revisionId)).toBe(0)
    await expect(assets.deleteUnprotected(asset.assetId)).resolves.toMatchObject({
      outcome: 'deleted'
    })
  })

  it('protects figures split across fragments in a pending proposal', async () => {
    const { assets, database, commit, sectionId } = await fixture()
    const asset = await storeTestImage(assets)
    const base = commit('First paragraph.\n\nSecond paragraph.\n')
    const proposalId = randomUUID()
    const [sessionId, runId, eventId] = [randomUUID(), randomUUID(), randomUUID()]
    const now = new Date().toISOString()
    const body = [`\\writel`, `lmfigure{${asset.assetId}}{Caption}{Description}{0.8}`]
    const operations = base.fragments.map((fragment, index) => ({
      type: 'replaceFragment',
      target: { fragmentId: fragment.fragmentId, expectedHash: sha256(fragment.source) },
      source: body[index]
    }))
    const payload = {
      kind: 'section_patch',
      mutation: {
        schemaVersion: 1,
        sectionId,
        baseRevisionId: base.revisionId,
        operations: [],
        citationIds: [],
        v2: { operations }
      }
    }
    database.immediate((db) => {
      db.prepare(`INSERT INTO agent_sessions (
        agent_session_id, title, pi_runtime_version, event_schema_version, status, created_at, updated_at
      ) VALUES (?, 'Test', 'test', 3, 'active', ?, ?)`).run(sessionId, now, now)
      db.prepare(`INSERT INTO agent_runs (
        agent_run_id, agent_session_id, status, provider_id, model_id,
        provider_fingerprint, model_fingerprint, editor_context_json, started_at, created_at, updated_at
      ) VALUES (?, ?, 'running', 'provider', 'model', ?, ?, '{}', ?, ?, ?)`).run(
        runId,
        sessionId,
        'a'.repeat(64),
        'b'.repeat(64),
        now,
        now,
        now
      )
      db.prepare(`INSERT INTO agent_events (
        agent_event_id, agent_session_id, agent_run_id, sequence, type, payload_json, created_at
      ) VALUES (?, ?, ?, 1, 'tool_call', '{}', ?)`).run(eventId, sessionId, runId, now)
      db.prepare(`INSERT INTO mutation_proposals (
        mutation_proposal_id, agent_session_id, agent_run_id, tool_call_event_id,
        agent_tool_call_id, kind, payload_json, base_revision_id, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'tool', 'section_patch', ?, ?, 'pending', ?, ?)`).run(
        proposalId,
        sessionId,
        runId,
        eventId,
        JSON.stringify(payload),
        base.revisionId,
        now,
        now
      )
    })
    await expect(assets.deleteUnprotected(asset.assetId)).resolves.toMatchObject({
      outcome: 'protected',
      reasons: ['retained_proposal']
    })
    database.immediate((db) =>
      db
        .prepare(
          "UPDATE mutation_proposals SET status = 'rejected', rejected_reason = 'Declined', decision_at = ? WHERE mutation_proposal_id = ?"
        )
        .run(now, proposalId)
    )
    await expect(assets.deleteUnprotected(asset.assetId)).resolves.toMatchObject({
      outcome: 'deleted'
    })
  })

  it('rolls back invalid syntax and unknown assets', async () => {
    const { database, read, commit } = await fixture()
    const original = read()
    expect(() => commit('\\emph{unfinished')).toThrow()
    expect(() => commit(`\\writellmfigure{${randomUUID()}}{Caption}{Alt}{0.8}`)).toThrow(
      'unknown manuscript asset'
    )
    expect(read()).toEqual(original)
    expect(
      database.read((db) => db.prepare('SELECT COUNT(*) FROM section_revisions').pluck().get())
    ).toBe(1)
  })
})
