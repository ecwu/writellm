import { lstat, readFile, rm } from 'node:fs/promises'
import type { Logger } from 'pino'
import {
  blockNoteDocumentSchema,
  SECTION_CONTENT_SCHEMA_VERSION,
  SECTION_MATERIALIZATION_ENVELOPE_SCHEMA_VERSION,
  SECTION_MATERIALIZATION_FORMAT_VERSION,
  type SaveSectionDocumentInput,
  type SaveSectionDocumentResult,
  type SectionRevision
} from '../../shared/contracts/manuscript'
import type { SectionMaterializationTable } from '../project/database-types'
import type { ProjectDatabase } from '../project/project-database'
import { resolveProjectPath } from '../project/project-paths'
import { prepareSectionContent } from './content'
import type { ManuscriptService } from './manuscript-service'
import { writeAtomicFile } from '../storage/atomic-file'
import { sha256 as hashSha256 } from '../../shared/hash'

import { pruneSectionRevisionBodies } from './revision-retention'
import { readV2Section } from '../editor-v2/revisions'
import type { V2Section } from '../editor-v2/types'
import { manuscriptFormat } from './section-repository'
import { joinTexFragments, prepareTexSectionContent } from './tex-section-content'

type RevisionSourceClass = NonNullable<SaveSectionDocumentInput['revisionSource']>

type Materialization = {
  sectionId: string
  revisionId: string
  contentHash: string
  relativePath: string
  bytes: Buffer
}

// Renderer-driven save channels accept only their own manual classes; `agent_accepted`
// is minted exclusively by the Main-side agent application path, never by the renderer.
const ALLOWED_REVISION_SOURCE_CLASSES: Record<'manual' | 'import', readonly RevisionSourceClass[]> =
  {
    manual: ['manual_autosave', 'manual_checkpoint'],
    import: ['import']
  }

export interface EditorPersistenceFaults {
  afterDatabaseCommit?(): void | Promise<void>
  beforeMaterializationRename?(): void | Promise<void>
  afterMaterializationRename?(): void | Promise<void>
}

export interface EditorPersistenceServiceOptions {
  projectRoot: string
  projectId: string
  database: ProjectDatabase
  manuscript: ManuscriptService
  log: Pick<Logger, 'info' | 'warn' | 'error'>
  now?: () => Date
  faults?: EditorPersistenceFaults
}

export class EditorPersistenceService {
  readonly #projectRoot: string
  readonly #projectId: string
  readonly #database: ProjectDatabase
  readonly #manuscript: ManuscriptService
  readonly #log: EditorPersistenceServiceOptions['log']
  readonly #now: () => Date
  readonly #faults: EditorPersistenceFaults
  readonly #publicationQueues = new Map<string, Promise<void>>()

  constructor(options: EditorPersistenceServiceOptions) {
    this.#projectRoot = options.projectRoot
    this.#projectId = options.projectId
    this.#database = options.database
    this.#manuscript = options.manuscript
    this.#log = options.log
    this.#now = options.now ?? (() => new Date())
    this.#faults = options.faults ?? {}
  }

