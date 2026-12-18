type Kind = 'text' | 'formula' | 'citation' | 'figure'
type Counts = Record<Kind, { added: number; removed: number }>
type Token = { kind: Kind }
type Intern = (kind: Kind, value: string) => Token

const MAX_LCS_CELLS = 1_000_000
const MATH_ENVIRONMENTS = new Set([
  'math',
  'displaymath',
  'equation',
  'equation*',
  'align',
  'align*',
  'alignat',
  'alignat*',
  'flalign',
  'flalign*',
  'gather',
  'gather*',
  'multline',
  'multline*',
  'eqnarray',
  'eqnarray*'
])
const MATH_TEXT_COMMANDS = new Set([
  '\\text',
  '\\mbox',
  '\\emph',
  '\\textbf',
  '\\textit',
  '\\textnormal',
  '\\textrm',
  '\\textsf',
  '\\texttt',
  '\\textsc',
  '\\textsl',
  '\\underline',
  '\\textsuperscript',
  '\\textsubscript'
])

// Keep CJK characters separate so line breaks between them do not change the tokens.
const cjk = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]`
const lexemes = new RegExp(
  String.raw`\\(?:[A-Za-z]+|[^\n])|${cjk}\p{M}*|(?:(?!${cjk})[\p{L}\p{M}\p{N}])+|\S`,
  'gu'
)

function stripComments(source: string): string {
  return source.replace(
    /(\\[A-Za-z]+)?%[^\n]*(?:\n[ \t]*|$)|\\(?:[A-Za-z]+|[^\n])/gu,
    (match, command: string | undefined) => {
      // TeX finishes a control word before the comment, even though it skips the line ending.
      if (command !== undefined) return `${command} `
      return match.startsWith('%') ? '' : match
    }
  )
}

class TexTokens {
  readonly #source: string
  readonly #words: string[] = []
  readonly #offsets: number[] = []
  readonly #groups = new Map<number, number>()
  readonly #brackets = new Map<number, number>()
  readonly #missingMathClosers = new Set<string>()

  constructor(source: string) {
    this.#source = stripComments(source)
    const braces: number[] = []
    const brackets: number[] = []
    for (const match of this.#source.matchAll(lexemes)) {
      const [word] = match
      const index = this.#words.length
      this.#words.push(word)
      this.#offsets.push(match.index)
      switch (word) {
        case '{':
          braces.push(index)
          break
        case '}': {
          const open = braces.pop()
          if (open !== undefined) this.#groups.set(open, index)
          break
        }
        case '[':
          brackets.push(index)
          break
        case ']': {
          const open = brackets.pop()
          if (open !== undefined) this.#brackets.set(open, index)
          break
        }
      }
    }
  }

  read(intern: Intern): Token[] {
    const tokens: Token[] = []
    for (let index = 0; index < this.#words.length; ) {
      const word = this.#word(index)
      const specialized =
        word === '\\cite'
          ? this.#citation(index)
          : word === '\\writellmfigure'
            ? this.#figure(index)
            : this.#formula(index)
      if (specialized) {
        tokens.push(intern(specialized.kind, specialized.value))
        index = specialized.end
      } else {
        tokens.push(intern('text', word))
        index++
      }
    }
    return tokens
  }

  #word(index: number): string {
    return this.#words[index] ?? ''
  }

  #offset(index: number): number {
    return this.#offsets[index] ?? this.#source.length
  }

  #literal(open: number, close: number): string {
    return this.#source.slice(this.#offset(open) + 1, this.#offset(close))
  }

  #textArgument(open: number, close: number): string[] {
    return this.#words.slice(open + 1, close)
  }

  #citation(index: number) {
    const optional = this.#brackets.get(index + 1)
    const open = optional === undefined ? index + 1 : optional + 1
    const close = this.#groups.get(open)
    if (close === undefined) return undefined
    const locator = optional === undefined ? [] : this.#textArgument(index + 1, optional)
    const keys = this.#literal(open, close)
      .split(',')
      .map((key) => key.trim())
    return { kind: 'citation' as const, value: JSON.stringify([locator, keys]), end: close + 1 }
  }

  #figure(index: number) {
    const groups: [number, number][] = []
    let open = index + 1
    for (let argument = 0; argument < 4; argument++) {
      const close = this.#groups.get(open)
      if (close === undefined) return undefined
      groups.push([open, close])
      open = close + 1
    }
    const args = groups.map(([start, end]) => this.#textArgument(start, end))
    return { kind: 'figure' as const, value: JSON.stringify(args), end: open }
  }

  #doubleDollar(index: number): boolean {
    return this.#word(index + 1) === '$' && this.#offset(index + 1) === this.#offset(index) + 1
  }

  #environment(open: number, close: number): string {
    // Environment names in this grammar are one identifier and an optional star.
    const name = this.#word(open + 1)
    return close === open + 2
      ? name
      : close === open + 3 && this.#word(open + 2) === '*'
        ? `${name}*`
        : ''
  }

  #formula(index: number) {
    const word = this.#word(index)
    let start = index + 1
    let closer: string
    let mode: string
    switch (word) {
      case '$':
        closer = this.#doubleDollar(index) ? '$$' : '$'
        if (closer === '$$') start++
        mode = closer === '$$' ? 'display' : 'inline'
        break
      case '\\(':
        closer = '\\)'
        mode = 'inline'
        break
      case '\\[':
        closer = '\\]'
        mode = 'display'
        break
      case '\\begin': {
        const close = this.#groups.get(start)
        if (close === undefined) return undefined
        const name = this.#environment(start, close)
        if (!MATH_ENVIRONMENTS.has(name)) return undefined
        closer = `\\end{${name}}`
        mode = name
        start = close + 1
        break
      }
      default:
        return undefined
    }
    if (this.#missingMathClosers.has(closer)) return undefined
    for (let end = start; end < this.#words.length; end++) {
      const word = this.#word(end)
      if (word === closer) return this.#mathToken(mode, start, end, end + 1)
      if (closer === '$$' && word === '$' && this.#doubleDollar(end)) {
        return this.#mathToken(mode, start, end, end + 2)
      }
      if (word === '\\end') {
        const close = this.#groups.get(end + 1)
        if (close !== undefined && `\\end{${this.#environment(end + 1, close)}}` === closer) {
          return this.#mathToken(mode, start, end, close + 1)
        }
      }
    }
    this.#missingMathClosers.add(closer)
    return undefined
  }

  #mathToken(mode: string, start: number, end: number, next: number) {
    const parts: (string | string[])[] = [mode]
    for (let index = start; index < end; index++) {
      const word = this.#word(index)
      if (word.startsWith('\\')) {
        parts.push(word)
        if (MATH_TEXT_COMMANDS.has(word)) {
          const close = this.#groups.get(index + 1)
          if (close !== undefined && close < end) {
            parts.push(this.#textArgument(index + 1, close))
            index = close
          }
        }
      } else {
        for (const char of word) parts.push(char)
      }
    }
    return { kind: 'formula' as const, value: JSON.stringify(parts), end: next }
  }
}

