import type { IpcMainInvokeEvent } from 'electron'
import Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../../shared/contracts/channels'
import type { ManuscriptWorkspace } from '../../shared/contracts/manuscript'
import { withIpcLogging } from '../observability/ipc-context'
import { registerManuscriptIpc, type ManuscriptIpcMain } from './manuscript-ipc'

const projectSessionId = '11111111-1111-4111-8111-111111111111'
const sectionId = '22222222-2222-4222-8222-222222222222'
const createdAt = '2026-07-16T00:00:00.000Z'
const workspace: ManuscriptWorkspace = {
  manuscriptId: 'manuscript-1',
  outlineVersion: 1,
  brief: {
    manuscriptBriefId: 'brief-1',
    manuscriptId: 'manuscript-1',
    version: 1,
    schemaVersion: 1,
    title: 'Title',
    description: '',
    topic: '',
    targetAudience: '',
    language: '',
    styleTone: '',
    scopeExclusions: '',
    targetLength: '',
    citationRequirements: '',
    additionalInstructions: '',
    extensible: {},
    createdAt
  },
  sections: [
    {
      section: {
        sectionId: 'section-1',
        manuscriptId: 'manuscript-1',
        parentSectionId: null,
        position: 0,
        level: 1,
        title: 'Section',
        objective: null,
        status: 'planned',
        currentRevisionId: 'revision-1',
        createdAt,
        updatedAt: createdAt
      },
      revision: {
        sectionRevisionId: 'revision-1',
        sectionId: 'section-1',
        revisionNumber: 1,
        source: 'bootstrap',
        contentSchemaVersion: 5,
        contentHash: 'a'.repeat(64),
        priorRevisionId: null,
        wordCount: 0,
        characterCount: 0,
        countAlgorithmVersion: 2,
        agentRunId: null,
        agentToolCallId: null,
        agentProposalId: null,
        createdAt
      }
    }
  ],
  wordCount: 0,
  characterCount: 0
}

function harness(db?: Database.Database) {
  const handlers = new Map<string, (...args: never[]) => unknown>()
  const ipc: ManuscriptIpcMain = {
    handle: vi.fn((channel, handler) => handlers.set(channel, handler as never)),
    removeHandler: vi.fn()
  }
  const manuscript = {
    getWorkspace: vi.fn(() => workspace),
    getReferenceIndex: vi.fn(() => ({
      outlineVersion: 1,
      entries: [
        {
          number: 1,
          title: 'Source',
          count: 1,
          occurrences: [
            {
              sectionId: 'section-1',
              sectionRevisionId: 'revision-1',
              blockId: 'block-1',
              ordinal: 0,
              raw: '[Source: Source]',
              syntax: 'english',
              title: 'Source'
            }
          ]
        }
      ]
    })),
    assemble: vi.fn(() => ({
      ...workspace,
      sections: workspace.sections.map((item) => ({
        section: item.section,
        revision: { ...item.revision, content: [] }
      }))
    })),
    updateBrief: vi.fn(),
    createSection: vi.fn(() => workspace.sections[0]?.section),
    getSection: vi.fn(() => workspace.sections[0].section),
    getRevision: vi.fn((_revisionId: string) => ({
      ...workspace.sections[0]?.revision,
      content: []
    })),
    updateSection: vi.fn(),
    moveSection: vi.fn(),
    deleteSection: vi.fn()
  }
  const editorPersistence = {
    materialize: vi.fn(async () => undefined),
    removeMaterialization: vi.fn(async () => undefined)
  }
  const withDatabase = (run: (database: Database.Database) => unknown) => {
    if (!db) throw new Error('Expected a database for this test')
    return run(db)
  }
  const context = {
    projectSessionId,
    manuscript,
    editorPersistence,
    database: { read: withDatabase, immediate: withDatabase }
  }
  const manager = {
    assertActiveSession: vi.fn((value: string) => {
      if (value !== projectSessionId) throw new Error('stale')
      return context
    }),
    assertMutationSession: vi.fn((value: string) => {
      if (value !== projectSessionId) throw new Error('stale')
      return context
    })
  }
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  registerManuscriptIpc({
    manager: manager as never,
    logger,
    developmentUrl: 'http://localhost:5173',
    ipc: withIpcLogging(ipc, logger)
  })
  const event = {
    senderFrame: { url: 'http://localhost:5173/' }
  } as unknown as IpcMainInvokeEvent
  const invoke = (channel: string, input: unknown) =>
    handlers.get(channel)?.(event as never, input as never)
  return { handlers, invoke, manager, manuscript, editorPersistence, logger }
}

