import type { V2ReadingView } from '../../shared/contracts/editor-v2'
import { assetUrl } from '../manuscript/asset-service'
import { readManuscriptLayout } from '../manuscript/manuscript-layout'
import { joinTexFragments } from '../manuscript/tex-section-content'
import type { ProjectContext } from '../project/project-context'
import { formatReferences } from './assembly'
import { readV2Section } from './revisions'
import { parseTex, type TexResource } from './tex-grammar'

type Citation = Extract<TexResource, { kind: 'citation' }>

export async function readV2View(context: ProjectContext): Promise<V2ReadingView> {
  const outline = context.manuscript.listSections()
  const { bodies, hasUncommittedDrafts } = context.database.read((db) => ({
    bodies: outline.map(({ sectionId, title, level }) => {
      const section = readV2Section(db, sectionId)
      const source = joinTexFragments(section.fragments)
      return { section, title, level, source, resources: parseTex(source) }
    }),
    hasUncommittedDrafts: db.prepare('SELECT 1 FROM section_drafts LIMIT 1').get() !== undefined
  }))
  const { title, extensible } = context.manuscript.getBrief()
  const brief = { title, author: typeof extensible.author === 'string' ? extensible.author : '' }
  const layout = readManuscriptLayout(context)
  const assets: V2ReadingView['assets'] = {}
  const citationKeys: string[] = []
  const citations: Citation[] = []
  for (const { section, resources } of bodies) {
    let fragmentIndex = 0
    let fragmentStart = 0
    for (const resource of resources) {
      if (resource.kind === 'figure' && assets[resource.assetId] === undefined) {
        const { width, height } = context.manuscriptAssets.get(resource.assetId)
        assets[resource.assetId] = {
          logicalUrl: assetUrl(resource.assetId),
          ...(width !== null && width > 0 ? { width } : {}),
          ...(height !== null && height > 0 ? { height } : {})
        }
      }
      if (resource.kind !== 'citation') continue
      while (
        fragmentIndex < section.fragments.length - 1 &&
        fragmentStart + section.fragments[fragmentIndex].source.length <= resource.start
      ) {
        fragmentStart += section.fragments[fragmentIndex].source.length
        fragmentIndex++
      }
      const { fragmentId } = section.fragments[fragmentIndex]
      citationKeys.push(`${fragmentId}:${resource.start - fragmentStart}`)
      citations.push(resource)
    }
  }
  const formatted = await formatReferences(context, citations, bodies)
  return {
    sections: bodies.map(({ section, title, level }) => ({ ...section, title, level })),
    citations: Object.fromEntries(
      citationKeys.map((key, index) => {
        const value = formatted.citations.get(String(index))
        if (!value?.trim()) throw new Error('Citation formatting is incomplete')
        return [key, value]
      })
    ),
    bibliography: formatted.bibliography.map(({ citationKey, formatted }) => ({
      citationKey,
      formatted
    })),
    assets,
    brief,
    layout,
    hasUncommittedDrafts
  }
}
