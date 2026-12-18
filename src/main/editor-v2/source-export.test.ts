import { mkdirSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { publishDirectoryExclusive } from './publish-directory'
import { publishV2SourceFolder, V2ExportExistsError } from './source-export'

const parents: string[] = []
const files = new Map([
  ['main.tex', Buffer.from('main')],
  ['sections/01-intro.tex', Buffer.from('section')]
])

afterEach(async () => {
  for (const root of parents.splice(0)) await rm(root, { force: true, recursive: true })
})

async function parent() {
  const root = await mkdtemp(join(tmpdir(), 'writellm-source-test-'))
  parents.push(root)
  return root
}

describe('Editor V2 source folder delivery', () => {
  it('refuses to rename over an empty directory at the publication boundary', async () => {
    const root = await parent()
    const staging = join(root, 'staging')
    const destination = join(root, 'published')
    mkdirSync(staging)
    mkdirSync(destination)
    await expect(publishDirectoryExclusive(staging, destination, () => true)).rejects.toThrow()
    expect((await readdir(root)).sort()).toEqual(['published', 'staging'])
  })
  it('removes partial staging when authorization changes during writing', async () => {
    const root = await parent()
    const current = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
    const cleanupError = vi.fn()
    await expect(publishV2SourceFolder(root, files, current, cleanupError)).resolves.toBe(false)
    expect(await readdir(root)).toEqual([])
    expect(cleanupError).not.toHaveBeenCalled()
  })

  it('preserves an empty destination created while the files were staging', async () => {
    const root = await parent()
    const destination = join(root, 'manuscript-source')
    const current = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(true)
    current.mockImplementationOnce(() => {
      mkdirSync(destination)
      return true
    })
    const cleanupError = vi.fn()
    await expect(publishV2SourceFolder(root, files, current, cleanupError)).rejects.toBeInstanceOf(
      V2ExportExistsError
    )
    expect(await readdir(root)).toEqual(['manuscript-source'])
    expect(await readdir(destination)).toEqual([])
    expect(cleanupError).not.toHaveBeenCalled()
  })
})