export function semanticDiff(before: string, after: string): Counts {
  const counts: Counts = {
    text: { added: 0, removed: 0 },
    formula: { added: 0, removed: 0 },
    citation: { added: 0, removed: 0 },
    figure: { added: 0, removed: 0 }
  }
  if (before === after) return counts

  const vocabulary = new Map<string, Token>()
  const intern: Intern = (kind, value) => {
    const key = `${kind}:${value}`
    let token = vocabulary.get(key)
    if (!token) {
      token = { kind }
      vocabulary.set(key, token)
    }
    return token
  }
  const previous = new TexTokens(before).read(intern)
  const current = new TexTokens(after).read(intern)
  let start = 0
  let previousEnd = previous.length
  let currentEnd = current.length
  while (start < previousEnd && start < currentEnd && previous[start] === current[start]) start++
  while (
    previousEnd > start &&
    currentEnd > start &&
    previous[previousEnd - 1] === current[currentEnd - 1]
  ) {
    previousEnd--
    currentEnd--
  }
  const removed = previous.slice(start, previousEnd)
  const added = current.slice(start, currentEnd)
  if ((removed.length + 1) * (added.length + 1) > MAX_LCS_CELLS) {
    countInOrder(removed, added, counts)
  } else {
    countWithLcs(removed, added, counts)
  }
  return counts
}

function countWithLcs(before: Token[], after: Token[], counts: Counts): void {
  const columns = after.length + 1
  const lengths = new Uint16Array((before.length + 1) * columns)
  for (let row = 1; row <= before.length; row++) {
    for (let column = 1; column < columns; column++) {
      const cell = row * columns + column
      lengths[cell] =
        before[row - 1] === after[column - 1]
          ? lengths[cell - columns - 1] + 1
          : Math.max(lengths[cell - columns], lengths[cell - 1])
    }
  }

  let row = before.length
  let column = after.length
  while (row > 0 && column > 0) {
    const oldToken = before[row - 1]
    const newToken = after[column - 1]
    const cell = row * columns + column
    if (oldToken === newToken) {
      row--
      column--
    } else if (lengths[cell - columns] >= lengths[cell - 1]) {
      counts[oldToken.kind].removed++
      row--
    } else {
      counts[newToken.kind].added++
      column--
    }
  }
  while (row > 0) counts[before[--row].kind].removed++
  while (column > 0) counts[after[--column].kind].added++
}

// Greedy alignment bounds large edits without hiding a reorder as an unchanged token bag.
function countInOrder(before: Token[], after: Token[], counts: Counts): void {
  const positions = new Map<Token, number[]>()
  for (let i = after.length - 1; i >= 0; i--) {
    const token = after[i]
    const indexes = positions.get(token) ?? []
    indexes.push(i)
    positions.set(token, indexes)
    counts[token.kind].added++
  }
  let cursor = 0
  for (const token of before) {
    const indexes = positions.get(token)
    while (indexes?.length && indexes[indexes.length - 1] < cursor) indexes.pop()
    const match = indexes?.pop()
    if (match === undefined) counts[token.kind].removed++
    else {
      counts[token.kind].added--
      cursor = match + 1
    }
  }
}
