import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pino from 'pino'
import { onTestFinished } from 'vitest'
import { initializeProjectDatabase } from './project-database'
import { createProjectManifest } from './project-manifest'

export async function temporaryTestDirectory(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `writellm-${prefix}-`))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

export async function createTestProject(
  prefix: string,
  options: {
    projectId?: string
    createdAt?: string
    log?: pino.Logger
  } = {}
) {
  const root = await temporaryTestDirectory(prefix)
  const projectRoot = join(root, 'project.writellm')
  await mkdir(projectRoot)
  const manifest = createProjectManifest(options)
  const log = options.log ?? pino({ level: 'silent' })
  const database = await initializeProjectDatabase({
    projectRoot,
    manifest,
    applicationVersion: 'test',
    log
  })
  // Vitest releases resources in reverse order, before it removes the directory.
  onTestFinished(() => database.close())
  return { root, projectRoot, manifest, database, log }
}
