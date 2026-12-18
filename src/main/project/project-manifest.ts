import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { manuscriptFormatSchema, type ManuscriptFormat } from '../../shared/contracts/projects'
import { PROJECT_MANIFEST_FILE } from './project-paths'
import { writeAtomicFile } from '../storage/atomic-file'

export const PROJECT_FORMAT = 'writellm-project'
export const SUPPORTED_PROJECT_FORMAT_VERSION = 1

const projectManifestShape = z
  .object({
    format: z.literal(PROJECT_FORMAT),
    formatVersion: z.number().int().positive(),
    projectId: z.uuid(),
    createdAt: z.iso.datetime(),
    manuscriptFormat: manuscriptFormatSchema.optional()
  })
  .strict()

export type ProjectManifest = z.infer<typeof projectManifestShape>

export class ProjectManifestError extends Error {
  constructor(
    readonly reason: 'manifest-missing' | 'manifest-unreadable' | 'manifest-invalid',
    message: string,
    cause: unknown
  ) {
    super(message, { cause })
  }
}

export function createProjectManifest(options?: {
  projectId?: string
  createdAt?: string
  manuscriptFormat?: ManuscriptFormat
}): ProjectManifest {
  return parseProjectManifest({
    format: PROJECT_FORMAT,
    formatVersion: SUPPORTED_PROJECT_FORMAT_VERSION,
    projectId: options?.projectId ?? randomUUID(),
    createdAt: options?.createdAt ?? new Date().toISOString(),
    ...(options?.manuscriptFormat === undefined
      ? {}
      : { manuscriptFormat: options.manuscriptFormat })
  })
}

export function parseProjectManifest(value: unknown): ProjectManifest {
  const manifest = projectManifestShape.parse(value)
  if (manifest.formatVersion !== SUPPORTED_PROJECT_FORMAT_VERSION) {
    throw new Error(`Unsupported project format version ${manifest.formatVersion}`)
  }
  return manifest
}

export async function writeProjectManifest(
  projectRoot: string,
  manifest: ProjectManifest,
  options?: { publishWithoutReplacement: true }
): Promise<void> {
  const destination = join(projectRoot, PROJECT_MANIFEST_FILE)
  try {
    const published = await writeAtomicFile(
      destination,
      `${JSON.stringify(parseProjectManifest(manifest), null, 2)}\n`,
      options
    )
    if (!published) throw new Error('Project manifest already exists')
  } catch (err) {
    throw new Error('Failed to write project manifest', { cause: err })
  }
}

export async function readProjectManifest(projectRoot: string): Promise<ProjectManifest> {
  let text: string
  try {
    text = await readFile(join(projectRoot, PROJECT_MANIFEST_FILE), 'utf8')
  } catch (err) {
    throw new ProjectManifestError(
      (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'manifest-missing' : 'manifest-unreadable',
      'Failed to read project manifest',
      err
    )
  }

  try {
    return parseProjectManifest(JSON.parse(text) as unknown)
  } catch (err) {
    throw new ProjectManifestError('manifest-invalid', 'Invalid project manifest', err)
  }
}
