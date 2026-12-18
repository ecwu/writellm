import { AnnotationEditorType, AnnotationMode, RenderingCancelledException } from 'pdfjs-dist'
import {
  EventBus,
  FindState,
  PDFFindController,
  PDFLinkService,
  PDFViewer as PdfJsViewer,
  type PDFPageView,
  RenderingStates,
  ScrollMode
} from 'pdfjs-dist/web/pdf_viewer.mjs'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { reportRendererOperationError } from '../../diagnostics'
import {
  fetchPdfPreview,
  openPdfPreview,
  pdfReadingPage,
  pdfReadingZoom,
  readPdfSelection
} from './PdfPreview'
import 'pdfjs-dist/web/pdf_viewer.css'

type PdfViewerProps = {
  url: string
  page: number
  zoom: number
  onPage: (page: number, total: number) => void
  onSelect: (text: string, page: number) => void
  onReady?: (url: string) => void
  onUnavailable?: (url: string) => void
  query: string
}

type ReadingPosition = { pageNumber: number; left: number; top: number }
type ViewportProps = Omit<PdfViewerProps, 'onReady' | 'onUnavailable'> & {
  visible: boolean
  position: React.RefObject<ReadingPosition | null>
  onReady: (url: string, page: number, total: number) => void
  onFailure: (url: string) => void
}

