import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SectionCopy } from './section-copy'

const scope = { projectSessionId: 'session', sectionId: 'section' }

describe('section copy', () => {
  it('offers one-click plain text copy for V1 and exposes alternate formats', () => {
    const html = renderToStaticMarkup(<SectionCopy {...scope} format='v1' />)
    expect(html).toContain('aria-label="Copy section as plain text"')
    expect(html).toContain('aria-label="More copy formats"')
  })

  it('offers one-click LaTeX copy for accepted V2 sections', () => {
    const html = renderToStaticMarkup(<SectionCopy {...scope} format='v2' />)
    expect(html).toContain('aria-label="Copy section as LaTeX"')
  })

  it('explicitly labels copy from a V2 draft', () => {
    const html = renderToStaticMarkup(<SectionCopy {...scope} format='v2' includeDraft />)
    expect(html).toContain('aria-label="Copy section draft as LaTeX"')
  })
})
