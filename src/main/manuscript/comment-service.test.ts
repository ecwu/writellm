import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pino from 'pino'
import { MainAgentTools } from '../agent/tools'
import { MainAgentReadTools } from '../agent/read-tools'
import { commitV2Section, readV2Section, undoTarget } from '../editor-v2/revisions'
import type { V2Fragment } from '../../shared/contracts/editor-v2'
import { afterEach, describe, expect, it } from 'vitest'
import {
  initializeProjectDatabase,
  openProjectDatabase,
  PROJECT_DATABASE_APPLICATION_ID,
  PROJECT_SCHEMA_VERSION,
  type ProjectDatabase
} from '../project/project-database'
import { openDatabase } from '../db/open-database'
import { projectMigrations } from '../project/migrations'
import { PROJECT_DATABASE_RELATIVE_PATH } from '../project/project-paths'
import type { ProjectManifest } from '../project/project-manifest'
import { CommentDomainError, ManuscriptCommentService } from './comment-service'
import { ManuscriptService } from './manuscript-service'

const directories: string[] = []
const log = pino({ level: 'silent' })
const projectSessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc800'

const paragraph = (id: string, text: string) => ({
  id,
  type: 'paragraph' as const,
  props: { backgroundColor: 'default', textColor: 'default', textAlignment: 'left' as const },
  content: [{ type: 'text' as const, text, styles: {} }],
  children: []
})

