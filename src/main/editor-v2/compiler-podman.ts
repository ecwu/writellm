import { spawn } from 'node:child_process'
import { createPublicKey, randomUUID, verify } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { V2CompilerIsolationBackend, V2CompilerLog } from './compiler-backend'
import { requireActive, V2CompileError } from './compiler-error'
import { terminateProcessTree } from './process-tree'

const podman = '/usr/bin/podman'
const provision = '/usr/share/writellm/editor-v2'
const maxReply = 60 * 1024 * 1024
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const pin = z.strictObject({
  protocol: z.literal(1),
  engine: z.literal('tectonic@0.17.0'),
  profile: z.literal('ctexart-fandol-v1'),
  arch: z.enum(['x64', 'arm64']),
  image: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  files: z.strictObject({
    'runner.py': digest,
    tectonic: digest,
    'bundle.zip': digest,
    'fonts.conf': digest
  })
})

// Verify the actual read-only files before the isolated Python runner receives
// the manuscript. A matching image ID alone does not detect disk corruption.
const verifiedEntrypoint = [
  '/usr/local/bin/python3',
  '-I',
  '-c',
  [
    'import hashlib, json, os, runpy, stat, sys',
    'try:',
    '  for name, digest in zip(("runner.py", "tectonic", "bundle.zip", "fonts.conf"), sys.argv[1:], strict=True):',
    '    fd = os.open("/compiler/" + name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)',
    '    with os.fdopen(fd, "rb") as stream:',
    '      info = os.fstat(stream.fileno())',
    '      if not stat.S_ISREG(info.st_mode) or info.st_size > 512 * 1024 * 1024 or hashlib.file_digest(stream, "sha256").hexdigest() != digest:',
    '        raise ValueError("Invalid compiler resource")',
    'except (OSError, ValueError):',
    '  print(json.dumps({"ok": False, "code": "unavailable"}))',
    '  sys.exit(0)',
    'runpy.run_path("/compiler/runner.py", run_name="__main__")'
  ].join('\n')
]

export function verifyV2CompilerManifest(bytes: Buffer, signature: Buffer, pem: Buffer) {
  const key = createPublicKey(pem)
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    signature.length !== 64 ||
    !verify(null, bytes, key, signature)
  ) {
    throw new V2CompileError('unavailable')
  }
  const parsed = pin.safeParse(JSON.parse(bytes.toString('utf8')))
  if (!parsed.success) throw new V2CompileError('unavailable')
  return parsed.data
}

// The administrator installs the trust root and configuration. User-writable
// components, links, and nonregular files cannot act as provisioning inputs.
function assertSystemPath(path: string, directory = false): void {
  const info = lstatSync(path)
  if (
    info.uid !== 0 ||
    (info.mode & 0o022) !== 0 ||
    (directory ? !info.isDirectory() : !info.isFile()) ||
    realpathSync(path) !== path
  ) {
    throw new V2CompileError('unavailable')
  }
  if (path !== '/') assertSystemPath(dirname(path), true)
}

function systemFile(name: string, limit: number): Buffer {
  const path = join(provision, name)
  assertSystemPath(path)
  if (lstatSync(path).size > limit) throw new V2CompileError('unavailable')
  return readFileSync(path)
}

export function v2CompilerArguments(name: string, resource: z.infer<typeof pin>): string[] {
  return [
    '--remote=false',
    'run',
    '--name',
    name,
    '--rm',
    '--pull=never',
    '--interactive',
    '--network=none',
    '--pid=private',
    '--ipc=none',
    '--cgroupns=private',
    '--read-only',
    '--read-only-tmpfs=false',
    '--image-volume=ignore',
    '--http-proxy=false',
    '--no-hosts',
    '--dns=none',
    '--hostname=writellm-tex',
    '--log-driver=none',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user=65532:65532',
    '--memory=768m',
    '--memory-swap=768m',
    '--pids-limit=16',
    '--timeout=25',
    '--tmpfs=/work:rw,noexec,nosuid,nodev,size=160m,nr_inodes=2048,uid=65532,gid=65532,mode=0700',
    '--hooks-dir',
    join(provision, 'hooks'),
    `--entrypoint=${JSON.stringify(verifiedEntrypoint)}`,
    resource.image,
    resource.files['runner.py'],
    resource.files.tectonic,
    resource.files['bundle.zip'],
    resource.files['fonts.conf']
  ]
}

