import { manuscriptAssetIdSchema } from '../../shared/contracts/manuscript'
import { CITATION_KEY_PATTERN } from '../../shared/contracts/references'
import { TABLE_MAX_COLUMNS, TABLE_MAX_ROWS } from '../../shared/manuscript-table'

interface TexRange {
  start: number
  end: number
}

export type TexResource =
  | (TexRange & { kind: 'citation'; keys: string[]; locator?: string })
  | (TexRange & {
      kind: 'figure'
      assetId: string
      caption: string
      alt: string
      width: string
    })
  | (TexRange & { kind: 'label' | 'reference'; key: string })

export class V2TexError extends Error {
  readonly code = 'invalid_tex'

  constructor(
    message: string,
    readonly line: number
  ) {
    super(message)
    this.name = 'V2TexError'
  }
}

const TEXT_ARGUMENTS = new Set([
  'emph',
  'textit',
  'textbf',
  'texttt',
  'textsc',
  'textsf',
  'textsl',
  'textnormal',
  'textrm',
  'underline',
  'mbox',
  'textsuperscript',
  'textsubscript'
])
const TEXT_SYMBOLS = new Set([
  'textbackslash',
  'textasciicircum',
  'textasciitilde',
  'textemdash',
  'textendash',
  'textless',
  'textgreater',
  'ldots',
  'dots',
  'quad',
  'qquad',
  'enspace'
])
const MATH_ARGUMENTS = new Set([
  'sqrt',
  'mathrm',
  'mathbf',
  'mathit',
  'mathsf',
  'mathtt',
  'mathcal',
  'mathbb',
  'mathfrak',
  'mathnormal',
  'operatorname',
  'overline',
  'underline',
  'widehat',
  'widetilde',
  'hat',
  'bar',
  'vec',
  'dot',
  'ddot',
  'tilde',
  'boldsymbol'
])
const MATH_SYMBOLS = new Set(
  (
    'alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi ' +
    'pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta ' +
    'Lambda Xi Pi Sigma Upsilon Phi Psi Omega partial nabla infty ell hbar imath jmath Re Im ' +
    'sum prod coprod int iint iiint oint lim limsup liminf max min sup inf log ln exp sin cos tan ' +
    'sinh cosh tanh arcsin arccos arctan det gcd ker mod bmod cdot times div pm mp ast star circ ' +
    'bullet oplus otimes setminus cup cap bigcup bigcap wedge vee land lor neg emptyset varnothing ' +
    'forall exists in ni notin subset subseteq supset supseteq le leq ge geq ne neq equiv approx ' +
    'sim simeq cong propto to mapsto leftarrow rightarrow leftrightarrow Leftarrow Rightarrow ' +
    'Leftrightarrow longrightarrow Longrightarrow perp parallel mid vert Vert langle rangle ' +
    'lvert rvert lVert rVert lfloor rfloor lceil rceil ldots cdots vdots ddots dots square ' +
    'boxtimes prime angle degree colon quad qquad enspace nonumber notag'
  ).split(' ')
)
const LISTS = new Set(['itemize', 'enumerate', 'description'])
const TEXT_ENVS = new Set(['quote', 'quotation', 'center', 'flushleft', 'flushright'])
const DISPLAY_ENVS = new Set(['equation', 'equation*', 'align', 'align*', 'gather', 'gather*'])
const MATH_ENVS = new Set([
  'aligned',
  'gathered',
  'split',
  'matrix',
  'pmatrix',
  'bmatrix',
  'Bmatrix',
  'vmatrix',
  'Vmatrix',
  'smallmatrix',
  'cases'
])
const LABEL_KEY = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,127}$/u
const LOCATOR = /^([1-9][0-9]{0,6})(?: *[-–] *([1-9][0-9]{0,6}))?$/u
const WIDTH = /^(?:0?\.[0-9]{1,6}|1(?:\.0{1,6})?)$/u
const INVALID_SOURCE = /[^\P{Cc}\t\n]|[\uD800-\uDFFF]|\^\^|\uFEFF/u
const CONTROL_WORD = /[A-Za-z]/u
const TEXT_ESCAPES = '{}#$%&_ ,;:!'
const MATH_ESCAPES = '{}#$%&_ ,;:!|>'
const MAX_SECTION_LENGTH = 2_000_000

