const draftFlushers = new Set<(flushToken?: string) => Promise<void>>()

export function registerV2DraftFlush(flush: (flushToken?: string) => Promise<void>): () => void {
  draftFlushers.add(flush)
  return () => {
    draftFlushers.delete(flush)
  }
}

export async function flushV2Draft(flushToken?: string): Promise<void> {
  await Promise.all([...draftFlushers].map((flush) => flush(flushToken)))
}
