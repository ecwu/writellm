import { open } from 'node:fs/promises'
import { canonicalJson } from '../../shared/canonical-json'
import type { CitationFormatterCluster } from '../../shared/contracts/citation-formatting'
import {
  type ManuscriptLayout,
  manuscriptLayoutMarginsMm
} from '../../shared/contracts/manuscript-layout'
import { REFERENCE_CSL_MAX_BYTES } from '../../shared/contracts/references'
import { sha256 } from '../../shared/hash'
import { formatCitationSnapshot } from '../../workers/citation-formatter'
import { validateImageBytes } from '../manuscript/asset-service'
import { escapeLatex } from '../manuscript/latex-publication'
import { readManuscriptLayout } from '../manuscript/manuscript-layout'
import type { ProjectContext } from '../project/project-context'
import { MANUSCRIPT_ASSETS_DIRECTORY } from '../project/project-paths'
import { readV2Section } from './revisions'
import { type TexResource, V2TexError, parseTex } from './tex-grammar'
import type { V2MapEntry, V2Section, V2Snapshot } from './types'

const PROFILE = 'ctexart-fandol-v1'
const SOURCE_TOOLCHAIN = 'unqualified'
const MAX_FIGURE_BYTES = 20 * 1024 * 1024
const MAX_PACKAGE_BYTES = 128 * 1024 * 1024
const MAX_SOURCE_FILES = 2_000
const MAX_DOCUMENT_SOURCE = 12_000_000
const SHA256 = /^[a-f0-9]{64}$/u
const HEADINGS = ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph']

interface SectionBody {
  section: V2Section
  title: string
  level: number
  source: string
  resources: TexResource[]
}

type Citation = Extract<TexResource, { kind: 'citation' }>
type Figure = Extract<TexResource, { kind: 'figure' }>

// Export-only inputs stay out of the compiler inventory and the PDF location map.
const exportInputs = new WeakMap<
  V2Snapshot,
  {
    items: Awaited<ReturnType<typeof formatReferences>>['items']
    layout: ManuscriptLayout
    citeSections(): Map<string, Buffer>
  }
>()

export function readV2SourceInputs(snapshot: V2Snapshot) {
  return exportInputs.get(snapshot)
}

export function validateTex(source: string): void {
  parseTex(source)
}