interface Scope {
  close?: string
  environment?: string
  math: boolean
  alignment?: boolean
  table?: Table
}

class Table {
  #column = 1
  #rows = 0
  #content = false

  constructor(private readonly columns: number) {}

  content(): void {
    this.#content = true
  }

  rule(): boolean {
    return !this.#content
  }

  separator(): boolean {
    this.#content = true
    return ++this.#column <= this.columns
  }

  row(atEnd = false): boolean {
    if (atEnd && !this.#content) return this.#rows > 0
    const valid = this.#column === this.columns && ++this.#rows <= TABLE_MAX_ROWS
    this.#column = 1
    this.#content = false
    return valid
  }
}

/** Scan the accepted body grammar before any source reaches the generated profile. */
export function parseTex(source: string): TexResource[] {
  return new TexParser(source).parse()
}

class TexParser {
  readonly #resources: TexResource[] = []
  #position = 0
  #depth = 0

  constructor(private readonly source: string) {}

  parse(): TexResource[] {
    if (this.source.length > MAX_SECTION_LENGTH) this.#fail('Section source is too large')
    const invalid = INVALID_SOURCE.exec(this.source)
    if (invalid !== null)
      this.#fail('Unsupported character or TeX character notation', invalid.index)
    this.#scan({ math: false })
    return this.#resources
  }

