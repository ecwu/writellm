import { chmod, lstat, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { agentSessionIdSchema } from '../../shared/contracts/agent'

/** Main-owned root for isolated, stable per-conversation ACP working directories. */
export function defaultAcpWorkRoot(): string {
  return join(tmpdir(), 'writellm-acp')
}

/**
 * Creates only a stable empty-by-default harness cwd. Main never reads its
 * contents. Symlinks and non-directories are rejected rather than followed.
 */
export async function prepareAcpWorkingDirectory(
  agentSessionId: string,
  workRoot = defaultAcpWorkRoot()
): Promise<string> {
  const id = agentSessionIdSchema.parse(agentSessionId)
  if (!isAbsolute(workRoot) || workRoot.includes('\0')) {
    throw new TypeError('ACP work root must be an absolute path without NUL bytes')
  }
  await mkdir(workRoot, { recursive: true, mode: 0o700 })
  const rootInfo = await lstat(workRoot)
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error('ACP work root must be a real directory')
  }
  await chmod(workRoot, 0o700)

  const directory = join(workRoot, id)
  try {
    await mkdir(directory, { mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const info = await lstat(directory)
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error('ACP conversation working directory must be a real directory')
  }
  await chmod(directory, 0o700)
  return directory
}
