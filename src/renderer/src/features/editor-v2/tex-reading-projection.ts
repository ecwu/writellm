import { parseTex, type TexResource } from '../../../../main/editor-v2/tex-grammar'
import type { V2Passage, V2ReadingView } from '../../../../shared/contracts/editor-v2'
import { reportRendererOperationError } from '../../diagnostics'

export type ReadingSection = V2ReadingView['sections'][number]
type ReadingAsset = V2ReadingView['assets'][string]
type Span = { start: number; end: number }
export type ReadingPosition = { offset: number; sectionId: string; revisionId: string }
type TextStyle = 'strong' | 'em' | 'code' | 'u' | 'sup' | 'sub' | 'span'
export type ReadingInline = Span &
  (
    | { kind: 'text'; text: string; exact: boolean }
    | { kind: 'style'; tag: TextStyle; children: ReadingInline[] }
    | { kind: 'break' }
    | { kind: 'math'; tex: string }
    | { kind: 'reference'; key: string; parentheses: boolean }
  )

export type ReadingBlock = Span &
  (
    | { kind: 'paragraph'; children: ReadingInline[] }
    | { kind: 'math'; tex: string; number?: string; anchor?: string }
    | { kind: 'group'; name: string; blocks: ReadingBlock[] }
    | { kind: 'list'; name: string; items: { term: ReadingInline[]; blocks: ReadingBlock[] }[] }
    | { kind: 'table'; columns: string; rows: ReadingInline[][][]; header: boolean }
    | {
        kind: 'figure'
        asset?: ReadingAsset
        alt: string
        caption: string
        width: number
        number: string
        anchor: string
      }
  )

type Reference = { number: string; anchor: string }
type Projection = {
  sections: { section: ReadingSection; number: string; blocks?: ReadingBlock[] }[]
  references: ReadonlyMap<string, Reference>
}

const STYLES: Readonly<Record<string, TextStyle>> = {
  textbf: 'strong',
  textit: 'em',
  emph: 'em',
  textsl: 'em',
  texttt: 'code',
  underline: 'u',
  textsuperscript: 'sup',
  textsubscript: 'sub'
}
const SYMBOLS: Readonly<Record<string, string>> = {
  textbackslash: '\\',
  textasciicircum: '^',
  textasciitilde: '~',
  textemdash: '—',
  textendash: '–',
  textless: '<',
  textgreater: '>',
  ldots: '…',
  dots: '…',
  quad: '\u2003',
  qquad: '\u2003\u2003',
  enspace: '\u2002'
}

export const readingSectionAnchor = (id: string) => `reading-section-${id}`

export function readingPassage(
  sections: ReadingSection[],
  start: ReadingPosition,
  end: ReadingPosition
): V2Passage | undefined {
  if (start.sectionId !== end.sectionId || start.revisionId !== end.revisionId) return
  const section = sections.find(
    ({ sectionId, revisionId }) => sectionId === start.sectionId && revisionId === start.revisionId
  )
  if (!section || start.offset < 0 || end.offset <= start.offset) return
  let base = 0
  for (const fragment of section.fragments) {
    const limit = base + fragment.source.length
    if (start.offset >= base && end.offset <= limit) {
      const from = start.offset - base
      const to = end.offset - base
      const text = fragment.source.slice(from, to)
      if (!text.trim() || text.length > 16000 || !text.isWellFormed()) return
      return {
        sectionId: section.sectionId,
        revisionId: section.revisionId,
        fragmentId: fragment.fragmentId,
        start: from,
        end: to,
        text
      }
    }
    base = limit
  }
  return undefined
}

export function projectTexReading(view: V2ReadingView): Projection {
  const references = new Map<string, Reference>()
  const counts = { figure: 0, equation: 0 }
  const headings: number[] = []
  const sections = view.sections.map((section) => {
    const level = Math.max(1, Math.min(5, section.level))
    headings.length = level
    for (let i = 0; i < level - 1; i++) headings[i] ??= 1
    headings[level - 1] = (headings[level - 1] ?? 0) + 1
    const number = headings.join('.')
    const source = section.fragments.map((fragment) => fragment.source).join('')
    let resources: TexResource[]
    try {
      resources = parseTex(source)
    } catch (err) {
      reportRendererOperationError(err, 'editor-v2.reading-projection')
      return { section, number }
    }
    let base = 0
    let fragmentIndex = 0
    const citations = new Map<number, string>()
    for (const resource of resources) {
      if (resource.kind !== 'citation') continue
      let fragment = section.fragments[fragmentIndex]
      while (fragment && resource.start >= base + fragment.source.length) {
        base += fragment.source.length
        fragment = section.fragments[++fragmentIndex]
      }
      if (!fragment) continue
      const key = `${fragment.fragmentId}:${resource.start - base}`
      if (Object.hasOwn(view.citations, key)) citations.set(resource.start, view.citations[key])
    }
    const parser = new ReadingParser(
      source,
      resources,
      citations,
      view.assets,
      references,
      counts,
      { number, anchor: readingSectionAnchor(section.sectionId) }
    )
    return { section, number, blocks: parser.blocks(() => false) }
  })
  return { sections, references }
}

