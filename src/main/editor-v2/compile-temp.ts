import { lstat, opendir, realpath, rmdir, unlink } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { Logger } from 'pino'
import { type ProjectFilesystem, ProjectFilesystemError } from '../project/project-filesystem'
import { PROJECT_TEMP_DIRECTORY } from '../project/project-paths'

const maxTempEntries = 512
const maxCleanupEntries = 4_096
const maxDepth = 16

async function assertLocalDirectory(path: string, device: number): Promise<void> {
  const info = await lstat(path)
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.dev !== device ||
    relative(path, await realpath(path)) !== ''
  ) {
    throw new Error('Compiler staging directory is unsafe')
  }
}

async function removeCompilerDirectory(
  path: string,
  device: number,
  depth: number,
  visit: () => void
): Promise<void> {
  if (depth > maxDepth) throw new Error('Compiler staging depth exceeded cleanup limit')
  await assertLocalDirectory(path, device)
  for await (const entry of await opendir(path, { bufferSize: 16 })) {
    visit()
    const child = join(path, entry.name)
    const info = await lstat(child)
    if (info.isSymbolicLink() || info.isFile()) await unlink(child)
    else if (info.isDirectory()) await removeCompilerDirectory(child, device, depth + 1, visit)
  }
  await assertLocalDirectory(path, device)
  await rmdir(path)
}

/** Call once after acquiring the project write lock and before starting project services. */
export async function cleanupProjectCompilerTemp(
  filesystem: ProjectFilesystem,
  log: Pick<Logger, 'warn'>
): Promise<void> {
  const warn = (err: unknown): void => {
    log.warn({
      subsystem: 'project',
      component: 'editor-v2-compiler',
      event: 'editor_v2.compiler.temp_cleanup_failed',
      err
    })
  }
  try {
    const path = await filesystem.assertExistingDirectory(PROJECT_TEMP_DIRECTORY)
    const { dev } = await lstat(filesystem.canonicalRoot)
    await assertLocalDirectory(path, dev)
    let remaining = maxCleanupEntries
    const visit = (): void => {
      if (remaining === 0) throw new Error('Compiler staging entry count exceeded cleanup limit')
      remaining -= 1
    }
    let scanned = 0
    for await (const entry of await opendir(path, { bufferSize: 16 })) {
      if (++scanned > maxTempEntries || remaining === 0) break
      if (!entry.name.startsWith('editor-v2') || !entry.isDirectory()) continue
      try {
        await removeCompilerDirectory(join(path, entry.name), dev, 0, visit)
      } catch (err) {
        warn(err)
      }
    }
  } catch (err) {
    if (err instanceof ProjectFilesystemError && err.code === 'path_missing') return
    warn(err)
  }
}
