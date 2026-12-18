import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MANUSCRIPT_LAYOUT,
  layoutToPublicationOptions,
  manuscriptLayoutSchema
} from './manuscript-layout'

describe('manuscript layout', () => {
  it('uses the project layout defaults and rejects unknown fields', () => {
    expect(manuscriptLayoutSchema.parse({})).toEqual({
      pageSize: 'A4',
      margins: 'standard',
      includeTableOfContents: false,
      includeReferences: true
    })
    expect(() => manuscriptLayoutSchema.parse({ marginMm: 25 })).toThrow()
  })

  it.each([
    ['standard', 25],
    ['compact', 18],
    ['wide', 32]
  ] as const)('maps %s margins to the same measurement on each edge', (margins, mm) => {
    expect(
      layoutToPublicationOptions({
        ...DEFAULT_MANUSCRIPT_LAYOUT,
        pageSize: 'letter',
        margins,
        includeReferences: false
      })
    ).toMatchObject({
      pageSize: 'letter',
      marginsMm: { top: mm, right: mm, bottom: mm, left: mm },
      includeReferences: false
    })
  })
})