// The shared grammar validates the whole section first. This pass only projects its display subset.
class ReadingParser {
  #position = 0
  #resources: ReadonlyMap<number, TexResource>
  #lastFigure?: { reference: Reference; end: number }

  constructor(
    private readonly source: string,
    resources: TexResource[],
    private readonly citations: ReadonlyMap<number, string>,
    private readonly assets: V2ReadingView['assets'],
    private readonly references: Map<string, Reference>,
    private readonly counts: { figure: number; equation: number },
    private readonly section: Reference
  ) {
    this.#resources = new Map(resources.map((resource) => [resource.start, resource]))
  }

  #starts(value: string): boolean {
    return this.source.startsWith(value, this.#position)
  }

  #match(pattern: RegExp): string {
    pattern.lastIndex = this.#position
    const token = pattern.exec(this.source)?.[0] ?? ''
    this.#position += token.length
    return token
  }

  #text(start: number, text: string): ReadingInline {
    return {
      kind: 'text',
      start,
      end: this.#position,
      text,
      exact: this.source.slice(start, this.#position) === text
    }
  }

  #label(key: string, value: Reference): void {
    if (!this.references.has(key)) this.references.set(key, value)
  }

  blocks(stop: () => boolean): ReadingBlock[] {
    const blocks: ReadingBlock[] = []
    let children: ReadingInline[] = []
    const paragraph = () => {
      if (children.some((child) => child.kind !== 'text' || child.text.trim())) {
        blocks.push({ kind: 'paragraph', start: children[0].start, end: this.#position, children })
      }
      children = []
    }
    while (this.#position < this.source.length && !stop()) {
      if (this.#match(/\n(?:[ \t]*\n)+/y)) {
        paragraph()
        continue
      }
      const start = this.#position
      const resource = this.#resources.get(start)
      const environment = this.#match(/\\begin\{[a-z]+\*?\}/y).slice(7, -1)
      const math = environment
        ? /^(?:equation|align|gather)\*?$/u.test(environment)
        : this.#starts('$$') || this.#starts('\\[')
      if (resource?.kind === 'figure') {
        paragraph()
        blocks.push(this.#figure(resource))
      } else if (math) {
        paragraph()
        const delimiter = environment ? '' : this.#match(/\$\$|\\\[/y)
        const close = environment ? `\\end{${environment}}` : delimiter === '$$' ? '$$' : '\\]'
        const number =
          environment && !environment.endsWith('*') ? String(++this.counts.equation) : undefined
        const anchor = number ? `reading-equation-${number}` : undefined
        const tex = this.#math(close, number && anchor ? { number, anchor } : this.section)
        const aligned = environment.startsWith('align')
          ? 'aligned'
          : environment.startsWith('gather')
            ? 'gathered'
            : ''
        blocks.push({
          kind: 'math',
          start,
          end: this.#position,
          number,
          anchor,
          tex: aligned ? `\\begin{${aligned}}${tex}\\end{${aligned}}` : tex
        })
      } else if (environment) {
        paragraph()
        blocks.push(this.#environment(environment, start))
      } else {
        const inline = this.#inline()
        if (inline) children.push(inline)
      }
    }
    paragraph()
    return blocks
  }

  #figure(resource: Extract<TexResource, { kind: 'figure' }>): ReadingBlock {
    this.#position = resource.end
    const number = String(++this.counts.figure)
    const anchor = `reading-figure-${number}`
    this.#lastFigure = { reference: { number, anchor }, end: resource.end }
    const asset = this.assets[resource.assetId]
    return {
      kind: 'figure',
      start: resource.start,
      end: resource.end,
      number,
      anchor,
      asset: asset?.logicalUrl === `writellm-asset:${resource.assetId}` ? asset : undefined,
      alt: figureText(resource.alt),
      caption: figureText(resource.caption),
      width: Number(resource.width)
    }
  }

  #environment(name: string, start: number): ReadingBlock {
    const close = `\\end{${name}}`
    const stopped = () => this.#starts(close)
    const common = { start, end: start }
    let block: ReadingBlock
    if (name === 'tabular') {
      const columns = this.#match(/\{[lcr|]+\}/y)
        .slice(1, -1)
        .replaceAll('|', '')
      const rows: ReadingInline[][][] = []
      let header = false
      let row: ReadingInline[][] = []
      while (this.#position < this.source.length && !stopped()) {
        const rule = this.#match(/\\(?:toprule|midrule|bottomrule|hline)(?![a-zA-Z])\s*/y)
        if (rule) {
          if (rows.length === 1 && rule.startsWith('\\midrule')) header = true
          continue
        }
        const cell = this.#inlines(
          () =>
            stopped() ||
            this.#starts('&') ||
            this.#starts('\\\\') ||
            /^\\(?:toprule|midrule|bottomrule|hline)(?![a-zA-Z])/u.test(
              this.source.slice(this.#position, this.#position + 12)
            )
        )
        if (this.#starts('&')) {
          row.push(cell)
          this.#position++
        } else if (this.#starts('\\\\')) {
          rows.push([...row, cell])
          row = []
          this.#position += 2
        } else if (row.length || cell.some((item) => item.kind !== 'text' || item.text.trim())) {
          rows.push([...row, cell])
          row = []
        }
      }
      block = { ...common, kind: 'table', columns, rows, header }
    } else if (['itemize', 'enumerate', 'description'].includes(name)) {
      const items: { term: ReadingInline[]; blocks: ReadingBlock[] }[] = []
      const itemStart = () =>
        this.#starts('\\item') && !/[A-Za-z]/u.test(this.source.charAt(this.#position + 5))
      while (this.#position < this.source.length && !stopped()) {
        const item = itemStart()
        if (item) this.#position += 5
        const term = item && this.#starts('[') ? this.#argument(']') : []
        const blocks = this.blocks(() => stopped() || itemStart())
        if (item || blocks.length) items.push({ term, blocks })
      }
      block = { ...common, kind: 'list', name, items }
    } else {
      block = { ...common, kind: 'group', name, blocks: this.blocks(stopped) }
    }
    this.#position += close.length
    return { ...block, end: this.#position }
  }

  #inlines(stop: () => boolean): ReadingInline[] {
    const result: ReadingInline[] = []
    while (this.#position < this.source.length && !stop()) {
      const inline = this.#inline()
      if (inline) result.push(inline)
    }
    return result
  }

  #argument(close: string): ReadingInline[] {
    this.#position++
    const children = this.#inlines(() => this.#starts(close))
    this.#position++
    return children
  }

  #inline(): ReadingInline | undefined {
    const start = this.#position
    const resource = this.#resources.get(start)
    if (resource) {
      this.#position = resource.end
      if (resource.kind === 'citation') {
        return this.#text(start, this.citations.get(start) ?? `[${resource.keys.join(', ')}]`)
      }
      if (resource.kind === 'reference') {
        return {
          kind: 'reference',
          key: resource.key,
          start,
          end: resource.end,
          parentheses: this.source.startsWith('\\eqref', start)
        }
      }
      if (resource.kind === 'label') {
        const figure = this.#lastFigure
        this.#label(resource.key, figure?.end === start ? figure.reference : this.section)
      }
      return
    }
    if (this.#match(/%[^\n]*\n?/y)) return
    if (this.#starts('{')) {
      const children = this.#argument('}')
      return { kind: 'style', tag: 'span', children, start, end: this.#position }
    }
    const math = this.#match(/\$\$?|\\[([]/y)
    if (math) {
      const close = math === '\\(' ? '\\)' : math === '\\[' ? '\\]' : math
      const tex = this.#math(close, this.section)
      return { kind: 'math', tex, start, end: this.#position }
    }
    const command = this.#match(/\\(?:[A-Za-z]+|.)/sy).slice(1)
    if (command) {
      if (command === '\\') return { kind: 'break', start, end: this.#position }
      if (Object.hasOwn(SYMBOLS, command)) {
        this.#match(/(?:[ \t]*\{\}|[ \t]*)/y)
        return this.#text(start, SYMBOLS[command])
      }
      if (command.length === 1) return this.#text(start, command)
      this.#match(/[ \n\t]*/y)
      if (!this.#starts('{')) return
      const children = this.#argument('}')
      const tag = Object.hasOwn(STYLES, command) ? STYLES[command] : 'span'
      return { kind: 'style', tag, children, start, end: this.#position }
    }
    const typography = this.#match(/---|--|``|''|~/y)
    if (typography) {
      const glyphs: Record<string, string> = {
        '---': '—',
        '--': '–',
        '``': '“',
        "''": '”',
        '~': '\u00a0'
      }
      return this.#text(start, glyphs[typography])
    }
    const value = this.#match(/[^\\%{}$&[\]~`'\-\n]+|./suy)
    return this.#text(start, value)
  }

  #math(close: string, reference: Reference): string {
    const parts: string[] = []
    while (this.#position < this.source.length && !this.#starts(close)) {
      const resource = this.#resources.get(this.#position)
      if (resource?.kind === 'label' || resource?.kind === 'reference') {
        if (resource.kind === 'label') this.#label(resource.key, reference)
        else parts.push('\\text{?}')
        this.#position = resource.end
      } else {
        parts.push(this.#match(/%[^\n]*\n?|\\(?:[a-zA-Z]+|.)|[^%\\$]+|./sy))
      }
    }
    this.#position += close.length
    return parts.join('')
  }
}

function figureText(value: string): string {
  return value.replace(
    /\\(textasciitilde|textasciicircum|textbackslash)\{\}|\\([{}#$%&_])/gu,
    (_, symbol: string | undefined, escaped: string) => (symbol ? SYMBOLS[symbol] : escaped)
  )
}
