import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectFilesystem } from '../project/project-filesystem'
import { cleanupProjectCompilerTemp } from './compile-temp'

describe('Editor V2 compile staging recovery', () => {
  let fixture: string
  let project: string
  let staging: string
  let outside: string
  const warn = vi.fn()

  beforeEach(async () => {
    fixture = await mkdtemp(join(tmpdir(), 'writellm-compile-cleanup-'))
    project = join(await realpath(fixture), 'project')
    staging = join(project, '.writellm', 'temp')
    outside = join(fixture, 'outside')
    await mkdir(staging, { recursive: true })
    await mkdir(outside)
    await writeFile(join(outside, 'keep.tex'), 'outside')
    warn.mockClear()
  })

  afterEach(async () => {
    await rm(fixture, { recursive: true, force: true, maxRetries: 3 })
  })

  const cleanup = () => cleanupProjectCompilerTemp(new ProjectFilesystem(project), { warn })

  it('cleans editor compiler directories and leaves unrelated temp entries intact', async () => {
    const stale = join(staging, 'editor-v2-session')
    await mkdir(join(stale, 'nested'), { recursive: true })
    await writeFile(join(stale, 'nested', 'main.tex'), 'stale')
    await mkdir(join(staging, 'editor-v2'))
    await mkdir(join(staging, 'manuscript-import'))
    await writeFile(join(staging, 'editor-v2-file'), 'unrelated regular file')
    await cleanup()
    expect(await readdir(staging)).toEqual(['editor-v2-file', 'manuscript-import'])
    expect(warn).not.toHaveBeenCalled()
  })

  it('does not traverse candidate or nested directory links', async () => {
    const stale = join(staging, 'editor-v2-stale')
    await mkdir(stale)
    await symlink(outside, join(staging, 'editor-v2-link'), 'junction')
    await symlink(outside, join(stale, 'nested-link'), 'junction')
    await cleanup()
    expect(await readdir(staging)).toEqual(['editor-v2-link'])
    expect((await lstat(join(staging, 'editor-v2-link'))).isSymbolicLink()).toBe(true)
    expect(await readFile(join(outside, 'keep.tex'), 'utf8')).toBe('outside')
  })

  it('refuses to open a linked temp root', async () => {
    const externalStaging = join(outside, 'editor-v2-stale')
    await mkdir(externalStaging)
    await rm(staging, { recursive: true })
    await symlink(outside, staging, 'junction')
    await cleanup()
    expect((await lstat(externalStaging)).isDirectory()).toBe(true)
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.objectContaining({ code: 'path_symbolic_link' }) })
    )
  })

  it('bounds traversal depth and continues with another candidate', async () => {
    const deep = join(staging, 'editor-v2-deep', ...Array(18).fill('d'), 'keep.tex')
    await mkdir(join(deep, '..'), { recursive: true })
    await writeFile(deep, 'beyond the cleanup limit')
    await mkdir(join(staging, 'editor-v2-shallow'))
    await cleanup()
    expect(await readdir(staging)).toEqual(['editor-v2-deep'])
    expect(await readFile(deep, 'utf8')).toBe('beyond the cleanup limit')
    expect(warn).toHaveBeenCalledOnce()
  })

  it('allows projects without a temp directory', async () => {
    await rm(staging, { recursive: true })
    await cleanup()
    expect(warn).not.toHaveBeenCalled()
    await expect(lstat(staging)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
