import { findCitationClusters } from '../../shared/citation-cluster'
import type { BlockNoteBlockValue, BlockNoteInlineContent } from '../../shared/contracts/manuscript'
import { inspectTableContent } from '../../shared/manuscript-table'
import { sha256 } from '../../shared/hash'
import { assetIdFromUrl } from '../manuscript/asset-service'
import { escapeLatex } from '../manuscript/latex-publication'
import { parseTex, V2TexError } from './tex-grammar'

export class ConversionBlocked extends Error {}

export interface ConvertedBlock {
  id: string
  source: string
  anchorText?: string
}

const listTypes = new Map([
  ['bulletListItem', 'itemize'],
  ['numberedListItem', 'enumerate'],
  ['checkListItem', 'itemize']
])

export function convertBlocks(
  blocks: readonly BlockNoteBlockValue[],
  sectionTitle: string,
  referenceKeys: ReadonlySet<string>
) {
  const losses = new Set<string>()
  const figures = new Set<string>()
  const projected: ConvertedBlock[] = []
  const visit = (siblings: readonly BlockNoteBlockValue[], parent: string) => {
    let listType: string | undefined
    siblings.forEach((block, index) => {
      const position = parent ? `${parent}.${index + 1}` : String(index + 1)
      const location = `${sectionTitle}, block ${position}`
      const loss = (description: string) => losses.add(`${location}: ${description}`)
      const environment = listTypes.get(block.type)
      const previous = projected.at(-1)
      if (listType !== block.type && listType && previous) {
        previous.source += `\\end{${listTypes.get(listType)}}\n\n`
      }
      const prefix = listType !== block.type && environment ? `\\begin{${environment}}\n` : ''
      listType = environment ? block.type : undefined
      if (block.children.length > 0 && !environment) loss('Block nesting becomes a sequence.')

      reportAppearance(block.props, loss)
      const inline = (nodes: readonly BlockNoteInlineContent[]) =>
        convertInline(nodes, referenceKeys, location, loss)
      const nodes = Array.isArray(block.content) ? block.content : []
      const text = nodes.every((node) => node.type === 'text')
        ? nodes.map((node) => node.text).join('')
        : undefined
      let source: string
      switch (block.type) {
        case 'heading':
          loss('The body heading becomes emphasized text.')
          source = `\\textbf{${inline(nodes)}}\n\n`
          break
        case 'bulletListItem':
        case 'numberedListItem':
        case 'checkListItem': {
          const checked = block.props.checked ? '[\\(\\boxtimes\\)]' : '[\\(\\square\\)]'
          if (block.props.start !== undefined && block.props.start !== 1) {
            loss('The list starts at 1.')
          }
          source = `\\item${block.type === 'checkListItem' ? checked : ''} ${inline(nodes)}\n`
          break
        }
        case 'quote':
          source = `\\begin{quote}\n${inline(nodes)}\n\\end{quote}\n\n`
          break
        case 'mathBlock':
          source = `${convertMath(text ?? '', true, loss)}\n\n`
          break
        case 'table':
          if (!block.content || Array.isArray(block.content)) throw new Error('Invalid table')
          source = convertTable(block.content, inline, loss)
          break
        case 'image': {
          const assetId = assetIdFromUrl(String(block.props.url))
          if (assetId === null) throw new Error('Figure asset is invalid')
          figures.add(assetId)
          if (block.props.previewWidth !== undefined || block.props.showPreview === false) {
            loss('The figure uses the default width and is shown in the manuscript.')
          }
          const caption = figureText(String(block.props.caption ?? ''), loss)
          const alt = figureText(String(block.props.altText ?? ''), loss)
          const label = sha256(String(block.props.figureId)).slice(0, 40)
          source = `\\writellmfigure{${assetId}}{${caption}}{${alt}}{0.8}\\label{fig:${label}}\n\n`
          break
        }
        case 'diagram':
          loss('The Mermaid diagram becomes readable source text.')
          source = `${[block.props.caption, block.props.altText, text]
            .filter((value) => typeof value === 'string' && value.length > 0)
            .map((value) => literalLines(String(value)))
            .join('\n\n')}\n\n`
          break
        case 'codeBlock':
          loss('The code block becomes monospaced text.')
          source = `${literalLines(text ?? '')}\n\n`
          break
        case 'paragraph':
          source = inline(nodes)
          if (source) source += '\n\n'
          break
      }
      const anchorText =
        block.type === 'paragraph' && text && source === `${text}\n\n` ? text : undefined
      projected.push({ id: block.id, source: prefix + source, anchorText })
      visit(block.children, position)
    })
    const last = projected.at(-1)
    if (listType && last) last.source += `\\end{${listTypes.get(listType)}}\n\n`
  }
  visit(blocks, '')
  try {
    parseTex(projected.map(({ source }) => source).join(''))
  } catch (err) {
    if (!(err instanceof V2TexError)) throw err
    throw new ConversionBlocked(`${sectionTitle}: ${err.message} at line ${err.line}.`, {
      cause: err
    })
  }
  return { blocks: projected, figures, losses: [...losses] }
}

function reportAppearance(props: Record<string, unknown>, loss: (message: string) => void) {
  if (
    (props.textColor && props.textColor !== 'default') ||
    (props.backgroundColor && props.backgroundColor !== 'default') ||
    (props.textAlignment && props.textAlignment !== 'left')
  ) {
    loss('Color or alignment uses the document defaults.')
  }
}

