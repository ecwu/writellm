import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { editorV2InputSchema } from '../../../../shared/contracts/editor-v2'
import { DEFAULT_MANUSCRIPT_LAYOUT } from '../../../../shared/contracts/manuscript-layout'
import { ManuscriptLayoutControls } from './manuscript-layout-controls'
import { approvedPdfDigest, sourceExportRequest } from './unified-export-dialog'

const session = 'ea11add1-6ba9-42f5-9913-bd279c1c6401'
const digest = 'a'.repeat(64)

describe('unified export', () => {
  it('uses the exact approved PDF digest for the active session', () => {
    expect(
      approvedPdfDigest({ projectSessionId: session, digest, unavailable: false }, session)
    ).toBe(digest)
    expect(
      approvedPdfDigest(
        { projectSessionId: 'earlier-session', digest, unavailable: false },
        session
      )
    ).toBeUndefined()
  })

  it('withholds PDF export for a stale preview, reading-only session, or unavailable compiler', () => {
    const pdf = { projectSessionId: session, digest, unavailable: false }
    expect(approvedPdfDigest(pdf, session, digest)).toBeUndefined()
    expect(
      approvedPdfDigest({ projectSessionId: session, unavailable: false }, session)
    ).toBeUndefined()
    expect(approvedPdfDigest({ ...pdf, unavailable: true }, session)).toBeUndefined()
    expect(approvedPdfDigest(undefined, session)).toBeUndefined()
  })

  it('preserves direct-compile ZIP options and requires a bibliography for submission', () => {
    const direct = {
      action: 'exportSource',
      delivery: 'zip',
      citationMode: 'formatted',
      includeBibtex: false,
      singleFile: false
    } as const
    expect(sourceExportRequest(direct)).toEqual(direct)
    const submission = {
      ...direct,
      delivery: 'folder',
      citationMode: 'cite',
      singleFile: true
    } as const
    expect(
      editorV2InputSchema.parse({
        projectSessionId: session,
        request: sourceExportRequest(submission)
      }).request
    ).toEqual({ ...submission, includeBibtex: true })
  })

  it('renders the project’s persisted page and reference controls', () => {
    const client = new QueryClient()
    client.setQueryData(['manuscript-layout', session], {
      ...DEFAULT_MANUSCRIPT_LAYOUT,
      pageSize: 'letter',
      margins: 'wide',
      includeTableOfContents: true,
      includeReferences: false
    })
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <ManuscriptLayoutControls projectSessionId={session} />
      </QueryClientProvider>
    )
    expect(html).toContain('Manuscript layout')
    expect(html).toContain('Page size')
    expect(html).toContain('Margins')
    expect(html).toMatch(
      /id="[^"]+-contents"[^>]+aria-checked="true"|aria-checked="true"[^>]+id="[^"]+-contents"/
    )
    expect(html).toMatch(
      /id="[^"]+-references"[^>]+aria-checked="false"|aria-checked="false"[^>]+id="[^"]+-references"/
    )
  })
})