export async function assembleV2(
  context: ProjectContext,
  override?: V2Section,
  toolchainIdentity = SOURCE_TOOLCHAIN,
  projectedOutline?: ProjectedSection[]
): Promise<V2Snapshot> {
  const layout = readManuscriptLayout(context)
  const brief = context.manuscript.getBrief()
  const author = brief.extensible.author
  const opening = documentOpening(layout, brief.title, typeof author === 'string' ? author : '')
  const bodies = captureBodies(context, override, projectedOutline)
  assertReferences(bodies)
  const citations = resourcesOfKind(bodies, 'citation')
  const figures = resourcesOfKind(bodies, 'figure')
  const files = new Map<string, Buffer>()
  const formatted = await formatReferences(context, citations, bodies)
  const assets = await readFigures(context, figures, files)
  const citationText = new Map(
    citations.map((citation, index) => {
      const value = formatted.citations.get(String(index))
      if (value === undefined || value.trim() === '')
        throw new Error('Citation formatting is incomplete')
      return [citation, value]
    })
  )

  const map: V2MapEntry[] = []
  const sections = bodies.map((body, index) => {
    const file = `sections/${fileNumber(index)}-${sectionSlug(body.title)}.tex`
    const level = Math.min(body.level, HEADINGS.length)
    const heading = `\\${HEADINGS[level - 1]}{${plainTex(body.title)}}`
    appendMap(map, file, body.section)
    files.set(file, Buffer.from(`${heading}\n${substituteResources(body, assets, citationText)}\n`))
    return { file, heading, body }
  })
  if (layout.includeReferences)
    files.set('references.tex', Buffer.from(formatBibliography(formatted.bibliography)))
  files.set(
    'main.tex',
    Buffer.from(
      [
        ...opening,
        ...sections.map(({ file }) => `\\input{${file}}`),
        ...(layout.includeReferences ? ['\\input{references.tex}'] : []),
        '\\end{document}',
        ''
      ].join('\n')
    )
  )

  const inventory = [...files]
    .sort(([left], [right]) => compareText(left, right))
    .map(([file, bytes]) => {
      return { file, bytes: bytes.length, sha256: sha256(bytes) }
    })
  const manifest = {
    version: 1,
    entry: 'main.tex',
    profile: PROFILE,
    layout,
    toolchain: {
      identity: toolchainIdentity,
      engine: 'Tectonic',
      compatibilityEngine: 'XeLaTeX',
      fonts: ['Fandol'],
      packages: ['ctex', 'amsmath', 'amssymb', 'graphicx', 'booktabs', 'geometry']
    },
    rebuild: [
      'Use a local Tectonic installation with the matching offline resource bundle and fonts.',
      'From this folder, compile main.tex with the local bundle, cache-only mode, and untrusted input mode.',
      'Run a compatible XeLaTeX installation with shell escape disabled if using XeLaTeX.'
    ],
    files: inventory,
    citationLocators: citations.flatMap(({ keys, locator }) =>
      locator === undefined ? [] : [{ keys, pages: locator }]
    ),
    figures: figures.map((figure) => ({
      file: assets.get(figure.assetId),
      alternativeText: plainFigureText(figure.alt)
    }))
  }
  const manifestBytes = Buffer.from(`${canonicalJson(manifest)}\n`)
  if (
    inventory.length >= MAX_SOURCE_FILES ||
    inventory.reduce((size, item) => size + item.bytes, manifestBytes.length) > MAX_PACKAGE_BYTES
  ) {
    throw new Error('Manuscript exceeds the source package limit')
  }
  files.set('manifest.json', manifestBytes)
  const digest = sha256(canonicalJson({ manifest, references: formatted.fingerprint }))
  const snapshot = { files, digest, map, sections: bodies.map(({ section }) => section) }
  exportInputs.set(snapshot, {
    items: formatted.items,
    layout,
    citeSections: () =>
      new Map(
        sections.map(({ file, heading, body }) => [
          file,
          Buffer.from(`${heading}\n${substituteResources(body, assets)}\n`)
        ])
      )
  })
  return snapshot
}

function documentOpening(layout: ManuscriptLayout, title: string, author: string): string[] {
  const paper = layout.pageSize === 'letter' ? 'letterpaper' : 'a4paper'
  const metadata = title.trim() !== '' || author.trim() !== ''
  return [
    `\\documentclass[UTF8,${paper},fontset=fandol]{ctexart}`,
    '\\usepackage{amsmath,amssymb,graphicx,booktabs}',
    `\\usepackage[${paper},margin=${manuscriptLayoutMarginsMm(layout.margins)}mm]{geometry}`,
    '\\setcounter{secnumdepth}{5}',
    ...(metadata
      ? [`\\title{${plainTex(title.trim())}}`, `\\author{${plainTex(author.trim())}}`, '\\date{}']
      : []),
    '\\begin{document}',
    ...(metadata ? ['\\maketitle'] : []),
    ...(layout.includeTableOfContents ? ['\\tableofcontents'] : [])
  ]
}

function fileNumber(index: number): string {
  return String(index + 1).padStart(2, '0')
}

function sectionSlug(title: string): string {
  return (
    title
      .normalize('NFKD')
      .toLowerCase()
      .replace(/\p{M}/gu, '')
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-+/u, '')
      .slice(0, 60)
      .replace(/-+$/u, '') || 'section'
  )
}

interface ProjectedSection {
  sectionId: string
  level: number
  title: string
}

