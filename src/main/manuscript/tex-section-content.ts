import { z } from 'zod'
import { fragmentSchema, type V2Fragment } from '../../shared/contracts/editor-v2'
import {
  type ManuscriptReferenceIndex,
  manuscriptAssetIdSchema,
  SECTION_COUNT_ALGORITHM_VERSION
} from '../../shared/contracts/manuscript'
import { sha256 } from '../../shared/hash'
import {
  buildReferenceIndexFromOccurrences,
  type ManuscriptReferenceOccurrence
} from '../../shared/readable-citation'
import { parseTex } from '../editor-v2/tex-grammar'
import type { V2Section } from '../editor-v2/types'
import { countSectionText } from './content'

export const TEX_SECTION_SCHEMA_VERSION = 6
const MAX_SOURCE_LENGTH = 2_000_000
const fragmentsSchema = z.array(fragmentSchema)

export function normalizeTexLineEndings(source: string): string {
  return source.replace(/\r\n?/g, '\n')
}

export function joinTexFragments(fragments: readonly V2Fragment[]): string {
  return fragments.map((fragment) => fragment.source).join('')
}

export function prepareTexSectionContent(input: V2Fragment[]) {
  const fragments = fragmentsSchema.parse(input).map(({ fragmentId, source }) => ({
    fragmentId,
    source: normalizeTexLineEndings(source)
  }))
  const source = joinTexFragments(fragments)
  if (new Set(fragments.map(({ fragmentId }) => fragmentId)).size !== fragments.length) {
    throw new Error('Section fragment identities must be unique')
  }
  if (source.length > MAX_SOURCE_LENGTH || Buffer.from(source).toString('utf8') !== source) {
    throw new Error('Section LaTeX source exceeds its encoding or length limits')
  }
  const contentJson = JSON.stringify(fragments)
  return {
    fragments,
    contentJson,
    contentHash: sha256(`v6:${contentJson}`),
    contentSchemaVersion: TEX_SECTION_SCHEMA_VERSION
  }
}

export function decodeTexSectionContent(contentJson: string, contentHash: string): V2Fragment[] {
  const prepared = prepareTexSectionContent(JSON.parse(contentJson))
  if (prepared.contentJson !== contentJson || prepared.contentHash !== contentHash) {
    throw new Error('Stored section LaTeX does not match its revision hash')
  }
  return prepared.fragments
}

export function summarizeTexSectionContent(source: string) {
  const assetIds = new Set<string>()
  const text: string[] = []
  let cursor = 0
  for (const resource of parseTex(source)) {
    text.push(source.slice(cursor, resource.start))
    if (resource.kind === 'figure') {
      assetIds.add(resource.assetId)
      text.push(' ', resource.caption, ' ')
    } else {
      text.push(' ')
    }
    cursor = resource.end
  }
  text.push(source.slice(cursor))
  const prose = text
    .join('')
    .replace(
      /\\begin\{tabular\}\{[^{}]*\}|\\(?:begin|end)\{[^{}]*\}|\\([%#$&_{}])|\\[A-Za-z]+|\\[^\n]|%[^\n]*|[{}$&]/g,
      (_token, escaped: string | undefined) => escaped ?? ' '
    )
  return {
    assetIds,
    countAlgorithmVersion: SECTION_COUNT_ALGORITHM_VERSION,
    ...countSectionText(prose)
  }
}

export function* locateTexResources(fragments: readonly V2Fragment[], source: string) {
  let index = 0
  let fragmentEnd = fragments.at(0)?.source.length ?? 0
  for (const resource of parseTex(source)) {
    while (index < fragments.length - 1 && resource.start >= fragmentEnd) {
      index += 1
      fragmentEnd += fragments[index].source.length
    }
    yield { resource, fragmentId: fragments[index].fragmentId }
  }
}

export function buildV2ReferenceIndex(
  outlineVersion: number,
  sections: readonly V2Section[]
): ManuscriptReferenceIndex {
  const occurrences: ManuscriptReferenceOccurrence[] = []
  for (const section of sections) {
    const source = joinTexFragments(section.fragments)
    let ordinal = 0
    for (const { resource, fragmentId } of locateTexResources(section.fragments, source)) {
      if (resource.kind !== 'citation') continue
      const pages = resource.locator?.split('-')
      const locator =
        pages === undefined
          ? {}
          : {
              pageIndex: Number(pages[0]) - 1,
              pageEndIndex: Number(pages[1] ?? pages[0]) - 1
            }
      for (const citationKey of resource.keys) {
        occurrences.push({
          sectionId: section.sectionId,
          sectionRevisionId: section.revisionId,
          blockId: fragmentId,
          ordinal: ordinal++,
          raw: source.slice(resource.start, Math.min(resource.end, resource.start + 1_024)),
          syntax: 'english',
          title: citationKey,
          citationKey,
          clusterId: `${fragmentId}:${resource.start}`,
          ...locator
        })
      }
    }
  }
  return { outlineVersion, ...buildReferenceIndexFromOccurrences(occurrences) }
}

export function unvalidatedTexAssetIds(source: string): Set<string> {
  const assetIds = new Set<string>()
  // Consume control sequences and comments in order, so escaped percent signs and escaped
  // backslashes cannot turn ordinary source text into a figure reference.
  for (const match of source.matchAll(
    /\\writellmfigure\s*\{([^{}\s]+)\}|\\[a-zA-Z]+|\\[^\n]|%[^\n]*/g
  )) {
    if (match[1] === undefined) continue
    const id = manuscriptAssetIdSchema.safeParse(match[1])
    if (id.success) assetIds.add(id.data)
  }
  return assetIds
}
