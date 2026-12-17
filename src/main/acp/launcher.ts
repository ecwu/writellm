import {
  spawn,
  type ChildProcessByStdio,
  type SpawnOptionsWithStdioTuple
} from 'node:child_process'
import { isAbsolute } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { getAcpLaunchSpec, type AcpLaunchSpec } from './catalog'
import { acpError } from './errors'
import {
  applyAcpOpenCodeProfileEnvironment,
  isAcpOpenCodeProfile,
  type AcpOpenCodeProfile
} from './opencode-profile'
import type { AcpHarnessId, AcpTurnLogger } from './types'

export const ACP_DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000

/** The launcher never retains stderr content; it only reports this byte budget. */
export const ACP_STDERR_CAPTURE_LIMIT_BYTES = 8 * 1024

const INJECTED_ENVIRONMENT_KEYS = new Set([
  'ELECTRON_NO_ASAR',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'ELECTRON_ENABLE_LOGGING',
  'ELECTRON_ENABLE_STACK_DUMPING',
  'ELECTRON_DEFAULT_ERROR_MODE',
  'ELECTRON_RUN_AS_NODE',
  'NODE_OPTIONS',
  // WriteLLM owns this inline config; an inherited value must never replace it.
  'OPENCODE_CONFIG_CONTENT'
])

export type AcpSpawnFunction = (
  command: string,
  args: readonly string[],
  options: SpawnOptionsWithStdioTuple<'pipe', 'pipe', 'pipe'>
) => ChildProcessByStdio<Writable, Readable, Readable>

export interface LaunchAcpProcessOptions {
  readonly harnessId: AcpHarnessId
  readonly cwd: string
  readonly logger: AcpTurnLogger
  /**
   * Fixed constrained OpenCode native profile. Only OpenCode supports it; every
   * other harness rejects the option instead of silently running unconstrained.
   */
  readonly openCodeProfile?: AcpOpenCodeProfile
  readonly signal?: AbortSignal
  /** Test injection only. The command and arguments always come from the fixed catalog. */
  readonly spawn?: AcpSpawnFunction
  /** Test injection only. */
  readonly shutdownTimeoutMs?: number
}

export interface AcpProcessExitResult {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly spawnError?: Error
}

export interface AcpStderrMetadata {
  readonly byteCount: number
  readonly truncated: boolean
}

export interface AcpProcessHandle {
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  readonly pid: number | undefined
  readonly exit: Promise<AcpProcessExitResult>
  readonly stderrMetadata: Promise<AcpStderrMetadata>
  stop(signal?: NodeJS.Signals): Promise<void>
}

function buildEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue
    if (INJECTED_ENVIRONMENT_KEYS.has(key.toUpperCase())) continue
    environment[key] = value
  }
  return environment
}

function isProcessGone(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ESRCH'
  )
}

function resolveShutdownTimeout(
  value: number | undefined,
  logger: AcpTurnLogger,
  harnessId: AcpHarnessId
): number {
  const timeout = value ?? ACP_DEFAULT_SHUTDOWN_TIMEOUT_MS
  if (!Number.isFinite(timeout) || timeout <= 0) {
    const cause = new Error('ACP shutdown timeout must be a positive finite number')
    logger.error(
      { event: 'acp.process.stop.invalid_timeout', harnessId, err: cause },
      'Rejected invalid ACP shutdown timeout'
    )
    throw acpError('ACP_LAUNCH_FAILED', cause)
  }
  return Math.ceil(timeout)
}

/**
 * Starts one harness process from the fixed catalog. The caller owns protocol I/O on
 * stdin/stdout. stderr is drained only for bounded metadata, never for content.
 */
