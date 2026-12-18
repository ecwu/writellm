import { execFile } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { terminateProcessTree } from './process-tree'

vi.mock('node:child_process', { spy: true })

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('compiler process tree cleanup', () => {
  it('runs taskkill only by its absolute system path, with a bounded wait', async () => {
    vi.stubEnv('SystemRoot', 'D:\\Windows')
    const run = vi.mocked(execFile).mockImplementationOnce((...args: unknown[]) => {
      const done = args[3] as (err: Error | null) => void
      done(null)
      return {} as ReturnType<typeof execFile>
    })
    await terminateProcessTree(321, 'win32')
    expect(run).toHaveBeenCalledWith(
      'D:\\Windows\\System32\\taskkill.exe',
      ['/pid', '321', '/T', '/F'],
      { windowsHide: true, timeout: 5_000, maxBuffer: 8_192 },
      expect.any(Function)
    )
  })

  it.each([undefined, 'Windows', 'C:Windows', '\\Windows', '\\\\server\\share'])(
    'rejects a missing or unsafe Windows system root (%s)',
    async (root) => {
      vi.mocked(execFile).mockClear()
      vi.stubEnv('SystemRoot', root)
      await expect(terminateProcessTree(321, 'win32')).rejects.toThrow('system directory')
      expect(execFile).not.toHaveBeenCalled()
    }
  )

  it.each(['linux', 'darwin'] as const)(
    'uses the detached process group on %s',
    async (platform) => {
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
      await terminateProcessTree(321, platform)
      expect(kill).toHaveBeenCalledWith(-321, 'SIGKILL')
    }
  )

  it('accepts an exited POSIX group and propagates other termination errors', async () => {
    const missing = Object.assign(new Error('Process group has exited'), { code: 'ESRCH' })
    const denied = Object.assign(new Error('Permission denied'), { code: 'EPERM' })
    vi.spyOn(process, 'kill')
      .mockImplementationOnce(() => {
        throw missing
      })
      .mockImplementationOnce(() => {
        throw denied
      })
    await expect(terminateProcessTree(321, 'linux')).resolves.toBeUndefined()
    await expect(terminateProcessTree(321, 'linux')).rejects.toBe(denied)
  })

  it.each([0, 1, -1, 1.5, 0x8000_0000])('rejects an invalid process ID (%s)', async (pid) => {
    const kill = vi.spyOn(process, 'kill')
    await expect(terminateProcessTree(pid, 'linux')).rejects.toThrow('Invalid process ID')
    expect(kill).not.toHaveBeenCalled()
  })
})
