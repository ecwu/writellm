import {
  contentTabId,
  type WorkbenchContent,
  type WorkbenchLayout
} from '../../../../shared/contracts/workbench'

export type ContentTab =
  | WorkbenchContent
  | { kind: 'manuscript' }
  | { kind: 'notebook'; notebookId: string; number: number }

export function tabId(tab: ContentTab): string {
  if (tab.kind === 'notebook') return `notebook:${tab.notebookId}`
  if (tab.kind === 'manuscript') return tab.kind
  return contentTabId(tab)
}

export function restoreContentTabs(layout: WorkbenchLayout | null, v2: boolean) {
  const stored = layout?.tabs ?? []
  const compatible = v2 ? stored.filter((tab) => tab.kind !== 'section') : stored
  const tabs: ContentTab[] = v2 ? [{ kind: 'manuscript' }, ...compatible] : compatible
  const activeTab = tabs.find((tab) => tabId(tab) === layout?.activeTabId) ?? tabs[0]
  return {
    tabs,
    activeId: activeTab ? tabId(activeTab) : null,
    preserveStoredLayout: compatible.length !== stored.length
  }
}
