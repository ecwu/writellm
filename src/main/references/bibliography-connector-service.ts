import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import type { Logger } from 'pino'
import {
  bibliographyImportPlanSchema,
  type BibliographyConnector,
  type BibliographyConfirmImportResult,
  type BibliographyConfirmImportSelection,
  type BibliographyImportOutcome,
  type BibliographyImportAttachmentsPage,
  type BibliographyImportPlan,
  type BibliographySnapshot
} from '../../shared/contracts/references'
import type { KnowledgeItem } from '../../shared/contracts/knowledge'
import type { ProjectContext } from '../project/project-context'
import { betterBibtexAttachmentPaths, BibliographyAttachments } from './bibliography-attachments'
import type {
  BibliographyConnectorAuthority,
  BibliographyConnectorRepository
} from '../app-db/repositories/bibliography-connectors'
import { parseReferenceSource, type ParsedReferenceSourceItem } from './reference-import-parser'
import { BibliographySource, inspectSelectedSource, readStableSource } from './bibliography-source'
import type { ReferenceLibraryService } from './reference-library-service'

type ConnectorLog = Pick<Logger, 'info' | 'warn' | 'error'>
const PREVIEW_LIFETIME_MS = 10 * 60_000

type BibliographyProject = Pick<
  ProjectContext,
  'projectSessionId' | 'references' | 'knowledgeImports'
>

interface ImportSession {
  projectId: string
  projectSessionId: string
}

interface PrivateImportPlan extends ImportSession {
  readonly source: BibliographySource
  readonly connectorId: string
  readonly candidateIds: ReadonlySet<string>
  readonly sourceFingerprint: string
  readonly expiresAt: number
  readonly timer: ReturnType<typeof setTimeout>
  readonly attachments: BibliographyAttachments
}

export class BibliographyConnectorService {
  readonly #repository: BibliographyConnectorRepository
  readonly #log: ConnectorLog
  readonly #resolveProject: (projectId: string) => BibliographyProject | null
  readonly #resolveAttachmentPaths: (citationKey: string) => Promise<string[]>
  readonly #sources = new Map<string, BibliographySource>()
  readonly #importPlans = new Map<string, PrivateImportPlan>()

  constructor(options: {
    repository: BibliographyConnectorRepository
    log: ConnectorLog
    resolveProject: (projectId: string) => BibliographyProject | null
    resolveAttachmentPaths?: (citationKey: string) => Promise<string[]>
  }) {
    this.#repository = options.repository
    this.#log = options.log
    this.#resolveProject = options.resolveProject
    this.#resolveAttachmentPaths = options.resolveAttachmentPaths ?? betterBibtexAttachmentPaths
  }

