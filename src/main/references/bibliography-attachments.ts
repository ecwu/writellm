import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import type { Logger } from 'pino'
import {
  BIBLIOGRAPHY_ATTACHMENT_PAGE_SIZE,
  bibliographyImportAttachmentsPageSchema,
  type BibliographyImportAttachmentsPage,
  type BibliographyConfirmImportSelection
} from '../../shared/contracts/references'

const MAX_SELECTED_ATTACHMENT_BYTES = 1024 * 1024 * 1024

type Cursor = {
  candidateId: string
  offset: number
  page?: Promise<BibliographyImportAttachmentsPage>
}

/** Only one import preview can resolve these opaque attachment IDs and cursors. */
export class BibliographyAttachments {
  readonly #sources = new Map<string, readonly string[]>()
  readonly #attachments = new Map<string, { candidateId: string; path: string }>()
  readonly #cursors = new Map<string, Cursor>()

  constructor(
    private readonly baseDirectory: string,
    private readonly connectorId: string,
    private readonly log: Pick<Logger, 'warn'>
  ) {}

  firstPage(
    candidateId: string,
    paths: readonly string[]
  ): Promise<BibliographyImportAttachmentsPage> {
    this.#sources.set(candidateId, paths)
    return this.#readAttachmentPage(candidateId, 0)
  }

  async nextPage(
    candidateId: string,
    cursorId: string
  ): Promise<BibliographyImportAttachmentsPage> {
    const cursor = this.#cursors.get(cursorId)
    if (cursor === undefined || cursor.candidateId !== candidateId) {
      throw new Error('Attachment page cursor is unavailable, expired, or invalid')
    }
    cursor.page ??= this.#readAttachmentPage(candidateId, cursor.offset)
    return cursor.page
  }

  async validateSelections(
    selections: readonly BibliographyConfirmImportSelection[]
  ): Promise<void> {
    const selected = new Set<string>()
    let totalBytes = 0
    for (const selection of selections) {
      for (const id of [selection.primaryAttachmentId, ...selection.supplementAttachmentIds]) {
        if (id === null) continue
        const attachment = this.#attachments.get(id)
        if (attachment?.candidateId !== selection.candidateId || selected.has(id)) {
          throw new Error('Attachment selection is stale or belongs to another Reference')
        }
        selected.add(id)
        const inspected = await inspectPdfAttachment(attachment.path)
        totalBytes += inspected.byteSize
        if (totalBytes > MAX_SELECTED_ATTACHMENT_BYTES) {
          throw new Error('Selected PDF attachments exceed the 1 GiB import capacity')
        }
      }
    }
  }

  async verifiedPath(candidateId: string, attachmentId: string): Promise<string> {
    const attachment = this.#attachments.get(attachmentId)
    if (attachment?.candidateId !== candidateId) throw new Error('Attachment is unavailable')
    return (await inspectPdfAttachment(attachment.path)).path
  }

  async #readAttachmentPage(
    candidateId: string,
    startOffset: number
  ): Promise<BibliographyImportAttachmentsPage> {
    const source = this.#sources.get(candidateId)
    if (source === undefined) throw new Error('Attachment source is unavailable')
    const attachments: BibliographyImportAttachmentsPage['attachments'] = []
    let offset = startOffset
    while (offset < source.length && attachments.length < BIBLIOGRAPHY_ATTACHMENT_PAGE_SIZE) {
      const rawPath = source[offset]
      offset += 1
      if (rawPath === undefined || rawPath.length === 0 || rawPath.length > 32_768) continue
      try {
        const candidatePath = isAbsolute(rawPath) ? rawPath : resolve(this.baseDirectory, rawPath)
        const inspected = await inspectPdfAttachment(candidatePath)
        const attachmentId = randomUUID()
        this.#attachments.set(attachmentId, {
          candidateId,
          path: inspected.path
        })
        attachments.push({
          attachmentId,
          candidateId,
          fileName: basename(inspected.path),
          byteSize: inspected.byteSize
        })
      } catch (err) {
        this.log.warn(
          {
            event: 'reference.attachment_candidate.rejected',
            err,
            connectorId: this.connectorId,
            candidateId
          },
          'Untrusted bibliography attachment candidate was rejected'
        )
      }
    }
    let nextAttachmentCursor: string | null = null
    if (offset < source.length) {
      nextAttachmentCursor = randomUUID()
      this.#cursors.set(nextAttachmentCursor, { candidateId, offset })
    }
    return bibliographyImportAttachmentsPageSchema.parse({
      attachments,
      nextAttachmentCursor
    })
  }
}

export async function betterBibtexAttachmentPaths(citationKey: string): Promise<string[]> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5_000)
  try {
    const response = await fetch('http://127.0.0.1:23119/better-bibtex/json-rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: randomUUID(),
        method: 'item.attachments',
        params: [citationKey, '*']
      }),
      signal: controller.signal
    })
    if (!response.ok) throw new Error(`Better BibTeX RPC returned ${response.status}`)
    const payload = JSON.parse(await readBoundedResponseText(response, 4 * 1024 * 1024)) as {
      result?: unknown
      error?: unknown
    }
    if (payload.error !== undefined) throw new Error('Better BibTeX RPC returned an error')
    if (!Array.isArray(payload.result)) return []
    return payload.result.flatMap((value) => {
      if (typeof value === 'string') {
        return value.length > 0 && value.length <= 32_768 ? [value] : []
      }
      if (value === null || typeof value !== 'object') return []
      const record = value as Record<string, unknown>
      const path = record.path ?? record.localPath
      return typeof path === 'string' && path.length > 0 && path.length <= 32_768 ? [path] : []
    })
  } finally {
    clearTimeout(timeout)
  }
}

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error('Better BibTeX RPC response exceeds the 4 MiB limit')
  }
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new Error('Better BibTeX RPC response exceeds the 4 MiB limit')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

async function inspectPdfAttachment(path: string): Promise<{ path: string; byteSize: number }> {
  const entry = await lstat(path)
  if (entry.isSymbolicLink() || !entry.isFile()) {
    throw new Error('Attachment must be a regular non-symbolic-link file')
  }
  if (entry.size <= 0 || entry.size > 200 * 1024 * 1024) {
    throw new Error('Attachment size is outside the allowed range')
  }
  if (extname(path).toLocaleLowerCase() !== '.pdf') {
    throw new Error('Only PDF bibliography attachments are supported')
  }
  const canonicalPath = await realpath(path)
  const handle = await open(canonicalPath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const header = Buffer.alloc(5)
    await handle.read(header, 0, 5, 0)
    if (header.toString('ascii') !== '%PDF-') throw new Error('Attachment is not a PDF file')
  } finally {
    await handle.close()
  }
  return { path: canonicalPath, byteSize: entry.size }
}
