import { findCitationClusters } from '../../shared/citation-cluster'
import type { manuscriptIpcEndpoints } from '../../shared/contracts/ipc-endpoints-manuscript'
import type { IpcEndpointInput } from '../../shared/contracts/ipc-endpoints'
import { manuscriptSectionToMarkdown } from '../../shared/manuscript-markdown'
import { referenceNumberMap, replaceReadableCitations } from '../../shared/readable-citation'
import { readDraft, readV2Section } from '../editor-v2/revisions'
import { parseTex } from '../editor-v2/tex-grammar'
import type { ProjectContext } from '../project/project-context'
import { extractSectionAgentText } from './content'
import { joinTexFragments } from './tex-section-content'

type CopyRequest = IpcEndpointInput<typeof manuscriptIpcEndpoints.copySection>

export function copySection(
  context: ProjectContext,
  { sectionId, format, includeDraft }: CopyRequest
): { text: string; source: 'accepted' | 'draft' } {
  if (context.manifest?.manuscriptFormat === 'v2') {
    if (format === 'markdown') throw new Error('Choose plain text or LaTeX for this section')
    return context.database.read((db) => {
      const section = readV2Section(db, sectionId)
      const draft = includeDraft ? readDraft(db, sectionId) : null
      if (includeDraft && !draft) throw new Error('There is no saved draft for this section')
      const source = draft?.source ?? joinTexFragments(section.fragments)
      return {
        text: format === 'latex' ? source : plainTex(source),
        source: draft ? 'draft' : 'accepted'
      }
    })
  }

  if (format === 'latex' || includeDraft)
    throw new Error('Choose saved plain text or Markdown for this section')
  if (format === 'markdown') {
    const { markdown } = manuscriptSectionToMarkdown(
      context.manuscript.assemble(),
      sectionId,
      (logicalUrl) => logicalUrl
    )
    return { text: markdown, source: 'accepted' }
  }
  const section = context.manuscript.getSection(sectionId)
  const revision = context.manuscript.getRevision(section.currentRevisionId)
  const numbers = referenceNumberMap(context.manuscript.getReferenceIndex())
  const plain = extractSectionAgentText(revision.content)
  const text = readableClusters(replaceReadableCitations(plain, numbers))
  return { text, source: 'accepted' }
}

function readableClusters(text: string): string {
  const chunks: string[] = []
  let cursor = 0
  for (const cluster of findCitationClusters(text)) {
    chunks.push(text.slice(cursor, cluster.from))
    const items = cluster.items.map(({ citationKey, locator }) =>
      locator ? `${citationKey}${locator.raw}` : citationKey
    )
    chunks.push(`[${items.join('; ')}]`)
    cursor = cluster.to
  }
  return chunks.join('') + text.slice(cursor)
}

function plainTex(source: string): string {
  const chunks: string[] = []
  let cursor = 0
  for (const resource of parseTex(source)) {
    chunks.push(texProse(source.slice(cursor, resource.start)))
    if (resource.kind === 'citation') {
      const pages = resource.locator ? `, pp. ${resource.locator}` : ''
      chunks.push(`[${resource.keys.join('; ')}${pages}]`)
    }
    if (resource.kind === 'figure') chunks.push(texProse(resource.caption || resource.alt))
    if (resource.kind === 'reference') chunks.push(resource.key)
    cursor = resource.end
  }
  return (chunks.join('') + texProse(source.slice(cursor))).trim()
}

const TEX_TEXT_SYMBOLS: Record<string, string> = {
  textbackslash: '\\',
  textasciicircum: '^',
  textasciitilde: '~',
  textemdash: '—',
  textendash: '–',
  textless: '<',
  textgreater: '>',
  ldots: '…',
  dots: '…',
  item: '\n• ',
  quad: ' ',
  qquad: ' ',
  enspace: ' '
}

function texProse(source: string): string {
  return source.replace(
    /(\$\$(?:\\[\s\S]|[^\\])*?\$\$|\$(?:\\[\s\S]|[^\\$])*\$|\\\((?:\\[^)]|[^\\])*\\\)|\\\[(?:\\[^\]]|[^\\])*\\\])|\\begin\{tabular\}\{[^{}]*\}|\\(?:begin|end)\{[^{}]*\}|%[^\n]*\n?|\\([{}#$%&_])|\\([A-Za-z]+)[ \t]*|\\(\\|[()[\]]|[ ,;:!])|[{}$~&]/gu,
    (
      token,
      math: string | undefined,
      escaped: string | undefined,
      command: string | undefined,
      symbol: string | undefined
    ) => {
      if (math !== undefined) return math
      if (escaped !== undefined) return escaped
      if (command !== undefined) return TEX_TEXT_SYMBOLS[command] ?? ''
      if (symbol === '\\') return '\n'
      return token === '~' || token === '&' || symbol === ' ' ? ' ' : ''
    }
  )
}