function captureBodies(
  context: ProjectContext,
  override?: V2Section,
  projectedOutline?: ProjectedSection[]
): SectionBody[] {
  const accepted = context.manuscript.listSections()
  const revisions = new Map(
    accepted.map((section) => [section.sectionId, section.currentRevisionId])
  )
  const outline = projectedOutline ?? accepted
  if (outline.length > MAX_SOURCE_FILES - 3)
    throw new Error('Manuscript has too many sections to assemble')
  if (
    override !== undefined &&
    !outline.some(({ sectionId }) => sectionId === override.sectionId)
  ) {
    throw new Error('Candidate section is no longer in the manuscript')
  }
  const captured = context.database.read((db) =>
    outline.map(({ sectionId, title, level }) => {
      const currentRevisionId = revisions.get(sectionId)
      // New nodes in an outline simulation have no body, source locations or writable revision.
      if (projectedOutline && !currentRevisionId)
        return { title, level, section: { sectionId, revisionId: sectionId, fragments: [] } }
      if (override?.sectionId === sectionId && override.revisionId !== currentRevisionId) {
        throw new Error('Candidate section revision has changed')
      }
      const section = override?.sectionId === sectionId ? override : readV2Section(db, sectionId)
      return {
        title,
        level,
        section: { ...section, fragments: section.fragments.map((fragment) => ({ ...fragment })) }
      }
    })
  )
  let length = 0
  return captured.map(({ section, title, level }) => {
    const source = section.fragments.map((fragment) => fragment.source).join('')
    length += source.length
    if (length > MAX_DOCUMENT_SOURCE)
      throw new Error('Manuscript source exceeds the assembly limit')
    return { section, title, level, source, resources: parseTex(source) }
  })
}

function resourcesOfKind<Kind extends TexResource['kind']>(
  bodies: SectionBody[],
  kind: Kind
): Array<Extract<TexResource, { kind: Kind }>> {
  return bodies.flatMap(({ resources }) =>
    resources.filter(
      (resource): resource is Extract<TexResource, { kind: Kind }> => resource.kind === kind
    )
  )
}

function assertReferences(bodies: SectionBody[]): void {
  const labels = new Set<string>()
  for (const { source, resources } of bodies) {
    for (const resource of resources) {
      if (resource.kind !== 'label') continue
      if (labels.has(resource.key))
        throw resourceError('Duplicate TeX label', source, resource.start)
      labels.add(resource.key)
    }
  }
  for (const { source, resources } of bodies) {
    for (const resource of resources) {
      if (resource.kind === 'reference' && !labels.has(resource.key)) {
        throw resourceError(
          'TeX reference does not resolve to a manuscript label',
          source,
          resource.start
        )
      }
    }
  }
}

export async function formatReferences(
  context: ProjectContext,
  citations: Citation[],
  bodies: ReadonlyArray<Pick<SectionBody, 'source' | 'resources'>>
) {
  const settings = context.references.formattingSettings()
  const keys = new Set(citations.flatMap(({ keys }) => keys))
  const items =
    keys.size === 0
      ? []
      : context.references
          .list()
          .filter(({ citationKey }) => keys.has(citationKey))
          .map(({ citationKey, csl }) => ({ ...csl, id: citationKey }))
          .sort((left, right) => compareText(left.id, right.id))
  if (items.length !== keys.size) {
    const available = new Set(items.map(({ id }) => id))
    for (const { source, resources } of bodies) {
      const missing = resources.find(
        (resource) =>
          resource.kind === 'citation' && resource.keys.some((key) => !available.has(key))
      )
      if (missing !== undefined) {
        throw resourceError(
          'A citation key is missing from project References',
          source,
          missing.start
        )
      }
    }
    throw new Error('Project References contain duplicate citation keys')
  }
  const clusters: CitationFormatterCluster[] = citations.map(({ keys, locator }, index) => ({
    clusterId: String(index),
    items: keys.map((citationKey) => {
      if (locator === undefined) return { citationKey }
      const [first, last] = locator.split('-')
      return {
        citationKey,
        locator: {
          label: 'page',
          startPageIndex: Number(first) - 1,
          endPageIndex: Number(last ?? first) - 1
        }
      }
    })
  }))
  const fingerprint = sha256(
    canonicalJson({
      styleId: settings.styleId,
      locale: settings.locale,
      styleSha256: settings.customStyleSha256,
      formatter: 'citation-js-0.9.0',
      items,
      clusters
    })
  )
  const customXml = await readCustomStyle(context, settings)
  if (clusters.length === 0)
    return { fingerprint, items, citations: new Map<string, string>(), bibliography: [] }
  const result = formatCitationSnapshot({
    operation: 'format_citations',
    // The local formatter uses these values to conform to its worker request contract.
    requestId: context.projectSessionId,
    projectSessionId: context.projectSessionId,
    snapshotHash: fingerprint,
    style: { styleId: settings.styleId, ...(customXml === undefined ? {} : { customXml }) },
    locale: settings.locale,
    items,
    clusters
  })
  const bibliographyKeys = new Set(result.bibliography.map(({ citationKey }) => citationKey))
  if (bibliographyKeys.size !== keys.size || !items.every(({ id }) => bibliographyKeys.has(id))) {
    throw new Error('Citation bibliography is incomplete')
  }
  const formatted = new Map(
    result.citations.map(({ clusterId, formatted }) => [
      clusterId,
      // These built-in numeric styles omit locators in their citation layouts.
      appendNumericLocator(formatted, citations[Number(clusterId)]?.locator, settings.styleId)
    ])
  )
  return { fingerprint, items, citations: formatted, bibliography: result.bibliography }
}

