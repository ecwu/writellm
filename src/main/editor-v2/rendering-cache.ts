import { app } from 'electron'
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Logger } from 'pino'
import { z } from 'zod'
import { canonicalJson } from '../../shared/canonical-json'
import { sha256 } from '../../shared/hash'
import { writeAtomicFile } from '../storage/atomic-file'
import { inspectV2Pdf, MAX_PDF_BYTES, type RenderedPdf } from './rendering-pdf'
import type { V2Snapshot } from './types'

export const maxCacheEntries = 4
export const maxCacheBytes = 128 * 1024 * 1024
const maxMetadataBytes = 24 * 1024 * 1024
const headerBytes = 36
const filenamePattern = /^[a-f0-9]{64}-[a-f0-9]{64}\.preview$/
const stagingPattern = /^[a-f0-9]{64}-[a-f0-9]{64}\.preview\.[0-9a-f-]{36}\.tmp$/
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const metadataSchema = z.strictObject({
  inputDigest: digest,
  pdfDigest: digest,
  compilerIdentity: z.string().min(1).max(512),
  warnings: z.array(z.string().max(128)).max(4),
  positions: z
    .array(
      z.strictObject({
        file: z.string().max(256),
        line: z.number().int().positive(),
        page: z.number().int().positive(),
        x: z.number(),
        y: z.number()
      })
    )
    .max(250_000)
})
const sourceManifestSchema = z.looseObject({
  toolchain: z.looseObject({ identity: z.string() })
})

export interface CachedV2Pdf {
  pdf: RenderedPdf
  compilerIdentity: string
}

export class V2DiskCache {
  readonly #directory: string
  readonly #log: Pick<Logger, 'error'> | undefined

  constructor(projectId: string, log?: Pick<Logger, 'error'>) {
    this.#directory = join(app.getPath('userData'), 'editor-v2-cache', sha256(projectId))
    this.#log = log
  }

