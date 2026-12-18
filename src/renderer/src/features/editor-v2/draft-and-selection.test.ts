import { describe, expect, it, vi } from 'vitest'
import type { V2Request, V2Result } from '../../../../shared/contracts/editor-v2'
import { DraftSaveError, SectionDraft } from './draft'
import { flushV2Draft, registerV2DraftFlush } from './flush'
import { selectionRange } from './selection'

type Save = Extract<V2Request, { action: 'save' }>

const sectionId = 'section'
const revisionId = 'accepted'
const accepted = 'An accepted draft.\n'

function saved(request: Save): V2Result {
  return {
    status: 'saved',
    draft: {
      baseRevisionId: request.baseRevisionId,
      source: request.source,
      generation: request.generation + 1
    }
  }
}

describe('Editor V2 drafts', () => {
  it('restores incomplete source and its generation without saving it again', async () => {
    const save = vi.fn(async (request: Save) => saved(request))
    const restored = '\\textit{unfinished'
    const draft = new SectionDraft(
      sectionId,
      revisionId,
      accepted,
      {
        source: restored,
        baseRevisionId: revisionId,
        generation: 4
      },
      save
    )
    expect(draft.source).toBe(restored)
    await draft.flush()
    expect(save).not.toHaveBeenCalled()

    draft.source = '\\textit{restored}'
    await draft.flush()
    expect(save).toHaveBeenCalledWith({
      action: 'save',
      source: draft.source,
      sectionId,
      baseRevisionId: revisionId,
      generation: 4
    })
    expect(draft.identity.generation).toBe(5)
  })

  it('serializes overlapping flushes and saves the latest edit with the successor generation', async () => {
    const first = Promise.withResolvers<V2Result>()
    const save = vi.fn(async (request: Save) => saved(request)).mockReturnValueOnce(first.promise)
    const draft = new SectionDraft(sectionId, revisionId, accepted, null, save)

    draft.source = 'first edit'
    const firstFlush = draft.flush()
    draft.source = 'second edit'
    const secondFlush = draft.flush()
    draft.source = 'latest edit'
    expect(save).toHaveBeenCalledTimes(1)
    first.resolve(saved(save.mock.calls[0][0]))
    await Promise.all([firstFlush, secondFlush])

    expect(save.mock.calls.map(([request]) => [request.generation, request.source])).toEqual([
      [0, 'first edit'],
      [1, 'latest edit']
    ])
    expect(draft.identity.generation).toBe(2)
    expect(draft.dirty).toBe(false)
  })

  it('retains the unsaved source and generation after rejection and retries explicitly', async () => {
    const save = vi
      .fn(async (request: Save) => saved(request))
      .mockResolvedValueOnce({
        status: 'failed',
        message: 'Draft could not be saved.'
      })
    const draft = new SectionDraft(sectionId, revisionId, accepted, null, save)
    draft.source = 'new text'
    await expect(draft.flush()).rejects.toThrow(DraftSaveError)
    expect(draft.source).toBe('new text')
    expect(draft.dirty).toBe(true)
    expect(draft.identity.generation).toBe(0)
    await draft.flush()
    expect(save.mock.calls[0]).toEqual(save.mock.calls[1])
    expect(draft.dirty).toBe(false)
  })

  it('uses the final flush token when a pending regular save loses permission', async () => {
    const first = Promise.withResolvers<V2Result>()
    const save = vi.fn(async (request: Save) => saved(request)).mockReturnValueOnce(first.promise)
    const draft = new SectionDraft(sectionId, revisionId, accepted, null, save)
    const unregister = registerV2DraftFlush((token) => draft.flush(token))

    try {
      draft.source = 'incomplete'
      const regular = expect(draft.flush()).rejects.toThrow(DraftSaveError)
      const closing = flushV2Draft('closing-token')
      draft.source = 'restorable text'
      first.reject(new DraftSaveError('The project is closing.'))
      await Promise.all([regular, closing])
      expect(save).toHaveBeenCalledTimes(2)
      expect(save.mock.lastCall?.[0]).toMatchObject({
        source: 'restorable text',
        flushToken: 'closing-token',
        generation: 0
      })
    } finally {
      unregister()
    }
    await flushV2Draft('unused-token')
    expect(save).toHaveBeenCalledTimes(2)
  })
})

describe('Editor V2 selections', () => {
  const fragmentId = 'fragment'
  const fragments = [
    { fragmentId: 'earlier', source: '前😀\n\n' },
    { fragmentId, source: '起😀\n公式' }
  ]
  const selection = { sectionId, revisionId, fragmentId, start: 1, end: 3 }

  it('translates exact UTF-16 offsets from one fragment into the whole editor', () => {
    expect(selectionRange(fragments, sectionId, revisionId, selection)).toEqual({
      from: 6,
      to: 8,
      text: '😀'
    })
  })

  it('rejects ranges outside a fragment or the current accepted revision', () => {
    expect(
      selectionRange(fragments, sectionId, revisionId, { ...selection, end: 80 })
    ).toBeUndefined()
    expect(
      selectionRange(fragments, sectionId, revisionId, { ...selection, revisionId: 'previous' })
    ).toBeUndefined()
    expect(
      selectionRange(fragments, sectionId, revisionId, { ...selection, fragmentId: 'missing' })
    ).toBeUndefined()
  })
})