describe('manuscript IPC', () => {
  it('loads project layout with an active session and requires mutation authority to update', async () => {
    const db = new Database(':memory:')
    try {
      db.exec(`
        CREATE TABLE project_meta (singleton_id INTEGER PRIMARY KEY, manuscript_layout_json TEXT);
        INSERT INTO project_meta (singleton_id) VALUES (1);
      `)
      const { invoke, manager } = harness(db)
      const defaults = await invoke(IPC_CHANNELS.manuscriptGetLayout, { projectSessionId })
      expect(defaults).toMatchObject({ pageSize: 'A4', margins: 'standard' })
      expect(manager.assertActiveSession).toHaveBeenCalledWith(projectSessionId)
      await expect(
        invoke(IPC_CHANNELS.manuscriptUpdateLayout, {
          projectSessionId,
          layout: { margins: 'custom' }
        })
      ).rejects.toThrow()
      expect(manager.assertMutationSession).not.toHaveBeenCalled()
      const updated = await invoke(IPC_CHANNELS.manuscriptUpdateLayout, {
        projectSessionId,
        layout: { margins: 'compact' }
      })
      expect(manager.assertMutationSession).toHaveBeenCalledWith(projectSessionId)
      expect(updated).toEqual({ ...(defaults as object), margins: 'compact' })
      expect(await invoke(IPC_CHANNELS.manuscriptGetLayout, { projectSessionId })).toEqual(updated)
    } finally {
      db.close()
    }
  })

  it('copies saved V1 content as plain text and Markdown with manuscript citation numbers', async () => {
    const { invoke, manuscript } = harness()
    const saved = {
      ...workspace.sections[0].revision,
      content: [
        {
          id: 'block-1',
          type: 'paragraph',
          props: {},
          content: [{ type: 'text', text: 'Saved [Source: Source].', styles: { bold: true } }],
          children: []
        }
      ]
    }
    manuscript.getRevision.mockReturnValueOnce(saved as never)
    manuscript.assemble.mockReturnValueOnce({
      ...workspace,
      sections: [{ section: { ...workspace.sections[0].section, sectionId }, revision: saved }]
    } as never)
    await expect(
      invoke(IPC_CHANNELS.manuscriptCopySection, { projectSessionId, sectionId, format: 'plain' })
    ).resolves.toEqual({ source: 'accepted', text: 'Saved [1].' })
    await expect(
      invoke(IPC_CHANNELS.manuscriptCopySection, {
        projectSessionId,
        sectionId,
        format: 'markdown'
      })
    ).resolves.toEqual({ source: 'accepted', text: '**Saved [1]\\.**\n' })
    await expect(
      invoke(IPC_CHANNELS.manuscriptCopySection, {
        projectSessionId: sectionId,
        sectionId,
        format: 'plain'
      })
    ).rejects.toThrow('stale')
  })

  it('returns a bounded content-free workspace and an on-demand full preview', async () => {
    const { invoke, manuscript } = harness()
    const result = await invoke(IPC_CHANNELS.manuscriptGetWorkspace, { projectSessionId })
    expect(result).toEqual(workspace)
    expect(result).not.toHaveProperty('sections.0.revision.content')

    const preview = await invoke(IPC_CHANNELS.manuscriptGetPreview, { projectSessionId })
    expect(preview).toHaveProperty('sections.0.revision.content', [])
    expect(manuscript.assemble).toHaveBeenCalledOnce()
  })

  it('returns the bounded whole-manuscript reference index', async () => {
    const { invoke, manuscript } = harness()
    const result = await invoke(IPC_CHANNELS.manuscriptGetReferences, { projectSessionId })
    expect(result).toEqual({
      outlineVersion: 1,
      entries: [expect.objectContaining({ number: 1, title: 'Source', count: 1 })]
    })
    expect(manuscript.getReferenceIndex).toHaveBeenCalledOnce()
  })

  it('searches and revalidates through the session-bound Main boundary', async () => {
    const { invoke, manager } = harness()
    const result = await invoke(IPC_CHANNELS.manuscriptSearch, {
      projectSessionId,
      query: 'section',
      caseSensitive: false,
      scope: { type: 'manuscript' },
      statuses: [],
      limit: 25
    })
    expect(result).toMatchObject({ complete: true, resultCount: 1 })
    const hit = (result as { hits: Array<Record<string, unknown>> }).hits[0]
    expect(hit).toMatchObject({ target: { kind: 'section_title', sectionId: 'section-1' } })
    if (hit === undefined) throw new Error('Expected one search hit')
    const revalidated = await invoke(IPC_CHANNELS.manuscriptSearchRevalidate, {
      projectSessionId,
      query: 'section',
      caseSensitive: false,
      matchId: hit.matchId,
      sourceSliceHash: hit.sourceSliceHash,
      target: hit.target
    })
    expect(revalidated).toMatchObject({ status: 'valid', sectionId: 'section-1' })
    expect(manager.assertActiveSession).toHaveBeenCalled()
  })

  it('authorizes the sender and rejects stale project capabilities', async () => {
    const { handlers, invoke } = harness()
    await expect(
      invoke(IPC_CHANNELS.manuscriptGetWorkspace, { projectSessionId: 'stale-session' })
    ).rejects.toThrow('stale')

    const unauthorized = {
      senderFrame: { url: 'https://attacker.invalid/' }
    } as unknown as IpcMainInvokeEvent
    await expect(
      handlers.get(IPC_CHANNELS.manuscriptGetWorkspace)?.(
        unauthorized as never,
        { projectSessionId } as never
      )
    ).rejects.toThrow('Unauthorized IPC sender')
  })

  it('materializes new sections and removes deleted mirrors after authoritative mutations', async () => {
    const { invoke, manuscript, editorPersistence } = harness()
    await invoke(IPC_CHANNELS.manuscriptCreateSection, {
      projectSessionId,
      create: {
        baseOutlineVersion: 1,
        parentSectionId: null,
        position: 1,
        title: 'New section',
        objective: null,
        status: 'planned'
      }
    })
    expect(manuscript.createSection).toHaveBeenCalledOnce()
    expect(manuscript.getRevision).toHaveBeenCalledExactlyOnceWith('revision-1')
    expect(editorPersistence.materialize).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sectionRevisionId: 'revision-1' })
    )

    await invoke(IPC_CHANNELS.manuscriptDeleteSection, {
      projectSessionId,
      delete: { baseOutlineVersion: 1, sectionId: 'section-1' }
    })
    expect(manuscript.deleteSection).toHaveBeenCalledOnce()
    expect(editorPersistence.removeMaterialization).toHaveBeenCalledWith('section-1')
  })
})

