import { z } from 'zod'
import type { AgentQuickActionId } from '../../shared/contracts/agent-quick-actions'
import type { AgentToolRequest } from '../../shared/contracts/agent-tools'
import type { BlockNoteBlockValue } from '../../shared/contracts/manuscript'
import { sha256 } from '../../shared/hash'
import { extractSectionText } from '../manuscript/content'
import type { WritingSnapshot } from './context'

type SubmitSectionArgs = Extract<AgentToolRequest, { toolName: 'submit_section_change' }>['args']
type SectionOperation = SubmitSectionArgs['operations'][number]

const DRAFT_ACTIONS = new Set<AgentQuickActionId>(['rewrite', 'shorten', 'expand', 'adjust_tone'])

export function supportsAcpQuickActionDraft(action: AgentQuickActionId): boolean {
  return DRAFT_ACTIONS.has(action)
}

/** Build a bounded proposal only from the exact captured selection and the returned draft. */
export function buildAcpQuickActionOperations(input: {
  snapshot: WritingSnapshot
  selectedText: string
  draft: string
}): SectionOperation[] {
  const editor = input.snapshot.editorContext
  const sectionId = editor.activeSectionId
  const baseRevisionId = editor.capturedRevisionId
  if (sectionId === null || baseRevisionId === null || baseRevisionId === undefined) {
    throw new Error('The quick-action section or revision is unavailable')
  }
  if (editor.selectedText !== input.selectedText || editor.selectedBlockIds.length === 0) {
    throw new Error('The quick-action selection does not match its captured context')
  }
  const entry = input.snapshot.workspace.sections.find(
    (candidate) => candidate.section.sectionId === sectionId
  )
  const document = input.snapshot.sectionContents.get(baseRevisionId)
  if (
    entry === undefined ||
    entry.section.currentRevisionId !== baseRevisionId ||
    entry.revision.sectionRevisionId !== baseRevisionId ||
    document === undefined
  ) {
    throw new Error('The quick-action source revision is no longer current')
  }
  const draft = z.string().trim().min(1).max(100_000).parse(input.draft)
  const blocks = flattenBlocks(document)
  const positions = new Map(blocks.map((block, index) => [block.id, index] as const))
  const selected = editor.selectedBlockIds.map((blockId) => {
    const index = positions.get(blockId)
    if (index === undefined) throw new Error('A quick-action source block is missing')
    return blocks[index] as BlockNoteBlockValue
  })
  if (selected.some((block) => block === undefined)) throw new Error('Source block lookup failed')
  if (
    editor.activeBlockId === null ||
    !selected.some((block) => block.id === editor.activeBlockId)
  ) {
    throw new Error('The quick-action active block is outside the selection')
  }
  const surface = selected
    .map((block) => extractSectionText([{ ...block, children: [] }]))
    .join('\n')
  const start = surface.indexOf(input.selectedText)
  if (start < 0 || start !== surface.lastIndexOf(input.selectedText)) {
    throw new Error('The exact quick-action text is not unique in the captured selection')
  }
  const prefix = surface.slice(0, start)
  const suffix = surface.slice(start + input.selectedText.length)
  const first = selected[0] as BlockNoteBlockValue
  const last = selected.at(-1) as BlockNoteBlockValue
  const operations: SectionOperation[] = [
    {
      type: 'replaceBlockText',
      target: target(first),
      text: `${prefix}${draft}${selected.length === 1 ? suffix : ''}`
    }
  ]
  for (const block of selected.slice(1, -1)) {
    operations.push({ type: 'removeBlocks', targets: [target(block)] })
  }
  if (selected.length > 1) {
    if (suffix.length > 0) {
      operations.push({ type: 'replaceBlockText', target: target(last), text: suffix })
    } else {
      operations.push({ type: 'removeBlocks', targets: [target(last)] })
    }
  }
  return operations
}

function target(block: BlockNoteBlockValue) {
  return { blockId: block.id, expectedBlockHash: sha256(JSON.stringify(block)) }
}

function flattenBlocks(
  document: WritingSnapshot['sectionContents'] extends ReadonlyMap<string, infer T> ? T : never
): BlockNoteBlockValue[] {
  const blocks: BlockNoteBlockValue[] = []
  const visit = (values: readonly BlockNoteBlockValue[]): void => {
    for (const block of values) {
      blocks.push(block)
      visit(block.children)
    }
  }
  visit(document)
  return blocks
}
