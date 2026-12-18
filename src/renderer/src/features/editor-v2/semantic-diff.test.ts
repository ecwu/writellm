import { describe, expect, it } from 'vitest'
import { semanticDiff } from './semantic-diff'

const none = { added: 0, removed: 0 }
const unchanged = { text: none, formula: none, citation: none, figure: none }

describe('semanticDiff', () => {
  it('ignores LF reflow and comments while retaining escaped percent and dollar signs', () => {
    expect(
      semanticDiff(
        'The result is 50\\% at \\$5. % $fake$ \\cite{hidden}\nRepeated\nwords.',
        '% Summary\nThe\tresult is 50\\%\nat \\$5. Repea% continued\n  ted words.'
      )
    ).toEqual(unchanged)
    expect(semanticDiff('50\\%', '50').text).toEqual({ added: 0, removed: 1 })
    expect(semanticDiff('same \\\\% hidden\nword', 'same \\\\word')).toEqual(unchanged)
    expect(semanticDiff('$\\alpha% hidden\n  x$', '$\\alpha x$')).toEqual(unchanged)
  })

  it('counts substitutions in all four categories without spilling arguments into text', () => {
    expect(
      semanticDiff(
        'The old model $x+1$ \\cite[4]{a,b} \\writellmfigure{id}{Old {caption}}{Alt}{0.8}',
        'The new model $x+2$ \\cite[5]{a,b} \\writellmfigure{id}{New {caption}}{Alt}{0.8}'
      )
    ).toEqual({
      text: { added: 1, removed: 1 },
      formula: { added: 1, removed: 1 },
      citation: { added: 1, removed: 1 },
      figure: { added: 1, removed: 1 }
    })
  })

  it('normalizes spacing within supported math, citation and figure syntax', () => {
    expect(
      semanticDiff(
        '$\\alpha x$ $$y+1$$ \\begin{align*} z&=2 \\\\ z&=3 \\end{align*}\n' +
          '\\cite[3–5]{first,second} \\writellmfigure{a}{Two words}{中文描述}{1}',
        '\\(\\alpha\n x\\) \\[ y + 1 \\]\n' +
          '\\begin{align*}\n z &= 2 \\\\ % first row\n z &= 3 \\end{align*}\n' +
          '\\cite [ 3 – 5 ] {first, second} \\writellmfigure {a} {Two\nwords} {中文\n描述} {1}'
      )
    ).toEqual(unchanged)
  })

  it('counts adjacent, escaped and nested math syntax as complete formulas', () => {
    expect(
      semanticDiff(
        '',
        '$x$$y$ \\(\\$5\\) \\[\\begin{matrix} a & b \\end{matrix}\\] ' +
          '\\begin{equation}equation=x\\end{equation}'
      )
    ).toEqual({ ...unchanged, formula: { added: 5, removed: 0 } })
    expect(semanticDiff('$\\alpha x$', '$\\alphax$').formula).toEqual({ added: 1, removed: 1 })
    expect(semanticDiff('$\\text{for all}$', '$\\text{forall}$').formula).toEqual({
      added: 1,
      removed: 1
    })
  })

  it('keeps CJK edits local and preserves Latin word boundaries in mixed text', () => {
    expect(semanticDiff('研究方法 Model A。', '研究\n方程 Model B。')).toEqual({
      ...unchanged,
      text: { added: 2, removed: 2 }
    })
    expect(semanticDiff('観測カナ 한글', '観\n測カ\nナ 한\n글')).toEqual(unchanged)
  })

  it('falls back to text for incomplete special syntax and preserves later complete entries', () => {
    expect(
      semanticDiff('', '\\cite[3]{unfinished \\writellmfigure{a} \\cite{ok} \\[unfinished $x$')
    ).toEqual({
      ...unchanged,
      text: { added: 12, removed: 0 },
      citation: { added: 1, removed: 0 },
      formula: { added: 1, removed: 0 }
    })
  })

  it('uses sequence order for small changed ranges and trims large unchanged context', () => {
    const context = 'same '.repeat(2_000)
    expect(
      semanticDiff(`${context}one two three${context}`, `${context}two one three${context}`)
    ).toEqual({ ...unchanged, text: { added: 1, removed: 1 } })
  })

  it('detects large reordered ranges with identical token counts', () => {
    const a = 'first '.repeat(1200)
    const b = 'second '.repeat(1200)
    expect(semanticDiff(a + b, b + a).text).toEqual({ added: 1200, removed: 1200 })
  })
  it('keeps duplicate counts for large changed ranges', () => {
    const common = 'same $x$ \\cite{paper} '.repeat(2_000)
    const before = `old old ${common}older`
    const after = `new ${common}newer newer \\cite{new}`
    expect(semanticDiff(before, after)).toEqual({
      ...unchanged,
      text: { added: 3, removed: 3 },
      citation: { added: 1, removed: 0 }
    })
  })
})
