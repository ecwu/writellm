import { execFile } from 'node:child_process'
import { renameSync } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
// POSIX rename can replace an empty directory. Use the platform's exclusive
// operation and fail closed on hosts without a trusted system interpreter.
const exclusiveRename = `
import ctypes, os, sys
lib = ctypes.CDLL(None, use_errno=True)
src, dst = map(os.fsencode, sys.argv[1:])
if sys.platform == 'darwin':
    result = lib.renamex_np(src, dst, 4)  # RENAME_EXCL
elif sys.platform == 'linux':
    result = lib.renameat2(-100, src, -100, dst, 1)  # RENAME_NOREPLACE
else:
    sys.exit(1)
if result != 0:
    sys.exit(ctypes.get_errno())
`
export async function publishDirectoryExclusive(
  stage: string,
  destination: string,
  current: () => boolean
): Promise<boolean> {
  if (process.platform === 'win32') {
    if (!current()) return false
    renameSync(stage, destination)
    return true
  }
  const interpreter = await realpath('/usr/bin/python3')
  const info = await lstat(interpreter)
  if (
    !interpreter.startsWith('/usr/bin/') ||
    !info.isFile() ||
    info.uid !== 0 ||
    (info.mode & 0o022) !== 0
  ) {
    throw new Error('Untrusted system interpreter')
  }
  if (!current()) return false
  await execFileAsync(interpreter, ['-I', '-S', '-c', exclusiveRename, stage, destination], {
    env: { LANG: 'C.UTF-8' },
    windowsHide: true,
    maxBuffer: 8192
  })
  return true
}
