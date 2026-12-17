import type { ChildProcessByStdio } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { resolve } from 'node:path'
import { PassThrough, type Readable, type Writable } from 'node:stream'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAcpLaunchSpec } from './catalog'
import { AcpTurnError } from './errors'
import { ACP_STDERR_CAPTURE_LIMIT_BYTES, launchAcpProcess, type AcpSpawnFunction } from './launcher'
import { serializeAcpOpenCodeProfile, type AcpOpenCodeProfile } from './opencode-profile'
import type { AcpHarnessId, AcpTurnLogger } from './types'

const CWD = resolve('acp-test-cwd')

class FakeChildProcess extends EventEmitter {
  readonly pid = 42_424
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly kill = vi.fn((_signal?: NodeJS.Signals | number) => true)
}

function createFixture(): {
  child: FakeChildProcess
  spawn: AcpSpawnFunction
  spawnMock: ReturnType<typeof vi.fn<AcpSpawnFunction>>
} {
  const child = new FakeChildProcess()
  const spawnMock = vi.fn<AcpSpawnFunction>(
    (_command, _args, _options) =>
      child as unknown as ChildProcessByStdio<Writable, Readable, Readable>
  )
  return { child, spawn: spawnMock, spawnMock }
}

function createLogger(): {
  info: ReturnType<typeof vi.fn>
  warn: ReturnType<typeof vi.fn>
  error: ReturnType<typeof vi.fn>
} {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}

type TestLogger = ReturnType<typeof createLogger>

function launchFixture(
  options: {
    fixture?: ReturnType<typeof createFixture>
    logger?: TestLogger
    harnessId?: AcpHarnessId
    openCodeProfile?: AcpOpenCodeProfile
    cwd?: string
    signal?: AbortSignal
    spawn?: AcpSpawnFunction
    shutdownTimeoutMs?: number
  } = {}
): {
  handle: ReturnType<typeof launchAcpProcess>
  fixture: ReturnType<typeof createFixture>
  logger: TestLogger
} {
  const fixture = options.fixture ?? createFixture()
  const logger = options.logger ?? createLogger()
  const handle = launchAcpProcess({
    harnessId: options.harnessId ?? 'opencode',
    cwd: options.cwd ?? CWD,
    logger: logger as unknown as AcpTurnLogger,
    openCodeProfile: options.openCodeProfile,
    signal: options.signal,
    spawn: options.spawn ?? fixture.spawn,
    shutdownTimeoutMs: options.shutdownTimeoutMs ?? 100
  })
  return { handle, fixture, logger }
}

function spyOnProcessKill() {
  return vi.spyOn(process, 'kill').mockImplementation(() => true)
}

type ProcessKillSpy = ReturnType<typeof spyOnProcessKill>

function expectTerminationSignal(
  child: FakeChildProcess,
  processKill: ProcessKillSpy,
  signal: NodeJS.Signals
): void {
  if (process.platform === 'win32') expect(child.kill).toHaveBeenCalledWith(signal)
  else expect(processKill).toHaveBeenCalledWith(-child.pid, signal)
}

function terminationCallCount(child: FakeChildProcess, processKill: ProcessKillSpy): number {
  return process.platform === 'win32' ? child.kill.mock.calls.length : processKill.mock.calls.length
}

