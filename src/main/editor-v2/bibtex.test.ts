import { describe, expect, it } from 'vitest'
import { writeV2Bibtex } from './bibtex'

describe('Editor V2 BibTeX', () => {
  it('uses project keys and escapes TeX while keeping Unicode and omitting private fields', () => {
    const result = writeV2Bibtex([
      {
        id: 'z-source',
        type: 'article-journal',
        title: '试验 {} \\input{private} 50% & x_y ^ # ~',
        'citation-key': 'external-key',
        'container-title': 'Research',
        author: [{ family: 'Rivera', given: 'Tania' }],
        issued: { 'date-parts': [[2023]] },
        file: '/private/reference.pdf',
        note: 'Private note'
      },
      { id: 'a-source', type: 'book', title: 'Title only' }
    ])
    const content = result.bytes.toString()
    expect(content.startsWith('@book{a-source,\n  title = {Title only},\n}')).toBe(true)
    expect(content).toContain('@article{z-source,')
    expect(content).toContain('\\textbackslash{}input\\textbraceleft{}private\\textbraceright{}')
    expect(content).toContain('试验')
    expect(content).toContain('50\\% \\& x\\_y \\textasciicircum{} \\# \\textasciitilde{}')
    expect(content).not.toMatch(/external-key|\/private|Private note|\\input/u)
    expect(result.losses).toEqual([])
  })

  it('reports fields that cannot survive a round trip and rejects unsafe keys', () => {
    expect(
      writeV2Bibtex([
        { id: 'essay', type: 'essay', title: 'Essay', issued: { 'date-parts': [[2023, 5, 6]] } }
      ]).losses
    ).toEqual([{ citationKey: 'essay', fields: ['type', 'issued'] }])
    expect(() => writeV2Bibtex([{ id: '../invalid', type: 'book', title: 'Title' }])).toThrow(
      'Invalid project bibliography key'
    )
  })
})
