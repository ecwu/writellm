import type Database from 'better-sqlite3'
import { sha256File } from '../db/backup'
import { readMineruRawManifest, type RawManifestRevision } from '../knowledge/mineru-raw-manifest'
import { readNormalizedManifest } from '../knowledge/normalized-manifest'
import type { ProjectFilesystem } from '../project/project-filesystem'
import {
  KNOWLEDGE_ORIGINALS_DIRECTORY,
  KNOWLEDGE_PARSED_DIRECTORY,
  MANUSCRIPT_ASSETS_DIRECTORY
} from '../project/project-paths'
import type { ProjectSnapshotFile } from '../project/project-snapshot'
import { ConversionBlocked } from './conversion-data'

interface RequiredFile {
  path: string
  sha256: string
  size?: number
}

interface NormalizedRun {
  relative_path: string
  normalization_run_id: string
  knowledge_item_id: string
  parse_revision_id: string
  manifest_sha256: string
  source_manifest_sha256: string
}

export function conversionFileRecords(db: Database.Database, assetIds: Set<string>) {
  const assets: RequiredFile[] = []
  const asset = db.prepare(`
    SELECT relative_path AS path, sha256, byte_size AS size, extension FROM manuscript_assets
    WHERE asset_id = ? AND deletion_state = 'active'
  `)
  for (const id of assetIds) {
    const row = asset.get(id) as (RequiredFile & { extension: string }) | undefined
    if (!row?.path.startsWith(`${MANUSCRIPT_ASSETS_DIRECTORY}/`)) {
      throw new ConversionBlocked(`Required manuscript asset ${id} is missing.`)
    }
    if (row.extension !== '.png' && row.extension !== '.jpg') {
      throw new ConversionBlocked(`Manuscript asset ${id} needs a PNG or JPEG version.`)
    }
    assets.push({ path: row.path, sha256: row.sha256, size: row.size })
  }

  const originals = db
    .prepare(`
    SELECT f.relative_path AS path, f.sha256, f.byte_size AS size,
           k.knowledge_item_id AS id
    FROM knowledge_items k LEFT JOIN file_records f USING (file_record_id)
    WHERE k.state = 'stored'
  `)
    .all() as (RequiredFile & { id: string })[]
  for (const original of originals) {
    if (!original.path?.startsWith(`${KNOWLEDGE_ORIGINALS_DIRECTORY}/`)) {
      throw new ConversionBlocked(`Original file for knowledge source ${original.id} is missing.`)
    }
  }

  const missingEvidence = db
    .prepare(`
    SELECT link.knowledge_item_id
      FROM knowledge_reference_links link
      JOIN knowledge_items k USING (knowledge_item_id)
      WHERE k.state <> 'stored'
    UNION ALL
    SELECT a.knowledge_item_id
      FROM active_parse_revisions a
      JOIN knowledge_items k USING (knowledge_item_id)
      JOIN parse_revisions p USING (parse_revision_id)
      JOIN normalization_runs n USING (normalization_run_id)
      WHERE k.state <> 'stored' OR p.state <> 'raw_published' OR n.state <> 'published'
         OR n.parse_revision_id <> p.parse_revision_id
    LIMIT 1
  `)
    .pluck()
    .get()
  if (typeof missingEvidence === 'string') {
    throw new ConversionBlocked(`Evidence for knowledge source ${missingEvidence} is incomplete.`)
  }

  const raws = db
    .prepare(`
    SELECT p.*, f.sha256 AS original_hash, t.state AS task_state
      FROM parse_revisions p
      JOIN parse_tasks t USING (parse_task_id)
      JOIN knowledge_items k ON k.knowledge_item_id = p.knowledge_item_id
      JOIN file_records f ON f.file_record_id = k.file_record_id
      WHERE p.state = 'raw_published' AND k.state = 'stored'
  `)
    .all() as (RawManifestRevision & { original_hash: string; task_state: string })[]

  for (const raw of raws) {
    if (
      raw.task_state !== 'succeeded' ||
      raw.source_sha256 !== raw.original_hash ||
      !raw.relative_path.startsWith(`${KNOWLEDGE_PARSED_DIRECTORY}/`)
    ) {
      throw new ConversionBlocked(
        `Published parse ${raw.parse_revision_id} has incomplete provenance.`
      )
    }
  }
  const normalized = db
    .prepare(`
    SELECT n.* FROM normalization_runs n
    JOIN parse_revisions p USING (parse_revision_id)
    JOIN knowledge_items k ON k.knowledge_item_id = p.knowledge_item_id
    WHERE n.state = 'published' AND p.state = 'raw_published' AND k.state = 'stored'
  `)
    .all() as NormalizedRun[]
  const style = db
    .prepare(`
    SELECT custom_style_relative_path AS path, custom_style_sha256 AS sha256
    FROM reference_settings WHERE custom_style_relative_path IS NOT NULL
  `)
    .get() as RequiredFile | undefined

  return { assets, originals, raws, normalized, style }
}

