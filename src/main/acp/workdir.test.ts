import { lstat, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { prepareAcpWorkingDirectory } from './workdir'

const roots: string[] = []
const sessionId = '11111111-1111-4111-8111-111111111111'

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('ACP isolated working directory', () => {
  it('creates and reuses an owner-only real directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'writellm-acp-workdir-'))
    roots.push(root)
    const first = await prepareAcpWorkingDirectory(sessionId, root)
    const second = await prepareAcpWorkingDirectory(sessionId, root)

    expect(first).toBe(join(root, sessionId))
    expect(second).toBe(first)
    expect((await lstat(first)).isDirectory()).toBe(true)
    expect((await lstat(first)).mode & 0o777).toBe(0o700)
  })

  it('rejects symlink and non-directory conversation paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'writellm-acp-workdir-'))
    roots.push(root)
    const target = join(root, sessionId)
    await symlink(root, target, 'dir')
    await expect(prepareAcpWorkingDirectory(sessionId, root)).rejects.toThrow('real directory')

    await rm(target)
    await writeFile(target, 'not a directory')
    await expect(prepareAcpWorkingDirectory(sessionId, root)).rejects.toThrow('real directory')
  })
})
