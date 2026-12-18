import { publishDirectoryExclusive } from './publish-directory'
import { lstatSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { syncDirectory, writeDurable } from '../storage/durable-sync'

export class V2ExportExistsError extends Error {}

export async function publishV2SourceFolder(
  parent: string,
  files: ReadonlyMap<string, Buffer>,
  current: () => boolean,
  logCleanupError: (err: unknown) => void
): Promise<boolean> {
  if (!isAbsolute(parent)) throw new Error('The export parent must be an absolute path')
  const root = await realpath(parent)
  const destination = join(root, 'manuscript-source')
  ensureAbsent(destination)
  const staging = await mkdtemp(join(root, '.writellm-source-'))
  let published = false
  try {
    const directories = new Set([staging])
    for (const [file, bytes] of files) {
      if (!current()) return false
      const path = join(staging, file)
      const directory = dirname(path)
      if (!directories.has(directory)) {
        await mkdir(directory, { mode: 0o700 })
        directories.add(directory)
      }
      await writeDurable(path, bytes)
    }
    for (const directory of [...directories].reverse()) await syncDirectory(directory)
    if (!current()) return false
    ensureAbsent(destination)
    if (!(await publishDirectoryExclusive(staging, destination, current))) return false
    published = true
    await syncDirectory(root)
    return true
  } finally {
    if (!published) await rm(staging, { recursive: true, force: true }).catch(logCleanupError)
  }
}

function ensureAbsent(destination: string): void {
  if (lstatSync(destination, { throwIfNoEntry: false }) !== undefined)
    throw new V2ExportExistsError('The export destination already exists')
}
