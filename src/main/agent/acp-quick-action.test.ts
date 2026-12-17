import { describe, expect, it } from 'vitest'
import { sha256 } from '../../shared/hash'
import { buildAcpQuickActionOperations, supportsAcpQuickActionDraft } from './acp-quick-action'
import type { WritingSnapshot } from './context'

const sectionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc631'
const revisionId = '019c6a5c-8d34-7a8e-a602-3d37a52dc632'

function paragraph(id: string, text: string) {
  return {
    id,
    type: 'paragraph',
    props: {},
    content: [{ type: 'text', text, styles: {} }],
    children: []
  }
}

function snapshot(selectedText: string, documents = [paragraph('first', 'Before selected after')]) {
  return {
    snapshotId: '019c6a5c-8d34-7a8e-a602-3d37a52dc633',
    observedAt: '2026-12-07T00:00:00.000Z',
    workspace: {
      sections: [
        {
          section: { sectionId, currentRevisionId: revisionId },
          revision: { sectionRevisionId: revisionId }
        }
      ]
    },
    sectionContents: new Map([[revisionId, documents]]),
    editorContext: {
      activeSectionId: sectionId,
      activeBlockId: documents[0]?.id ?? null,
      selectedBlockIds: documents.map((block) => block.id),
      selectedText,
      capturedRevisionId: revisionId
    }
  } as unknown as WritingSnapshot
}

describe('ACP quick-action draft operations', () => {
  it('preserves text around an exact partial-block selection', () => {
    const document = paragraph('first', 'Before selected after')
    const operations = buildAcpQuickActionOperations({
      snapshot: snapshot('selected', [document]),
      selectedText: 'selected',
      draft: 'replacement'
    })

    expect(operations).toEqual([
      {
        type: 'replaceBlockText',
        target: { blockId: 'first', expectedBlockHash: sha256(JSON.stringify(document)) },
        text: 'Before replacement after'
      }
    ])
  })

  it('bounds a multi-block replacement to the captured block hashes', () => {
    const first = paragraph('first', 'Alpha')
    const second = paragraph('second', 'Omega trailing')
    const operations = buildAcpQuickActionOperations({
      snapshot: snapshot('Alpha\nOmega', [first, second]),
      selectedText: 'Alpha\nOmega',
      draft: 'Condensed'
    })

    expect(operations).toEqual([
      {
        type: 'replaceBlockText',
        target: { blockId: 'first', expectedBlockHash: sha256(JSON.stringify(first)) },
        text: 'Condensed'
      },
      {
        type: 'replaceBlockText',
        target: { blockId: 'second', expectedBlockHash: sha256(JSON.stringify(second)) },
        text: ' trailing'
      }
    ])
  })

  it('rejects stale source revisions and ambiguous selected text', () => {
    expect(() =>
      buildAcpQuickActionOperations({
        snapshot: {
          ...snapshot('selected'),
          editorContext: {
            ...snapshot('selected').editorContext,
            capturedRevisionId: '019c6a5c-8d34-7a8e-a602-3d37a52dc634'
          }
        },
        selectedText: 'selected',
        draft: 'replacement'
      })
    ).toThrow('no longer current')
    expect(() =>
      buildAcpQuickActionOperations({
        snapshot: snapshot('same', [paragraph('same', 'same same')]),
        selectedText: 'same',
        draft: 'replacement'
      })
    ).toThrow('not unique')
  })

  it('limits draft conversion to rewriting actions', () => {
    expect(supportsAcpQuickActionDraft('rewrite')).toBe(true)
    expect(supportsAcpQuickActionDraft('shorten')).toBe(true)
    expect(supportsAcpQuickActionDraft('expand')).toBe(true)
    expect(supportsAcpQuickActionDraft('adjust_tone')).toBe(true)
    expect(supportsAcpQuickActionDraft('check_evidence')).toBe(false)
    expect(supportsAcpQuickActionDraft('align_manuscript')).toBe(false)
    expect(supportsAcpQuickActionDraft('custom')).toBe(false)
  })
})
