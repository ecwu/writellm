import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import type { CslItem } from '../../shared/contracts/references'
import { sha256 } from '../../shared/hash'
import type { ProjectContext } from '../project/project-context'
import { ProjectFilesystem } from '../project/project-filesystem'
import { assembleV2, validateTex } from './assembly'
import { defaultSourceOptions, prepareV2Source, zipV2Source } from './rendering-source'
import { V2TexError } from './tex-grammar'
import type { V2Fragment } from '../../shared/contracts/editor-v2'

const cleanup: Array<() => void | Promise<void>> = []
const assetId = 'c966e7c2-fe9b-4009-9100-40d59ab10b42'
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbugAAAABJRU5ErkJggg==',
  'base64'
)
const csl: CslItem = {
  id: 'foreign-item-id',
  title: 'The 50% trial & its results',
  type: 'article-journal',
  author: [{ family: 'Rivera', given: 'Tania' }],
  issued: { 'date-parts': [[2023]] }
}

afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run()
})

function fragment(source: string): V2Fragment {
  return { fragmentId: randomUUID(), source }
}

async function fixture(sources: V2Fragment[][]) {
  const root = await mkdtemp(join(tmpdir(), 'writellm-v2-assembly-'))
  cleanup.push(() => rm(root, { force: true, recursive: true }))
  const db = new Database(':memory:')
  cleanup.push(() => {
    db.close()
  })
  db.exec(`
    CREATE TABLE project_meta(singleton_id INTEGER, manuscript_layout_json TEXT);
    INSERT INTO project_meta VALUES (1, NULL);
    CREATE TABLE sections(section_id TEXT, current_revision_id TEXT, deleted_at TEXT);
    CREATE TABLE section_revisions(
      section_revision_id TEXT, section_id TEXT, content_schema_version INTEGER,
      content_body_retained INTEGER, content_json TEXT, content_hash TEXT
    );
  `)
  const outline = sources.map((fragments, index) => {
    const sectionId = randomUUID()
    const currentRevisionId = randomUUID()
    db.prepare('INSERT INTO sections VALUES (?, ?, NULL)').run(sectionId, currentRevisionId)
    const json = JSON.stringify(fragments)
    db.prepare('INSERT INTO section_revisions VALUES (?, ?, 6, 1, ?, ?)').run(
      currentRevisionId,
      sectionId,
      json,
      sha256(`v6:${json}`)
    )
    return {
      sectionId,
      currentRevisionId,
      title: index === 0 ? 'Title & 100%' : 'Second',
      level: index + 1
    }
  })
  const relative = `manuscript/assets/${sha256(png)}.png`
  const assetPath = join(root, relative)
  await mkdir(dirname(assetPath), { recursive: true })
  await writeFile(assetPath, png)
  const settings = {
    styleId: 'apa',
    locale: 'en-US',
    customStyleRelativePath: null as string | null,
    customStyleSha256: null as string | null
  }
  const context = {
    projectSessionId: randomUUID(),
    filesystem: new ProjectFilesystem(root),
    manuscript: {
      listSections: () => outline,
      getBrief: () => ({ title: 'Writing & research', extensible: { author: 'A. {Writer}' } })
    },
    database: { read: (read: (database: Database.Database) => unknown) => read(db) },
    references: {
      formattingSettings: () => settings,
      list: () => [{ citationKey: 'rivera', csl }]
    },
    manuscriptAssets: {
      get: (requested: string) => {
        if (requested !== assetId) throw new Error('Manuscript asset does not exist')
        return {
          relative_path: relative,
          sha256: sha256(png),
          extension: '.png',
          byte_size: png.length,
          mime_type: 'image/png'
        }
      }
    }
  } as unknown as ProjectContext
  return { context, db, outline, root, assetPath, settings }
}

