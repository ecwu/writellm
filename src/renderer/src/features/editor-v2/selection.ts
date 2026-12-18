import type { V2Fragment, V2Result } from '../../../../shared/contracts/editor-v2'

export function selectionRange(
  fragments: V2Fragment[],
  sectionId: string,
  revisionId: string,
  selection: NonNullable<V2Result['selection']>
): { from: number; to: number; text: string } | undefined {
  if (
    selection.sectionId !== sectionId ||
    selection.revisionId !== revisionId ||
    selection.start < 0 ||
    selection.start >= selection.end
  )
    return undefined

  let offset = 0
  for (const fragment of fragments) {
    if (fragment.fragmentId === selection.fragmentId) {
      if (selection.end > fragment.source.length) return undefined
      return {
        from: offset + selection.start,
        to: offset + selection.end,
        text: fragment.source.slice(selection.start, selection.end)
      }
    }
    offset += fragment.source.length
  }
  return undefined
}
