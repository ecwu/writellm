import {
  DEFAULT_MANUSCRIPT_LAYOUT,
  manuscriptLayoutSchema,
  type ManuscriptLayout
} from '../../shared/contracts/manuscript-layout'
import type { ProjectContext } from '../project/project-context'

export function readManuscriptLayout(context: ProjectContext): ManuscriptLayout {
  return context.database.read((db) => {
    const row = db
      .prepare('SELECT manuscript_layout_json FROM project_meta WHERE singleton_id = 1')
      .get() as { manuscript_layout_json: string | null } | undefined
    if (!row) throw new Error('Project metadata is missing')
    return row.manuscript_layout_json === null
      ? DEFAULT_MANUSCRIPT_LAYOUT
      : manuscriptLayoutSchema.parse(JSON.parse(row.manuscript_layout_json))
  })
}

export function updateManuscriptLayout(
  context: ProjectContext,
  input: ManuscriptLayout
): ManuscriptLayout {
  const layout = manuscriptLayoutSchema.parse(input)
  context.database.immediate((db) => {
    const result = db
      .prepare('UPDATE project_meta SET manuscript_layout_json = ? WHERE singleton_id = 1')
      .run(JSON.stringify(layout))
    if (result.changes !== 1) throw new Error('Project metadata is missing')
  })
  return layout
}
