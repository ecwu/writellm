import { canonicalJson } from '../../shared/canonical-json'
import type { V2Request } from '../../shared/contracts/editor-v2'
import { sha256 } from '../../shared/hash'
import JSZip from 'jszip'
import { readV2SourceInputs } from './assembly'
import { writeV2Bibtex } from './bibtex'
import type { V2Snapshot } from './types'

export type V2SourceOptions = Omit<Extract<V2Request, { action: 'exportSource' }>, 'action'>
export const defaultSourceOptions: Readonly<Required<V2SourceOptions>> = {
  delivery: 'zip',
  citationMode: 'formatted',
  includeBibtex: true,
  singleFile: false
}

const sourceFile =
  /^(?:main\.tex|references\.tex|sections\/\d{2,4}-[a-z0-9][a-z0-9-]{0,59}\.tex|figures\/fig-\d{2,4}-[0-9a-f]{8}\.(?:png|jpg))$/u
const maxSourceBytes = 128 * 1024 * 1024
const zipDate = new Date('1980-01-01T00:00:00.000Z')

export function prepareV2Source(
  snapshot: V2Snapshot,
  toolchain: string | null,
  previewVerified: boolean,
  options: Readonly<Required<V2SourceOptions>>
) {
  const { citationMode, singleFile, includeBibtex } = options
  const files = new Map(snapshot.files)
  const manifestBytes = files.get('manifest.json')
  const assemblyManifest = manifestBytes ? JSON.parse(manifestBytes.toString('utf8')) : {}
  files.delete('manifest.json')
  validateSourceFiles(files)

  const inputs = readV2SourceInputs(snapshot)
  const submission = citationMode === 'cite'
  let main = files.get('main.tex')?.toString('utf8') ?? ''
  if (submission) {
    if (inputs === undefined) throw new Error('Submission export requires accepted source inputs')
    for (const [file, bytes] of inputs.citeSections()) files.set(file, bytes)
    files.delete('references.tex')
    const bibliography = inputs.layout.includeReferences
      ? '\\bibliography{references}'
      : '\\setbox0=\\vbox{\\bibliography{references}}'
    const ending =
      inputs.items.length === 0
        ? '\\end{document}'
        : ['\\bibliographystyle{plain}', bibliography, '\\end{document}'].join('\n')
    main = main.replace(
      /(?:\\input\{references\.tex\}\n)?\\end\{document\}\n$/u,
      () => `${ending}\n`
    )
  }
  if (singleFile) {
    main = main.replace(/^\\input\{([^{}]+\.tex)\}\n/gmu, (_, file: string) => {
      const section = files.get(file)
      if (section === undefined) throw new Error('Missing source file during single-file merge')
      files.delete(file)
      return section.toString('utf8')
    })
  }
  files.set('main.tex', Buffer.from(main))
  const bibliography =
    submission || (includeBibtex && (inputs?.layout.includeReferences ?? true))
      ? writeV2Bibtex(inputs?.items ?? [])
      : undefined
  if (bibliography !== undefined) files.set('references.bib', bibliography.bytes)
  const verified = previewVerified && !singleFile && !submission
  const lines = [
    verified
      ? 'Verified: the formatted TeX passed WriteLLM publication preflight.'
      : 'Unverified source. This TeX has not passed WriteLLM publication preflight.',
    '',
    'Open main.tex with XeLaTeX. For Overleaf, upload the project and select XeLaTeX.',
    ...(submission && inputs?.items.length
      ? ['Run XeLaTeX, BibTeX, then XeLaTeX twice to resolve citations.']
      : submission
        ? []
        : [
            'For an offline rebuild with the matching Tectonic resource bundle:',
            'tectonic --bundle <local-bundle> --only-cached --untrusted main.tex'
          ]),
    ...(bibliography?.losses.length
      ? ['See bibliographyLosses in manifest.json for fields that changed in BibTeX.']
      : []),
    '',
    'Check the final log for missing fonts, glyphs, assets, and references.',
    'manifest.json lists SHA-256 checksums for the other files in this project.',
    ''
  ]
  files.set('README.txt', Buffer.from(lines.join('\n')))
  const inventory = [...files]
    .sort(([a], [b]) => (a < b ? -1 : Number(a > b)))
    .map(([file, bytes]) => ({ file, bytes: bytes.length, sha256: sha256(bytes) }))
  const manifest = {
    ...assemblyManifest,
    version: 2,
    entry: 'main.tex',
    inputDigest: snapshot.digest,
    compilerIdentity: toolchain,
    verified,
    citationMode,
    singleFile,
    files: inventory,
    ...(bibliography === undefined ? {} : { bibliographyLosses: bibliography.losses })
  }
  const exportManifest = Buffer.from(`${canonicalJson(manifest)}\n`)
  const size = inventory.reduce((size, item) => size + item.bytes, exportManifest.length)
  if (size > maxSourceBytes || files.size >= 2000)
    throw new Error('Invalid source package inventory')
  files.set('manifest.json', exportManifest)
  return { files, verified, size }
}

function validateSourceFiles(files: ReadonlyMap<string, Buffer>): void {
  if (
    !files.has('main.tex') ||
    files.size >= 2000 ||
    [...files.keys()].some((file) => !sourceFile.test(file)) ||
    [...files.values()].reduce((size, bytes) => size + bytes.length, 0) > maxSourceBytes
  ) {
    throw new Error('Invalid source package inventory')
  }
}

export function zipV2Source(files: ReadonlyMap<string, Buffer>): Promise<Buffer> {
  const zip = new JSZip()
  for (const [file, bytes] of files) zip.file(file, bytes, { date: zipDate, createFolders: false })
  return zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' })
}
