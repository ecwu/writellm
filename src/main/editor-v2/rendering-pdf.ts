import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { V2Result } from '../../shared/contracts/editor-v2'
import { sha256 } from '../../shared/hash'
import type { V2MapEntry, V2Output, V2Position, V2Snapshot } from './types'

export const MAX_PDF_BYTES = 32 * 1024 * 1024
const MAX_PAGES = 1000
const MAX_TEXT_UNITS = 2_000_000
const MAX_POSITIONS = 250_000
const pdfResources = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))

export interface RenderedPdf {
  bytes: Buffer
  pdfDigest: string
  pageText: string[]
  positions: V2Position[]
  warnings: string[]
}

export async function inspectV2Pdf(
  output: V2Output,
  snapshot: V2Snapshot,
  signal: AbortSignal
): Promise<RenderedPdf> {
  signal.throwIfAborted()
  const { pdf, positions } = output
  if (
    pdf.length > MAX_PDF_BYTES ||
    pdf.subarray(0, 5).toString('ascii') !== '%PDF-' ||
    !/%%EOF\s*$/.test(pdf.subarray(-1024).toString('latin1')) ||
    positions.length > MAX_POSITIONS
  ) {
    throw new Error('Invalid PDF preview output')
  }
  const bytes = Buffer.from(pdf)
  const loading = getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: `${join(pdfResources, 'cmaps')}/`,
    cMapPacked: true,
    standardFontDataUrl: `${join(pdfResources, 'standard_fonts')}/`,
    useWasm: false,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
    stopAtErrors: true
  })
  const inspectionSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  const interrupted = Promise.withResolvers<never>()
  const interrupt = () => interrupted.reject(inspectionSignal.reason)
  inspectionSignal.addEventListener('abort', interrupt, { once: true })
  const pageText: string[] = []
  try {
    const document = await Promise.race([loading.promise, interrupted.promise])
    if (document.numPages < 1 || document.numPages > MAX_PAGES) {
      throw new Error('PDF exceeds preview page limits')
    }
    let textUnits = 0
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      inspectionSignal.throwIfAborted()
      const page = await Promise.race([document.getPage(pageNumber), interrupted.promise])
      const reader = page.streamTextContent().getReader()
      try {
        let text = ''
        while (true) {
          inspectionSignal.throwIfAborted()
          const chunk = await Promise.race([reader.read(), interrupted.promise])
          if (chunk.done) break
          for (const item of chunk.value.items) {
            if ('str' in item) text += item.str + (item.hasEOL ? ' ' : '')
          }
          if (textUnits + text.length > MAX_TEXT_UNITS) {
            throw new Error('PDF exceeds preview text limits')
          }
        }
        textUnits += text.length
        pageText.push(normalize(text))
      } finally {
        await reader.cancel()
        reader.releaseLock()
        page.cleanup()
      }
    }
  } finally {
    inspectionSignal.removeEventListener('abort', interrupt)
    await loading.destroy()
  }
  signal.throwIfAborted()
  const safePositions = positions.map(({ file, line, page, x, y }) => {
    if (
      !snapshot.files.has(file) ||
      !Number.isSafeInteger(line) ||
      line < 1 ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > pageText.length ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    ) {
      throw new Error('Invalid PDF source position')
    }
    return { file, line, page, x, y }
  })
  return {
    bytes,
    pdfDigest: sha256(bytes),
    pageText,
    positions: safePositions,
    warnings:
      output.warnings.length === 0 ? [] : ['Some content may extend beyond the page margins.']
  }
}

type BoundSnapshot = Pick<V2Snapshot, 'map' | 'sections'>

export function bindV2Pdf(pdf: RenderedPdf, snapshot: BoundSnapshot) {
  const pagesByLine = new Map<string, Set<number>>()
  for (const { file, line, page } of pdf.positions) {
    const key = lineKey(file, line)
    const pages = pagesByLine.get(key) ?? new Set<number>()
    pages.add(page)
    pagesByLine.set(key, pages)
  }
  const sectionPages = new Map<string, number>()
  for (const entry of snapshot.map) {
    for (const page of pagesByLine.get(lineKey(entry.file, entry.line)) ?? []) {
      sectionPages.set(entry.sectionId, Math.min(sectionPages.get(entry.sectionId) ?? page, page))
    }
  }
  return {
    pagesByLine,
    pages: [...sectionPages].map(([sectionId, page]) => ({ sectionId, page }))
  }
}

