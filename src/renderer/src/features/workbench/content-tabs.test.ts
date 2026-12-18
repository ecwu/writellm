import { describe, expect, it } from 'vitest'
import { workbenchLayoutSchema, type WorkbenchLayout } from '../../../../shared/contracts/workbench'
import { restoreContentTabs } from './content-tabs'

const sectionId = 'c6176f8e-ba25-4c44-9548-1c89478d187c'
const legacyLayout = {
  version: 1,
  activeTabId: `section:${sectionId}`,
  tabs: [{ kind: 'section', sectionId }, { kind: 'preview' }, { kind: 'knowledge' }],
  tools: null
}
const storedLayout = workbenchLayoutSchema.parse(legacyLayout)

describe('restoreContentTabs', () => {
  it('uses a single Manuscript tab in V2 while preserving the original layout', () => {
    expect(restoreContentTabs(storedLayout, true)).toEqual({
      tabs: [{ kind: 'manuscript' }, { kind: 'knowledge' }],
      activeId: 'manuscript',
      preserveStoredLayout: true
    })
    expect(legacyLayout.tabs).toHaveLength(3)
  })

  it('keeps the active V1 section and removes Preview from the restored order', () => {
    expect(restoreContentTabs(storedLayout, false)).toEqual({
      tabs: [{ kind: 'section', sectionId }, { kind: 'knowledge' }],
      activeId: storedLayout.activeTabId,
      preserveStoredLayout: false
    })
  })

  it('restores a saved active Preview to remaining content in both formats', () => {
    const layout = workbenchLayoutSchema.parse({
      ...legacyLayout,
      activeTabId: 'preview',
      tabs: [{ kind: 'preview' }, { kind: 'knowledge' }, { kind: 'section', sectionId }]
    })
    expect(restoreContentTabs(layout, false).activeId).toBe('knowledge')
    expect(restoreContentTabs(layout, true).activeId).toBe('knowledge')
  })

  it('opens the format default when Preview was the only saved tab', () => {
    const layout = workbenchLayoutSchema.parse({
      ...legacyLayout,
      activeTabId: 'preview',
      tabs: [{ kind: 'preview' }]
    })
    expect(restoreContentTabs(layout, false)).toEqual(restoreContentTabs(null, false))
    expect(restoreContentTabs(layout, true)).toEqual(restoreContentTabs(null, true))
  })

  it('retains the active tool workspace and gives a new V2 project a Manuscript tab', () => {
    const layout: WorkbenchLayout = {
      ...storedLayout,
      tabs: [{ kind: 'assets' }],
      activeTabId: 'assets'
    }
    expect(restoreContentTabs(layout, true)).toEqual({
      tabs: [{ kind: 'manuscript' }, { kind: 'assets' }],
      activeId: 'assets',
      preserveStoredLayout: false
    })
    expect(restoreContentTabs(null, true).tabs).toEqual([{ kind: 'manuscript' }])
    expect(restoreContentTabs(null, false).tabs).toEqual([])
  })
})