function PdfViewport(props: ViewportProps) {
  const { url, page, zoom, query, visible } = props
  const containerRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  const viewport = useRef<{
    sync: (page: number, zoom: number) => void
    find: (query: string, previous?: boolean) => void
    selectPage: () => void
  }>(null)
  const [noMatches, setNoMatches] = useState(false)
  useLayoutEffect(() => {
    latest.current = props
  }, [props])

  useEffect(() => {
    const container = containerRef.current
    const element = viewerRef.current
    if (!container || !element) return

    const lifetime = new AbortController()
    const { signal } = lifetime
    const eventBus = new EventBus()
    const linkService = new PDFLinkService({ eventBus })
    linkService.externalLinkEnabled = false
    const findController = new PDFFindController({ eventBus, linkService })
    const options = {
      container,
      viewer: element,
      eventBus,
      linkService,
      findController,
      annotationMode: AnnotationMode.DISABLE,
      annotationEditorMode: AnnotationEditorType.DISABLE,
      enableAutoLinking: false,
      enableSelectionRendering: false,
      enableDetailCanvas: false,
      maxCanvasPixels: 8_388_608,
      minDurationToUpdateCanvas: 0,
      abortSignal: signal
    }
    const viewer = new PdfJsViewer(options)
    viewer.scrollMode = ScrollMode.VERTICAL
    linkService.setViewer(viewer)

    let activeDocument: ReturnType<typeof openPdfPreview> | undefined
    let ready = false
    let failed = false
    let targetPage = 1
    let lastQuery: string | undefined
    let lastSelection = ''
    let pointerSelecting = false
    let selectionTimer: number | undefined
    const fail = (error: unknown) => {
      if (signal.aborted || failed || error instanceof RenderingCancelledException) return
      failed = true
      reportRendererOperationError(error, 'editor-v2.pdf-preview')
      latest.current.onFailure(url)
    }
    const sync = (page: number, zoom: number) => {
      if (!viewer.pagesCount) return
      const scale = pdfReadingZoom(zoom)
      const next = pdfReadingPage(page, viewer.pagesCount)
      const needsJump = !ready || next !== viewer.currentPageNumber
      targetPage = next
      if (viewer.currentScale !== scale || !viewer.currentScaleValue) viewer.currentScale = scale
      if (needsJump) {
        viewer.currentPageNumber = next
        const anchor = latest.current.position.current
        if (!ready && anchor?.pageNumber === next) {
          viewer.scrollPageIntoView({
            pageNumber: next,
            ignoreDestinationZoom: true,
            destArray: [null, { name: 'XYZ' }, anchor.left, anchor.top, null]
          })
        }
        viewer.update()
      }
    }
    const find = (value: string, previous?: boolean) => {
      if (!ready || !latest.current.visible) return
      const query = value.trim()
      if (previous === undefined && lastQuery === query) return
      lastQuery = query
      setNoMatches(false)
      if (!query) {
        eventBus.dispatch('findbarclose', { source: viewer })
        return
      }
      eventBus.dispatch('find', {
        source: viewer,
        type: previous === undefined ? '' : 'again',
        query,
        caseSensitive: false,
        entireWord: false,
        matchDiacritics: false,
        highlightAll: true,
        findPrevious: previous === true
      })
    }
    const selectPage = () => {
      const layer = viewer
        .getPageView(viewer.currentPageNumber - 1)
        ?.div.querySelector('.textLayer')
      if (!layer) return
      const range = document.createRange()
      range.selectNodeContents(layer)
      const selection = document.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    }
    viewport.current = { sync, find, selectPage }

    eventBus.on('pagesinit', () => sync(latest.current.page, latest.current.zoom), { signal })
    eventBus.on(
      'pagechanging',
      ({ pageNumber }: { pageNumber: number }) => {
        if (latest.current.visible) latest.current.onPage(pageNumber, viewer.pagesCount)
      },
      { signal }
    )
    eventBus.on(
      'updateviewarea',
      ({ location }: { location: ReadingPosition }) => {
        if (latest.current.visible) latest.current.position.current = location
        releaseDistantPages(location.pageNumber)
      },
      { signal }
    )
    eventBus.on(
      'pagerendered',
      ({ error }: { error?: Error }) => {
        if (error) fail(error)
      },
      { signal }
    )
    eventBus.on(
      'textlayerrendered',
      ({ pageNumber, error }: { pageNumber: number; error?: Error }) => {
        if (error) {
          fail(error)
          return
        }
        if (ready || failed || pageNumber !== targetPage) return
        ready = true
        latest.current.onReady(url, pageNumber, viewer.pagesCount)
      },
      { signal }
    )
    eventBus.on(
      'updatefindcontrolstate',
      ({ state }: { state: number }) => {
        setNoMatches(state === FindState.NOT_FOUND)
      },
      { signal }
    )

    const releaseDistantPages = (first: number): void => {
      if (pointerSelecting) return
      const { bottom } = container.getBoundingClientRect()
      let last = first
      for (let index = first; index < viewer.pagesCount; index++) {
        const page = viewer.getPageView(index)
        if (!page || page.div.getBoundingClientRect().top >= bottom) break
        last = index + 1
      }
      const selection = document.getSelection()
      const selectedRange =
        selection &&
        !selection.isCollapsed &&
        selection.rangeCount > 0 &&
        container.contains(selection.anchorNode) &&
        container.contains(selection.focusNode)
          ? selection.getRangeAt(0)
          : undefined
      const cached: Set<PDFPageView> = viewer.getCachedPageViews()
      for (const page of cached) {
        if (
          page.id !== null &&
          (page.id < first - 1 || page.id > last + 1) &&
          page.renderingState !== RenderingStates.INITIAL &&
          !selectedRange?.intersectsNode(page.div)
        ) {
          page.reset()
        }
      }
    }

    const publishSelection = () => {
      if (!latest.current.visible) return
      const selection = readPdfSelection(container, document.getSelection())
      if (!selection) {
        lastSelection = ''
        return
      }
      const key = `${selection.page}:${selection.text}`
      if (key === lastSelection) return
      lastSelection = key
      latest.current.onSelect(selection.text, selection.page)
    }
    const finishPointerSelection = () => {
      if (!pointerSelecting) return
      pointerSelecting = false
      for (const layer of container.querySelectorAll('.textLayer.selecting')) {
        layer.classList.remove('selecting')
      }
    }
    container.addEventListener(
      'pointerdown',
      () => {
        pointerSelecting = true
        window.clearTimeout(selectionTimer)
      },
      { signal }
    )
    document.addEventListener(
      'pointerup',
      () => {
        if (!pointerSelecting) return
        finishPointerSelection()
        publishSelection()
      },
      { signal }
    )
    document.addEventListener('pointercancel', finishPointerSelection, { signal })
    window.addEventListener('blur', finishPointerSelection, { signal })
    document.addEventListener(
      'selectionchange',
      () => {
        window.clearTimeout(selectionTimer)
        if (!pointerSelecting) selectionTimer = window.setTimeout(publishSelection, 100)
      },
      { signal }
    )

    void (async () => {
      const data = await fetchPdfPreview(url, signal)
      if (signal.aborted) return
      const loading = openPdfPreview(data)
      activeDocument = loading
      loading.port.addEventListener(
        'error',
        (event) => {
          fail(event.error ?? new Error(event.message || 'PDF preview worker failed'))
        },
        { signal }
      )
      const document = await loading.task.promise
      if (signal.aborted) return
      linkService.setDocument(document)
      viewer.setDocument(document)
      // The initialization promise carries page geometry and loading errors.
      await viewer.pagesPromise
    })().catch(fail)

    return () => {
      viewport.current = null
      window.clearTimeout(selectionTimer)
      viewer.setDocument(null)
      lifetime.abort()
      void viewer.l10n?.destroy().catch((error: unknown) => {
        reportRendererOperationError(error, 'editor-v2.pdf-preview-localization')
      })
      if (activeDocument) {
        const { task, port, worker } = activeDocument
        const releaseWorker = () => {
          worker.destroy()
          port.terminate()
        }
        // A failed Worker cannot acknowledge PDF.js's termination request.
        const timeout = window.setTimeout(releaseWorker, 1000)
        void task
          .destroy()
          .catch((error: unknown) => {
            reportRendererOperationError(error, 'editor-v2.pdf-preview-release')
          })
          .finally(() => {
            window.clearTimeout(timeout)
            releaseWorker()
          })
      }
    }
  }, [url])

  useLayoutEffect(() => viewport.current?.sync(page, zoom), [page, zoom])
  useEffect(() => {
    if (visible) viewport.current?.find(query)
  }, [query, visible])

  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: PDF.js requires a div scroll container. */}
      <div
        ref={containerRef}
        className={`absolute inset-0 overflow-auto bg-muted ${visible ? '' : 'pointer-events-none opacity-0'}`}
        inert={!visible}
        role='region'
        aria-label='PDF preview'
        aria-keyshortcuts={query.trim() ? 'F3 Shift+F3' : undefined}
        tabIndex={visible ? 0 : -1}
        onKeyDown={(event) => {
          if (event.key === 'F3' && query.trim()) {
            event.preventDefault()
            viewport.current?.find(query, event.shiftKey)
          } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
            event.preventDefault()
            viewport.current?.selectPage()
          }
        }}
      >
        <div ref={viewerRef} className='pdfViewer' />
      </div>
      {visible && noMatches && query.trim() && (
        <p
          role='status'
          className='pointer-events-none absolute top-2 right-2 bg-background p-2 text-sm'
        >
          No matches found
        </p>
      )}
    </>
  )
}