  loadSection(sectionId: string): {
    section: ReturnType<ManuscriptService['getSection']>
    revision: SectionRevision
  } {
    const section = this.#manuscript.getSection(sectionId)
    return { section, revision: this.#manuscript.getRevision(section.currentRevisionId) }
  }

  openEditor(): { activeSection: ReturnType<EditorPersistenceService['loadSection']> | null } {
    const first = this.#manuscript.listSections()[0]
    return { activeSection: first === undefined ? null : this.loadSection(first.sectionId) }
  }

  async save(
    input: SaveSectionDocumentInput,
    source: 'manual' | 'import' = 'manual'
  ): Promise<SaveSectionDocumentResult> {
    const startedAt = Date.now()
    const requestedClass = input.revisionSource
    if (
      requestedClass !== undefined &&
      !ALLOWED_REVISION_SOURCE_CLASSES[source].includes(requestedClass)
    ) {
      this.#log.warn(
        {
          event: 'editor.persistence.revision_source_rejected',
          projectId: this.#projectId,
          sectionId: input.sectionId,
          channel: source,
          revisionSource: requestedClass
        },
        'Renderer-supplied revision source class rejected for this save channel'
      )
      throw new TypeError(
        `Revision source class '${requestedClass}' is not allowed on the '${source}' save channel`
      )
    }
    let write: ReturnType<ManuscriptService['appendValidatedRevision']>
    try {
      write = this.#manuscript.appendValidatedRevision({
        sectionId: input.sectionId,
        baseRevisionId: input.baseRevisionId,
        baseContentHash: input.baseContentHash,
        content: input.document,
        source,
        sourceClass: input.revisionSource ?? (source === 'import' ? 'import' : 'manual_autosave')
      })
    } catch (err) {
      this.#log.error(
        {
          event: 'editor.persistence.save_failed',
          err,
          projectId: this.#projectId,
          sectionId: input.sectionId
        },
        'Editor save failed before materialization'
      )
      throw err
    }

    const { revision, unchanged } = write
    try {
      await this.#faults.afterDatabaseCommit?.()
      if (unchanged) await this.#ensureMaterialized(blockNoteMaterialization(revision))
      else await this.materialize(revision)
      this.pruneRevisionBodies(input.sectionId)
      this.#log.info(
        {
          event: unchanged ? 'editor.persistence.unchanged' : 'editor.persistence.saved',
          projectId: this.#projectId,
          sectionId: input.sectionId,
          sectionRevisionId: revision.sectionRevisionId,
          durationMs: Date.now() - startedAt
        },
        unchanged ? 'Editor document was already current' : 'Editor document saved and materialized'
      )
      return { revision, disposition: unchanged ? 'unchanged' : 'saved' }
    } catch (err) {
      this.#log.error(
        {
          event: 'editor.materialization.publish_failed',
          err,
          projectId: this.#projectId,
          sectionId: input.sectionId,
          sectionRevisionId: revision.sectionRevisionId
        },
        'Canonical editor revision saved but materialization publication failed'
      )
      return { revision, disposition: 'saved_materialization_pending' }
    }
  }

  async repairAll(): Promise<void> {
    const format = this.#database.read(manuscriptFormat)
    for (const section of this.#manuscript.listSections()) {
      const materialization =
        format === 'v2'
          ? this.#database.read((database) =>
              texMaterialization(readV2Section(database, section.sectionId))
            )
          : blockNoteMaterialization(this.#manuscript.getRevision(section.currentRevisionId))
      try {
        await this.#ensureMaterialized(materialization)
      } catch (err) {
        this.#log.error(
          {
            event: 'editor.materialization.repair_failed',
            err,
            projectId: this.#projectId,
            sectionId: section.sectionId,
            sectionRevisionId: section.currentRevisionId
          },
          'Materialization repair failed; canonical database content remains available'
        )
      }
    }
  }

  async removeMaterialization(sectionId: string): Promise<void> {
    const format = this.#database.read(manuscriptFormat)
    await this.#serializePublication(sectionId, async () => {
      await rm(
        resolveProjectPath(this.#projectRoot, sectionMaterializationPath(sectionId, format)),
        {
          force: true
        }
      )
    })
  }

  async materialize(revision: SectionRevision, assertAuthorized?: () => void): Promise<void> {
    await this.#serializePublication(revision.sectionId, () =>
      this.#materialize(blockNoteMaterialization(revision), assertAuthorized)
    )
  }

  async materializeV2(section: V2Section, assertAuthorized?: () => void): Promise<void> {
    await this.#serializePublication(section.sectionId, async () => {
      assertAuthorized?.()
      const current = this.#database.read((database) => readV2Section(database, section.sectionId))
      if (current.revisionId !== section.revisionId) return
      await this.#materialize(texMaterialization(current), assertAuthorized)
    })
  }

  async #ensureMaterialized(revision: Materialization): Promise<void> {
    await this.#serializePublication(revision.sectionId, async () => {
      if (!(await this.#isCurrentMaterialization(revision))) await this.#materialize(revision)
    })
  }

  async #materialize(revision: Materialization, assertAuthorized?: () => void): Promise<void> {
    assertAuthorized?.()
    const { bytes, relativePath } = revision
    const destination = resolveProjectPath(this.#projectRoot, relativePath)
    const fileSha256 = hashSha256(bytes)
    const published = await writeAtomicFile(destination, bytes, {
      beforeRename: this.#faults.beforeMaterializationRename,
      shouldRename: () => {
        assertAuthorized?.()
        return this.#currentRevisionId(revision.sectionId) === revision.revisionId
      },
      afterRename: this.#faults.afterMaterializationRename
    })
    if (!published) return
    assertAuthorized?.()
    if (this.#currentRevisionId(revision.sectionId) !== revision.revisionId) {
      await rm(destination, { force: true })
      return
    }
    this.#database.immediate((database) => {
      const current = database
        .prepare(
          'SELECT current_revision_id FROM sections WHERE section_id = ? AND deleted_at IS NULL'
        )
        .pluck()
        .get(revision.sectionId) as string | undefined
      if (current !== revision.revisionId) return
      database
        .prepare(
          `INSERT INTO section_materializations (
            section_id, section_revision_id, content_hash, relative_path, file_sha256,
            byte_size, envelope_schema_version, materialized_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(section_id) DO UPDATE SET
            section_revision_id = excluded.section_revision_id,
            content_hash = excluded.content_hash,
            relative_path = excluded.relative_path,
            file_sha256 = excluded.file_sha256,
            byte_size = excluded.byte_size,
            envelope_schema_version = excluded.envelope_schema_version,
            materialized_at = excluded.materialized_at`
        )
        .run(
          revision.sectionId,
          revision.revisionId,
          revision.contentHash,
          relativePath,
          fileSha256,
          bytes.byteLength,
          SECTION_MATERIALIZATION_ENVELOPE_SCHEMA_VERSION,
          this.#now().toISOString()
        )
    })
  }

  #currentRevisionId(sectionId: string): string | undefined {
    // This publication guard is advisory. Registration repeats it inside immediate().
    return this.#database.read(
      (database) =>
        database
          .prepare(
            'SELECT current_revision_id FROM sections WHERE section_id = ? AND deleted_at IS NULL'
          )
          .pluck()
          .get(sectionId) as string | undefined
    )
  }

  async #serializePublication<T>(sectionId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#publicationQueues.get(sectionId) ?? Promise.resolve()
    // error-handling: allow owner=publication-queue reason=queue-recovery
    const operation = previous.catch(() => undefined).then(task)
    const tail = operation.then(
      () => undefined,
      () => undefined
    )
    this.#publicationQueues.set(sectionId, tail)
    try {
      return await operation
    } finally {
      if (this.#publicationQueues.get(sectionId) === tail) {
        this.#publicationQueues.delete(sectionId)
      }
    }
  }

  async #isCurrentMaterialization(revision: Materialization): Promise<boolean> {
    const row = this.#database.read(
      (database) =>
        database
          .prepare('SELECT * FROM section_materializations WHERE section_id = ?')
          .get(revision.sectionId) as SectionMaterializationTable | undefined
    )
    const expectedPath = revision.relativePath
    if (
      row === undefined ||
      row.section_revision_id !== revision.revisionId ||
      row.content_hash !== revision.contentHash ||
      row.relative_path !== expectedPath ||
      row.envelope_schema_version !== SECTION_MATERIALIZATION_ENVELOPE_SCHEMA_VERSION
    )
      return false
    const path = resolveProjectPath(this.#projectRoot, expectedPath)
    let bytes: Buffer
    try {
      if (!(await lstat(path)).isFile()) return false
      bytes = await readFile(path)
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return false
      throw err
    }
    if (bytes.byteLength !== row.byte_size || hashSha256(bytes) !== row.file_sha256) return false
    if (expectedPath.endsWith('.tex')) return bytes.equals(revision.bytes)
    let envelope: unknown
    try {
      envelope = JSON.parse(bytes.toString('utf8'))
    } catch (err) {
      // A damaged derived mirror can be rebuilt. Keep other failures visible to its owner.
      if (err instanceof SyntaxError) return false
      throw err
    }
    if (envelope === null || typeof envelope !== 'object' || Array.isArray(envelope)) return false
    const value = envelope as Record<string, unknown>
    if (
      value.format !== 'writellm-blocknote-section' ||
      value.formatVersion !== SECTION_MATERIALIZATION_FORMAT_VERSION ||
      value.sectionId !== revision.sectionId ||
      value.sectionRevisionId !== revision.revisionId ||
      value.contentHash !== revision.contentHash
    )
      return false
    const document = blockNoteDocumentSchema.safeParse(value.document)
    if (!document.success) return false
    return (
      prepareSectionContent(document.data, revision.sectionId).contentHash === revision.contentHash
    )
  }

  pruneRevisionBodies(sectionId: string): void {
    try {
      this.#pruneRevisionBodies(sectionId)
    } catch (err) {
      this.#log.warn(
        { event: 'editor.revision_retention.cleanup_failed', err, projectId: this.#projectId },
        'Revision retention cleanup failed. Canonical revision remains available'
      )
    }
  }

  #pruneRevisionBodies(sectionId: string): void {
    this.#database.immediate((database) => {
      pruneSectionRevisionBodies(database, sectionId)
    })
  }
}

