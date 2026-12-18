import { describe, expect, it } from 'vitest'
import { editorV2InputSchema } from '../../shared/contracts/editor-v2'
import { defaultSourceOptions, prepareV2Source } from './rendering-source'
import type { V2Snapshot } from './types'

describe('source delivery contract', () => {
  it('defaults to a formatted archive and rejects paths in renderer requests', () => {
    const input = {
      projectSessionId: '11111111-1111-4111-8111-111111111111',
      request: { action: 'exportSource' }
    }
    expect(editorV2InputSchema.parse(input).request).toEqual({
      action: 'exportSource',
      ...defaultSourceOptions
    })
    expect(
      editorV2InputSchema.safeParse({ ...input, request: { ...input.request, path: 'out.zip' } })
        .success
    ).toBe(false)
  })
  it.each([
    '../private.tex',
    'sections/../private.tex',
    'sections/01-a.tex/other',
    'figures/fig-01-abcdefgh.png',
    'private.synctex.gz'
  ])('rejects unexpected inventory entry %s', (path) => {
    const snapshot: V2Snapshot = {
      files: new Map([
        ['main.tex', Buffer.from('content')],
        [path, Buffer.from('unexpected')]
      ]),
      digest: '0'.repeat(64),
      sections: [],
      map: []
    }
    expect(() => prepareV2Source(snapshot, null, false, defaultSourceOptions)).toThrow(
      'Invalid source package inventory'
    )
  })
})