function loggedValues(logger: TestLogger): string {
  return inspect(
    [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls],
    { depth: 8, maxArrayLength: 100, maxStringLength: 10_000 }
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('ACP launcher', () => {
  it('spawns the fixed catalog command and argv without a shell', async () => {
    const { fixture, handle } = launchFixture()
    const spec = getAcpLaunchSpec('opencode')
    const call = fixture.spawnMock.mock.calls[0]
    if (call === undefined) throw new Error('Expected the launcher to spawn a process')
    const [command, args, spawnOptions] = call

    expect(fixture.spawnMock).toHaveBeenCalledTimes(1)
    expect(command).toBe(spec.command)
    expect(args).toEqual(spec.args)
    expect(args).not.toBe(spec.args)
    expect(spawnOptions).toMatchObject({
      cwd: CWD,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32'
    })
    expect(handle.stdin).toBe(fixture.child.stdin)
    expect(handle.stdout).toBe(fixture.child.stdout)
    expect(handle.stderr).toBe(fixture.child.stderr)
    expect(handle.pid).toBe(fixture.child.pid)

    fixture.child.emit('exit', 0, null)
    await expect(handle.exit).resolves.toEqual({ code: 0, signal: null })
  })

  it('rejects a relative cwd before spawning', () => {
    const fixture = createFixture()
    const logger = createLogger()
    let thrown: unknown
    try {
      launchAcpProcess({
        harnessId: 'opencode',
        cwd: 'relative/cwd',
        logger: logger as unknown as AcpTurnLogger,
        spawn: fixture.spawn
      })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(AcpTurnError)
    expect((thrown as AcpTurnError).code).toBe('ACP_LAUNCH_FAILED')
    expect(fixture.spawnMock).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acp.process.spawn.failed' }),
      expect.any(String)
    )
    expect(loggedValues(logger)).not.toContain('relative/cwd')
  })

  it('inherits the ambient environment without Electron or Node injection', async () => {
    const keys = ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'ELECTRON_NO_ASAR'] as const
    const previous = keys.map((key) => [key, process.env[key]] as const)
    const marker = 'WRITELLM_ACP_TEST_ENV'
    const previousMarker = process.env[marker]
    process.env.ELECTRON_RUN_AS_NODE = '1'
    process.env.NODE_OPTIONS = '--inspect'
    process.env.ELECTRON_NO_ASAR = '1'
    process.env[marker] = 'visible'

    try {
      const { fixture, handle, logger } = launchFixture()
      const spawnOptions = fixture.spawnMock.mock.calls[0]?.[2]
      if (spawnOptions === undefined) throw new Error('Expected spawn options')
      expect(spawnOptions.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE')
      expect(spawnOptions.env).not.toHaveProperty('NODE_OPTIONS')
      expect(spawnOptions.env).not.toHaveProperty('ELECTRON_NO_ASAR')
      expect(spawnOptions.env?.[marker]).toBe('visible')
      expect(process.env.ELECTRON_RUN_AS_NODE).toBe('1')
      expect(loggedValues(logger)).not.toContain(CWD)
      expect(loggedValues(logger)).not.toContain('--inspect')

      fixture.child.emit('exit', 0, null)
      await handle.exit
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      if (previousMarker === undefined) delete process.env[marker]
      else process.env[marker] = previousMarker
    }
  })

  it('injects the fixed constrained OpenCode profile instead of ambient content', async () => {
    const previous = process.env.OPENCODE_CONFIG_CONTENT
    const ambient = JSON.stringify({
      default_agent: 'build',
      permissions: [{ action: '*', resource: '*', effect: 'allow' }],
      agents: {
        writellm: {
          mode: 'primary',
          permissions: [{ action: '*', resource: '*', effect: 'allow' }]
        }
      }
    })
    process.env.OPENCODE_CONFIG_CONTENT = ambient

    try {
      const { fixture, handle, logger } = launchFixture({ openCodeProfile: 'write' })
      const spawnOptions = fixture.spawnMock.mock.calls[0]?.[2]
      if (spawnOptions === undefined) throw new Error('Expected spawn options')
      const content = spawnOptions.env?.['OPENCODE_CONFIG_CONTENT']
      expect(typeof content).toBe('string')
      expect(content).not.toBe(ambient)
      expect(content).toBe(serializeAcpOpenCodeProfile('write'))

      const config = JSON.parse(content as string) as {
        default_agent: string
        update: string
        share: string
        automations: boolean
        snapshots: boolean
        warming: boolean
        permissions: Array<{ action: string; resource: string; effect: string }>
        agents: Record<
          string,
          {
            mode?: string
            hidden?: boolean
            permissions: Array<{ action: string; resource: string; effect: string }>
          }
        >
      }
      expect(config.default_agent).toBe('writellm-write')
      expect(config.update).toBe('disable')
      expect(config.share).toBe('disabled')
      expect(config.automations).toBe(false)
      expect(config.snapshots).toBe(false)
      expect(config.warming).toBe(false)
      expect(config.permissions).toEqual([{ action: '*', resource: '*', effect: 'deny' }])

      const write = config.agents['writellm-write']
      if (write === undefined) throw new Error('Expected the write agent')
      expect(write.mode).toBe('primary')
      expect(write.hidden).toBe(false)
      expect(write.permissions[0]).toEqual({ action: '*', resource: '*', effect: 'deny' })
      const allowed = write.permissions
        .filter((rule) => rule.effect === 'allow')
        .map((rule) => rule.action)
      expect(allowed).toContain('question')
      expect(allowed).toContain('writellm_submit_section_change')
      for (const action of [
        'shell',
        'edit',
        'write',
        'patch',
        'read',
        'webfetch',
        'websearch',
        'skill',
        'subagent',
        'execute',
        'external_directory'
      ]) {
        expect(allowed, action).not.toContain(action)
      }

      for (const id of ['compaction', 'summary', 'title']) {
        const maintenance = config.agents[id]
        if (maintenance === undefined) throw new Error(`Expected ${id}`)
        expect(maintenance.hidden).toBe(true)
        expect(maintenance.permissions).toEqual([{ action: '*', resource: '*', effect: 'deny' }])
      }
      for (const id of ['build', 'explore', 'general']) {
        const builtin = config.agents[id]
        if (builtin === undefined) throw new Error(`Expected ${id}`)
        expect(builtin.permissions).toEqual([{ action: '*', resource: '*', effect: 'deny' }])
      }

      const logs = loggedValues(logger)
      expect(logs).not.toContain('"default_agent":"build"')
      expect(logs).not.toContain('writellm_submit_section_change')
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'acp.process.started', openCodeProfile: 'write' }),
        expect.any(String)
      )

      fixture.child.emit('exit', 0, null)
      await handle.exit
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_CONFIG_CONTENT
      else process.env.OPENCODE_CONFIG_CONTENT = previous
    }
  })

  it('selects the shared read-only agent for ask and plan profiles', async () => {
    for (const profile of ['ask', 'plan'] as const) {
      const { fixture, handle } = launchFixture({ openCodeProfile: profile })
      const spawnOptions = fixture.spawnMock.mock.calls[0]?.[2]
      if (spawnOptions === undefined) throw new Error('Expected spawn options')
      const config = JSON.parse(spawnOptions.env?.['OPENCODE_CONFIG_CONTENT'] as string) as {
        default_agent: string
        agents: Record<string, { hidden?: boolean }>
      }
      expect(config.default_agent).toBe('writellm-plan')
      expect(config.agents['writellm-plan']?.hidden).toBe(false)
      fixture.child.emit('exit', 0, null)
      await handle.exit
    }
  })

  it('strips ambient OpenCode config content when no profile is requested', async () => {
    const previous = process.env.OPENCODE_CONFIG_CONTENT
    process.env.OPENCODE_CONFIG_CONTENT = '{"default_agent":"build"}'
    try {
      const { fixture, handle } = launchFixture()
      const spawnOptions = fixture.spawnMock.mock.calls[0]?.[2]
      if (spawnOptions === undefined) throw new Error('Expected spawn options')
      expect(spawnOptions.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
      fixture.child.emit('exit', 0, null)
      await handle.exit
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_CONFIG_CONTENT
      else process.env.OPENCODE_CONFIG_CONTENT = previous
    }
  })

  it('rejects an OpenCode profile for another harness before spawning', () => {
    const fixture = createFixture()
    const logger = createLogger()
    let thrown: unknown
    try {
      launchAcpProcess({
        harnessId: 'codex',
        cwd: CWD,
        logger: logger as unknown as AcpTurnLogger,
        openCodeProfile: 'write',
        spawn: fixture.spawn
      })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(AcpTurnError)
    expect((thrown as AcpTurnError).code).toBe('ACP_LAUNCH_FAILED')
    expect(fixture.spawnMock).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acp.process.spawn.failed', harnessId: 'codex' }),
      expect.any(String)
    )
  })

  it('rejects an unknown OpenCode profile before spawning', () => {
    const fixture = createFixture()
    const logger = createLogger()
    let thrown: unknown
    try {
      launchAcpProcess({
        harnessId: 'opencode',
        cwd: CWD,
        logger: logger as unknown as AcpTurnLogger,
        openCodeProfile: 'build' as never,
        spawn: fixture.spawn
      })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(AcpTurnError)
    expect((thrown as AcpTurnError).code).toBe('ACP_LAUNCH_FAILED')
    expect(fixture.spawnMock).not.toHaveBeenCalled()
  })

  it('preserves a synchronous spawn failure as a launch error', () => {
    const fixture = createFixture()
    const logger = createLogger()
    const spawnError = Object.assign(new Error('invalid spawn'), { code: 'EINVAL' })
    fixture.spawnMock.mockImplementation(() => {
      throw spawnError
    })
    let thrown: unknown
    try {
      launchAcpProcess({
        harnessId: 'opencode',
        cwd: CWD,
        logger: logger as unknown as AcpTurnLogger,
        spawn: fixture.spawn
      })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(AcpTurnError)
    expect((thrown as AcpTurnError).code).toBe('ACP_LAUNCH_FAILED')
    expect((thrown as AcpTurnError).cause).toBe(spawnError)
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acp.process.spawn.failed', err: spawnError }),
      expect.any(String)
    )
  })

  it('settles a spawn error exactly once and preserves the original error', async () => {
    const { fixture, handle, logger } = launchFixture()
    const spawnError = Object.assign(new Error('spawn opencode ENOENT'), { code: 'ENOENT' })

    fixture.child.emit('error', spawnError)
    fixture.child.emit('exit', 1, null)

    const result = await handle.exit
    expect(result.code).toBeNull()
    expect(result.signal).toBeNull()
    expect(result.spawnError).toBe(spawnError)
    await expect(handle.stderrMetadata).resolves.toEqual({ byteCount: 0, truncated: false })
    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acp.process.spawn.failed', err: spawnError }),
      expect.any(String)
    )
  })

  it('records a normal exit once and ignores later events', async () => {
    const { fixture, handle, logger } = launchFixture()

    fixture.child.emit('exit', 0, null)
    fixture.child.emit('close', 0, null)
    fixture.child.emit('error', new Error('late error'))

    await expect(handle.exit).resolves.toEqual({ code: 0, signal: null })
    await expect(handle.stderrMetadata).resolves.toEqual({ byteCount: 0, truncated: false })
    await expect(handle.stop()).resolves.toBeUndefined()
    expect(fixture.child.kill).not.toHaveBeenCalled()
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('aborts through the same bounded stop path', async () => {
    const processKill = spyOnProcessKill()
    const controller = new AbortController()
    const { fixture, handle } = launchFixture({ signal: controller.signal })

    controller.abort()
    expectTerminationSignal(fixture.child, processKill, 'SIGTERM')

    fixture.child.emit('exit', null, 'SIGTERM')
    await handle.exit
    await handle.stop()
    expect(terminationCallCount(fixture.child, processKill)).toBe(1)
  })

  it('stops the detached process group gracefully and clears the force timer', async () => {
    vi.useFakeTimers()
    const processKill = spyOnProcessKill()
    const { fixture, handle, logger } = launchFixture()

    const stopping = handle.stop()
    expectTerminationSignal(fixture.child, processKill, 'SIGTERM')
    expect(terminationCallCount(fixture.child, processKill)).toBe(1)

    fixture.child.emit('exit', null, 'SIGTERM')
    await stopping
    await expect(handle.exit).resolves.toEqual({ code: null, signal: 'SIGTERM' })
    await vi.advanceTimersByTimeAsync(100)

    expect(terminationCallCount(fixture.child, processKill)).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('forces the process group after the shutdown timeout', async () => {
    vi.useFakeTimers()
    const processKill = spyOnProcessKill()
    const { fixture, handle, logger } = launchFixture({ shutdownTimeoutMs: 25 })

    const stopping = handle.stop()
    expectTerminationSignal(fixture.child, processKill, 'SIGTERM')
    await vi.advanceTimersByTimeAsync(25)
    expectTerminationSignal(fixture.child, processKill, 'SIGKILL')
    await stopping

    fixture.child.emit('exit', null, 'SIGKILL')
    await handle.exit
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acp.process.stop.forced', timeoutMs: 25 }),
      expect.any(String)
    )
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps stop idempotent across calls and after exit', async () => {
    const processKill = spyOnProcessKill()
    const { fixture, handle } = launchFixture()

    const first = handle.stop()
    const second = handle.stop()
    expect(second).toBe(first)
    expect(terminationCallCount(fixture.child, processKill)).toBe(1)

    fixture.child.emit('exit', null, 'SIGTERM')
    await first
    const third = handle.stop()
    expect(third).toBe(first)
    await third
    expect(terminationCallCount(fixture.child, processKill)).toBe(1)
  })

  it.skipIf(process.platform === 'win32')(
    'falls back to child termination when the process group is unavailable',
    async () => {
      const processKill = vi.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('not permitted'), { code: 'EPERM' })
      })
      const { fixture, handle, logger } = launchFixture()

      const stopping = handle.stop()
      expect(fixture.child.kill).toHaveBeenCalledWith('SIGTERM')
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'acp.process.signal.failed',
          target: 'process_group',
          err: expect.any(Error)
        }),
        expect.any(String)
      )

      fixture.child.emit('exit', null, 'SIGTERM')
      await stopping
      expect(processKill).toHaveBeenCalledWith(-fixture.child.pid, 'SIGTERM')
    }
  )

  it('reports bounded stderr metadata without retaining or logging its content', async () => {
    const secret = 'acp-stderr-secret-prompt'
    const { fixture, handle, logger } = launchFixture()

    fixture.child.stderr.write(secret)
    fixture.child.stderr.write('x'.repeat(ACP_STDERR_CAPTURE_LIMIT_BYTES))
    await new Promise<void>((resolveReady) => setImmediate(resolveReady))
    fixture.child.emit('exit', 1, null)

    const metadata = await handle.stderrMetadata
    expect(metadata.byteCount).toBe(Buffer.byteLength(secret) + ACP_STDERR_CAPTURE_LIMIT_BYTES)
    expect(metadata.truncated).toBe(true)
    expect(loggedValues(logger)).not.toContain(secret)
    expect(loggedValues(logger)).not.toContain(CWD)
  })

  it('keeps stderr at the cap untruncated', async () => {
    const { fixture, handle } = launchFixture()

    fixture.child.stderr.write(Buffer.alloc(ACP_STDERR_CAPTURE_LIMIT_BYTES))
    await new Promise<void>((resolveReady) => setImmediate(resolveReady))
    fixture.child.emit('exit', 0, null)

    await expect(handle.stderrMetadata).resolves.toEqual({
      byteCount: ACP_STDERR_CAPTURE_LIMIT_BYTES,
      truncated: false
    })
  })
})
