import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import {
  createV2Compiler,
  decodeV2CompilerReply,
  encodeV2CompilerRequest,
  runV2CompilerContainer,
  type V2CompilerIsolationBackend,
  v2CompilerArguments,
  verifyV2CompilerManifest
} from './compiler'
import type { V2Snapshot } from './types'

const image = `sha256:${'a'.repeat(64)}`
const manifest = {
  files: {
    'runner.py': '0'.repeat(64),
    tectonic: '1'.repeat(64),
    'bundle.zip': '2'.repeat(64),
    'fonts.conf': '3'.repeat(64)
  },
  protocol: 1,
  engine: 'tectonic@0.17.0',
  profile: 'ctexart-fandol-v1',
  arch: 'x64',
  image
} as const
const section = 'sections/0001.tex'
const files = new Map([
  ['main.tex', Buffer.from('main')],
  ['manifest.json', Buffer.from('private export inventory')],
  ['references.tex', Buffer.from('references')],
  ['figures/01.png', Buffer.from([1, 2, 3])],
  [section, Buffer.from('section')]
])
const snapshot: V2Snapshot = { files, digest: 'digest', map: [], sections: [] }
const pdf = Buffer.from('%PDF-1.7\n%%EOF\n')
const result = {
  ok: true,
  pdf: pdf.toString('base64'),
  sha256: createHash('sha256').update(pdf).digest('hex'),
  pages: 1,
  positions: [{ file: section, page: 1, line: 1, x: 10, y: 20 }],
  overflow: true
}

const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value))
vi.mock('node:child_process', { spy: true })

class MockChild extends EventEmitter {
  pid = 12345
  stdin = new PassThrough()
  stdout = new PassThrough()
  unref = vi.fn()
}

