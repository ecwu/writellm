import { describe, expect, it } from 'vitest'
import type { BibliographyImportPlan } from '../../../../shared/contracts/references'
import {
  appendAttachmentPage,
  changePrimary,
  changeTarget,
  initialCandidateIds,
  referenceImportNeedsAttention,
  retryableCandidateIds,
  reviewEntries
} from './reference-import-model'

type PlanItem = BibliographyImportPlan['items'][number]

const baseItem: PlanItem = {
  candidateId: 'a'.repeat(64),
  upstreamKey: 'compact2026',
  proposedCitationKey: 'compact2026',
  title: 'A Compact Reference Import',
  authors: ['Zhenghao Wu'],
  containerTitle: 'WriteLLM Studies',
  issuedYear: 2026,
  alreadyImportedReferenceId: null,
  attachmentCount: 1,
  pdfStatus: 'available',
  attachments: [
    {
      attachmentId: '11111111-1111-4111-8111-111111111111',
      candidateId: 'a'.repeat(64),
      fileName: 'compact.pdf',
      byteSize: 1024
    }
  ],
  nextAttachmentCursor: null
}

describe('Reference import review groups', () => {
  it('keeps a single PDF in the compact ready-to-import group', () => {
    expect(referenceImportNeedsAttention(baseItem)).toBe(false)
  })

  it('treats missing PDFs as a ready citation-only outcome', () => {
    expect(
      referenceImportNeedsAttention({
        ...baseItem,
        attachmentCount: 0,
        pdfStatus: 'unavailable',
        attachments: []
      })
    ).toBe(false)
  })

  it('puts multiple or not-yet-fully-loaded PDFs in needs-attention', () => {
    expect(
      referenceImportNeedsAttention({
        ...baseItem,
        attachmentCount: 2,
        attachments: [
          ...baseItem.attachments,
          {
            attachmentId: '22222222-2222-4222-8222-222222222222',
            candidateId: baseItem.candidateId,
            fileName: 'supplement.pdf',
            byteSize: 2048
          }
        ]
      })
    ).toBe(true)
    expect(
      referenceImportNeedsAttention({
        ...baseItem,
        nextAttachmentCursor: '33333333-3333-4333-8333-333333333333'
      })
    ).toBe(true)
  })
})

describe('Reference import choices', () => {
  it('requires an explicit batch when the export exceeds the review limit', () => {
    const candidates = Array.from({ length: 501 }, (_, i) => ({
      ...baseItem,
      candidateId: i.toString(16).padStart(64, '0')
    }))
    expect(initialCandidateIds(candidates.slice(0, 500)).size).toBe(500)
    expect(initialCandidateIds(candidates).size).toBe(0)
  })

  it('keeps the original order when the review groups separate the selections', () => {
    const citationOnly = {
      ...baseItem,
      candidateId: 'b'.repeat(64),
      attachments: [],
      attachmentCount: 0,
      pdfStatus: 'not_requested' as const
    }
    const entries = reviewEntries([baseItem, citationOnly])
    expect(entries.map(({ selection }) => selection)).toEqual([
      {
        candidateId: baseItem.candidateId,
        targetReferenceId: null,
        primaryAttachmentId: baseItem.attachments[0]?.attachmentId,
        supplementAttachmentIds: []
      },
      {
        candidateId: citationOnly.candidateId,
        targetReferenceId: null,
        primaryAttachmentId: null,
        supplementAttachmentIds: []
      }
    ])
  })

  it('never sends a primary PDF as a supplement or retains supplements without a primary', () => {
    const selection = {
      candidateId: baseItem.candidateId,
      targetReferenceId: null,
      primaryAttachmentId: 'a',
      supplementAttachmentIds: ['b', 'c']
    }
    expect(changePrimary(selection, 'b')).toMatchObject({
      primaryAttachmentId: 'b',
      supplementAttachmentIds: ['c']
    })
    expect(changePrimary(selection, null)).toMatchObject({
      primaryAttachmentId: null,
      supplementAttachmentIds: []
    })
    const target = {
      referenceId: 'project',
      citationKey: 'key',
      title: 'Project PDF',
      kind: 'complete_incomplete' as const,
      knowledgeItemIds: ['existing-file']
    }
    expect(changeTarget(selection, target)).toMatchObject({
      targetReferenceId: 'project',
      primaryAttachmentId: null,
      supplementAttachmentIds: []
    })
    expect(changeTarget(selection, { ...target, knowledgeItemIds: [] })).toEqual({
      ...selection,
      targetReferenceId: 'project'
    })
    expect(changeTarget(selection, undefined)).toEqual(selection)
  })

  it('combines overlapping pages without duplicating files or changing the initial plan', () => {
    const page = { attachments: baseItem.attachments, nextAttachmentCursor: null }
    const combined = appendAttachmentPage({ ...page, nextAttachmentCursor: 'cursor' }, page)
    expect(combined).toEqual(page)
    expect(combined.attachments).not.toBe(baseItem.attachments)
  })

  it('prepares only partial and failed imports for another review', () => {
    const statuses = ['complete', 'partial', 'citation_only', 'failed'] as const
    const outcomes = statuses.map((state) => ({
      candidateId: state,
      state,
      referenceId: null,
      errorCode: null,
      importedKnowledgeItemIds: []
    }))
    expect([...retryableCandidateIds(outcomes)]).toEqual(['partial', 'failed'])
  })
})