export function selectV2Source(
  pdf: RenderedPdf,
  snapshot: BoundSnapshot,
  pagesByLine: Map<string, Set<number>>,
  page: number,
  text: string
): Pick<V2Result, 'selection' | 'candidates'> | undefined {
  const selected = normalize(text)
  const firstPage = pdf.pageText[page - 1]
  if (!selected || firstPage === undefined) return undefined
  const visible = [firstPage, pdf.pageText[page]].join(' ')
  const visibleStart = visible.indexOf(selected)
  if (visibleStart < 0 || visibleStart >= firstPage.length) return undefined
  const repeated = visible.indexOf(selected, visibleStart + 1) >= 0
  const crossesPage = visibleStart + selected.length > firstPage.length
  const matches: NonNullable<V2Result['candidates']> = []
  const onPage: typeof matches = []
  let scanned = 0
  for (const [sectionIndex, section] of snapshot.sections.entries()) {
    const { sectionId, revisionId } = section
    for (const [fragmentIndex, { fragmentId, source }] of section.fragments.entries()) {
      const normalized = normalize(source)
      for (
        let index = normalized.indexOf(selected);
        index >= 0;
        index = normalized.indexOf(selected, index + 1)
      ) {
        // Bound work even for highly repetitive input or matches inside comments.
        if (++scanned > 100 || matches.length === 50) break
        const { start, end } = originalOffsets(source, index, selected.length)
        if (end - start > 16000 || touchesComment(source, start, end)) continue
        const excerpt = normalize(
          source.slice(Math.max(0, start - 32), Math.min(end + 32, start + 80))
        )
        const cue = `Section ${sectionIndex + 1}, fragment ${fragmentIndex + 1}, character ${start + 1} · ${excerpt}`
        const target = { sectionId, revisionId, fragmentId, start, end, cue }
        matches.push(target)
        if (
          snapshot.map.some((entry) => {
            if (!coversSelectionStart(entry, target)) return false
            const pages = pagesByLine.get(lineKey(entry.file, entry.line))
            return pages?.has(page) || (crossesPage && pages?.has(page + 1))
          })
        )
          onPage.push(target)
      }
      if (scanned > 100 || matches.length === 50) break
    }
    if (scanned > 100 || matches.length === 50) break
  }
  if (!matches.length) return undefined
  if (matches.length === 1 && scanned <= 100 && !repeated) {
    if (!onPage.length) return undefined
    const { sectionId, revisionId, fragmentId, start, end } = matches[0]
    return { selection: { sectionId, revisionId, fragmentId, start, end } }
  }
  return { candidates: onPage.length ? onPage : matches }
}

function coversSelectionStart(entry: V2MapEntry, match: NonNullable<V2Result['selection']>) {
  return (
    entry.sectionId === match.sectionId &&
    entry.revisionId === match.revisionId &&
    entry.fragmentId === match.fragmentId &&
    entry.start <= match.start &&
    match.start < entry.end
  )
}

function originalOffsets(source: string, index: number, length: number) {
  let position = 0
  let start = 0
  for (const word of source.matchAll(/\S+/gu)) {
    const end = position + word[0].length
    if (position <= index && index < end) start = word.index + index - position
    if (index + length <= end) return { start, end: word.index + index + length - position }
    position = end + 1
  }
  throw new Error('Invalid normalized source range')
}

function touchesComment(source: string, start: number, end: number): boolean {
  const firstLineStart = source.lastIndexOf('\n', start - 1) + 1
  for (let index = firstLineStart; index < end; index++) {
    if (source[index] === '\\') index++
    else if (source[index] === '%') return true
  }
  return false
}

function normalize(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

function lineKey(file: string, line: number): string {
  return `${file}:${line}`
}
