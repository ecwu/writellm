import type { V2Passage } from '../../shared/contracts/editor-v2'
import type { ProjectContext } from '../project/project-context'
import { readV2Section } from './revisions'

export function withV2Passage(ctx: ProjectContext, prompt: string, passage?: V2Passage): string {
  if (!passage) return prompt
  if (ctx.manifest.manuscriptFormat !== 'v2') throw new Error('Expected a V2 selection')
  const { sectionId, revisionId, fragmentId, start, end, text } = passage
  const section = ctx.database.read((db) => readV2Section(db, sectionId))
  const fragment = section.fragments.find((item) => item.fragmentId === fragmentId)
  if (
    section.revisionId !== revisionId ||
    !fragment ||
    end > fragment.source.length ||
    start >= end ||
    fragment.source.slice(start, end) !== text ||
    !text.isWellFormed()
  )
    throw new Error('Select the passage again in the current revision')
  const message = `${prompt}\n\nSelected manuscript passage (UTF-16 offsets)\n${JSON.stringify(passage)}`
  if (message.length > 262144) throw new Error('Shorten the message or selection')
  return message
}
