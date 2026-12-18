import { getDocument, PDFWorker, VerbosityLevel } from 'pdfjs-dist'

export async function fetchPdfPreview(
  url: string,
  signal: AbortSignal,
  fetchPreview: typeof fetch = fetch
): Promise<Uint8Array> {
  if (!URL.canParse(url) || new URL(url).protocol !== 'writellm-preview:') {
    throw new Error('Invalid PDF preview handle')
  }
  // PDF.js uses its legacy XHR transport for custom schemes. Fetch the session capability here.
  const response = await fetchPreview(url, { signal, credentials: 'omit', redirect: 'error' })
  if (!response.ok) throw new Error(`PDF preview request failed (${response.status})`)
  return new Uint8Array(await response.arrayBuffer())
}

export function openPdfPreview(data: Uint8Array) {
  const assets = new URL('/pdfjs/', document.baseURI)
  const workerUrl = new URL('pdf.worker.mjs', assets)
  // Providing an explicit port keeps PDF parsing in the local Worker even if it cannot start.
  const port = new Worker(workerUrl, { type: 'module' })
  const worker = PDFWorker.create({ port, verbosity: VerbosityLevel.ERRORS })
  const task = getDocument({
    data,
    worker,
    verbosity: VerbosityLevel.ERRORS,
    cMapUrl: new URL('cmaps/', assets).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('standard_fonts/', assets).href,
    wasmUrl: new URL('wasm/', assets).href,
    useWorkerFetch: true,
    useWasm: false,
    enableXfa: false,
    disableWorkerRendering: true,
    disableAutoFetch: true,
    stopAtErrors: true
  })
  return { port, worker, task }
}

export function pdfReadingPage(page: number, total: number): number {
  return Math.min(total, Math.max(1, Number.isFinite(page) ? Math.trunc(page) : 1))
}

export function pdfReadingZoom(zoom: number): number {
  return Number.isFinite(zoom) && zoom > 0 ? Math.max(0.1, Math.min(10, zoom)) : 1
}

export function readPdfSelection(container: HTMLElement, selection: Selection | null) {
  if (selection?.rangeCount !== 1 || selection.isCollapsed) return
  const { startContainer, endContainer } = selection.getRangeAt(0)
  const getTextPage = (node: Node) =>
    (node instanceof Element ? node : node.parentElement)?.closest('.textLayer')?.closest('.page')
  const start = getTextPage(startContainer)
  const end = getTextPage(endContainer)
  if (!start || !end || !container.contains(start) || !container.contains(end)) return
  const page = Number(start.getAttribute('data-page-number'))
  const text = selection.toString().trim()
  if (text && Number.isInteger(page) && page > 0) return { text, page }
  return undefined
}
