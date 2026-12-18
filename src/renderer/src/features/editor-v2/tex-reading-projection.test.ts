import { describe, expect, it } from 'vitest'
import type { V2ReadingView } from '../../../../shared/contracts/editor-v2'
import { DEFAULT_MANUSCRIPT_LAYOUT } from '../../../../shared/contracts/manuscript-layout'
import { projectTexReading, readingPassage, readingSectionAnchor } from './tex-reading-projection'

const figureId = 'c65e61a7-98c4-464b-a26d-c18b33120419'

function fixture(...sources: string[]): V2ReadingView {
  return {
    sections: [
      {
        sectionId: 'results',
        revisionId: 'accepted',
        title: 'Results',
        level: 1,
        fragments: sources.map((source, index) => ({ fragmentId: `fragment-${index}`, source }))
      }
    ],
    citations: {},
    assets: {},
    brief: { title: '', author: '' },
    bibliography: [],
    layout: DEFAULT_MANUSCRIPT_LAYOUT,
    hasUncommittedDrafts: false
  }
}

describe('TeX reading projection', () => {
  it('resolves citations at offsets relative to their fragment through nested styles', () => {
    const first = 'An earlier paragraph.\n\n'
    const prefix = String.raw`Read \emph{`
    const view = fixture(first, `${prefix}\\cite[2-4]{paper}} now.`)
    view.citations = {
      [`fragment-1:${prefix.length}`]: '(Author, 2026, pp. 2–4)',
      [`fragment-1:${first.length + prefix.length}`]: 'Wrong offset'
    }
    expect(projectTexReading(view).sections[0].blocks?.[1]).toMatchObject({
      kind: 'paragraph',
      children: [
        { text: 'Read ' },
        { kind: 'style', tag: 'em', children: [{ text: '(Author, 2026, pp. 2–4)', exact: false }] },
        { text: ' now.' }
      ]
    })
  })

  it('reads nested lists, tabular rows and math across fragment boundaries', () => {
    const view = fixture(
      `${String.raw`\begin{enumerate}\item \textbf{Outer}`}\n\n`,
      String.raw`\begin{itemize}\item \texttt{Inner}\end{itemize}\end{enumerate}
\begin{tabular}{lr}\toprule
Measure & Value \\
\midrule
Estimate & $x_1$ \\
\bottomrule
\end{tabular}
\begin{equation}x=2\label{eq:one}\end{equation}
See \eqref{eq:one}.`
    )
    const result = projectTexReading(view)
    expect(result.sections[0].blocks).toMatchObject([
      {
        kind: 'list',
        name: 'enumerate',
        items: [
          {
            blocks: [
              { kind: 'paragraph', children: [{ text: ' ' }, { tag: 'strong' }] },
              { kind: 'list', name: 'itemize' }
            ]
          }
        ]
      },
      {
        kind: 'table',
        header: true,
        columns: 'lr',
        rows: [
          [[{ text: 'Measure ' }], [{ text: ' Value ' }]],
          [[{ text: 'Estimate ' }], [{ text: ' ' }, { kind: 'math', tex: 'x_1' }, { text: ' ' }]]
        ]
      },
      { kind: 'math', tex: 'x=2', number: '1' },
      { kind: 'paragraph' }
    ])
    expect(result.references.get('eq:one')).toEqual({ number: '1', anchor: 'reading-equation-1' })
  })

  it('uses registered figures and numbers references to an accepted outline', () => {
    const view = fixture(String.raw`\label{sec:results}
\writellmfigure{${figureId}}{Gain \& loss}{Outcome}{.5}\label{fig:outcome}`)
    view.assets[figureId] = { logicalUrl: `writellm-asset:${figureId}`, width: 20, height: 10 }
    view.sections.push({
      ...view.sections[0],
      sectionId: 'detail',
      title: 'Detail',
      level: 2,
      fragments: []
    })
    const result = projectTexReading(view)
    expect(result.sections.map(({ number }) => number)).toEqual(['1', '1.1'])
    expect(result.sections[0].blocks?.[0]).toMatchObject({
      kind: 'figure',
      width: 0.5,
      alt: 'Outcome',
      caption: 'Gain & loss',
      asset: view.assets[figureId]
    })
    expect(result.references.get('fig:outcome')).toEqual({
      number: '1',
      anchor: 'reading-figure-1'
    })
    expect(result.references.get('sec:results')).toEqual({
      number: '1',
      anchor: readingSectionAnchor('results')
    })
    view.assets[figureId].logicalUrl = 'https://example.com/image.png'
    expect(projectTexReading(view).sections[0].blocks?.[0]).toHaveProperty('asset', undefined)
  })

  it('fails closed for unsupported TeX while keeping other sections readable', () => {
    const view = fixture(String.raw`Forbidden \input{external}`)
    view.sections.push({ ...fixture('Accepted content').sections[0], sectionId: 'detail' })
    const result = projectTexReading(view)
    expect(result.sections[0].blocks).toBeUndefined()
    expect(result.sections[1].blocks?.[0]).toMatchObject({
      kind: 'paragraph',
      children: [{ text: 'Accepted content' }]
    })
  })

  it('maps UTF-16 ranges to the exact accepted fragment and rejects ambiguous boundaries', () => {
    const view = fixture('Earlier\n\n', 'A😀B')
    const base = view.sections[0].fragments[0].source.length
    const point = (offset: number) => ({ sectionId: 'results', revisionId: 'accepted', offset })
    expect(readingPassage(view.sections, point(base + 1), point(base + 3))).toEqual({
      sectionId: 'results',
      revisionId: 'accepted',
      fragmentId: 'fragment-1',
      start: 1,
      end: 3,
      text: '😀'
    })
    expect(readingPassage(view.sections, point(base + 1), point(base + 2))).toBeUndefined()
    expect(readingPassage(view.sections, point(1), point(base + 1))).toBeUndefined()
    expect(
      readingPassage(view.sections, point(base), { ...point(base + 1), revisionId: 'old' })
    ).toBeUndefined()
  })
})
