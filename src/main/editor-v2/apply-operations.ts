import type { V2SectionMutation } from '../../shared/contracts/agent-mutations'
import type { V2Fragment } from '../../shared/contracts/editor-v2'
import { sha256 } from '../../shared/hash'

type FragmentOperation = V2SectionMutation['v2']['operations'][number]

export class V2OperationConflict extends Error {
  constructor() {
    super('The fragment changed. Read the current section and propose a new change.')
  }
}

export function applyV2Operations(
  before: readonly V2Fragment[],
  operations: readonly FragmentOperation[]
): V2Fragment[] {
  const next = [...before]
  for (const operation of operations) {
    if (operation.type === 'insertFragment' && operation.anchor === null) {
      if (next.length !== 0 || operation.placement !== 'start') throw new V2OperationConflict()
      next.push({ fragmentId: operation.fragmentId, source: operation.source })
      continue
    }
    const target = operation.type === 'insertFragment' ? operation.anchor : operation.target
    const index = next.findIndex(({ fragmentId }) => fragmentId === target?.fragmentId)
    const fragment = next[index]
    if (
      fragment === undefined ||
      target === null ||
      sha256(fragment.source) !== target.expectedHash
    ) {
      throw new V2OperationConflict()
    }
    if (operation.type === 'replaceFragment') {
      next[index] = { ...fragment, source: operation.source }
    } else if (operation.type === 'deleteFragment') {
      next.splice(index, 1)
    } else {
      const position = index + (operation.placement === 'after' ? 1 : 0)
      next.splice(position, 0, { fragmentId: operation.fragmentId, source: operation.source })
    }
  }
  return next
}