export function PdfViewer(props: PdfViewerProps) {
  const { url } = props
  const [displayed, setDisplayed] = useState('')
  const [failed, setFailed] = useState('')
  const position = useRef<ReadingPosition>(null)
  // An empty capability clears the preview and its reading address.
  useLayoutEffect(() => {
    if (url) return
    position.current = null
    setDisplayed('')
    setFailed('')
  }, [url])
  const pending = url && url !== displayed && url !== failed ? url : ''
  const previews = url ? [...new Set([displayed, pending].filter(Boolean))] : []

  return (
    <div className='relative min-h-0 min-w-0 flex-1'>
      {previews.map((preview) => (
        <PdfViewport
          key={preview}
          {...props}
          url={preview}
          visible={preview === displayed}
          position={position}
          onPage={(page, total) => {
            if (preview === url) props.onPage(page, total)
          }}
          onSelect={(text, page) => {
            if (preview === url) props.onSelect(text, page)
          }}
          onReady={(readyUrl, page, total) => {
            if (readyUrl !== pending) return
            setDisplayed(readyUrl)
            setFailed('')
            props.onReady?.(readyUrl)
            props.onPage(page, total)
          }}
          onFailure={(failedUrl) => {
            if (failedUrl === displayed) setDisplayed('')
            if (failedUrl !== url) return
            setFailed(failedUrl)
            if (!displayed || failedUrl === displayed) props.onUnavailable?.(failedUrl)
          }}
        />
      ))}
      {url && failed === url && (
        <p
          role='alert'
          className='pointer-events-none absolute inset-x-0 top-0 bg-background p-2 text-sm text-destructive'
        >
          Could not display the PDF preview.
        </p>
      )}
      {!displayed && pending && (
        <span role='status' className='sr-only'>
          Loading PDF preview
        </span>
      )}
    </div>
  )
}