it.each(['brief_version_conflict', 'outline_version_conflict'] as const)(
  'preserves the %s message and original cause and reports the failure once',
  async (code) => {
    const { invoke, manuscript, logger } = harness()
    const failure = Object.assign(new Error('Version changed elsewhere'), { code })
    const {
      manuscriptBriefId: _briefId,
      manuscriptId: _manuscriptId,
      version: _version,
      schemaVersion: _schema,
      createdAt: _created,
      ...fields
    } = workspace.brief
    const brief = code === 'brief_version_conflict'
    if (brief)
      manuscript.updateBrief.mockImplementationOnce(() => {
        throw failure
      })
    else
      manuscript.updateSection.mockImplementationOnce(() => {
        throw failure
      })
    const channel = brief
      ? IPC_CHANNELS.manuscriptUpdateBrief
      : IPC_CHANNELS.manuscriptUpdateSection
    const input = {
      projectSessionId,
      update: brief
        ? { ...fields, baseVersion: 1 }
        : { sectionId: 'section-1', baseOutlineVersion: 1, title: 'Changed title' }
    }
    await expect(invoke(channel, input)).rejects.toMatchObject({
      message: `[${code}] Version changed elsewhere`,
      cause: failure
    })
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        event: brief ? 'manuscript.brief.update.failed' : 'manuscript.section.update.failed',
        err: failure,
        projectSessionId
      }),
      expect.any(String)
    )
    expect(
      logger.error.mock.calls.some(([fields]) => fields.event === 'ipc.operation.failed')
    ).toBe(false)
  }
)

it('rethrows non-conflict mutation failures unchanged and reports them once', async () => {
  const { invoke, manuscript, logger } = harness()
  const failure = new Error('Persistence unavailable')
  manuscript.updateSection.mockImplementationOnce(() => {
    throw failure
  })
  await expect(
    invoke(IPC_CHANNELS.manuscriptUpdateSection, {
      projectSessionId,
      update: { sectionId: 'section-1', baseOutlineVersion: 1, title: 'Changed' }
    })
  ).rejects.toBe(failure)
  expect(logger.error).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ event: 'manuscript.section.update.failed', err: failure }),
    expect.any(String)
  )
})
