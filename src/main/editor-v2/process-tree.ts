import { execFile } from 'node:child_process'
import { win32 } from 'node:path'

/** The POSIX child must be launched detached so its PID names a private process group. */
export async function terminateProcessTree(pid: number, platform: NodeJS.Platform): Promise<void> {
  // POSIX reserves -1 for broadcasting to processes outside a private group.
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid > 0x7fff_ffff) {
    throw new RangeError('Invalid process ID')
  }
  if (platform === 'win32') {
    const root = process.env.SystemRoot
    // Require a drive-qualified system directory. A rooted path without a
    // drive, a UNC path, or a relative path can resolve outside the system.
    if (!root || !/^[a-z]:[\\/]/i.test(root) || root.includes('\0')) {
      throw new Error('Windows system directory is unavailable')
    }
    const taskkill = win32.join(root, 'System32', 'taskkill.exe')
    await new Promise<void>((resolve, reject) => {
      execFile(
        taskkill,
        ['/pid', String(pid), '/T', '/F'],
        { windowsHide: true, timeout: 5_000, maxBuffer: 8_192 },
        (err) => (err ? reject(err) : resolve())
      )
    })
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (err) {
    // An exited process group already satisfies the cleanup request.
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err
  }
}
