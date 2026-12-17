import { canRetryImport } from '../../../../shared/bibliography-import'
import {
  BIBLIOGRAPHY_IMPORT_MAX_ITEMS,
  type BibliographyConfirmImportSelection,
  type BibliographyImportAttachmentsPage,
  type BibliographyImportOutcome,
  type BibliographyImportPlan,
  type BibliographyImportTarget,
  type BibliographySnapshot
} from '../../../../shared/contracts/references'

export type ImportCandidate = BibliographySnapshot['candidates'][number]
export type ImportPlanItem = BibliographyImportPlan['items'][number]

export interface ReviewEntry {
  item: ImportPlanItem
  selection: BibliographyConfirmImportSelection
}

export function initialCandidateIds(available: ImportCandidate[]): Set<string> {
  // A large export needs an explicit batch. Do not silently drop part of the selection.
  if (available.length > BIBLIOGRAPHY_IMPORT_MAX_ITEMS) return new Set()
  return new Set(available.map((candidate) => candidate.candidateId))
}

export function referenceImportNeedsAttention(item: ImportPlanItem): boolean {
  return item.attachments.length > 1 || item.nextAttachmentCursor !== null
}

export function reviewEntries(items: ImportPlanItem[]): ReviewEntry[] {
  return items.map((item) => ({
    item,
    selection: {
      candidateId: item.candidateId,
      targetReferenceId: null,
      primaryAttachmentId: item.attachments[0]?.attachmentId ?? null,
      supplementAttachmentIds: []
    }
  }))
}

export function changePrimary(
  selection: BibliographyConfirmImportSelection,
  primaryAttachmentId: string | null
): BibliographyConfirmImportSelection {
  return {
    ...selection,
    primaryAttachmentId,
    supplementAttachmentIds:
      primaryAttachmentId === null
        ? []
        : selection.supplementAttachmentIds.filter((id) => id !== primaryAttachmentId)
  }
}

export function changeTarget(
  selection: BibliographyConfirmImportSelection,
  target: BibliographyImportTarget | undefined
): BibliographyConfirmImportSelection {
  const next = { ...selection, targetReferenceId: target?.referenceId ?? null }
  return target?.knowledgeItemIds.length ? changePrimary(next, null) : next
}

export function appendAttachmentPage(
  current: BibliographyImportAttachmentsPage,
  page: BibliographyImportAttachmentsPage
): BibliographyImportAttachmentsPage {
  const known = new Set(current.attachments.map((attachment) => attachment.attachmentId))
  return {
    attachments: [
      ...current.attachments,
      ...page.attachments.filter((attachment) => !known.has(attachment.attachmentId))
    ],
    nextAttachmentCursor: page.nextAttachmentCursor
  }
}

export function retryableCandidateIds(outcomes: BibliographyImportOutcome[]): Set<string> {
  return new Set(outcomes.filter(canRetryImport).map((outcome) => outcome.candidateId))
}

export function candidateMetadata(candidate: ImportCandidate): string {
  return [candidate.authors.join(', '), candidate.containerTitle, candidate.issuedYear]
    .filter((value) => value !== null && value !== '')
    .join(' · ')
}