export function launchAcpProcess(options: LaunchAcpProcessOptions): AcpProcessHandle {
  if (!isAbsolute(options.cwd) || options.cwd.includes('\0')) {
    const cause = new Error('ACP process cwd must be an absolute path without NUL bytes')
    options.logger.error(
      { event: 'acp.process.spawn.failed', harnessId: options.harnessId, err: cause },
      'Rejected non-absolute ACP process cwd'
    )
    throw acpError('ACP_LAUNCH_FAILED', cause)
  }

  const shutdownTimeoutMs = resolveShutdownTimeout(
    options.shutdownTimeoutMs,
    options.logger,
    options.harnessId
  )
  const spec: AcpLaunchSpec = getAcpLaunchSpec(options.harnessId)
  const openCodeProfile = options.openCodeProfile
  if (openCodeProfile !== undefined && !isAcpOpenCodeProfile(openCodeProfile)) {
    const cause = new Error('ACP OpenCode profile must be ask, plan, or write')
    options.logger.error(
      { event: 'acp.process.spawn.failed', harnessId: options.harnessId, err: cause },
      'Rejected unsupported ACP OpenCode profile'
    )
    throw acpError('ACP_LAUNCH_FAILED', cause)
  }
  if (openCodeProfile !== undefined && spec.id !== 'opencode') {
    const cause = new Error('ACP OpenCode profile is only supported by the OpenCode harness')
    options.logger.error(
      { event: 'acp.process.spawn.failed', harnessId: options.harnessId, err: cause },
      'Rejected ACP OpenCode profile for another harness'
    )
    throw acpError('ACP_LAUNCH_FAILED', cause)
  }
  const environment =
    spec.id === 'opencode'
      ? applyAcpOpenCodeProfileEnvironment(buildEnvironment(process.env), openCodeProfile)
      : buildEnvironment(process.env)
  const spawnProcess: AcpSpawnFunction = options.spawn ?? spawn
  const useProcessGroup = process.platform !== 'win32'

  let child: ChildProcessByStdio<Writable, Readable, Readable>
  try {
    child = spawnProcess(spec.command, [...spec.args], {
      cwd: options.cwd,
      env: environment,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: useProcessGroup
    })
  } catch (error) {
    options.logger.error(
      { event: 'acp.process.spawn.failed', harnessId: options.harnessId, err: error },
      'ACP process could not be started'
    )
    throw acpError('ACP_LAUNCH_FAILED', error)
  }

  const exitDeferred = Promise.withResolvers<AcpProcessExitResult>()
  const stderrDeferred = Promise.withResolvers<AcpStderrMetadata>()
  let settled = false
  let stopPromise: Promise<void> | undefined
  let stopResolve: (() => void) | undefined
  let killTimer: NodeJS.Timeout | undefined
  let stderrByteCount = 0
  let stderrTruncated = false

  function onAbort(): void {
    void stop('SIGTERM')
  }

  const removeAbortListener = (): void => {
    options.signal?.removeEventListener('abort', onAbort)
  }

  function settleStop(): void {
    const resolve = stopResolve
    stopResolve = undefined
    resolve?.()
  }

  function signalFailure(
    error: unknown,
    signal: NodeJS.Signals,
    target: 'process_group' | 'child'
  ): void {
    if (isProcessGone(error)) {
      options.logger.info(
        {
          event: 'acp.process.signal.already_gone',
          harnessId: options.harnessId,
          signal,
          target,
          err: error
        },
        'ACP process was already gone'
      )
      return
    }
    options.logger.error(
      {
        event: 'acp.process.signal.failed',
        harnessId: options.harnessId,
        signal,
        target,
        err: error
      },
      'ACP process termination signal failed'
    )
  }

  function terminate(signal: NodeJS.Signals): boolean {
    if (useProcessGroup && child.pid !== undefined && child.pid > 0) {
      try {
        process.kill(-child.pid, signal)
        return true
      } catch (error) {
        signalFailure(error, signal, 'process_group')
      }
    }
    try {
      return child.kill(signal)
    } catch (error) {
      signalFailure(error, signal, 'child')
      return false
    }
  }

  function stop(signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
    if (stopPromise !== undefined) return stopPromise
    const deferred = Promise.withResolvers<void>()
    stopPromise = deferred.promise
    stopResolve = deferred.resolve
    if (settled) {
      settleStop()
      return stopPromise
    }
    options.logger.info(
      { event: 'acp.process.stop.requested', harnessId: options.harnessId, signal },
      'Stopping ACP process'
    )
    const delivered = terminate(signal)
    if (!delivered || signal === 'SIGKILL') {
      settleStop()
      return stopPromise
    }
    const timer = setTimeout(() => {
      killTimer = undefined
      options.logger.warn(
        {
          event: 'acp.process.stop.forced',
          harnessId: options.harnessId,
          timeoutMs: shutdownTimeoutMs
        },
        'Forcing ACP process termination'
      )
      terminate('SIGKILL')
      settleStop()
    }, shutdownTimeoutMs)
    timer.unref?.()
    killTimer = timer
    return stopPromise
  }

  function finalize(result: AcpProcessExitResult): void {
    if (settled) return
    settled = true
    removeAbortListener()
    if (killTimer !== undefined) {
      clearTimeout(killTimer)
      killTimer = undefined
    }
    exitDeferred.resolve(result)
    stderrDeferred.resolve({ byteCount: stderrByteCount, truncated: stderrTruncated })
    settleStop()
    options.logger.info(
      {
        event: 'acp.process.exited',
        harnessId: options.harnessId,
        pid: child.pid,
        code: result.code,
        signal: result.signal,
        stderrByteCount,
        stderrTruncated
      },
      'ACP process exited'
    )
  }

  child.stderr.on('data', (chunk: Buffer | string) => {
    const byteCount = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength
    stderrByteCount += byteCount
    if (stderrByteCount > ACP_STDERR_CAPTURE_LIMIT_BYTES) stderrTruncated = true
  })
  child.stderr.on('error', (error: Error) => {
    options.logger.error(
      { event: 'acp.process.stderr.failed', harnessId: options.harnessId, err: error },
      'ACP process stderr failed'
    )
  })
  child.once('error', (error: Error) => {
    if (settled) return
    options.logger.error(
      { event: 'acp.process.spawn.failed', harnessId: options.harnessId, err: error },
      'ACP process failed'
    )
    finalize({ code: null, signal: null, spawnError: error })
  })
  child.once('exit', (code, signal) => finalize({ code, signal }))
  child.once('close', (code, signal) => finalize({ code, signal }))

  options.logger.info(
    {
      event: 'acp.process.started',
      harnessId: options.harnessId,
      pid: child.pid,
      ...(openCodeProfile === undefined ? {} : { openCodeProfile })
    },
    'ACP process started'
  )

  if (options.signal !== undefined) {
    if (options.signal.aborted) onAbort()
    else options.signal.addEventListener('abort', onAbort, { once: true })
  }

  return {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    pid: child.pid,
    exit: exitDeferred.promise,
    stderrMetadata: stderrDeferred.promise,
    stop
  }
}
