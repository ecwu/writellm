import type { V2Request, V2Result } from '../../../../shared/contracts/editor-v2'

type Save = Extract<V2Request, { action: 'save' }>
type Draft = NonNullable<V2Result['draft']>

export class DraftSaveError extends Error {}

export class SectionDraft {
  source: string
  saved: Draft | null
  private persistedSource: string
  private pending: { done: Promise<void>; flushToken?: string } | undefined

  constructor(
    readonly sectionId: string,
    readonly revisionId: string,
    acceptedSource: string,
    draft: Draft | null,
    private readonly save: (request: Save) => Promise<V2Result>
  ) {
    this.saved = draft
    this.source = this.persistedSource = draft?.source ?? acceptedSource
  }

  get dirty(): boolean {
    return this.source !== this.persistedSource
  }

  get identity(): Pick<Save, 'sectionId' | 'baseRevisionId' | 'generation'> {
    return {
      sectionId: this.sectionId,
      baseRevisionId: this.saved?.baseRevisionId ?? this.revisionId,
      generation: this.saved?.generation ?? 0
    }
  }

  async flush(flushToken?: string): Promise<void> {
    while (this.dirty || this.pending) {
      if (!this.pending) {
        const done = this.saveLatest(flushToken).finally(() => {
          this.pending = undefined
        })
        this.pending = { done, flushToken }
      }
      const pending = this.pending
      try {
        await pending.done
      } catch (err) {
        // A regular save can lose authority while Main is entering its final flush.
        if (!flushToken || pending.flushToken || !(err instanceof DraftSaveError)) throw err
      }
    }
  }

  private async saveLatest(flushToken?: string): Promise<void> {
    const source = this.source
    const result = await this.save({
      action: 'save',
      ...this.identity,
      source,
      ...(flushToken ? { flushToken } : {})
    })
    if (result.status !== 'saved' || !result.draft) {
      throw new DraftSaveError(result.message ?? 'Draft could not be saved.')
    }
    this.saved = result.draft
    this.persistedSource = result.draft.source
  }
}
