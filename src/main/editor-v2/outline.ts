import type { V2Result } from '../../shared/contracts/editor-v2'
import { outlineSiblings, simulateOutline, type OutlineNode } from '../agent/mutation-outline'
import { proposalFromRow, readSections, requirePrimaryManuscript } from '../agent/mutation-storage'
import type { MutationProposalTable } from '../project/database-types'
import type { ProjectContext } from '../project/project-context'

export function projectOutline(
  ctx: ProjectContext,
  row: MutationProposalTable
): V2Result['proposal'] {
  const { payload, proposalId } = proposalFromRow(row)
  if (payload.kind !== 'outline_patch') return undefined
  const patch = payload.mutation
  return ctx.database.read((db) => {
    const current = requirePrimaryManuscript(db, patch.manuscriptId)
    if (current.outline_version !== patch.baseOutlineVersion) return undefined
    const rows = readSections(db, patch.manuscriptId)
    const simulation = simulateOutline(rows, patch)
    const ordered: OutlineNode[] = []
    const visit = (parent: string | null) => {
      for (const node of outlineSiblings(simulation.nodes, parent)) {
        ordered.push(node)
        visit(node.sectionId)
      }
    }
    visit(null)
    const anchor =
      rows.find((item) => simulation.affectedSectionIds.includes(item.section_id)) ?? rows[0]
    if (!anchor || !ordered.length) return undefined
    const display = (nodes: OutlineNode[]) =>
      nodes.map((node) => '  '.repeat(node.level - 1) + node.title).join('\n')
    return {
      proposalId,
      sectionId: anchor.section_id,
      baseRevisionId: anchor.current_revision_id,
      fragments: [],
      outline: {
        version: current.outline_version,
        before: ctx.manuscript
          .listSections()
          .map((section) => '  '.repeat(section.level - 1) + section.title)
          .join('\n'),
        after: display(ordered),
        sections: ordered.map(({ sectionId, title, level }) => ({ sectionId, title, level }))
      }
    }
  })
}