async function fixture(manuscriptFormat?: ProjectManifest['manuscriptFormat']): Promise<{
  database: ProjectDatabase
  manuscript: ManuscriptService
  comments: ManuscriptCommentService
  projectRoot: string
  manifest: ProjectManifest
}> {
  const root = await mkdtemp(join(tmpdir(), 'writellm-comments-'))
  directories.push(root)
  const projectRoot = join(root, 'project')
  await mkdir(projectRoot)
  const manifest: ProjectManifest = {
    format: 'writellm-project',
    formatVersion: 1,
    projectId: '019c6a5c-8d34-7a8e-a602-3d37a52dc801',
    createdAt: '2026-09-04T00:00:00.000Z',
    ...(manuscriptFormat === undefined ? {} : { manuscriptFormat })
  }
  const database = await initializeProjectDatabase({
    projectRoot,
    manifest,
    applicationVersion: 'test',
    initialTitle: 'Comments',
    log
  })
  const manuscript = new ManuscriptService({
    database,
    projectId: manifest.projectId,
    log,
    now: () => new Date('2026-09-04T01:00:00.000Z')
  })
  const comments = new ManuscriptCommentService({
    database,
    manuscript,
    projectSessionId,
    log,
    now: () => new Date('2026-09-04T02:00:00.000Z')
  })
  return { database, manuscript, comments, projectRoot, manifest }
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

describe('ManuscriptCommentService', () => {
  it('persists author discussion state and reopens a resolved thread', async () => {
    const { database, manuscript, comments } = await fixture()
    const section = manuscript.assemble().sections[0]
    if (section === undefined) throw new Error('Missing root section')
    const revision = manuscript.appendRevision({
      sectionId: section.section.sectionId,
      baseRevisionId: section.revision.sectionRevisionId,
      baseContentHash: section.revision.contentHash,
      content: [paragraph('body', 'alpha beta')]
    })
    const created = comments.create({
      projectSessionId,
      sectionId: section.section.sectionId,
      revisionId: revision.sectionRevisionId,
      contentHash: revision.contentHash,
      quote: 'alpha',
      segments: [{ blockId: 'body', from: 0, to: 5 }],
      body: 'Clarify this.'
    })
    const replied = comments.reply({
      projectSessionId,
      threadId: created.threadId,
      expectedVersion: created.version,
      body: 'Follow up.'
    })
    const resolved = comments.resolve({
      projectSessionId,
      threadId: created.threadId,
      expectedVersion: replied.version,
      resolutionNote: 'Checked.'
    })
    const reopened = comments.reopen({
      projectSessionId,
      threadId: created.threadId,
      expectedVersion: resolved.version
    })

    expect(reopened).toMatchObject({ status: 'open', resolvedAt: null })
    expect(reopened.messages.map((message) => message.body)).toEqual([
      'Clarify this.',
      'Follow up.'
    ])
    expect(
      comments.list({ projectSessionId, status: 'open', query: '', limit: 50 }).threads
    ).toHaveLength(1)
    expect(database.immediate((native) => native.pragma('foreign_key_check'))).toEqual([])
    database.close()
  })

  it('marks anchors safe in the revision transaction and reattaches only a unique match', async () => {
    const { database, manuscript, comments } = await fixture()
    const section = manuscript.assemble().sections[0]
    if (section === undefined) throw new Error('Missing root section')
    const revision = manuscript.appendRevision({
      sectionId: section.section.sectionId,
      baseRevisionId: section.revision.sectionRevisionId,
      baseContentHash: section.revision.contentHash,
      content: [paragraph('body', 'alpha beta')]
    })
    const created = comments.create({
      projectSessionId,
      sectionId: section.section.sectionId,
      revisionId: revision.sectionRevisionId,
      contentHash: revision.contentHash,
      quote: 'alpha',
      segments: [{ blockId: 'body', from: 0, to: 5 }],
      body: 'Review alpha.'
    })
    const moved = manuscript.appendRevision({
      sectionId: section.section.sectionId,
      baseRevisionId: revision.sectionRevisionId,
      baseContentHash: revision.contentHash,
      content: [paragraph('body', 'new alpha beta')]
    })
    const transactionState = database.immediate((native) =>
      native
        .prepare(
          'SELECT anchor_status, current_revision_id FROM manuscript_comment_threads WHERE thread_id = ?'
        )
        .get(created.threadId)
    )
    expect(transactionState).toEqual({
      anchor_status: 'attached',
      current_revision_id: moved.sectionRevisionId
    })
    expect(comments.read(created.threadId).anchor).toMatchObject({
      status: 'attached',
      currentRevisionId: moved.sectionRevisionId,
      segments: [{ blockId: 'body', from: 4, to: 9 }]
    })

    const duplicated = manuscript.appendRevision({
      sectionId: section.section.sectionId,
      baseRevisionId: moved.sectionRevisionId,
      baseContentHash: moved.contentHash,
      content: [paragraph('body', 'alpha and alpha')]
    })
    expect(comments.read(created.threadId).anchor).toMatchObject({
      status: 'orphaned',
      currentRevisionId: duplicated.sectionRevisionId
    })
    const orphaned = comments.read(created.threadId)
    expect(
      comments.reanchor({
        projectSessionId,
        threadId: created.threadId,
        expectedVersion: orphaned.version,
        revisionId: duplicated.sectionRevisionId,
        contentHash: duplicated.contentHash,
        quote: 'alpha',
        segments: [{ blockId: 'body', from: 0, to: 5 }]
      }).anchor
    ).toMatchObject({ status: 'attached', segments: [{ blockId: 'body', from: 0, to: 5 }] })
    database.close()
  })

  it('requires a current Agent read and deduplicates Agent replies', async () => {
    const { database, manuscript, comments } = await fixture()
    const section = manuscript.assemble().sections[0]
    if (section === undefined) throw new Error('Missing root section')
    const revision = manuscript.appendRevision({
      sectionId: section.section.sectionId,
      baseRevisionId: section.revision.sectionRevisionId,
      baseContentHash: section.revision.contentHash,
      content: [paragraph('body', 'alpha beta')]
    })
    const created = comments.create({
      projectSessionId,
      sectionId: section.section.sectionId,
      revisionId: revision.sectionRevisionId,
      contentHash: revision.contentHash,
      quote: 'alpha',
      segments: [{ blockId: 'body', from: 0, to: 5 }],
      body: 'Review alpha.'
    })
    const sessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc802'
    const runId = '019c6a5c-8d34-7a8e-a602-3d37a52dc803'
    const agent = { sessionId, runId, modelRequestId: 'resolve-request' }
    seedAgent(database, sessionId, runId)
    authorizeComments(database, comments, sessionId, runId, [created.threadId])
    comments.readForAgent(created.threadId, runId, 'read-request')
    const replied = comments.replyForAgent(
      {
        threadId: created.threadId,
        expectedVersion: created.version,
        body: 'I need more evidence.',
        operationId: 'reply-1'
      },
      agent
    )
    const duplicate = comments.replyForAgent(
      {
        threadId: created.threadId,
        expectedVersion: created.version,
        body: 'I need more evidence.',
        operationId: 'reply-1'
      },
      agent
    )
    expect(duplicate.messages).toHaveLength(replied.messages.length)
    expect(() =>
      comments.resolveForAgent(
        {
          threadId: created.threadId,
          expectedVersion: replied.version,
          resolutionNote: 'Verified current text.',
          operationId: 'resolve-1'
        },
        agent
      )
    ).toThrowError(CommentDomainError)
    comments.readForAgent(created.threadId, runId, 'read-request')
    await readFullSection(manuscript, comments, runId, section.section.sectionId)
    const resolved = comments.resolveForAgent(
      {
        threadId: created.threadId,
        expectedVersion: replied.version,
        resolutionNote: 'Verified current text.',
        operationId: 'resolve-1'
      },
      agent
    )
    expect(resolved.status).toBe('resolved')
    expect(
      comments.resolveForAgent(
        {
          threadId: created.threadId,
          expectedVersion: replied.version,
          resolutionNote: 'Verified current text.',
          operationId: 'resolve-1'
        },
        agent
      ).version
    ).toBe(resolved.version)
    database.close()
  })
})

describe('Editor V2 comments', () => {
  const fragment = (source: string): V2Fragment => ({ fragmentId: randomUUID(), source })

  async function prepare(source: V2Fragment[]) {
    const fixtures = await fixture('v2')
    const { database, manuscript } = fixtures
    const [section] = manuscript.listSections()
    const { sectionId } = section
    const commit = (fragments: V2Fragment[]) =>
      database.immediate((db) =>
        commitV2Section(db, { ...readV2Section(db, sectionId), fragments }, 'manual')
      )
    const revision = commit(source)
    const create = (item: V2Fragment, from: number, to: number) =>
      fixtures.comments.create({
        projectSessionId,
        sectionId,
        revisionId: revision.revisionId,
        fragmentId: item.fragmentId,
        from,
        to,
        quote: item.source.slice(from, to),
        body: 'Clarify this.'
      })
    return { ...fixtures, sectionId, revision, commit, create }
  }

  it('pins exact UTF-16 ranges to the accepted revision and reopens them from disk', async () => {
    const first = fragment('🙂 重复 文字\n\n')
    const second = fragment(first.source)
    const f = await prepare([first, second])
    try {
      const thread = f.create(second, 3, 5)
      f.create(first, 3, 5)
      const target = {
        projectSessionId,
        sectionId: f.sectionId,
        revisionId: f.revision.revisionId,
        fragmentId: first.fragmentId,
        from: 6,
        to: 8,
        quote: '文 字',
        body: 'Wrong quote.'
      }
      expect(() => f.comments.create(target)).toThrow('does not match')
      expect(() => f.create(first, 1, 2)).toThrow('does not match')
      const updated = f.commit([{ ...second, source: `前缀 ${second.source}` }, first])
      expect(() => f.create(first, 3, 5)).toThrow('no longer current')
      const listed = f.comments.list({
        projectSessionId,
        sectionId: f.sectionId,
        status: 'all',
        query: '',
        limit: 50
      })
      expect(listed.threads[0]?.threadId).toBe(thread.threadId)
      expect(listed.threads[0]?.anchor).toMatchObject({
        status: 'attached',
        currentRevisionId: updated.revisionId,
        segments: [{ blockId: second.fragmentId, from: 6, to: 8 }]
      })
      f.database.close()
      const reopened = await openProjectDatabase({
        manifest: f.manifest,
        projectRoot: f.projectRoot,
        applicationVersion: 'test',
        log
      })
      try {
        const manuscript = new ManuscriptService({
          database: reopened,
          projectId: f.manifest.projectId,
          log
        })
        const comments = new ManuscriptCommentService({
          database: reopened,
          manuscript,
          projectSessionId,
          log
        })
        expect(comments.read(thread.threadId).anchor).toEqual(listed.threads[0]?.anchor)
      } finally {
        reopened.close()
      }
    } finally {
      f.database.close()
    }
  })

  it('preserves ambiguous discussions, restores on Undo and honors later relinking', async () => {
    const first = fragment('same same')
    const second = fragment('other')
    const f = await prepare([first, second])
    try {
      const thread = f.create(first, 0, 4)
      const head = f.commit([{ ...first, source: 'same' }, second])
      const lost = f.comments.read(thread.threadId)
      expect(lost.anchor).toMatchObject({ status: 'orphaned', currentRevisionId: head.revisionId })
      const undo = () =>
        f.database.immediate((db) => commitV2Section(db, undoTarget(db, f.sectionId), 'undo'))
      const restored = undo()
      expect(f.comments.read(thread.threadId).anchor).toMatchObject({
        status: 'attached',
        currentRevisionId: restored.revisionId,
        segments: thread.anchor.segments
      })
      const changed = f.commit([{ ...first, source: 'same' }, second])
      const relinkTarget = {
        projectSessionId,
        threadId: thread.threadId,
        expectedVersion: f.comments.read(thread.threadId).version,
        revisionId: changed.revisionId,
        fragmentId: second.fragmentId,
        from: 0,
        to: 5,
        quote: 'other'
      }
      expect(() =>
        f.comments.reanchor({ ...relinkTarget, expectedVersion: thread.version })
      ).toThrow('thread changed')
      expect(() => f.comments.reanchor({ ...relinkTarget, revisionId: head.revisionId })).toThrow(
        'no longer current'
      )
      f.comments.reanchor(relinkTarget)
      undo()
      const relinked = f.comments.read(thread.threadId)
      expect(relinked.anchor).toMatchObject({
        status: 'attached',
        quote: 'other',
        segments: [{ blockId: second.fragmentId, from: 0, to: 5 }]
      })
      expect(relinked.messages).toEqual(thread.messages)
    } finally {
      f.database.close()
    }
  })

  it('rolls back remapping and its history with a rejected revision transaction', async () => {
    const first = fragment('first target')
    const f = await prepare([first])
    try {
      const thread = f.create(first, 6, 12)
      expect(() =>
        f.database.immediate((db) => {
          commitV2Section(db, { ...f.revision, fragments: [] }, 'manual')
          throw new Error('Review rejected')
        })
      ).toThrow('Review rejected')
      expect(f.comments.read(thread.threadId)).toEqual(thread)
      expect(f.database.immediate((db) => readV2Section(db, f.sectionId))).toEqual(f.revision)
    } finally {
      f.database.close()
    }
  })

  it('maps a unique fragment split and merge, and preserves ambiguity when the split repeats', async () => {
    const original = fragment('Alpha\n\nBeta')
    const f = await prepare([original, fragment('End')])
    try {
      const thread = f.create(original, 3, 9)
      const left = fragment('Alpha\n\n')
      const right = fragment('Beta')
      f.commit([left, right, fragment('New end')])
      expect(f.comments.read(thread.threadId).anchor.segments).toEqual([
        { blockId: left.fragmentId, from: 3, to: 7 },
        { blockId: right.fragmentId, from: 0, to: 2 }
      ])
      const merged = fragment(original.source)
      f.commit([merged, fragment('Different end')])
      expect(f.comments.read(thread.threadId).anchor).toMatchObject({
        status: 'attached',
        segments: [
          { blockId: merged.fragmentId, from: 3, to: 7 },
          { blockId: merged.fragmentId, from: 7, to: 9 }
        ]
      })
      f.commit([left, right, fragment(left.source), fragment(right.source)])
      expect(f.comments.read(thread.threadId).anchor.status).toBe('orphaned')
    } finally {
      f.database.close()
    }
  })

  it('does not reattach deleted text to a surviving fragment with the same combined source', async () => {
    const first = fragment('Alpha')
    const unrelated = fragment('AlphaBeta')
    const f = await prepare([first, fragment('Beta'), unrelated])
    try {
      const thread = f.create(first, 0, 5)
      f.commit([unrelated])
      expect(f.comments.read(thread.threadId).anchor.status).toBe('orphaned')
    } finally {
      f.database.close()
    }
  })

  it('requires every source page and a later model request to resolve a delegated comment', async () => {
    const first = fragment(`Text ${'x'.repeat(16_384)}`)
    const second = fragment('Other')
    const f = await prepare([first, second])
    try {
      const thread = f.create(first, 0, 4)
      const sessionId = randomUUID()
      const runId = randomUUID()
      seedAgent(f.database, sessionId, runId)
      authorizeComments(f.database, f.comments, sessionId, runId, [thread.threadId])
      const read = f.comments.readForAgent(thread.threadId, runId, 'thread-request')
      const tools = readTools(f.manuscript)
      const readSection = async (
        args: Parameters<ManuscriptCommentService['recordSectionRead']>[3]
      ) => {
        const result = await tools.execute({
          toolName: 'read_section',
          args,
          editorContext: { activeSectionId: null, activeBlockId: null, selectedBlockIds: [] },
          signal: new AbortController().signal
        })
        f.comments.recordSectionRead(runId, 'source-request', result, args)
      }
      const resolve = (modelRequestId: string) =>
        f.comments.resolveForAgent(
          {
            threadId: read.threadId,
            expectedVersion: read.version,
            resolutionNote: 'Verified both fragments.',
            operationId: 'v2-verify'
          },
          { sessionId, runId, modelRequestId }
        )
      await readSection({ sectionId: f.sectionId, view: 'summary', limit: 50 })
      const args = { sectionId: f.sectionId, view: 'source' as const, fragmentId: first.fragmentId }
      await readSection({ ...args, offset: 16_384 })
      expect(() => resolve('decision-request')).toThrow('Read the current thread and full section')
      await readSection({ ...args, offset: 0 })
      expect(() => resolve('source-request')).toThrow('subsequent model request')
      expect(resolve('decision-request').status).toBe('resolved')
    } finally {
      f.database.close()
    }
  })
})

function seedAgent(database: ProjectDatabase, sessionId: string, runId: string): void {
  const now = '2026-09-04T01:30:00.000Z'
  database.immediate((native) => {
    native
      .prepare(`INSERT INTO agent_sessions (
        agent_session_id, title, pi_runtime_version, event_schema_version, created_at, updated_at
      ) VALUES (?, 'Comments', '0.85.0', 4, ?, ?)`)
      .run(sessionId, now, now)
    native
      .prepare(`INSERT INTO agent_runs (
        agent_run_id, agent_session_id, status, provider_id, model_id,
        provider_fingerprint, model_fingerprint, editor_context_json,
        started_at, created_at, updated_at
      ) VALUES (?, ?, 'running', 'provider', 'model', ?, ?, '{}', ?, ?, ?)`)
      .run(runId, sessionId, 'a'.repeat(64), 'b'.repeat(64), now, now, now)
  })
}

function authorizeComments(
  database: ProjectDatabase,
  comments: ManuscriptCommentService,
  sessionId: string,
  runId: string,
  threadIds: string[]
): void {
  database.immediate((db) =>
    db
      .prepare(
        "UPDATE agent_runs SET status = 'completed', completed_at = updated_at WHERE agent_run_id = ?"
      )
      .run(runId)
  )
  comments.delegate({ projectSessionId, agentSessionId: sessionId, threadIds })
  database.immediate((db) =>
    db
      .prepare(
        "UPDATE agent_runs SET status = 'running', completed_at = NULL WHERE agent_run_id = ?"
      )
      .run(runId)
  )
}
function readTools(manuscript: ManuscriptService): MainAgentReadTools {
  return new MainAgentReadTools({
    projectSessionId,
    manuscript,
    references: { list: () => [] } as never,
    retrieval: null,
    log
  })
}
async function readFullSection(
  manuscript: ManuscriptService,
  comments: ManuscriptCommentService,
  runId: string,
  sectionId: string
): Promise<void> {
  const args = { sectionId, view: 'summary' as const, limit: 50 }
  const result = await readTools(manuscript).execute({
    toolName: 'read_section',
    args,
    editorContext: { activeSectionId: null, activeBlockId: null, selectedBlockIds: [] },
    signal: new AbortController().signal
  })
  comments.recordSectionRead(runId, 'section-request', result, args)
}

describe('acceptance regression probes', () => {
  async function prepared(text: string, quote: string, from: number, to: number) {
    const f = await fixture()
    const section = f.manuscript.assemble().sections[0]
    const revision = f.manuscript.appendRevision({
      sectionId: section.section.sectionId,
      baseRevisionId: section.revision.sectionRevisionId,
      baseContentHash: section.revision.contentHash,
      content: [paragraph('body', text)]
    })
    const thread = f.comments.create({
      projectSessionId,
      sectionId: section.section.sectionId,
      revisionId: revision.sectionRevisionId,
      contentHash: revision.contentHash,
      quote,
      segments: [{ blockId: 'body', from, to }],
      body: 'Please clarify this text.'
    })
    return { ...f, revision, thread, sectionId: section.section.sectionId }
  }
  it('keeps a replaced selection attached to its replacement', async () => {
    const f = await prepared('alpha beta', 'alpha', 0, 5)
    try {
      f.manuscript.appendRevision({
        sectionId: f.sectionId,
        baseRevisionId: f.revision.sectionRevisionId,
        baseContentHash: f.revision.contentHash,
        content: [paragraph('body', 'gamma beta')]
      })
      expect(f.comments.read(f.thread.threadId).anchor.status).toBe('attached')
    } finally {
      f.database.close()
    }
  })
  it('does not silently bind a deleted first occurrence to the remaining duplicate', async () => {
    const f = await prepared('alpha alpha', 'alpha', 0, 5)
    try {
      f.manuscript.appendRevision({
        sectionId: f.sectionId,
        baseRevisionId: f.revision.sectionRevisionId,
        baseContentHash: f.revision.contentHash,
        content: [paragraph('body', 'alpha')]
      })
      expect(f.comments.read(f.thread.threadId).anchor.status).toBe('orphaned')
    } finally {
      f.database.close()
    }
  })
  it('rejects Agent resolution with a lost anchor and no applied deletion evidence', async () => {
    const f = await prepared('alpha beta', 'alpha', 0, 5)
    try {
      f.manuscript.appendRevision({
        sectionId: f.sectionId,
        baseRevisionId: f.revision.sectionRevisionId,
        baseContentHash: f.revision.contentHash,
        content: []
      })
      const sessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc802'
      const runId = '019c6a5c-8d34-7a8e-a602-3d37a52dc803'
      seedAgent(f.database, sessionId, runId)
      authorizeComments(f.database, f.comments, sessionId, runId, [f.thread.threadId])
      const read = f.comments.readForAgent(f.thread.threadId, runId, 'read-request')
      expect(read.anchor.status).toBe('orphaned')
      await readFullSection(f.manuscript, f.comments, runId, f.sectionId)
      expect(() =>
        f.comments.resolveForAgent(
          {
            threadId: read.threadId,
            expectedVersion: read.version,
            resolutionNote: 'Looks fixed.',
            operationId: 'probe'
          },
          { sessionId, runId, modelRequestId: 'resolve-request' }
        )
      ).toThrow()
    } finally {
      f.database.close()
    }
  })
  it('does not allow zero-block read_section to qualify as full verification', async () => {
    const f = await prepared('alpha beta', 'alpha', 0, 5)
    try {
      const sessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc802'
      const runId = '019c6a5c-8d34-7a8e-a602-3d37a52dc803'
      seedAgent(f.database, sessionId, runId)
      authorizeComments(f.database, f.comments, sessionId, runId, [f.thread.threadId])
      const reads = new MainAgentReadTools({
        projectSessionId,
        manuscript: f.manuscript,
        references: { list: () => [] } as never,
        retrieval: null,
        log
      })
      const tools = new MainAgentTools(reads, {} as never, undefined, f.comments)
      const common = {
        agentSessionId: sessionId,
        agentRunId: runId,
        editorContext: { activeSectionId: null, activeBlockId: null, selectedBlockIds: [] },
        toolCallId: 'probe',
        toolCallEventId: 'probe',
        modelRequestId: 'same-request',
        signal: new AbortController().signal,
        snapshot: reads.contextBuilder().capture('probe-snapshot', {
          activeSectionId: null,
          activeBlockId: null,
          selectedBlockIds: []
        })
      }
      const thread = await tools.execute({
        ...common,
        toolName: 'read_comment',
        args: { threadId: f.thread.threadId }
      })
      const section = await tools.execute({
        ...common,
        toolName: 'read_section',
        args: { sectionId: f.sectionId, view: 'summary', blockIds: [] }
      })
      expect(section.blocks).toHaveLength(0)
      await expect(
        tools.execute({
          ...common,
          toolName: 'resolve_comment',
          args: {
            threadId: thread.threadId,
            expectedVersion: thread.version,
            verificationNote: 'Verified without reading any blocks.',
            operationId: 'empty-read'
          }
        })
      ).rejects.toThrow()
    } finally {
      f.database.close()
    }
  })
})

describe('comment project recovery', () => {
  it('upgrades v44 with a verified backup and preserves comments in a copied project', async () => {
    const f = await fixture()
    const entry = f.manuscript.assemble().sections[0]
    const revision = f.manuscript.appendRevision({
      sectionId: entry.section.sectionId,
      baseRevisionId: entry.revision.sectionRevisionId,
      baseContentHash: entry.revision.contentHash,
      content: [paragraph('body', 'Review me')]
    })
    const thread = f.comments.create({
      projectSessionId,
      sectionId: entry.section.sectionId,
      revisionId: revision.sectionRevisionId,
      contentHash: revision.contentHash,
      quote: 'Review',
      segments: [{ blockId: 'body', from: 0, to: 6 }],
      body: 'Preserve this discussion'
    })
    f.database.close()
    const legacyRoot = await mkdtemp(join(tmpdir(), 'writellm-comments-v44-'))
    directories.push(legacyRoot)
    const legacy = await openDatabase({
      path: join(legacyRoot, PROJECT_DATABASE_RELATIVE_PATH),
      applicationId: PROJECT_DATABASE_APPLICATION_ID,
      applicationVersion: 'test',
      databaseRole: 'project',
      migrations: projectMigrations.filter(({ version }) => version <= 44),
      log
    })
    try {
      legacy.immediate((db) => {
        db.prepare('ATTACH DATABASE ? AS fixture').run(
          join(f.projectRoot, PROJECT_DATABASE_RELATIVE_PATH)
        )
        db.pragma('defer_foreign_keys = ON')
        const tables = [
          'project_meta',
          'manuscripts',
          'manuscript_briefs',
          'sections',
          'section_revisions',
          'manuscript_comment_threads',
          'manuscript_comment_messages',
          'manuscript_comment_events'
        ]
        for (const table of tables) {
          const columns = (db.pragma(`main.table_info(${table})`) as Array<{ name: string }>)
            .map(({ name }) => name)
            .join(', ')
          db.exec(`INSERT INTO main.${table} (${columns}) SELECT ${columns} FROM fixture.${table}`)
        }
      })
    } finally {
      legacy.close()
    }
    const upgraded = await openProjectDatabase({
      projectRoot: legacyRoot,
      manifest: f.manifest,
      applicationVersion: 'test',
      log
    })
    try {
      expect(upgraded.immediate((db) => db.pragma('integrity_check'))).toEqual([
        { integrity_check: 'ok' }
      ])
      expect(upgraded.immediate((db) => db.pragma('foreign_key_check'))).toEqual([])
      expect(
        (await readdir(join(legacyRoot, '.writellm', 'backups'))).some((name) =>
          name.startsWith(`migration-v44-to-v${PROJECT_SCHEMA_VERSION}-`)
        )
      ).toBe(true)
      const copyRoot = await mkdtemp(join(tmpdir(), 'writellm-comment-copy-'))
      directories.push(copyRoot)
      await mkdir(join(copyRoot, '.writellm'))
      await upgraded.backup(join(copyRoot, '.writellm', 'project.sqlite'))
      const copy = await openProjectDatabase({
        projectRoot: copyRoot,
        manifest: f.manifest,
        applicationVersion: 'test',
        log
      })
      try {
        const manuscript = new ManuscriptService({
          database: copy,
          projectId: f.manifest.projectId,
          log
        })
        const comments = new ManuscriptCommentService({
          database: copy,
          manuscript,
          projectSessionId,
          log
        })
        expect(comments.read(thread.threadId)).toMatchObject({
          status: 'open',
          anchor: { status: 'attached' },
          messages: [{ body: 'Preserve this discussion' }]
        })
      } finally {
        copy.close()
      }
    } finally {
      upgraded.close()
    }
  })
})

describe('comment ordering and pagination', () => {
  it('paginates every thread and delegates in manuscript order rather than creation order', async () => {
    const f = await fixture()
    try {
      const entry = f.manuscript.assemble().sections[0]
      const revision = f.manuscript.appendRevision({
        sectionId: entry.section.sectionId,
        baseRevisionId: entry.revision.sectionRevisionId,
        baseContentHash: entry.revision.contentHash,
        content: Array.from({ length: 103 }, (_, i) => paragraph(`block-${i}`, `word ${i}`))
      })
      const ids: string[] = []
      for (let i = 102; i >= 0; i--)
        ids.push(
          f.comments.create({
            projectSessionId,
            sectionId: entry.section.sectionId,
            revisionId: revision.sectionRevisionId,
            contentHash: revision.contentHash,
            quote: 'word',
            segments: [{ blockId: `block-${i}`, from: 0, to: 4 }],
            body: `Comment ${i}`
          }).threadId
        )
      const first = f.comments.list({ projectSessionId, status: 'open', query: '', limit: 100 })
      const second = f.comments.list({
        projectSessionId,
        status: 'open',
        query: '',
        limit: 100,
        cursor: first.nextCursor ?? undefined
      })
      expect([...first.threads, ...second.threads].map((t) => t.threadId)).toEqual(
        [...ids].reverse()
      )
      expect(second.nextCursor).toBeNull()
      const sessionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc802'
      const runId = '019c6a5c-8d34-7a8e-a602-3d37a52dc803'
      seedAgent(f.database, sessionId, runId)
      f.database.immediate((db) =>
        db
          .prepare(
            "UPDATE agent_runs SET status='completed',completed_at=updated_at WHERE agent_run_id=?"
          )
          .run(runId)
      )
      expect(
        f.comments.delegate({
          projectSessionId,
          agentSessionId: sessionId,
          threadIds: ids.slice(0, 3)
        }).orderedThreadIds
      ).toEqual(ids.slice(0, 3).reverse())
    } finally {
      f.database.close()
    }
  })
})