export function sectionMaterializationPath(sectionId: string, format: 'v1' | 'v2' = 'v1'): string {
  const extension = format === 'v2' ? 'tex' : 'blocknote.json'
  return `manuscript/sections/${encodeURIComponent(sectionId)}.${extension}`
}

function blockNoteMaterialization(revision: SectionRevision): Materialization {
  const envelope = {
    format: 'writellm-blocknote-section',
    formatVersion: SECTION_MATERIALIZATION_FORMAT_VERSION,
    contentSchemaVersion: SECTION_CONTENT_SCHEMA_VERSION,
    sectionId: revision.sectionId,
    sectionRevisionId: revision.sectionRevisionId,
    contentHash: revision.contentHash,
    document: revision.content
  }
  return {
    sectionId: revision.sectionId,
    revisionId: revision.sectionRevisionId,
    contentHash: revision.contentHash,
    relativePath: sectionMaterializationPath(revision.sectionId),
    bytes: Buffer.from(JSON.stringify(envelope), 'utf8')
  }
}

function texMaterialization(section: V2Section): Materialization {
  return {
    sectionId: section.sectionId,
    revisionId: section.revisionId,
    contentHash: prepareTexSectionContent(section.fragments).contentHash,
    relativePath: sectionMaterializationPath(section.sectionId, 'v2'),
    bytes: Buffer.from(joinTexFragments(section.fragments), 'utf8')
  }
}