function prose(text: string): string {
  return escapeLatex(text.replace(/\r\n?/gu, '\n'))
}

function literalLines(text: string): string {
  return text
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map((line) => `\\texttt{${prose(line)}}`)
    .join('\n\n')
}

function figureText(text: string, loss: (message: string) => void): string {
  if (/[\r\n]/u.test(text)) loss('Figure caption or alternative text uses one line.')
  return prose(text.replace(/\r\n?|\n/gu, ' '))
}

function convertMath(source: string, display: boolean, loss: (message: string) => void) {
  const math = display ? `\\[${source}\\]` : `\\(${source}\\)`
  try {
    const resources = parseTex(math)
    if (resources.length === 0) return math
  } catch (err) {
    // error-handling: allow owner=editor-v2-conversion reason=invalid-formula-is-reported-as-a-loss
    if (!(err instanceof V2TexError)) throw err
  }
  loss('An unsupported formula becomes readable source text.')
  return literalLines(source)
}

function convertInline(
  nodes: readonly BlockNoteInlineContent[],
  referenceKeys: ReadonlySet<string>,
  location: string,
  loss: (message: string) => void
): string {
  let result = ''
  let textNodes: Extract<BlockNoteInlineContent, { type: 'text' }>[] = []
  const flush = () => {
    const text = textNodes.map((node) => node.text).join('')
    let offset = 0
    const spans = textNodes.map((node) => {
      const start = offset
      offset += node.text.length
      return { node, start }
    })
    let spanIndex = 0
    const visit = (
      from: number,
      to: number,
      consume: (node: (typeof textNodes)[number], text: string) => void
    ) => {
      while (spanIndex < spans.length) {
        const { node, start } = spans[spanIndex]
        if (start >= to) break
        const value = node.text.slice(Math.max(0, from - start), to - start)
        if (value) consume(node, value)
        if (start + node.text.length > to) break
        spanIndex += 1
      }
    }
    const emit = (from: number, to: number) =>
      visit(from, to, (node, value) => {
        result += styleText(prose(value), node.styles, loss)
      })
    let from = 0
    for (const cluster of findCitationClusters(text)) {
      emit(from, cluster.from)
      const keys = cluster.items.map(({ citationKey }) => {
        if (!referenceKeys.has(citationKey)) {
          throw new ConversionBlocked(`${location}: missing reference ${citationKey}.`)
        }
        return citationKey
      })
      const locators = new Set(
        cluster.items.map(({ locator }) => {
          if (!locator) return ''
          const start = locator.startPageIndex + 1
          const end = locator.endPageIndex + 1
          return start === end ? String(start) : `${start}-${end}`
        })
      )
      if (locators.size > 1) {
        throw new ConversionBlocked(`${location}: a citation cluster uses different page locators.`)
      }
      visit(cluster.from, cluster.to, ({ styles }) => {
        if (Object.values(styles).some((value) => value && value !== 'default')) {
          loss('A citation uses the document citation style.')
        }
      })
      const locator = [...locators][0]
      result += `\\cite${locator ? `[${locator}]` : ''}{${keys.join(',')}}`
      from = cluster.to
    }
    emit(from, text.length)
    textNodes = []
  }
  for (const node of nodes) {
    if (node.type === 'text') {
      textNodes.push(node)
      continue
    }
    flush()
    if (node.type === 'math') result += convertMath(node.content, false, loss)
    else {
      loss('A hyperlink becomes readable text with its destination.')
      result += `${convertInline(node.content, referenceKeys, location, loss)} (${prose(node.href)})`
    }
  }
  flush()
  return result
}

function styleText(
  value: string,
  styles: Extract<BlockNoteInlineContent, { type: 'text' }>['styles'],
  loss: (message: string) => void
): string {
  reportAppearance(styles, loss)
  if (styles.strike) loss('Strikethrough is removed.')
  if (styles.code) value = `\\texttt{${value}}`
  if (styles.bold) value = `\\textbf{${value}}`
  if (styles.italic) value = `\\textit{${value}}`
  if (styles.underline) value = `\\underline{${value}}`
  return value
}

function convertTable(
  content: Exclude<BlockNoteBlockValue['content'], BlockNoteInlineContent[] | undefined>,
  inline: (nodes: readonly BlockNoteInlineContent[]) => string,
  loss: (message: string) => void
): string {
  const grid = inspectTableContent(content)
  if (grid.hasSpans) loss('Merged cells become separate cells.')
  if (grid.headerRows || grid.headerCols || grid.columnWidths.some((width) => width !== null)) {
    loss('The table uses automatic widths and plain header cells.')
  }
  const rows = grid.occupancy.map(
    (row, i) =>
      `${row
        .map((anchor, j) => {
          if (!anchor || anchor.row !== i || anchor.column !== j) return '{}'
          reportAppearance(anchor.cell.props, loss)
          const source = inline(anchor.cell.content)
          if (source.includes('\n')) loss('Table cell line breaks become spaces.')
          return source.replaceAll('\n', ' ') || '{}'
        })
        .join(' & ')} \\\\`
  )
  return `\\begin{tabular}{${'l'.repeat(grid.columnCount)}}\n${rows.join('\n')}\n\\end{tabular}\n\n`
}
