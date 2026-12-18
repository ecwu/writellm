import { createHash } from 'node:crypto'
import { z } from 'zod'
import type {
  V2CompilerIsolationBackend,
  V2CompilerIsolationProfile,
  V2CompilerLog
} from './compiler-backend'
import { requireActive, V2CompileError } from './compiler-error'
import { linuxPodmanBackend } from './compiler-podman'
import type { V2Compiler, V2Output, V2Snapshot } from './types'

export type { V2CompilerIsolationBackend, V2CompilerIsolationProfile } from './compiler-backend'
export { V2CompileError } from './compiler-error'
export {
  runV2CompilerContainer,
  v2CompilerArguments,
  verifyV2CompilerManifest
} from './compiler-podman'

const mib = 1024 * 1024
const maxInput = 48 * mib
const maxPdf = 32 * mib
const maxFiles = 512
const warning = 'Text extends beyond its expected bounds.'
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const position = z.strictObject({
  file: z.string().max(240),
  line: z.number().int().min(1).max(2_000_000),
  page: z.number().int().min(1).max(2_000),
  x: z.number().min(-100_000).max(100_000),
  y: z.number().min(-100_000).max(100_000)
})
const reply = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(false),
    code: z.enum([
      'unavailable',
      'limit',
      'timeout',
      'source',
      'tex',
      'glyph',
      'reference',
      'asset',
      'unstable',
      'output'
    ]),
    line: position.shape.line.optional()
  }),
  z.strictObject({
    ok: z.literal(true),
    pdf: z.string().max(Math.ceil(maxPdf / 3) * 4),
    sha256: digest,
    pages: position.shape.page,
    positions: z.array(position).max(100_000),
    overflow: z.boolean()
  })
])

export function encodeV2CompilerRequest(snapshot: V2Snapshot): Buffer {
  if (!snapshot.files.has('main.tex') || snapshot.files.size > maxFiles) {
    throw new V2CompileError('source')
  }
  let bytes = 0
  const files: [string, string][] = []
  for (const [file, content] of snapshot.files) {
    // The source export inventory is application metadata. TeX never needs it.
    if (file === 'manifest.json') continue
    if (
      file.length > 240 ||
      !file.split('/').every((part) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(part))
    ) {
      throw new V2CompileError('source')
    }
    bytes += content.length
    if (bytes > maxInput) throw new V2CompileError('limit')
    files.push([file, content.toString('base64')])
  }
  return Buffer.from(JSON.stringify(files))
}

export function decodeV2CompilerReply(raw: Buffer, snapshot: V2Snapshot): V2Output {
  let value: unknown
  try {
    value = JSON.parse(raw.toString('utf8'))
    // error-handling: allow owner=editor-v2-compiler reason=untrusted-json-syntax-errors-can-contain-private-output
  } catch {
    throw new V2CompileError('output')
  }
  const result = reply.safeParse(value)
  if (!result.success) throw new V2CompileError('output')
  const data = result.data
  if (!data.ok) throw new V2CompileError(data.code, data.line)
  const pdf = Buffer.from(data.pdf, 'base64')
  if (
    pdf.length > maxPdf ||
    pdf.toString('base64') !== data.pdf ||
    !pdf.subarray(0, 5).equals(Buffer.from('%PDF-')) ||
    createHash('sha256').update(pdf).digest('hex') !== data.sha256 ||
    data.positions.some(
      ({ file, page }) => !file.endsWith('.tex') || !snapshot.files.has(file) || page > data.pages
    )
  ) {
    throw new V2CompileError('output')
  }
  return { pdf, positions: data.positions, warnings: data.overflow ? [warning] : [] }
}

const defaultBackends: readonly V2CompilerIsolationBackend[] = [linuxPodmanBackend]

export function createV2Compiler(
  log?: V2CompilerLog,
  backends: readonly V2CompilerIsolationBackend[] = defaultBackends
): V2Compiler {
  let profile: V2CompilerIsolationProfile | undefined
  let initError: unknown
  try {
    const backend = backends.find(({ platform }) => platform === process.platform)
    if (!backend) throw new V2CompileError('unavailable')
    profile = backend.loadProfile()
  } catch (err) {
    log?.warn({ event: 'editor_v2.compiler.unavailable', err })
    initError = err
  }
  return {
    identity: profile?.identity ?? 'editor-v2:unavailable',
    async compile(snapshot, signal) {
      requireActive(signal)
      if (!profile) throw new V2CompileError('unavailable', undefined, initError)
      const start = Date.now()
      const input = encodeV2CompilerRequest(snapshot)
      log?.info?.({ event: 'editor_v2.compiler.started', fileCount: snapshot.files.size })
      try {
        const output = await profile.run(input, signal, log)
        requireActive(signal)
        const result = decodeV2CompilerReply(output, snapshot)
        log?.info?.({
          event: 'editor_v2.compiler.completed',
          durationMs: Date.now() - start,
          pdfBytes: result.pdf.length
        })
        return result
      } catch (err) {
        log?.warn({ event: 'editor_v2.compiler.failed', err, durationMs: Date.now() - start })
        if (signal.aborted) throw new V2CompileError('cancelled', undefined, err)
        if (err instanceof V2CompileError) throw err
        throw new V2CompileError('output', undefined, err)
      }
    }
  }
}