function appendNumericLocator(value: string, locator: string | undefined, styleId: string): string {
  return locator !== undefined && ['ieee', 'vancouver'].includes(styleId)
    ? `${value}, ${locator.includes('-') ? 'pp.' : 'p.'} ${locator}`
    : value
}

async function readCustomStyle(
  context: ProjectContext,
  settings: ReturnType<ProjectContext['references']['formattingSettings']>
): Promise<string | undefined> {
  const hash = settings.customStyleSha256
  const path = settings.customStyleRelativePath
  if (path === null && hash === null && !settings.styleId.startsWith('custom-')) return undefined
  if (
    hash === null ||
    !SHA256.test(hash) ||
    path !== `.writellm/references/styles/${hash}.csl` ||
    settings.styleId !== `custom-${hash.slice(0, 16)}`
  ) {
    throw new Error('Custom citation style registration is invalid')
  }
  const bytes = await readResource(context, path, REFERENCE_CSL_MAX_BYTES)
  if (sha256(bytes) !== hash) throw new Error('Custom citation style failed integrity verification')
  return bytes.toString('utf8')
}

async function readFigures(
  context: ProjectContext,
  figures: Figure[],
  files: Map<string, Buffer>
): Promise<Map<string, string>> {
  const assets = new Map<string, string>()
  const filesByHash = new Map<string, string>()
  let length = 0
  for (const { assetId } of figures) {
    if (assets.has(assetId)) continue
    const row = context.manuscriptAssets.get(assetId)
    const extension = row.extension
    if (extension !== '.png' && extension !== '.jpg') {
      throw new Error('Figure format is unsupported. Use a PNG or JPEG asset.')
    }
    const filename = `${row.sha256}${extension}`
    if (
      !SHA256.test(row.sha256) ||
      row.relative_path !== `${MANUSCRIPT_ASSETS_DIRECTORY}/${filename}`
    ) {
      throw new Error('Figure asset registration is invalid')
    }
    const bytes = await readResource(context, row.relative_path, MAX_FIGURE_BYTES)
    if (
      bytes.length !== row.byte_size ||
      sha256(bytes) !== row.sha256 ||
      validateImageBytes(bytes, row.mime_type).extension !== extension
    ) {
      throw new Error('Figure asset failed integrity verification')
    }
    let file = filesByHash.get(filename)
    if (file === undefined) {
      file = `figures/fig-${fileNumber(filesByHash.size)}-${row.sha256.slice(0, 8)}${extension}`
      length += bytes.length
      if (length > MAX_PACKAGE_BYTES)
        throw new Error('Manuscript figures exceed the assembly limit')
      files.set(file, bytes)
      filesByHash.set(filename, file)
    }
    assets.set(assetId, file)
  }
  return assets
}

