import { constants, watch, type FSWatcher } from 'node:fs'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute } from 'node:path'
import type { Logger } from 'pino'
import { applyImportOutcomes } from '../../shared/bibliography-import'
import {
  BIBLIOGRAPHY_SOURCE_MAX_BYTES,
  type BibliographyImportOutcome,
  type BibliographySnapshot
} from '../../shared/contracts/references'
import type { ParsedReferenceSource } from './reference-import-parser'

interface ActiveSnapshot {
  readonly parsed: ParsedReferenceSource
  readonly snapshot: BibliographySnapshot
}

/** One selected file in one project session. A connector ID alone does not identify a file. */
export class BibliographySource {
  readonly #watcher: FSWatcher
  readonly #partialBindings = new Map<string, string>()
  #debounce?: ReturnType<typeof setTimeout>
  #active?: ActiveSnapshot
  #closed = false

  constructor(
    readonly path: string,
    readonly projectSessionId: string,
    connectorId: string,
    log: Pick<Logger, 'error'>,
    refresh: () => Promise<void>
  ) {
    const expectedName = basename(path)
    this.#watcher = watch(dirname(path), { persistent: false }, (event, filename) => {
      if (this.#closed || !shouldRefreshBibliographyWatch(event, filename, expectedName)) return
      clearTimeout(this.#debounce)
      this.#debounce = setTimeout(() => {
        void refresh().catch((err) => {
          log.error(
            { event: 'reference.connector_watch.refresh_failed', err, connectorId },
            'Watched bibliography could not be refreshed'
          )
        })
      }, 300)
    })
    this.#watcher.on('error', (err) => {
      log.error(
        { event: 'reference.connector_watch.failed', err, connectorId },
        'Bibliography connector watcher failed'
      )
    })
  }

  get active(): ActiveSnapshot | undefined {
    return this.#active
  }

  publish(parsed: ParsedReferenceSource, snapshot: BibliographySnapshot): void {
    // Metadata can be bound before all PDFs succeed. A refresh must keep the same binding retryable.
    if (this.#partialBindings.size > 0) {
      const previous = new Map(this.#partialBindings)
      this.#partialBindings.clear()
      for (const candidate of snapshot.candidates) {
        const id = previous.get(candidate.candidateId)
        if (id !== undefined && id === candidate.alreadyImportedReferenceId) {
          this.#partialBindings.set(candidate.candidateId, id)
          candidate.alreadyImportedReferenceId = null
        }
      }
    }
    this.#active = { parsed, snapshot }
  }

  recordImport(fingerprint: string, outcomes: BibliographyImportOutcome[]): void {
    const active = this.#active
    if (active?.parsed.sourceFingerprint !== fingerprint) return
    for (const { candidateId, referenceId, state } of outcomes) {
      if (referenceId === null) continue
      if (state === 'partial') this.#partialBindings.set(candidateId, referenceId)
      else this.#partialBindings.delete(candidateId)
    }
    this.#active = {
      parsed: active.parsed,
      snapshot: applyImportOutcomes(active.snapshot, outcomes)
    }
  }

  close(): void {
    this.#closed = true
    clearTimeout(this.#debounce)
    this.#watcher.close()
    this.#active = undefined
    this.#partialBindings.clear()
  }
}

export function shouldRefreshBibliographyWatch(
  event: string,
  filename: string | Buffer | null,
  expectedName: string
): boolean {
  return (event === 'change' || event === 'rename') && filename?.toString() === expectedName
}

export async function inspectSelectedSource(selectedPath: string): Promise<{
  path: string
  format: 'better-csl-json' | 'bibtex'
}> {
  if (!isAbsolute(selectedPath)) throw new Error('Bibliography source must be an absolute path')
  const selectedStat = await lstat(selectedPath)
  if (selectedStat.isSymbolicLink() || !selectedStat.isFile()) {
    throw new Error('Bibliography source must be a regular non-symbolic-link file')
  }
  if (selectedStat.size <= 0 || selectedStat.size > BIBLIOGRAPHY_SOURCE_MAX_BYTES) {
    throw new Error('Bibliography source size is outside the allowed range')
  }
  const canonicalPath = await realpath(selectedPath)
  const extension = extname(selectedPath).toLocaleLowerCase()
  const format = extension === '.json' ? 'better-csl-json' : extension === '.bib' ? 'bibtex' : null
  if (format === null) throw new Error('Bibliography source extension is unsupported')
  return { path: canonicalPath, format }
}

export async function readStableSource(sourcePath: string): Promise<string> {
  const first = await stat(sourcePath)
  await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 75))
  const second = await stat(sourcePath)
  if (first.size !== second.size || first.mtimeMs !== second.mtimeMs) {
    throw new Error('Bibliography source is still changing')
  }
  if (second.size <= 0 || second.size > BIBLIOGRAPHY_SOURCE_MAX_BYTES) {
    throw new Error('Bibliography source size is outside the allowed range')
  }
  const handle = await open(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size !== second.size) {
      throw new Error('Bibliography source identity changed before reading')
    }
    const source = await handle.readFile('utf8')
    const after = await handle.stat()
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      throw new Error('Bibliography source changed while reading')
    }
    return source
  } finally {
    await handle.close()
  }
}
