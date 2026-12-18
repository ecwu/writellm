import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_MANUSCRIPT_LAYOUT } from '../../../../shared/contracts/manuscript-layout'
import type { ActiveProject } from '../../../../shared/contracts/projects'
import { ChangeSummary, Manuscript } from './Manuscript'
import type { useManuscript } from './use-manuscript'

const overrides = vi.hoisted(() => ({ value: {} as Partial<ReturnType<typeof useManuscript>> }))
vi.mock('./use-manuscript', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./use-manuscript')>()
  return {
    useManuscript: (...args: Parameters<typeof useManuscript>) => ({
      ...actual.useManuscript(...args),
      ...overrides.value
    })
  }
})

vi.mock('../../theme-provider', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('./PdfViewer', () => ({ PdfViewer: () => null }))
vi.mock('./Comments', () => ({ Comments: () => null }))

describe('Editor V2 manuscript', () => {
  it('shows semantic counts before opening source changes', () => {
    const summary = renderToStaticMarkup(<ChangeSummary before='A $x$' after='A $y$' />)
    expect(summary).toContain('Formulas +1 / -1')
    expect(summary).not.toContain('Citations')
    expect(renderToStaticMarkup(<ChangeSummary before='A' after='A % note' />)).toContain(
      'No semantic text, formula, citation, or figure changes'
    )
  })
  it('renders the entry points while waiting for the first section and preview', () => {
    const project = { projectSessionId: 'session' } as ActiveProject
    const html = renderToStaticMarkup(<Manuscript project={project} onAgent={vi.fn()} />)
    expect(html).toContain('aria-label="Manuscript controls"')
    expect(html).toContain('>Source</button>')
    expect(html).toContain('>Re-render</button>')
    expect(html).toContain('>Export…</button>')
    expect(html).toContain('>Layout</button>')
    expect(html).not.toContain('Previous page')
    expect(html).not.toContain('Review proposal')
  })

  it('shows accepted sections when the PDF is unavailable', () => {
    const project = { projectSessionId: 'session' } as ActiveProject
    overrides.value = {
      compilerUnavailable: true,
      reading: {
        sections: [
          {
            sectionId: 'outline',
            revisionId: 'accepted',
            title: 'Accepted outline',
            level: 1,
            fragments: []
          }
        ],
        citations: {},
        bibliography: [],
        assets: {},
        brief: { title: '', author: '' },
        layout: DEFAULT_MANUSCRIPT_LAYOUT,
        hasUncommittedDrafts: false
      }
    }
    try {
      const html = renderToStaticMarkup(<Manuscript project={project} onAgent={vi.fn()} />)
      expect(html).toContain('Draft reading view')
      expect(html).toContain('1 Accepted outline')
      expect(html).not.toContain('Start with Agent')
    } finally {
      overrides.value = {}
    }
  })

  it('offers Start with Agent after confirming the blank manuscript', () => {
    const project = { projectSessionId: 'session' } as ActiveProject
    overrides.value = { empty: true }
    try {
      const html = renderToStaticMarkup(<Manuscript project={project} onAgent={vi.fn()} />)
      expect(html).toContain('>Start with Agent</button>')
      expect(html).not.toContain('Draft reading view')
    } finally {
      overrides.value = {}
    }
  })
})