async function runPodman(
  args: string[],
  env: NodeJS.ProcessEnv,
  input: Buffer,
  timeout: number,
  signal: AbortSignal,
  limit: number,
  log?: V2CompilerLog
): Promise<Buffer> {
  requireActive(signal)
  return await new Promise<Buffer>((resolve, reject) => {
    const child = spawn(podman, args, {
      env,
      cwd: '/',
      stdio: ['pipe', 'pipe', 'ignore'],
      detached: true
    })
    const chunks: Buffer[] = []
    let size = 0
    let failure: V2CompileError | undefined
    let closeDeadline: NodeJS.Timeout | undefined
    const stop = (err: V2CompileError): void => {
      if (failure) return
      failure = err
      closeDeadline = setTimeout(() => {
        child.stdin.destroy()
        child.stdout.destroy()
        child.unref()
        signal.removeEventListener('abort', cancel)
        reject(err)
      }, 1_000)
      clearTimeout(timer)
      if (child.pid !== undefined) {
        void terminateProcessTree(child.pid, 'linux').catch((err) => {
          log?.warn({ event: 'editor_v2.compiler.process_cleanup_failed', err })
          child.kill('SIGKILL')
        })
      }
    }
    const cancel = (): void => stop(new V2CompileError('cancelled'))
    const timer = setTimeout(() => stop(new V2CompileError('timeout')), timeout)
    signal.addEventListener('abort', cancel, { once: true })
    child.on('error', (err) => stop(new V2CompileError('unavailable', undefined, err)))
    child.stdin.on('error', (err) => {
      // A runner can reject its isolation before reading stdin. Its exit status
      // or structured reply determines the result in that case.
      log?.warn({ event: 'editor_v2.compiler.stdin_closed', err })
    })
    child.stdout.on('data', (chunk: Buffer) => {
      if (failure) return
      size += chunk.length
      if (size > limit) stop(new V2CompileError('limit'))
      else chunks.push(chunk)
    })
    child.once('close', (status) => {
      clearTimeout(timer)
      clearTimeout(closeDeadline)
      signal.removeEventListener('abort', cancel)
      if (failure) reject(failure)
      else if (status !== 0) reject(new V2CompileError(status === 137 ? 'limit' : 'unavailable'))
      else resolve(Buffer.concat(chunks, size))
    })
    child.stdin.end(input)
    if (signal.aborted) cancel()
  })
}

export async function runV2CompilerContainer(
  name: string,
  resource: z.infer<typeof pin>,
  env: NodeJS.ProcessEnv,
  input: Buffer,
  signal: AbortSignal,
  log?: V2CompilerLog
): Promise<Buffer> {
  requireActive(signal)
  let outcome: { output: Buffer } | { err: unknown }
  try {
    outcome = {
      output: await runPodman(
        v2CompilerArguments(name, resource),
        env,
        input,
        30_000,
        signal,
        maxReply,
        log
      )
    }
  } catch (err) {
    log?.warn({ event: 'editor_v2.compiler.launch_failed', err })
    outcome = { err }
  }
  // The container also has an independent runtime deadline. Explicit
  // removal handles cancellation and launcher failure before that deadline.
  try {
    await runPodman(
      ['--remote=false', 'rm', '--force', '--ignore', name],
      env,
      Buffer.alloc(0),
      5_000,
      new AbortController().signal,
      4096,
      log
    )
  } catch (err) {
    log?.warn({ event: 'editor_v2.compiler.cleanup_failed', err })
    if ('output' in outcome) throw err
  }
  if ('err' in outcome) throw outcome.err
  requireActive(signal)
  return outcome.output
}

export const linuxPodmanBackend: V2CompilerIsolationBackend = {
  platform: 'linux',
  loadProfile() {
    const uid = process.getuid?.()
    if (!uid || (process.arch !== 'x64' && process.arch !== 'arm64')) {
      throw new V2CompileError('unavailable')
    }
    assertSystemPath(podman)
    assertSystemPath(join(provision, 'containers.conf'))
    assertSystemPath(join(provision, 'hooks'), true)
    const manifest = verifyV2CompilerManifest(
      systemFile('manifest.json', 4096),
      systemFile('manifest.sig', 64),
      systemFile('release.pub', 1024)
    )
    if (manifest.arch !== process.arch) throw new V2CompileError('unavailable')
    const env = {
      PATH: '/usr/bin:/bin',
      HOME: homedir(),
      XDG_RUNTIME_DIR: `/run/user/${uid}`,
      CONTAINERS_CONF: join(provision, 'containers.conf'),
      DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${uid}/bus`,
      LANG: 'C.UTF-8'
    }
    return {
      identity: `${manifest.engine}:${manifest.profile}:${manifest.image}:${manifest.files['bundle.zip']}`,
      run(input, signal, log) {
        return runV2CompilerContainer(
          `writellm-tex-${randomUUID()}`,
          manifest,
          env,
          input,
          signal,
          log
        )
      }
    }
  }
}
