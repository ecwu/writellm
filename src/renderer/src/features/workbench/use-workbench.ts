import { reportRendererOperationError as reportWorkbenchError } from '../../diagnostics'
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  WorkbenchContent,
  WorkbenchTool,
  WorkbenchLayout
} from '../../../../shared/contracts/workbench'
import type { NotebookChatSnapshot } from '../../../../shared/contracts/notebook'
import { restoreContentTabs, tabId, type ContentTab } from './content-tabs'

export { tabId, type ContentTab } from './content-tabs'
export { reportRendererOperationError as reportWorkbenchError } from '../../diagnostics'
export interface WorkbenchActions {
  flush(): Promise<boolean>
  activateSection(id: string): Promise<void>
  setWorkspace(kind: ContentTab['kind'] | 'manuscript'): void
  clearSelection(): void
}
export function useWorkbench(
  projectSessionId: string,
  actions: React.RefObject<WorkbenchActions>,
  onError: (message: string) => void,
  v2 = false
) {
  const [tabs, setTabs] = useState<ContentTab[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [initialLayout, setInitialLayout] = useState<WorkbenchLayout | null>(null)
  const [toolRequest, setToolRequest] = useState<{ kind: WorkbenchTool; open: boolean } | null>(
    null
  )
  const requestTool = useCallback(
    (kind: WorkbenchTool, open = true) => setToolRequest({ kind, open }),
    []
  )
  const [closeRequest, setCloseRequest] = useState<ContentTab | null>(null)
  const live = useRef(true)
  const state = useRef({ tabs, activeId })
  state.current = { tabs, activeId }
  const tools = useRef<WorkbenchLayout['tools']>(null)
  const notebookStates = useRef(
    new Map<string, { snapshot: NotebookChatSnapshot | null; draft: string }>()
  )
  const [notebookStatus, setNotebookStatus] = useState<Record<string, string>>({})
  const recent = useRef<string[]>([])
  const confirmation = useRef<((confirmed: boolean) => void) | null>(null)
  const nextNotebook = useRef(1)
  const serial = useRef<Promise<unknown>>(Promise.resolve())
  const saveSerial = useRef<Promise<void>>(Promise.resolve())
  const initialized = useRef(false)
  const preserveStoredLayout = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const errorRef = useRef(onError)
  errorRef.current = onError
  const save = useCallback(
    async (closingToken?: string) => {
      if (!initialized.current || !live.current || preserveStoredLayout.current) return
      if (timer.current) clearTimeout(timer.current)
      const current = state.current
      const retained = current.tabs.filter(
        (tab): tab is WorkbenchContent => tab.kind !== 'notebook' && tab.kind !== 'manuscript'
      )
      const activeTabId =
        current.activeId === 'manuscript'
          ? null
          : retained.some((tab) => tabId(tab) === current.activeId)
            ? current.activeId
            : (recent.current.find((id) => retained.some((tab) => tabId(tab) === id)) ??
              (retained[0] ? tabId(retained[0]) : null))
      const layout: WorkbenchLayout = {
        version: 1,
        tabs: retained,
        activeTabId,
        tools: tools.current
      }
      const operation = saveSerial.current.then(() =>
        window.desktop.workbench.save({
          projectSessionId,
          layout,
          ...(closingToken ? { closingToken } : {})
        })
      )
      saveSerial.current = operation.catch((err) => {
        reportWorkbenchError(err, 'workbench.layout.save')
        errorRef.current('Workspace layout could not be saved. Your documents are unaffected.')
      })
      await saveSerial.current
    },
    [projectSessionId]
  )
  const scheduleSave = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      void save()
    }, 400)
  }, [save])
  const commit = useCallback(
    (nextTabs: ContentTab[], id: string | null) => {
      if (id) recent.current = [id, ...recent.current.filter((item) => item !== id)]
      state.current = { tabs: nextTabs, activeId: id }
      setTabs(nextTabs)
      setActiveId(id)
      scheduleSave()
    },
    [scheduleSave]
  )
  const enqueue = useCallback(<T>(operation: () => Promise<T>): Promise<T | undefined> => {
    const next = serial.current.then(async () => {
      if (live.current) return await operation()
      return undefined
    })
    serial.current = next.catch((err) => {
      reportWorkbenchError(err, 'workbench.navigation')
      errorRef.current('The workspace action failed. Try again.')
    })
    // The serial queue catch above reports the original error and presents recovery UI.
    // error-handling: allow owner=workbench reason=queue-recovery
    return next.catch(() => undefined)
  }, [])
  const showTab = useCallback(
    (tab: ContentTab) => {
      actions.current.setWorkspace(tab.kind === 'section' ? 'manuscript' : tab.kind)
      const current = state.current
      const id = tabId(tab)
      commit(
        current.tabs.some((item) => tabId(item) === id) ? current.tabs : [...current.tabs, tab],
        id
      )
    },
    [actions, commit]
  )
  const activate = useCallback(
    async (tab: ContentTab, flushed = false) => {
      if (v2 && tab.kind === 'section') return false
      if ((!flushed && !(await actions.current.flush())) || !live.current) return false
      if (tab.kind === 'section') await actions.current.activateSection(tab.sectionId)
      if (!live.current) return false
      if (tab.kind !== 'section') actions.current.clearSelection()
      showTab(tab)
      return true
    },
    [actions, showTab, v2]
  )
  const open = useCallback((tab: ContentTab) => enqueue(() => activate(tab)), [activate, enqueue])
  useEffect(() => {
    if (!v2) return
    const revealManuscript = (): void => {
      if (state.current.activeId !== 'manuscript') void open({ kind: 'manuscript' })
    }
    window.addEventListener('writellm:render', revealManuscript)
    return () => window.removeEventListener('writellm:render', revealManuscript)
  }, [open, v2])
  const didActivateSection = useCallback(
    (sectionId: string) => showTab(v2 ? { kind: 'manuscript' } : { kind: 'section', sectionId }),
    [showTab, v2]
  )
  const newNotebook = useCallback(
    () =>
      enqueue(async () => {
        if (state.current.tabs.filter((tab) => tab.kind === 'notebook').length >= 10) {
          errorRef.current('Up to 10 Notebooks may be open. Close one before creating another.')
          return
        }
        if (!(await actions.current.flush()) || !live.current) return
        const snapshot = await window.desktop.notebook.create({ projectSessionId })
        if (!live.current) return
        notebookStates.current.set(snapshot.notebookId, { snapshot, draft: '' })
        await activate(
          {
            kind: 'notebook',
            notebookId: snapshot.notebookId,
            number: nextNotebook.current++
          },
          true
        )
      }),
    [actions, activate, enqueue, projectSessionId]
  )
  const openNotebook = useCallback(() => {
    const current = state.current
    const tab =
      current.tabs.find((item) => item.kind === 'notebook' && tabId(item) === current.activeId) ??
      recent.current.flatMap((id) =>
        current.tabs.filter((item) => item.kind === 'notebook' && tabId(item) === id)
      )[0]
    return tab ? open(tab) : newNotebook()
  }, [newNotebook, open])
  const close = useCallback(
    (tab: ContentTab) =>
      enqueue(async () => {
        const id = tabId(tab)
        if (!state.current.tabs.some((item) => tabId(item) === id)) return
        if (!(await actions.current.flush()) || !live.current) return
        if (tab.kind === 'notebook') {
          const status = notebookStates.current.get(tab.notebookId)
          if (
            !status ||
            status.draft.length > 0 ||
            status.snapshot === null ||
            status.snapshot.messages.length > 0 ||
            status.snapshot.phase !== 'idle'
          ) {
            const confirmed = await new Promise<boolean>((resolve) => {
              confirmation.current = resolve
              setCloseRequest(tab)
            })
            if (!confirmed || !live.current) return
          }
          await window.desktop.notebook.destroy({ projectSessionId, notebookId: tab.notebookId })
          notebookStates.current.delete(tab.notebookId)
        }
        const current = state.current
        const index = current.tabs.findIndex((item) => tabId(item) === id)
        const remaining = current.tabs.filter((item) => tabId(item) !== id)
        const next =
          current.activeId === id
            ? remaining[Math.min(index, remaining.length - 1)]
            : remaining.find((item) => tabId(item) === current.activeId)
        commit(remaining, next ? tabId(next) : null)
        if (next && current.activeId === id) await activate(next, true)
        if (!next) actions.current.clearSelection()
      }),
    [actions, activate, commit, enqueue, projectSessionId]
  )
  useEffect(() => {
    live.current = true
    void window.desktop.workbench
      .read({ projectSessionId })
      .then((layout) => {
        if (!live.current) return
        tools.current = layout?.tools ?? null
        setInitialLayout(layout)
        const restored = restoreContentTabs(layout, v2)
        preserveStoredLayout.current = restored.preserveStoredLayout
        if (layout || v2) commit(restored.tabs, restored.activeId)
        initialized.current = true
        setReady(true)
      })
      .catch((err) => {
        reportWorkbenchError(err, 'workbench.layout.restore')
        if (live.current) {
          if (v2) commit([{ kind: 'manuscript' }], 'manuscript')
          initialized.current = true
          setReady(true)
          errorRef.current(
            'Workspace layout could not be restored. The default layout will be used.'
          )
        }
      })
    return () => {
      live.current = false
      confirmation.current?.(false)
      if (timer.current) clearTimeout(timer.current)
    }
  }, [commit, projectSessionId, v2])
  return {
    tabs,
    toolRequest,
    requestTool,
    activeId,
    ready,
    initialLayout,
    closeRequest,
    confirmClose(confirmed: boolean) {
      confirmation.current?.(confirmed)
      confirmation.current = null
      setCloseRequest(null)
    },
    notebookStatus,
    updateNotebook(notebookId: string, snapshot: NotebookChatSnapshot | null, draft: string) {
      notebookStates.current.set(notebookId, { snapshot, draft })
      const status =
        snapshot?.phase !== 'idle'
          ? (snapshot?.phase ?? 'loading')
          : snapshot.lastError
            ? 'error'
            : 'idle'
      setNotebookStatus((previous) =>
        previous[notebookId] === status ? previous : { ...previous, [notebookId]: status }
      )
    },
    enqueue,
    openRecentSection() {
      return enqueue(async () => {
        if (v2) {
          return (await activate({ kind: 'manuscript' }))
            ? ({ status: 'manuscript' } as const)
            : ({ status: 'blocked' } as const)
        }
        const tab = recent.current.flatMap((id) =>
          state.current.tabs.filter((item) => item.kind === 'section' && tabId(item) === id)
        )[0]
        if (tab?.kind !== 'section') {
          requestTool('outline')
          return { status: 'missing' } as const
        }
        return (await activate(tab))
          ? ({ status: 'activated', sectionId: tab.sectionId } as const)
          : ({ status: 'blocked' } as const)
      })
    },
    open,
    close,
    newNotebook,
    openNotebook,
    didActivateSection,
    save,
    reorder(ids: string[]) {
      const current = state.current
      commit(
        ids.flatMap((id) => current.tabs.filter((tab) => tabId(tab) === id)),
        current.activeId
      )
    },
    setTools(value: WorkbenchLayout['tools']) {
      tools.current = value
      scheduleSave()
    },
    reconcileSections(ids: Set<string>) {
      const current = state.current
      const valid = current.tabs.filter((tab) => tab.kind !== 'section' || ids.has(tab.sectionId))
      if (valid.length === current.tabs.length) return
      const active = valid.find((tab) => tabId(tab) === current.activeId) ?? valid[0]
      commit(valid, active ? tabId(active) : null)
      if (active && tabId(active) !== current.activeId) void enqueue(() => activate(active, true))
      if (!active) actions.current.clearSelection()
    }
  }
}
export type WorkbenchController = ReturnType<typeof useWorkbench>