describe('Editor V2 TeX grammar', () => {
  it('handles multilingual body text, comments, escaped literals and bounded math and tables', () => {
    expect(() =>
      validateTex(
        [
          '多语言 \\textbf{bold} \\% \\#',
          '% \\input{ignored} \\cite{ignored}',
          '\\\\% \\writellmfigure{ignored}',
          '\\(\\left(\\frac{a_1}{b^2}\\right)\\)',
          '\\begin{itemize}\\item Alpha \\item[\\(\\square\\)] Beta\\end{itemize}',
          '\\begin{tabular}{lc}',
          '\\toprule',
          'A & B \\\\',
          '\\bottomrule',
          '\\end{tabular}',
          `\\writellmfigure{${assetId}}{50\\%}{50\\% alt}{0.8}`,
          '\\cite[3–5]{rivera,other-key}'
        ].join('\n')
      )
    ).not.toThrow()
  })

  it.each([
    '\\input{other.tex}',
    '\\includegraphics{/tmp/file}',
    '\\write18{shell}',
    '\\usepackage{foo}',
    '\\def\\a{bad}',
    '\\catcode',
    '\\csname input\\endcsname',
    '\\begin{document}',
    '\\begin{minted}{text}x\\end{minted}',
    '^^5cinput{other.tex}',
    '\\textit{partial',
    '\\textbf unbraced',
    '\\(x$',
    '\\(\\left(x\\)',
    '\\begin{itemize}\\item x\\end{enumerate}',
    '\\begin{tabular}{p{4cm}}x\\end{tabular}',
    '\\begin{tabular}{ll}one \\\\\\end{tabular}',
    '\\begin{tabular}{l}\\end{tabular}',
    '\\cite[4-3]{rivera}',
    '\\cite{rivera,,other}',
    '\\cite{rivera,rivera}',
    '\\cite{../rivera}',
    `\\writellmfigure{${assetId}}{Caption}{alt}{2}`,
    `\\writellmfigure{${assetId}}{\\input{evil}}{alt}{0.8}`
  ])('rejects unsupported or incomplete syntax %s', (source) => {
    expect(() => validateTex(source)).toThrow(V2TexError)
  })

  it('reports the original section line for an invalid command', () => {
    expect(() => validateTex('First\n% comment\n\\include{private}')).toThrow(
      expect.objectContaining({ code: 'invalid_tex', line: 3 })
    )
  })
})