  #activeProject(projectId: string, projectSessionId?: string): BibliographyProject {
    const project = this.#resolveProject(projectId)
    if (
      project === null ||
      (projectSessionId !== undefined && project.projectSessionId !== projectSessionId)
    ) {
      throw new Error('Bibliography project is not active')
    }
    return project
  }

  async connect(projectId: string, selectedPath: string): Promise<BibliographySnapshot> {
    const { projectSessionId } = this.#activeProject(projectId)
    const inspected = await inspectSelectedSource(selectedPath)
    this.#activeProject(projectId, projectSessionId)
    const connector = this.#repository.connect({
      projectId,
      sourcePath: inspected.path,
      sourceFormat: inspected.format
    })
    return this.refresh(connector.connectorId, projectId)
  }

  async snapshot(projectId: string): Promise<BibliographySnapshot | null> {
    const connector = this.#repository.findForProject(projectId)
    if (connector === null) return null
    const { projectSessionId } = this.#activeProject(projectId)
    const source = this.#sources.get(connector.connectorId)
    if (
      source?.active === undefined ||
      source.projectSessionId !== projectSessionId ||
      source.path !== connector.sourcePath
    ) {
      return this.refresh(connector.connectorId, projectId)
    }
    return { ...source.active.snapshot, connector: publicConnector(connector) }
  }

  async refreshForProject(projectId: string): Promise<BibliographySnapshot | null> {
    const connector = this.#repository.findForProject(projectId)
    return connector === null ? null : this.refresh(connector.connectorId, projectId)
  }

  async refresh(connectorId: string, projectId: string): Promise<BibliographySnapshot> {
    const connector = this.#repository.find(connectorId)
    if (connector === null || connector.projectId !== projectId) {
      throw new Error('Bibliography connector is unavailable for this project')
    }
    const { projectSessionId, references: library } = this.#activeProject(projectId)
    let watched: BibliographySource | undefined
    const startedAt = Date.now()
    try {
      watched = this.#watchSource(connector, projectSessionId)
      const source = await readStableSource(connector.sourcePath)
      this.#activeProject(projectId, projectSessionId)
      if (this.#sources.get(connectorId) !== watched) {
        throw new Error('Bibliography source changed during refresh')
      }
      const parsed = parseReferenceSource(source, connector.sourceFormat)
      const readyConnector = this.#repository.recordSuccess(connectorId, parsed.sourceFingerprint)
      const snapshot = library.synchronizeSnapshot({
        connector: publicConnector(readyConnector),
        source: parsed,
        sourceFormat: connector.sourceFormat
      })
      watched.publish(parsed, snapshot)
      this.#log.info(
        {
          event: 'reference.connector_refresh.completed',
          connectorId,
          projectId,
          validItemCount: parsed.items.length,
          skippedItemCount: parsed.issues.length,
          durationMs: Date.now() - startedAt
        },
        'Bibliography connector refreshed'
      )
      return snapshot
    } catch (err) {
      const errorCode = connectorErrorCode(err)
      this.#log.error(
        {
          event: 'reference.connector_refresh.failed',
          err,
          connectorId,
          projectId,
          errorCode,
          durationMs: Date.now() - startedAt
        },
        'Bibliography connector refresh failed; retaining last-known-good snapshot'
      )
      if (
        this.#resolveProject(projectId)?.projectSessionId === projectSessionId &&
        this.#sources.get(connectorId) === watched
      ) {
        this.#repository.recordFailure(connectorId, errorCode)
      }
      throw new Error('Bibliography connector could not be refreshed', { cause: err })
    }
  }

  async prepareImport(
    options: ImportSession & {
      connectorId: string
      candidateIds: ReadonlySet<string>
      includePdf: boolean
    }
  ): Promise<BibliographyImportPlan> {
    const connector = this.#repository.find(options.connectorId)
    const source = this.#sources.get(options.connectorId)
    const active = source?.active
    this.#activeProject(options.projectId, options.projectSessionId)
    if (
      connector === null ||
      connector.projectId !== options.projectId ||
      source === undefined ||
      source.projectSessionId !== options.projectSessionId ||
      active === undefined
    ) {
      throw new Error('Bibliography snapshot is unavailable or stale')
    }
    const assertCurrent = (): BibliographyProject => {
      const current = this.#activeProject(options.projectId, options.projectSessionId)
      if (
        this.#sources.get(options.connectorId) !== source ||
        source.active?.parsed.sourceFingerprint !== active.parsed.sourceFingerprint
      ) {
        throw new Error('Bibliography snapshot changed. Review the import again.')
      }
      return current
    }
    const selected = active.parsed.items.filter((item) =>
      options.candidateIds.has(item.fingerprint)
    )
    if (selected.length !== options.candidateIds.size) {
      throw new Error('One or more bibliography candidates are stale')
    }
    const attachments = new BibliographyAttachments(
      dirname(connector.sourcePath),
      options.connectorId,
      this.#log
    )
    const candidates = new Map(
      active.snapshot.candidates.map((candidate) => [candidate.candidateId, candidate])
    )
    const items: BibliographyImportPlan['items'] = []
    for (const item of selected) {
      assertCurrent()
      const candidate = candidates.get(item.fingerprint)
      if (candidate === undefined || candidate.alreadyImportedReferenceId !== null) {
        throw new Error('Bibliography candidate is already imported or unavailable')
      }
      let rawPaths: readonly string[] = options.includePdf ? item.attachmentPaths : []
      if (options.includePdf && connector.sourceFormat === 'better-csl-json') {
        try {
          rawPaths = await this.#resolveAttachmentPaths(item.upstreamKey)
        } catch (err) {
          this.#log.warn(
            {
              event: 'reference.better_bibtex_rpc.unavailable',
              err,
              connectorId: options.connectorId,
              candidateId: item.fingerprint
            },
            'Better BibTeX attachment lookup is unavailable; retaining metadata-only import'
          )
          rawPaths = []
        }
        assertCurrent()
      }
      const firstPage = await attachments.firstPage(item.fingerprint, rawPaths)
      const publicAttachments = firstPage.attachments
      items.push({
        ...candidate,
        pdfStatus: options.includePdf
          ? publicAttachments.length > 0
            ? 'available'
            : 'unavailable'
          : 'not_requested',
        attachments: publicAttachments,
        nextAttachmentCursor: firstPage.nextAttachmentCursor
      })
    }
    const { references } = assertCurrent()
    const previewId = randomUUID()
    const expiresAt = Date.now() + PREVIEW_LIFETIME_MS
    const plan = bibliographyImportPlanSchema.parse({
      previewId,
      includePdf: options.includePdf,
      items,
      eligibleTargets: references.eligibleImportTargets(),
      expiresAt: new Date(expiresAt).toISOString()
    })
    this.#importPlans.set(previewId, {
      projectId: options.projectId,
      projectSessionId: options.projectSessionId,
      connectorId: options.connectorId,
      source,
      candidateIds: new Set(options.candidateIds),
      sourceFingerprint: active.parsed.sourceFingerprint,
      expiresAt,
      attachments,
      timer: setTimeout(() => this.#importPlans.delete(previewId), PREVIEW_LIFETIME_MS).unref()
    })
    return plan
  }

  #preview(request: ImportSession & { previewId: string }): PrivateImportPlan | undefined {
    const preview = this.#importPlans.get(request.previewId)
    if (
      preview === undefined ||
      preview.projectId !== request.projectId ||
      preview.projectSessionId !== request.projectSessionId ||
      preview.expiresAt <= Date.now()
    ) {
      return undefined
    }
    return preview
  }

  #isCurrent(preview: PrivateImportPlan): boolean {
    return (
      this.#sources.get(preview.connectorId) === preview.source &&
      preview.source.active?.parsed.sourceFingerprint === preview.sourceFingerprint
    )
  }

  #releasePreview(previewId: string): void {
    clearTimeout(this.#importPlans.get(previewId)?.timer)
    this.#importPlans.delete(previewId)
  }

  revokeSession(projectSessionId: string): void {
    for (const [id, source] of this.#sources) {
      if (source.projectSessionId === projectSessionId) this.#releaseSource(id)
    }
  }

  async importAttachmentsPage(
    options: ImportSession & {
      previewId: string
      candidateId: string
      cursor: string
    }
  ): Promise<BibliographyImportAttachmentsPage> {
    const preview = this.#preview(options)
    if (preview === undefined || !this.#isCurrent(preview)) {
      throw new Error('Attachment page cursor is unavailable, expired, or invalid')
    }
    this.#activeProject(options.projectId, options.projectSessionId)
    const page = await preview.attachments.nextPage(options.candidateId, options.cursor)
    this.#activeProject(options.projectId, options.projectSessionId)
    if (this.#preview(options) !== preview || !this.#isCurrent(preview)) {
      throw new Error('Attachment page cursor is unavailable, expired, or invalid')
    }
    return page
  }

  async confirmImport(
    options: ImportSession & {
      previewId: string
      selections: readonly BibliographyConfirmImportSelection[]
    }
  ): Promise<BibliographyConfirmImportResult> {
    const preview = this.#preview(options)
    if (preview === undefined)
      throw new Error('Attachment import preview is unavailable or expired')
    const { references: library } = this.#activeProject(options.projectId, options.projectSessionId)
    this.#releasePreview(options.previewId)
    const remaining = new Set(preview.candidateIds)
    for (const selection of options.selections) {
      if (!remaining.delete(selection.candidateId)) {
        throw new Error('Confirmed Reference is not part of this import plan')
      }
    }
    if (remaining.size !== 0)
      throw new Error('Every prepared Reference must be confirmed exactly once')
    if (!this.#isCurrent(preview))
      throw new Error('Bibliography snapshot changed. Review the import again.')
    await preview.attachments.validateSelections(options.selections)
    this.#activeProject(options.projectId, options.projectSessionId)
    const connector = this.#repository.find(preview.connectorId)
    const active = preview.source.active
    if (
      connector === null ||
      connector.projectId !== preview.projectId ||
      active === undefined ||
      !this.#isCurrent(preview)
    ) {
      throw new Error('Bibliography snapshot changed. Review the import again.')
    }
    const targets = new Set(library.eligibleImportTargets().map((target) => target.referenceId))
    for (const { targetReferenceId } of options.selections) {
      if (targetReferenceId !== null && !targets.has(targetReferenceId)) {
        throw new Error('Selected Reference target is no longer eligible')
      }
    }
    const sourceItems = new Map(active.parsed.items.map((item) => [item.fingerprint, item]))
    const outcomes: BibliographyImportOutcome[] = []
    for (const selection of options.selections) {
      const item = sourceItems.get(selection.candidateId)
      outcomes.push(
        item === undefined
          ? failedOutcome(selection.candidateId, 'candidate_stale')
          : await this.#importCandidate(preview, selection, item, connector.sourceFormat)
      )
    }
    this.#activeProject(options.projectId, options.projectSessionId)
    preview.source.recordImport(preview.sourceFingerprint, outcomes)
    return { references: library.list(), outcomes }
  }

  async #importCandidate(
    preview: PrivateImportPlan,
    selection: BibliographyConfirmImportSelection,
    sourceItem: ParsedReferenceSourceItem,
    sourceFormat: BibliographyConnector['sourceFormat']
  ): Promise<BibliographyImportOutcome> {
    const { candidateId, targetReferenceId, primaryAttachmentId } = selection
    const { projectId, projectSessionId, connectorId } = preview
    const { references: library } = this.#activeProject(projectId, projectSessionId)
    if (!this.#isCurrent(preview)) return failedOutcome(candidateId, 'candidate_stale')
    let primary: KnowledgeItem | undefined
    if (primaryAttachmentId !== null) {
      try {
        primary = await this.#importAttachment(preview, candidateId, primaryAttachmentId)
      } catch (err) {
        this.#log.error(
          { event: 'reference.import.primary_pdf_failed', err, connectorId, candidateId },
          'Primary bibliography PDF import failed'
        )
      }
      this.#activeProject(projectId, projectSessionId)
      if (!this.#isCurrent(preview)) {
        if (primary !== undefined) this.#recoverUnlinked(library, primary, connectorId, candidateId)
        return failedOutcome(candidateId, 'candidate_stale')
      }
      if (primary !== undefined) {
        const owner = library.referenceIdForKnowledge(primary.knowledgeItemId)
        if (
          owner !== null &&
          owner !==
            (targetReferenceId ??
              library.referenceIdForBinding(connectorId, sourceItem.upstreamKey))
        ) {
          return failedOutcome(candidateId, 'pdf_already_linked')
        }
      }
    }

    let referenceId: string
    try {
      referenceId = library.materializeCandidate({
        connectorId,
        sourceFormat,
        sourceItem,
        targetReferenceId
      })
    } catch (err) {
      this.#log.error(
        {
          event: 'reference.import.metadata_failed',
          err,
          connectorId,
          candidateId,
          targetReferenceId
        },
        'Bibliography Reference materialization failed'
      )
      if (primary !== undefined) this.#recoverUnlinked(library, primary, connectorId, candidateId)
      return failedOutcome(candidateId, 'target_unavailable')
    }

    const imported = new Set<string>()
    if (primary !== undefined) {
      const linked = library.attachKnowledgeFailClosed(
        referenceId,
        primary.knowledgeItemId,
        'primary'
      )
      if (linked.state === 'conflict') return failedOutcome(candidateId, 'pdf_already_linked')
      imported.add(primary.knowledgeItemId)
    }

    // A failed primary cannot authorize promotion or demotion of an existing attachment.
    if (primary === undefined && primaryAttachmentId !== null) {
      return {
        candidateId,
        referenceId,
        state: 'partial',
        errorCode: 'attachment_unavailable',
        importedKnowledgeItemIds: []
      }
    }
    let errorCode: BibliographyImportOutcome['errorCode'] = null
    for (const id of selection.supplementAttachmentIds) {
      let supplement: KnowledgeItem | undefined
      try {
        supplement = await this.#importAttachment(preview, candidateId, id)
        this.#activeProject(projectId, projectSessionId)
        if (!this.#isCurrent(preview)) {
          this.#recoverUnlinked(library, supplement, connectorId, candidateId)
          errorCode = 'candidate_stale'
          break
        }
        if (imported.has(supplement.knowledgeItemId)) continue
        const linked = library.attachKnowledgeFailClosed(
          referenceId,
          supplement.knowledgeItemId,
          'supplement'
        )
        if (linked.state === 'conflict') errorCode = 'pdf_already_linked'
        else imported.add(supplement.knowledgeItemId)
      } catch (err) {
        this.#log.error(
          { event: 'reference.import.supplement_pdf_failed', err, connectorId, candidateId },
          'Supplemental bibliography PDF import failed'
        )
        this.#activeProject(projectId, projectSessionId)
        if (supplement !== undefined)
          this.#recoverUnlinked(library, supplement, connectorId, candidateId)
        errorCode = 'attachment_unavailable'
      }
    }
    return {
      candidateId,
      referenceId,
      state: errorCode !== null ? 'partial' : imported.size > 0 ? 'complete' : 'citation_only',
      errorCode,
      importedKnowledgeItemIds: [...imported]
    }
  }

  async #importAttachment(
    preview: PrivateImportPlan,
    candidateId: string,
    attachmentId: string
  ): Promise<KnowledgeItem> {
    const path = await preview.attachments.verifiedPath(candidateId, attachmentId)
    const { knowledgeImports } = this.#activeProject(preview.projectId, preview.projectSessionId)
    if (!this.#isCurrent(preview)) throw new Error('Bibliography snapshot changed during import')
    return knowledgeImports.importPathWithIdentity(path, { ensureIncompleteReference: false })
  }

  #recoverUnlinked(
    library: ReferenceLibraryService,
    item: KnowledgeItem,
    connectorId: string,
    candidateId: string
  ): void {
    try {
      library.ensureIncompleteForKnowledge(item)
    } catch (err) {
      this.#log.error(
        {
          event: 'reference.import.incomplete_recovery_failed',
          err,
          connectorId,
          candidateId,
          knowledgeItemId: item.knowledgeItemId
        },
        'Failed to recover an incomplete Reference for an imported PDF'
      )
    }
  }

  close(): void {
    for (const id of this.#sources.keys()) this.#releaseSource(id)
  }

  #releaseSource(connectorId: string): void {
    const source = this.#sources.get(connectorId)
    if (source === undefined) return
    this.#sources.delete(connectorId)
    source.close()
    for (const [id, preview] of this.#importPlans) {
      if (preview.source === source) this.#releasePreview(id)
    }
  }

  #watchSource(
    connector: BibliographyConnectorAuthority,
    projectSessionId: string
  ): BibliographySource {
    const { connectorId, sourcePath, projectId } = connector
    const previous = this.#sources.get(connectorId)
    if (previous?.path === sourcePath && previous.projectSessionId === projectSessionId)
      return previous
    // A project reuses the connector ID even when a new export has different relative PDF paths.
    this.#releaseSource(connectorId)
    const source = new BibliographySource(
      sourcePath,
      projectSessionId,
      connectorId,
      this.#log,
      async () => {
        if (
          this.#sources.get(connectorId) === source &&
          this.#resolveProject(projectId)?.projectSessionId === projectSessionId
        ) {
          await this.refresh(connectorId, projectId)
        }
      }
    )
    this.#sources.set(connectorId, source)
    return source
  }
}

function failedOutcome(
  candidateId: string,
  errorCode: NonNullable<BibliographyImportOutcome['errorCode']>
): BibliographyImportOutcome {
  return {
    candidateId,
    referenceId: null,
    state: 'failed',
    errorCode,
    importedKnowledgeItemIds: []
  }
}

function publicConnector(connector: BibliographyConnectorAuthority): BibliographyConnector {
  return {
    connectorId: connector.connectorId,
    sourceName: connector.sourceName,
    sourceFormat: connector.sourceFormat,
    state: connector.state,
    lastSnapshotSha256: connector.lastSnapshotSha256,
    lastErrorCode: connector.lastErrorCode,
    lastRefreshedAt: connector.lastRefreshedAt,
    updatedAt: connector.updatedAt
  }
}

function connectorErrorCode(err: unknown): string {
  const code = (err as NodeJS.ErrnoException).code
  if (code === 'ENOENT') return 'source_missing'
  if (code === 'ELOOP') return 'source_symlink_rejected'
  if (err instanceof SyntaxError) return 'source_json_invalid'
  return 'source_refresh_failed'
}
