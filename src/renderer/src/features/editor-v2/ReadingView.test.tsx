import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { V2ReadingView } from '../../../../shared/contracts/editor-v2'
import { DEFAULT_MANUSCRIPT_LAYOUT } from '../../../../shared/contracts/manuscript-layout'
import { ReadingView, readingNotice } from './ReadingView'

const view: V2ReadingView = {
  sections: [
    {
      sectionId: 'results',
      revisionId: 'accepted',
      level: 1,
      title: 'Results',
      fragments: [
        {
          fragmentId: 'paragraph',
          source: String.raw`\label{sec:results}A \textbf{bold} claim with \textit{emphasis}, \texttt{code}, and <img src='http://example.com'>.

See \ref{sec:results} and \cite{paper}.`
        }
      ]
    }
  ],
  citations: {},
  assets: {},
  bibliography: [{ citationKey: 'paper', formatted: 'Author, A. (2026). Sample article.' }],
  brief: { title: 'A manuscript', author: 'A. Author' },
  hasUncommittedDrafts: true,
  layout: { ...DEFAULT_MANUSCRIPT_LAYOUT, includeTableOfContents: true }
}

function render(input: V2ReadingView): string {
  return renderToStaticMarkup(
    <ReadingView projectSessionId='session' view={input} onSelect={vi.fn()} />
  )
}

describe('Draft reading view', () => {
  it('renders the notice, structure, safe inline text and numbered section targets', () => {
    const offset = view.sections[0].fragments[0].source.indexOf('\\cite')
    const html = render({ ...view, citations: { [`paragraph:${offset}`]: '(Author, 2026)' } })
    expect(html).toContain(readingNotice)
    expect(html).toContain('id="reading-section-results"')
    expect(html).toContain('aria-label="Contents"')
    expect(html).toContain('1 Results')
    expect(html).toContain('aria-label="Copy section as LaTeX"')
    expect(html).toContain('aria-label="More copy formats"')
    expect(html).toMatch(/<strong><span[^>]*>bold<\/span><\/strong>/)
    expect(html).toMatch(/<em><span[^>]*>emphasis<\/span><\/em>/)
    expect(html).toMatch(/<code><span[^>]*>code<\/span><\/code>/)
    expect(html).toContain('&lt;img')
    expect(html).not.toContain('<img')
    expect(html).toContain('(Author, 2026)')
    expect(html).toContain('Author, A. (2026). Sample article.')
    expect(html).toContain('data-reading-revision="accepted"')
  })

  it('respects disabled contents and bibliography', () => {
    const html = render({
      ...view,
      layout: { ...DEFAULT_MANUSCRIPT_LAYOUT, includeReferences: false }
    })
    expect(html).not.toContain('aria-label="Contents"')
    expect(html).not.toContain('Sample article')
    expect(html).toContain('1 Results')
  })
})
