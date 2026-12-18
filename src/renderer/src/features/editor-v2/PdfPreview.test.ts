import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fetchPdfPreview,
  openPdfPreview,
  pdfReadingPage,
  pdfReadingZoom,
  readPdfSelection
} from './PdfPreview'

const pdfJs = vi.hoisted(() => ({ getDocument: vi.fn(), createWorker: vi.fn() }))
vi.mock('pdfjs-dist', () => ({
  getDocument: pdfJs.getDocument,
  PDFWorker: { create: pdfJs.createWorker },
  VerbosityLevel: { ERRORS: 0 }
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('PDF preview loading', () => {
  const uri = 'writellm-preview://pdf/preview-id'

  it('fetches the preview capability without credentials or redirects, with cancellation', async () => {
    const controller = new AbortController()
    const fetchPreview = vi.fn(async () => new Response(new Uint8Array([37, 80, 68, 70])))

    await expect(fetchPdfPreview(uri, controller.signal, fetchPreview)).resolves.toEqual(
      new Uint8Array([37, 80, 68, 70])
    )
    expect(fetchPreview).toHaveBeenCalledWith(uri, {
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error'
    })
  })

  it('does not fetch an HTTP or file URL', async () => {
    const fetchPreview = vi.fn()
    for (const url of ['https://example.com/preview.pdf', 'file:///preview.pdf', '']) {
      await expect(fetchPdfPreview(url, AbortSignal.abort(), fetchPreview)).rejects.toThrow(
        'Invalid PDF preview handle'
      )
    }
    expect(fetchPreview).not.toHaveBeenCalled()
  })

  it('rejects a revoked capability without including its address in the error', async () => {
    const fetchPreview = vi.fn(async () => new Response(null, { status: 404 }))
    await expect(fetchPdfPreview(uri, new AbortController().signal, fetchPreview)).rejects.toThrow(
      /^PDF preview request failed \(404\)$/
    )
  })

  it('only allows preview capabilities as connections in the renderer policy', () => {
    const html = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8')
    const content = /content="([^"]+)"/.exec(html)?.[1] ?? ''
    const directives = content.split(';').map((directive) => directive.trim().split(/\s+/))
    expect(directives.filter((directive) => directive.includes('writellm-preview:'))).toEqual([
      ['connect-src', "'self'", 'writellm://bundle', 'writellm-preview:']
    ])
  })

  it('uses a same-origin module Worker and packed local PDF.js resources', () => {
    const createPort = vi.fn()
    vi.stubGlobal(
      'Worker',
      class {
        constructor(url: URL, options: WorkerOptions) {
          createPort(url.href, options)
        }
      }
    )
    vi.stubGlobal('document', { baseURI: 'writellm://bundle/' })
    const data = new Uint8Array([37, 80, 68, 70])

    const { port, worker } = openPdfPreview(data)

    expect(createPort).toHaveBeenCalledWith('writellm://bundle/pdfjs/pdf.worker.mjs', {
      type: 'module'
    })
    expect(pdfJs.createWorker).toHaveBeenCalledWith({ port, verbosity: 0 })
    expect(pdfJs.getDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        data,
        worker,
        cMapUrl: 'writellm://bundle/pdfjs/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: 'writellm://bundle/pdfjs/standard_fonts/',
        wasmUrl: 'writellm://bundle/pdfjs/wasm/',
        useWorkerFetch: true,
        useWasm: false,
        enableXfa: false,
        disableWorkerRendering: true,
        stopAtErrors: true
      })
    )
  })
})

describe('PDF reading controls', () => {
  it('clamps a page when a replacement PDF has fewer pages', () => {
    expect(pdfReadingPage(12, 4)).toBe(4)
    expect(pdfReadingPage(0, 4)).toBe(1)
    expect(pdfReadingPage(Number.NaN, 4)).toBe(1)
  })

  it('preserves fractional zoom and rejects invalid scale values', () => {
    expect(pdfReadingZoom(1.25)).toBe(1.25)
    expect(pdfReadingZoom(0)).toBe(1)
    expect(pdfReadingZoom(Number.POSITIVE_INFINITY)).toBe(1)
  })

  it('uses the first page in reading order and requires both ends inside the PDF', () => {
    const makePage = (page: number) => ({
      getAttribute: () => String(page)
    })
    const first = makePage(3)
    const second = makePage(4)
    const textNode = (page: ReturnType<typeof makePage>) => ({
      parentElement: { closest: () => ({ closest: () => page }) }
    })
    const selection = {
      rangeCount: 1,
      isCollapsed: false,
      getRangeAt: () => ({ startContainer: textNode(first), endContainer: textNode(second) }),
      toString: () => '  选中的段落\nSelected paragraph  '
    } as unknown as Selection
    vi.stubGlobal('Element', class {})
    const withinViewer = {
      contains: (node: unknown) => node === first || node === second
    } as HTMLElement
    const outsideViewer = { contains: (node: unknown) => node === first } as HTMLElement

    expect(readPdfSelection(withinViewer, selection)).toEqual({
      text: '选中的段落\nSelected paragraph',
      page: 3
    })
    expect(readPdfSelection(outsideViewer, selection)).toBeUndefined()
    expect(readPdfSelection(withinViewer, null)).toBeUndefined()
  })
})