async function readResource(
  context: ProjectContext,
  relative: string,
  limit: number
): Promise<Buffer> {
  const file = await open(await context.filesystem.assertExistingRegularFile(relative), 'r')
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > limit)
      throw new Error('Manuscript resource is not a bounded regular file')
    const bytes = Buffer.alloc(stat.size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset !== stat.size) throw new Error('Manuscript resource size changed during assembly')
    return bytes.subarray(0, offset)
  } finally {
    await file.close()
  }
}

function substituteResources(
  { source, resources }: SectionBody,
  assets: Map<string, string>,
  citations?: Map<Citation, string>
): string {
  const chunks: string[] = []
  let offset = 0
  for (const [index, resource] of resources.entries()) {
    if (resource.kind === 'label' || resource.kind === 'reference') continue
    chunks.push(source.slice(offset, resource.start))
    if (resource.kind === 'citation') {
      const formatted = citations?.get(resource)
      if (citations === undefined) {
        const locator = resource.locator
        const pages = locator === undefined ? '' : `[${locator.replace('-', '--')}]`
        chunks.push(`\\cite${pages}{${resource.keys.join(',')}}`)
      } else if (formatted === undefined) {
        throw resourceError('Citation formatting is incomplete', source, resource.start)
      } else {
        chunks.push(`{${plainTex(formatted)}}`)
      }
    } else if (resource.kind === 'figure') {
      const file = assets.get(resource.assetId)
      if (file === undefined) throw resourceError('Figure asset is missing', source, resource.start)
      const after = resources[index + 1]
      const label = after?.kind === 'label' && after.start === resource.end ? after : undefined
      const commands = [
        '\\begin{figure}[htbp]',
        '\\centering',
        `\\includegraphics[width=${Number(resource.width)}\\linewidth]{${file}}`,
        ...(resource.caption !== '' ? [`\\caption{${resource.caption}}`] : []),
        ...(label !== undefined && resource.caption === '' ? ['\\refstepcounter{figure}'] : []),
        ...(label === undefined ? [] : [`\\label{${label.key}}`]),
        '\\end{figure}'
      ]
      chunks.push(commands.join(''))
      if (label !== undefined) {
        offset = label.end
        continue
      }
    }
    offset = resource.end
  }
  chunks.push(source.slice(offset))
  return chunks.join('')
}

function formatBibliography(entries: ReadonlyArray<{ formatted: string }>): string {
  if (entries.length === 0) return ''
  return [
    '\\section*{\\refname}',
    '\\begin{description}',
    ...entries.map(({ formatted }) => `\\item[] ${plainTex(formatted)}`),
    '\\end{description}',
    ''
  ].join('\n')
}

function plainTex(text: string): string {
  return escapeLatex(text.replace(/[\p{Cc}\uFEFF\uD800-\uDFFF]/gu, ' '))
}

function plainFigureText(text: string): string {
  return text.replace(
    /\\(?:textasciitilde\{\}|textasciicircum\{\}|textbackslash\{\}|[{}#$%&_])/gu,
    (command) => {
      if (command === '\\textasciitilde{}') return '~'
      if (command === '\\textasciicircum{}') return '^'
      if (command === '\\textbackslash{}') return '\\'
      return command.slice(1)
    }
  )
}

function appendMap(map: V2MapEntry[], file: string, section: V2Section): void {
  let line = 2
  for (const { fragmentId, source } of section.fragments) {
    let start = 0
    while (start < source.length) {
      const newline = source.indexOf('\n', start)
      const end = newline === -1 ? source.length : newline
      if (end > start) {
        if (map.length >= 100_000) throw new Error('Manuscript has too many source locations')
        map.push({
          file,
          line,
          sectionId: section.sectionId,
          revisionId: section.revisionId,
          fragmentId,
          start,
          end
        })
      }
      if (newline === -1) break
      line++
      start = end + 1
    }
  }
}

function resourceError(message: string, source: string, offset: number): V2TexError {
  return new V2TexError(message, source.slice(0, offset).split('\n').length)
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : Number(left > right)
}