export async function verifyConversionFiles(
  filesystem: ProjectFilesystem,
  records: ReturnType<typeof conversionFileRecords>,
  signal: AbortSignal
): Promise<ProjectSnapshotFile[]> {
  const inventory = new Map<string, ProjectSnapshotFile>()
  const add = async (required: RequiredFile, role: string) => {
    signal.throwIfAborted()
    const { path, sha256, size } = required
    try {
      const file = await filesystem.assertExistingRegularFile(path)
      const actual = await sha256File(file)
      if (actual.sha256 !== sha256 || (size !== undefined && actual.size !== size)) {
        throw new Error('File digest differs from its authoritative record')
      }
      const previous = inventory.get(path)
      if (previous && previous.sha256 !== sha256) throw new Error('Conflicting file records')
      inventory.set(path, { relativePath: path, role, ...actual })
    } catch (err) {
      throw new ConversionBlocked(`Required ${role} file failed verification: ${path}`, {
        cause: err
      })
    }
  }
  for (const asset of records.assets) await add(asset, 'manuscript')
  for (const original of records.originals) await add(original, 'knowledge')
  if (records.style) await add(records.style, 'project-file')

  const raws = new Map(records.raws.map((raw) => [raw.parse_revision_id, raw]))
  for (const raw of records.raws) {
    signal.throwIfAborted()
    try {
      const { manifest, manifestHash } = await readMineruRawManifest(filesystem, raw)
      const path = raw.relative_path
      await add({ path: `${path}/manifest.json`, sha256: manifestHash }, 'knowledge')
      for (const file of [...manifest.files, manifest.archive]) {
        await add(
          {
            path: `${path}/${file.relativePath}`,
            sha256: file.sha256,
            size: file.byteSize
          },
          'knowledge'
        )
      }
    } catch (err) {
      throw new ConversionBlocked(`Published parse ${raw.parse_revision_id} is incomplete.`, {
        cause: err
      })
    }
  }
  for (const run of records.normalized) {
    signal.throwIfAborted()
    try {
      const path = run.relative_path
      const manifestPath = await filesystem.assertExistingRegularFile(`${path}/manifest.json`)
      const { manifest, manifestHash } = await readNormalizedManifest(manifestPath, {
        normalizationRunId: run.normalization_run_id,
        knowledgeItemId: run.knowledge_item_id,
        parseRevisionId: run.parse_revision_id,
        manifestSha256: run.manifest_sha256
      })
      const raw = raws.get(run.parse_revision_id)
      if (
        !raw ||
        !path.startsWith(`${raw.relative_path}/normalization/`) ||
        manifest.sourceSha256 !== raw.source_sha256 ||
        manifest.sourceManifestSha256 !== raw.manifest_sha256 ||
        manifest.sourceManifestSha256 !== run.source_manifest_sha256
      ) {
        throw new Error('Normalized evidence does not match the retained raw parse')
      }
      await add({ path: `${path}/manifest.json`, sha256: manifestHash }, 'knowledge')
      for (const file of [manifest.blocks, manifest.document, ...manifest.assets]) {
        await add(
          {
            path: `${path}/${file.relativePath}`,
            sha256: file.sha256,
            size: 'byteSize' in file ? file.byteSize : undefined
          },
          'knowledge'
        )
      }
    } catch (err) {
      throw new ConversionBlocked(
        `Normalized knowledge ${run.normalization_run_id} is incomplete.`,
        { cause: err }
      )
    }
  }
  return [...inventory.values()].sort((a, b) => a.relativePath.localeCompare(b.relativePath))
}
