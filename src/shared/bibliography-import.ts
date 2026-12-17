import type { BibliographyImportOutcome, BibliographySnapshot } from './contracts/references'

export function canRetryImport(outcome: BibliographyImportOutcome): boolean {
  return outcome.state === 'partial' || outcome.state === 'failed'
}

/** Project the confirmed results onto the same export in Main and the Renderer cache. */
export function applyImportOutcomes(
  snapshot: BibliographySnapshot,
  outcomes: readonly BibliographyImportOutcome[]
): BibliographySnapshot {
  const byId = new Map(outcomes.map((outcome) => [outcome.candidateId, outcome]))
  return {
    ...snapshot,
    candidates: snapshot.candidates.map((candidate) => {
      const outcome = byId.get(candidate.candidateId)
      if (outcome === undefined || outcome.referenceId === null) return candidate
      return {
        ...candidate,
        alreadyImportedReferenceId: canRetryImport(outcome) ? null : outcome.referenceId
      }
    })
  }
}