describe('Editor V2 assembly', () => {
  it('assembles controlled TeX and a portable inventory from verified project resources', async () => {
    const first = fragment('Prefix \\cite[3-5]{rivera}\n')
    const second = fragment(
      `\\writellmfigure{${assetId}}{Example \\%}{A \\& B}{0.8}\\label{fig:example}\n\\ref{fig:example}`
    )
    const { context, outline } = await fixture([[first, second], [fragment('Next')]])
    const snapshot = await assembleV2(context, undefined, 'tectonic:test-profile')
    const sectionFile = 'sections/01-title-100.tex'
    const section = snapshot.files.get(sectionFile)?.toString()
    expect(section).toContain('\\section{Title \\& 100\\%}')
    expect(section).toMatch(/Prefix \{\(Rivera, 2023, pp\. 3[–-]5\)\}/u)
    expect(section).not.toContain('\\cite')
    expect(section).toContain('\\caption{Example \\%}\\label{fig:example}\\end{figure}\n')
    expect(section).toContain(
      `\\includegraphics[width=0.8\\linewidth]{figures/fig-01-${sha256(png).slice(0, 8)}.png}`
    )
    expect(snapshot.files.get('references.tex')?.toString()).toContain(
      '50\\% trial \\& its results'
    )
    expect(snapshot.files.get('main.tex')?.toString()).toContain(
      '\\input{sections/01-title-100.tex}\n\\input{sections/02-second.tex}'
    )
    const manifest = JSON.parse(snapshot.files.get('manifest.json')?.toString() ?? '')
    expect(manifest.toolchain.identity).toBe('tectonic:test-profile')
    expect(manifest.figures).toEqual([
      { file: `figures/fig-01-${sha256(png).slice(0, 8)}.png`, alternativeText: 'A & B' }
    ])
    expect(manifest.files).toContainEqual({
      file: sectionFile,
      bytes: Buffer.byteLength(section ?? ''),
      sha256: sha256(section ?? '')
    })
    expect(JSON.stringify(manifest)).not.toContain(outline[0]?.sectionId)
    expect(manifest.citationLocators).toEqual([{ keys: ['rivera'], pages: '3-5' }])
    expect(snapshot.map.slice(0, 3)).toEqual([
      expect.objectContaining({
        file: sectionFile,
        line: 2,
        fragmentId: first.fragmentId,
        start: 0,
        end: first.source.length - 1
      }),
      expect.objectContaining({
        file: sectionFile,
        line: 3,
        fragmentId: second.fragmentId,
        start: 0,
        end: second.source.indexOf('\n')
      }),
      expect.objectContaining({
        file: sectionFile,
        line: 4,
        fragmentId: second.fragmentId,
        start: second.source.indexOf('\n') + 1,
        end: second.source.length
      })
    ])
    const prepared = prepareV2Source(snapshot, 'tectonic:test-profile', false, defaultSourceOptions)
    const zip = await JSZip.loadAsync(await zipV2Source(prepared.files))
    const exported = JSON.parse((await zip.file('manifest.json')?.async('string')) ?? '')
    expect(exported).toMatchObject({ verified: false, inputDigest: snapshot.digest })
    expect(exported.files).toContainEqual(expect.objectContaining({ file: 'references.bib' }))
    for (const { file, sha256: hash } of exported.files) {
      const entry = zip.file(file)
      if (!entry) throw new Error('Missing inventory entry')
      expect(sha256(await entry.async('nodebuffer'))).toBe(hash)
    }
    expect(await zip.file('README.txt')?.async('string')).toContain('Unverified source')
  })

  it('uses Brief metadata, safe filenames, and saved layout in the input digest', async () => {
    const { context, db, outline } = await fixture([[fragment('文')], [fragment('Next')]])
    outline[0].title = '../../.\\../简体'
    outline[1].title = '..\\Café'
    const original = await assembleV2(context)
    expect([...original.files.keys()]).toContain('sections/01-section.tex')
    expect([...original.files.keys()]).toContain('sections/02-cafe.tex')
    expect(original.files.get('main.tex')?.toString()).toContain(
      '\\title{Writing \\& research}\n\\author{A. \\{Writer\\}}'
    )
    expect(original.files.get('main.tex')?.toString()).toContain('a4paper,margin=25mm')
    db.prepare('UPDATE project_meta SET manuscript_layout_json = ?').run(
      JSON.stringify({
        pageSize: 'letter',
        margins: 'compact',
        includeReferences: false,
        includeTableOfContents: true
      })
    )
    const changed = await assembleV2(context)
    expect(changed.digest).not.toBe(original.digest)
    expect(changed.files.get('main.tex')?.toString()).toContain('letterpaper,margin=18mm')
    expect(changed.files.get('main.tex')?.toString()).toContain('\\tableofcontents')
    expect(changed.files.has('references.tex')).toBe(false)
  })

  it('keeps submission and single-file variants out of the verified compiler snapshot', async () => {
    const { context } = await fixture([[fragment('Text \\cite[7-9]{rivera}')]])
    const snapshot = await assembleV2(context)
    const direct = prepareV2Source(snapshot, 'fixture', true, {
      ...defaultSourceOptions,
      includeBibtex: false
    })
    expect(direct.verified).toBe(true)
    expect(direct.files.has('references.bib')).toBe(false)
    const single = prepareV2Source(snapshot, 'fixture', true, {
      ...defaultSourceOptions,
      singleFile: true
    })
    expect(single.verified).toBe(false)
    expect(single.files.get('main.tex')?.toString()).toContain('50\\% trial')
    expect(single.files.has('references.tex')).toBe(false)
    const submission = prepareV2Source(snapshot, 'fixture', true, {
      ...defaultSourceOptions,
      citationMode: 'cite',
      includeBibtex: false,
      singleFile: true
    })
    const main = submission.files.get('main.tex')?.toString()
    expect(main).toContain('Text \\cite[7--9]{rivera}')
    expect(main).toContain('\\bibliographystyle{plain}\n\\bibliography{references}')
    expect(main).not.toContain('\\input')
    expect(submission.files.get('references.bib')?.toString()).toContain('@article{rivera,')
    expect(submission.verified).toBe(false)
    expect(snapshot.files.has('references.bib')).toBe(false)
    expect(snapshot.files.get('sections/01-title-100.tex')?.toString()).not.toContain('\\cite')
  })

  it('reuses the digest across fragment and session identities while rebuilding the map', async () => {
    const { context, outline } = await fixture([[fragment('First line\nSecond line')]])
    const accepted = await assembleV2(context)
    const section = outline[0]
    const first = fragment('First ')
    const second = fragment('line\nSecond line')
    const override = {
      sectionId: section.sectionId,
      revisionId: section.currentRevisionId,
      fragments: [first, second]
    }
    const candidate = await assembleV2({ ...context, projectSessionId: randomUUID() }, override)
    expect(candidate.digest).toBe(accepted.digest)
    expect(candidate.map).toEqual([
      expect.objectContaining({ line: 2, fragmentId: first.fragmentId, start: 0, end: 6 }),
      expect.objectContaining({ line: 2, fragmentId: second.fragmentId, start: 0, end: 4 }),
      expect.objectContaining({ line: 3, fragmentId: second.fragmentId, start: 5, end: 16 })
    ])
    await expect(assembleV2(context, { ...override, revisionId: randomUUID() })).rejects.toThrow(
      'revision has changed'
    )
    expect((await assembleV2(context, undefined, 'another-toolchain')).digest).not.toBe(
      accepted.digest
    )
  })

  it('rejects missing references, duplicate labels, and changed resource bytes', async () => {
    const fixtureData = await fixture([[fragment(`\\writellmfigure{${assetId}}{Caption}{alt}{1}`)]])
    const { context, outline, assetPath } = fixtureData
    const { sectionId, currentRevisionId } = outline[0]
    for (const [source, error] of [
      ['\\cite{missing}', 'citation key is missing'],
      ['\\ref{missing}', 'does not resolve'],
      ['\\label{dup}\\label{dup}', 'Duplicate TeX label']
    ]) {
      await expect(
        assembleV2(context, {
          sectionId,
          revisionId: currentRevisionId,
          fragments: [fragment(source)]
        })
      ).rejects.toThrow(error)
    }
    const altered = Buffer.from(png)
    altered[altered.length - 1] ^= 0xff
    await writeFile(assetPath, altered)
    await expect(assembleV2(context)).rejects.toThrow('failed integrity verification')
  })

  it('verifies registered CSL bytes before formatting and keeps numeric locators', async () => {
    const { context, settings, root } = await fixture([[fragment('Text \\cite[7]{rivera}')]])
    settings.styleId = 'ieee'
    const ieee = await assembleV2(context)
    expect(ieee.files.get('sections/01-title-100.tex')?.toString()).toContain('{[1], p. 7}')
    const hash = sha256('original style')
    settings.styleId = `custom-${hash.slice(0, 16)}`
    settings.customStyleSha256 = hash
    settings.customStyleRelativePath = `.writellm/references/styles/${hash}.csl`
    const stylePath = join(root, settings.customStyleRelativePath)
    await mkdir(dirname(stylePath), { recursive: true })
    await writeFile(stylePath, 'altered style')
    await expect(assembleV2(context)).rejects.toThrow(
      'Custom citation style failed integrity verification'
    )
  })
})