  async read(
    snapshot: V2Snapshot,
    compilerIdentity: string,
    signal: AbortSignal
  ): Promise<CachedV2Pdf | undefined> {
    try {
      const sourceKey = compatibleSourceKey(snapshot)
      const exact = cacheFilename(sourceKey, snapshot.digest, compilerIdentity)
      const degraded = compilerIdentity === 'editor-v2:unavailable'
      const files = await this.#files()
      const candidates = [
        ...files.filter(({ name }) => name === exact),
        ...files.filter(
          ({ name }) => degraded && name !== exact && name.startsWith(`${sourceKey}-`)
        )
      ].slice(0, maxCacheEntries)
      for (const { name } of candidates) {
        signal.throwIfAborted()
        try {
          const bytes = await readCacheFile(join(this.#directory, name))
          const headerLength = bytes.readUInt32BE(0)
          const pdfStart = headerBytes + headerLength
          if (headerLength > maxMetadataBytes || bytes.length <= pdfStart) {
            throw new Error('Invalid cached preview header')
          }
          const metadataBytes = bytes.subarray(headerBytes, pdfStart)
          if (sha256(metadataBytes) !== bytes.subarray(4, headerBytes).toString('hex')) {
            throw new Error('Cached preview metadata failed integrity verification')
          }
          const metadata = metadataSchema.parse(JSON.parse(metadataBytes.toString('utf8')))
          const pdf = bytes.subarray(pdfStart)
          if (
            name !== cacheFilename(sourceKey, metadata.inputDigest, metadata.compilerIdentity) ||
            (!degraded &&
              (metadata.inputDigest !== snapshot.digest ||
                metadata.compilerIdentity !== compilerIdentity)) ||
            sha256(pdf) !== metadata.pdfDigest
          ) {
            throw new Error('Cached preview integrity check failed')
          }
          return {
            pdf: await inspectV2Pdf(
              { pdf, positions: metadata.positions, warnings: metadata.warnings },
              snapshot,
              signal
            ),
            compilerIdentity: metadata.compilerIdentity
          }
        } catch (err) {
          this.#log?.error({ event: 'manuscript.editor_v2.cache.entry_failed', err })
          signal.throwIfAborted()
        }
      }
    } catch (err) {
      this.#log?.error({ event: 'manuscript.editor_v2.cache.read_failed', err })
      signal.throwIfAborted()
    }
    return undefined
  }

  async write(snapshot: V2Snapshot, cached: CachedV2Pdf, signal: AbortSignal): Promise<void> {
    try {
      const { pdf, compilerIdentity } = cached
      const metadata = Buffer.from(
        JSON.stringify({
          inputDigest: snapshot.digest,
          pdfDigest: pdf.pdfDigest,
          compilerIdentity,
          warnings: pdf.warnings,
          positions: pdf.positions
        })
      )
      if (metadata.length > maxMetadataBytes) return
      const header = Buffer.alloc(headerBytes)
      header.writeUInt32BE(metadata.length)
      header.write(sha256(metadata), 4, 'hex')
      const file = cacheFilename(compatibleSourceKey(snapshot), snapshot.digest, compilerIdentity)
      const published = await writeAtomicFile(
        join(this.#directory, file),
        Buffer.concat([header, metadata, pdf.bytes]),
        { shouldRename: () => !signal.aborted }
      )
      if (published) await this.#trim(file)
    } catch (err) {
      this.#log?.error({ event: 'manuscript.editor_v2.cache.write_failed', err })
    }
  }

  async #files() {
    await mkdir(this.#directory, { recursive: true, mode: 0o700 })
    const entries = await readdir(this.#directory, { withFileTypes: true })
    const expires = Date.now() - 24 * 60 * 60 * 1000
    for (const entry of entries) {
      if (!entry.isFile() || !stagingPattern.test(entry.name)) continue
      const path = join(this.#directory, entry.name)
      if ((await stat(path)).mtimeMs < expires) await rm(path, { force: true })
    }
    const files = await Promise.all(
      entries
        .filter((entry) => entry.isFile() && filenamePattern.test(entry.name))
        .map(async ({ name }) => {
          const { mtimeMs, size } = await stat(join(this.#directory, name))
          return { name, mtimeMs, size }
        })
    )
    return files.sort((left, right) => right.mtimeMs - left.mtimeMs)
  }

  async #trim(fresh: string): Promise<void> {
    const files = await this.#files()
    const ordered = [
      ...files.filter(({ name }) => name === fresh),
      ...files.filter(({ name }) => name !== fresh)
    ]
    let bytes = 0
    for (const [index, { name, size }] of ordered.entries()) {
      bytes += size
      if (index >= maxCacheEntries || bytes > maxCacheBytes) {
        await rm(join(this.#directory, name), { force: true })
      }
    }
  }
}

function cacheFilename(sourceKey: string, inputDigest: string, compilerIdentity: string): string {
  return `${sourceKey}-${sha256(JSON.stringify([inputDigest, compilerIdentity]))}.preview`
}

function compatibleSourceKey(snapshot: V2Snapshot): string {
  const files = [...snapshot.files].map(([file, bytes]) => {
    if (file !== 'manifest.json') return [file, sha256(bytes)]
    const manifest = sourceManifestSchema.parse(JSON.parse(bytes.toString('utf8')))
    // Keep every generated manifest field except the availability-dependent compiler identity.
    const { identity: _identity, ...toolchain } = manifest.toolchain
    return [file, sha256(canonicalJson({ ...manifest, toolchain }))]
  })
  files.sort(([left], [right]) => (left ?? '').localeCompare(right ?? ''))
  return sha256(canonicalJson(files))
}

async function readCacheFile(path: string): Promise<Buffer> {
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    if (
      !info.isFile() ||
      info.size <= headerBytes ||
      info.size > MAX_PDF_BYTES + maxMetadataBytes + headerBytes
    ) {
      throw new Error('Invalid cached preview size')
    }
    const bytes = Buffer.alloc(info.size)
    const read = await handle.read(bytes, 0, bytes.length, 0)
    if (read.bytesRead !== bytes.length) throw new Error('Cached preview was truncated')
    return bytes
  } finally {
    await handle.close()
  }
}
