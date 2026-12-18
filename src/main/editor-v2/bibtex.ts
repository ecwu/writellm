import { Cite } from '@citation-js/core'
import '@citation-js/plugin-bibtex'
import { canonicalJson } from '../../shared/canonical-json'
import { CITATION_KEY_PATTERN, type CslItem } from '../../shared/contracts/references'
import { escapeLatex } from '../manuscript/latex-publication'

const entryTypes = new Map([
  ['article-journal', 'article'],
  ['article-magazine', 'article'],
  ['article-newspaper', 'article'],
  ['book', 'book'],
  ['chapter', 'incollection'],
  ['paper-conference', 'inproceedings'],
  ['report', 'techreport'],
  ['manuscript', 'unpublished']
])

export function writeV2Bibtex(items: readonly CslItem[]) {
  const keys = new Set<string>()
  const entries = [...items].sort((a, b) => (a.id < b.id ? -1 : Number(a.id > b.id)))
  const content = entries
    .map((item) => {
      if (!CITATION_KEY_PATTERN.test(item.id) || keys.has(item.id))
        throw new Error('Invalid project bibliography key')
      keys.add(item.id)
      return formatEntry(item)
    })
    .join('\n\n')
  const restored =
    content === '' ? [] : (new Cite(content).format('data', { format: 'object' }) as CslItem[])
  const byKey = new Map(restored.map((item) => [item['citation-key'] ?? item.id, item]))
  if (byKey.size !== keys.size || restored.length !== keys.size)
    throw new Error('The BibTeX inventory does not match project References')
  const losses = entries.flatMap((source) => {
    const result = byKey.get(source.id)
    if (result === undefined) throw new Error('A project citation key was lost in BibTeX')
    const fields = (
      [
        'type',
        'title',
        'author',
        'editor',
        'issued',
        'container-title',
        'DOI',
        'ISBN',
        'URL'
      ] as const
    ).filter(
      (field) => canonicalJson(source[field] ?? null) !== canonicalJson(result[field] ?? null)
    )
    return fields.length === 0 ? [] : [{ citationKey: source.id, fields }]
  })
  return { bytes: Buffer.from(content === '' ? '' : `${content}\n`), losses }
}

function formatEntry(item: CslItem): string {
  const type = entryTypes.get(item.type) ?? 'misc'
  const [year, month] = item.issued?.['date-parts'][0] ?? []
  const fields = new Map<string, string>()
  const add = (field: string, value: unknown) => {
    const text = fieldText(value)
    if (text !== '') fields.set(field, escapeBibtex(text))
  }
  add('title', item.title)
  add(type === 'article' ? 'journal' : 'booktitle', item['container-title'])
  add(type === 'techreport' ? 'institution' : 'publisher', item.publisher)
  add('address', item['publisher-place'])
  add('volume', item.volume)
  add('number', item.issue)
  add('pages', item.page)
  add('edition', item.edition)
  if (/^-?\d{1,4}$/u.test(String(year))) add('year', year)
  if (/^(?:[1-9]|1[0-2])$/u.test(String(month))) add('month', month)
  add('doi', item.DOI)
  add('isbn', item.ISBN)
  add('url', item.URL)
  for (const role of ['author', 'editor'] as const) {
    const names = item[role]?.map(formatName).filter(Boolean).join(' and ')
    if (names) fields.set(role, names)
  }
  const lines = [...fields].map(([field, value]) => `  ${field} = {${value}},`)
  return [`@${type}{${item.id},`, ...lines, '}'].join('\n')
}

function fieldText(value: unknown): string {
  if (typeof value === 'string') return value.replace(/[\p{Cc}\uFEFF\uD800-\uDFFF]/gu, ' ').trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (Array.isArray(value))
    return value
      .filter((part) => typeof part === 'string')
      .map(fieldText)
      .filter(Boolean)
      .join('; ')
  return ''
}

function formatName(person: NonNullable<CslItem['author']>[number]): string {
  const literal = escapeBibtex(fieldText(person.literal))
  if (literal !== '') return `{${literal}}`
  const family = escapeBibtex(fieldText(person.family))
  const given = escapeBibtex(fieldText(person.given))
  if (family === '' && given === '') return ''
  if (family === '') return `{${given}}`
  if (given === '') return `{${family}}`
  return `{${family}}, {${given}}`
}

function escapeBibtex(value: string): string {
  // BibTeX counts braces in braced fields. Use balanced TeX commands for literal braces.
  return escapeLatex(value).replace(/\\([{}])/gu, (_, brace: string) =>
    brace === '{' ? '\\textbraceleft{}' : '\\textbraceright{}'
  )
}