describe('Editor V2 compiler boundary', () => {
  it('pins the signed image, engine release, architecture and profile', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const key = Buffer.from(publicKey.export({ format: 'pem', type: 'spki' }))
    const bytes = json(manifest)
    const signature = sign(null, bytes, privateKey)
    expect(verifyV2CompilerManifest(bytes, signature, key)).toEqual(manifest)
    expect(() =>
      verifyV2CompilerManifest(
        json({ ...manifest, image: image.replaceAll('a', 'b') }),
        signature,
        key
      )
    ).toThrow('unavailable')
    const changed = json({ ...manifest, engine: 'tectonic@0.18.0' })
    expect(() => verifyV2CompilerManifest(changed, sign(null, changed, privateKey), key)).toThrow(
      'unavailable'
    )
  })

  it('passes section, reference and figure inputs and excludes the source export inventory', () => {
    const encoded = JSON.parse(encodeV2CompilerRequest(snapshot).toString('utf8'))
    expect(encoded).toEqual(
      [...files]
        .filter(([name]) => name !== 'manifest.json')
        .map(([name, value]) => [name, value.toString('base64')])
    )
  })

  it.each([
    '../outside.tex',
    '/root/secret.tex',
    'sections\\outside.tex',
    'sections/../main.tex',
    'sections//0002.tex'
  ])('rejects unsafe input path %s', (path) => {
    expect(() =>
      encodeV2CompilerRequest({ ...snapshot, files: new Map([...files, [path, Buffer.alloc(0)]]) })
    ).toThrow('invalid manuscript files')
  })

  it('rejects requests over the compiler input cap', () => {
    expect(() =>
      encodeV2CompilerRequest({
        ...snapshot,
        files: new Map([['main.tex', Buffer.alloc(48 * 1024 * 1024 + 1)]])
      })
    ).toThrow('compilation limit')
  })

  it('requests a local networkless, read-only container and bounds memory, processes and lifetime', () => {
    const args = v2CompilerArguments('writellm-tex-run', manifest)
    expect(args).toContain('--remote=false')
    expect(args).toContain('--pull=never')
    expect(args).toContain('--network=none')
    expect(args).toContain('--read-only')
    expect(args).toContain('--memory=768m')
    expect(args).toContain('--memory-swap=768m')
    expect(args).toContain('--pids-limit=16')
    expect(args).toContain('--timeout=25')
    expect(args.some((arg) => arg.includes('nr_inodes=2048'))).toBe(true)
    expect(args.some((arg) => arg.startsWith('--volume'))).toBe(false)
    expect(args.slice(-5)).toEqual([image, ...Object.values(manifest.files)])
  })

  it('accepts only authenticated PDF bytes and inventoried locations', () => {
    expect(decodeV2CompilerReply(json(result), snapshot)).toEqual({
      pdf,
      positions: result.positions,
      warnings: ['Text extends beyond its expected bounds.']
    })
    expect(() =>
      decodeV2CompilerReply(json({ ...result, sha256: '0'.repeat(64) }), snapshot)
    ).toThrow('invalid output')
    expect(() =>
      decodeV2CompilerReply(
        json({ ...result, positions: [{ ...result.positions[0], file: '/private/foo.tex' }] }),
        snapshot
      )
    ).toThrow('invalid output')
    expect(() =>
      decodeV2CompilerReply(
        json({ ...result, positions: [{ ...result.positions[0], page: 2 }] }),
        snapshot
      )
    ).toThrow('invalid output')
  })

  it('returns structured errors without exposing raw output', () => {
    expect(() =>
      decodeV2CompilerReply(json({ ok: false, code: 'tex', line: 17 }), snapshot)
    ).toThrow(expect.objectContaining({ code: 'tex', line: 17 }))
    expect(() => decodeV2CompilerReply(Buffer.from('SECRET'), snapshot)).toThrow('invalid output')
  })

  it('rejects cancellation before any provisioning or compilation can be used', async () => {
    const compiler = createV2Compiler()
    await expect(compiler.compile(snapshot, AbortSignal.abort())).rejects.toMatchObject({
      code: 'cancelled'
    })
  })

  it('uses the verified profile for the host and retains shared protocol checks', async () => {
    const wrongPlatform: V2CompilerIsolationBackend = {
      platform: process.platform === 'linux' ? 'win32' : 'linux',
      loadProfile: vi.fn()
    }
    const run = vi.fn().mockResolvedValue(json(result))
    const compiler = createV2Compiler(undefined, [
      wrongPlatform,
      {
        platform: process.platform,
        loadProfile: () => ({ identity: 'test-profile', run })
      }
    ])
    const signal = new AbortController().signal
    expect(compiler.identity).toBe('test-profile')
    await expect(compiler.compile(snapshot, signal)).resolves.toMatchObject({ pdf })
    expect(run).toHaveBeenCalledWith(encodeV2CompilerRequest(snapshot), signal, undefined)
    expect(wrongPlatform.loadProfile).not.toHaveBeenCalled()
    run.mockResolvedValueOnce(json({ ...result, sha256: '0'.repeat(64) }))
    await expect(compiler.compile(snapshot, signal)).rejects.toMatchObject({ code: 'output' })
  })

  it('stops a running launcher, drops late output and removes its named container', async () => {
    const active = new MockChild()
    const cleanup = new MockChild()
    const mockSpawn = vi.mocked(spawn)
    mockSpawn.mockReturnValueOnce(active as unknown as ReturnType<typeof spawn>)
    mockSpawn.mockImplementationOnce(() => {
      queueMicrotask(() => cleanup.emit('close', 0))
      return cleanup as unknown as ReturnType<typeof spawn>
    })
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      queueMicrotask(() => active.emit('close', null))
      return true
    })
    try {
      const controller = new AbortController()
      const name = 'writellm-tex-cancel-test'
      const run = runV2CompilerContainer(
        name,
        manifest,
        {},
        Buffer.from('snapshot'),
        controller.signal
      )
      controller.abort()
      active.stdout.write(json(result))
      await expect(run).rejects.toMatchObject({ code: 'cancelled' })
      expect(mockSpawn.mock.calls[0]?.[2]).toMatchObject({ detached: true })
      expect(kill).toHaveBeenCalledWith(-active.pid, 'SIGKILL')
      expect(mockSpawn.mock.calls[1]?.[1]).toEqual([
        '--remote=false',
        'rm',
        '--force',
        '--ignore',
        name
      ])
    } finally {
      kill.mockRestore()
      mockSpawn.mockReset()
    }
  })

  it('removes the container even if the cancelled launcher never closes its pipes', async () => {
    vi.useFakeTimers()
    const active = new MockChild()
    const cleanup = new MockChild()
    const mockSpawn = vi.mocked(spawn)
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    mockSpawn.mockReturnValueOnce(active as unknown as ReturnType<typeof spawn>)
    mockSpawn.mockImplementationOnce(() => {
      queueMicrotask(() => cleanup.emit('close', 0))
      return cleanup as unknown as ReturnType<typeof spawn>
    })
    try {
      const controller = new AbortController()
      const run = runV2CompilerContainer(
        'writellm-tex-stuck-test',
        manifest,
        {},
        Buffer.from('snapshot'),
        controller.signal
      )
      controller.abort()
      const cancelled = expect(run).rejects.toMatchObject({ code: 'cancelled' })
      await vi.advanceTimersByTimeAsync(1_000)
      await cancelled
      expect(active.stdout.destroyed).toBe(true)
      expect(active.unref).toHaveBeenCalledOnce()
      expect(mockSpawn).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
      kill.mockRestore()
      mockSpawn.mockReset()
    }
  })

  it.runIf(process.platform !== 'linux')(
    'fails closed on hosts without the Linux isolation backend',
    async () => {
      const compiler = createV2Compiler()
      expect(compiler.identity).toBe(createV2Compiler().identity)
      await expect(compiler.compile(snapshot, new AbortController().signal)).rejects.toMatchObject({
        code: 'unavailable'
      })
    }
  )
})