  #scan(scope: Scope): void {
    if (++this.#depth > 64) this.#fail('TeX groups are nested too deeply')
    let delimiters = 0
    while (this.#position < this.source.length) {
      if (scope.close !== undefined && this.source.startsWith(scope.close, this.#position)) {
        if (delimiters !== 0) this.#fail('Unclosed math delimiter')
        this.#position += scope.close.length
        this.#depth--
        return
      }
      const start = this.#position
      const char = this.source.charAt(this.#position++)
      if (char === '%') {
        const newline = this.source.indexOf('\n', this.#position)
        this.#position = newline === -1 ? this.source.length : newline
      } else if (char === '\\') {
        const command = this.#command()
        if (command === 'end') {
          if (scope.environment !== this.#literal()) this.#fail('Mismatched TeX environment', start)
          if (delimiters !== 0) this.#fail('Unclosed math delimiter', start)
          if (scope.table !== undefined && !scope.table.row(true))
            this.#fail('Invalid table row', start)
          this.#depth--
          return
        }
        if (scope.math && command === 'left') delimiters++
        if (scope.math && (command === 'right' || command === 'middle')) {
          if (delimiters === 0) this.#fail('Unexpected math delimiter', start)
          if (command === 'right') delimiters--
        }
        this.#control(command, scope, start)
      } else if (char === '{') {
        scope.table?.content()
        this.#scan({ close: '}', math: scope.math })
      } else if (char === '$' && !scope.math) {
        scope.table?.content()
        const close = this.source.charAt(this.#position) === '$' ? '$$' : '$'
        this.#position += close.length - 1
        this.#scan({ close, math: true })
      } else if (char === '&') {
        if (scope.table !== undefined ? !scope.table.separator() : !scope.alignment) {
          this.#fail('Unexpected alignment separator', start)
        }
      } else if ('}#$'.includes(char) || (!scope.math && '_^'.includes(char))) {
        this.#fail('Unexpected TeX character', start)
      } else if (char.trim() !== '') {
        scope.table?.content()
      }
    }
    if (scope.close !== undefined || scope.environment !== undefined)
      this.#fail('Unclosed TeX group or environment')
    this.#depth--
  }

  #command(): string {
    const start = this.#position
    if (!CONTROL_WORD.test(this.source.charAt(this.#position))) {
      return this.source.charAt(this.#position++)
    }
    while (CONTROL_WORD.test(this.source.charAt(this.#position))) this.#position++
    return this.source.slice(start, this.#position)
  }

  #control(command: string, scope: Scope, start: number): void {
    if (command === '\\') {
      if (
        this.source.charAt(this.#position) === '[' ||
        this.source.charAt(this.#position) === '*'
      ) {
        this.#fail('Unsupported line break option', start)
      }
      if (scope.table !== undefined && !scope.table.row()) this.#fail('Invalid table row', start)
      return
    }
    if (
      scope.table !== undefined &&
      ['toprule', 'midrule', 'bottomrule', 'hline'].includes(command)
    ) {
      if (!scope.table.rule() || this.source.charAt(this.#position) === '[') {
        this.#fail('Invalid table rule', start)
      }
      return
    }
    scope.table?.content()
    if (command === 'begin') {
      this.#environment(scope, start)
    } else if (!scope.math && (command === '(' || command === '[')) {
      this.#scan({ close: command === '(' ? '\\)' : '\\]', math: true })
    } else if (
      command === 'label' ||
      command === 'ref' ||
      command === 'eqref' ||
      command === 'pageref'
    ) {
      const key = this.#literal()
      if (!LABEL_KEY.test(key)) this.#fail('Invalid TeX reference key', start)
      this.#resources.push({
        kind: command === 'label' ? 'label' : 'reference',
        key,
        start,
        end: this.#position
      })
    } else if (!scope.math && command === 'cite') {
      this.#citation(start)
    } else if (
      !scope.math &&
      scope.table === undefined &&
      scope.close === undefined &&
      command === 'writellmfigure'
    ) {
      this.#figure(start)
    } else if (
      !scope.math &&
      command === 'item' &&
      scope.environment !== undefined &&
      LISTS.has(scope.environment)
    ) {
      if (this.source.charAt(this.#position) === '[') {
        this.#position++
        this.#scan({ close: ']', math: false })
      }
    } else if (TEXT_ARGUMENTS.has(command) || (scope.math && MATH_ARGUMENTS.has(command))) {
      if (command === 'sqrt' && this.source.charAt(this.#position) === '[') {
        this.#position++
        this.#scan({ close: ']', math: true })
      }
      this.#argument(scope.math)
    } else if (scope.math && (command === 'text' || command === 'pmod')) {
      this.#argument(command !== 'text')
    } else if (
      scope.math &&
      ['frac', 'dfrac', 'tfrac', 'binom', 'overset', 'underset'].includes(command)
    ) {
      this.#argument(true)
      this.#argument(true)
    } else if (
      scope.math &&
      ['left', 'right', 'middle', 'big', 'Big', 'bigl', 'bigr', 'Bigl', 'Bigr'].includes(command)
    ) {
      this.#delimiter()
    } else if (
      !TEXT_SYMBOLS.has(command) &&
      !(scope.math && MATH_SYMBOLS.has(command)) &&
      !(command.length === 1 && (scope.math ? MATH_ESCAPES : TEXT_ESCAPES).includes(command))
    ) {
      this.#fail('Unsupported TeX command', start)
    }
  }

  #delimiter(): void {
    this.#skipSpace()
    const value = this.source.charAt(this.#position++)
    if (value !== '' && '()[]|./<>'.includes(value)) return
    if (
      value === '\\' &&
      /^(?:[{}|]|[lr]angle|[lr]?[vV]ert|[lr]floor|[lr]ceil)$/u.test(this.#command())
    )
      return
    this.#fail('Invalid math delimiter')
  }

  #environment(scope: Scope, start: number): void {
    const name = this.#literal()
    if (!scope.math && (scope.close !== undefined || scope.table !== undefined)) {
      this.#fail('Unexpected TeX environment inside inline content', start)
    }
    if (scope.math && MATH_ENVS.has(name)) {
      this.#scan({ environment: name, math: true, alignment: true })
    } else if (!scope.math && DISPLAY_ENVS.has(name)) {
      this.#scan({ environment: name, math: true, alignment: name.startsWith('align') })
    } else if (!scope.math && (TEXT_ENVS.has(name) || LISTS.has(name))) {
      this.#scan({ environment: name, math: false })
    } else if (!scope.math && scope.table === undefined && name === 'tabular') {
      const spec = this.#literal()
      const columns = spec.replaceAll('|', '').length
      if (!/^[lcr|]{1,100}$/u.test(spec) || columns < 1 || columns > TABLE_MAX_COLUMNS)
        this.#fail('Invalid table column specification')
      this.#scan({ environment: name, math: false, table: new Table(columns) })
    } else {
      this.#fail('Unsupported TeX environment', start)
    }
  }

  #citation(start: number): void {
    let locator: string | undefined
    if (this.source.charAt(this.#position) === '[') {
      const value = this.#literal('[', ']').trim()
      const match = LOCATOR.exec(value)
      const first = Number(match?.[1])
      const last = Number(match?.[2] ?? match?.[1])
      if (match === null || last < first || last > 1_000_001)
        this.#fail('Invalid citation page locator', start)
      locator = first === last ? String(first) : `${first}-${last}`
    }
    const keys = this.#literal()
      .split(',')
      .map((key) => key.trim())
    if (
      keys.length > 100 ||
      !keys.every((key) => CITATION_KEY_PATTERN.test(key)) ||
      new Set(keys).size !== keys.length
    )
      this.#fail('Invalid citation cluster', start)
    this.#resources.push({
      kind: 'citation',
      keys,
      ...(locator === undefined ? {} : { locator }),
      start,
      end: this.#position
    })
  }

  #figure(start: number): void {
    const assetId = this.#literal()
    if (!manuscriptAssetIdSchema.safeParse(assetId).success)
      this.#fail('Invalid figure asset ID', start)
    const caption = this.#figureText()
    const alt = this.#figureText()
    const width = this.#literal()
    if (!WIDTH.test(width) || Number(width) <= 0) this.#fail('Invalid figure width', start)
    this.#resources.push({
      kind: 'figure',
      assetId,
      caption,
      alt,
      width,
      start,
      end: this.#position
    })
  }

  #figureText(): string {
    const start = this.#position + 1
    if (this.source.charAt(this.#position++) !== '{') this.#fail('Missing figure text argument')
    while (this.#position < this.source.length && this.#position - start <= 4000) {
      const char = this.source.charAt(this.#position++)
      if (char === '}') return this.source.slice(start, this.#position - 1)
      if (char === '\\') {
        const command = this.#command()
        if (command.length === 1 && '{}#$%&_'.includes(command)) continue
        if (
          ['textasciitilde', 'textasciicircum', 'textbackslash'].includes(command) &&
          this.source.startsWith('{}', this.#position)
        ) {
          this.#position += 2
          continue
        }
        this.#fail('Unsupported escape in figure text')
      }
      if ('\n{%#$_^&'.includes(char)) this.#fail('Unsupported character in figure text')
    }
    this.#fail('Missing or oversized figure text argument')
  }

  #argument(math: boolean): void {
    this.#skipSpace()
    if (this.source.charAt(this.#position++) !== '{') this.#fail('Expected a braced TeX argument')
    this.#scan({ close: '}', math })
  }

  #literal(open = '{', close = '}'): string {
    if (this.source.charAt(this.#position++) !== open) this.#fail('Missing TeX argument')
    const start = this.#position
    while (this.#position < this.source.length && this.#position - start <= 13_000) {
      const char = this.source.charAt(this.#position++)
      if (char === close) return this.source.slice(start, this.#position - 1)
      if ('\\{}%\n'.includes(char)) break
    }
    this.#fail('Invalid or unclosed TeX argument')
  }

  #skipSpace(): void {
    while (/[ \t\n]/u.test(this.source.charAt(this.#position))) this.#position++
  }

  #fail(message: string, offset = this.#position): never {
    throw new V2TexError(message, this.source.slice(0, offset).split('\n').length)
  }
}
