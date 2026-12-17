import { useCallback, useEffect, useRef, useState } from 'react'
import type { AcpModelCatalog, AcpModelSelection } from '../../../../shared/contracts/acp-harness'
import type { AgentSessionRecord } from '../../../../shared/contracts/agent-ipc'
import { reportRendererOperationError } from '../../diagnostics'
import { errorMessage, upsertSession } from './agent-panel-logic'

export type AcpCatalogState = {
  key: string
  catalog: AcpModelCatalog
}

export function acpCatalogForKey(
  state: AcpCatalogState | null,
  key: string | null
): AcpModelCatalog | null {
  return state?.key === key ? state.catalog : null
}

export function acpModelCatalogReady(input: {
  catalog: AcpModelCatalog | null
  loading: boolean
  selectionPending: boolean
  error: string | null
}): boolean {
  return (
    input.catalog !== null &&
    !input.catalog.selectionStale &&
    !input.selectionPending &&
    !input.loading &&
    input.error === null
  )
}

export function useAgentAcpModelCatalog(input: {
  projectSessionId: string
  activeSession: AgentSessionRecord | null
  open: boolean
  setSessions: React.Dispatch<React.SetStateAction<AgentSessionRecord[]>>
}) {
  const { projectSessionId, activeSession, open, setSessions } = input
  const agentSessionId = activeSession?.agentSessionId ?? null
  const harness = activeSession?.harness ?? null
  const agent = harness?.type === 'acp' && activeSession?.status === 'active' ? harness.agent : null
  const discoveryIdle = activeSession?.workflowState === 'idle'
  const catalogKey = agentSessionId !== null && agent !== null ? `${agentSessionId}:${agent}` : null
  const [catalogState, setCatalogState] = useState<AcpCatalogState | null>(null)
  const catalog = acpCatalogForKey(catalogState, catalogKey)
  const [loading, setLoading] = useState(false)
  const [selectionPending, setSelectionPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const generationRef = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    if (!open || !discoveryIdle || catalogKey === null || agentSessionId === null) return
    const generation = ++generationRef.current
    setLoading(true)
    setError(null)
    try {
      const next = await window.desktop.agent.acpModelCatalog({
        projectSessionId,
        agentSessionId
      })
      if (generationRef.current !== generation) return
      setCatalogState({ key: catalogKey, catalog: next })
    } catch (cause) {
      if (generationRef.current !== generation) return
      reportRendererOperationError(cause, 'agent.acp-model-catalog.load')
      setError(errorMessage(cause))
    } finally {
      if (generationRef.current === generation) setLoading(false)
    }
  }, [agentSessionId, catalogKey, discoveryIdle, open, projectSessionId])

  useEffect(() => {
    generationRef.current += 1
    setError(null)
    setLoading(false)
    setSelectionPending(false)
    if (catalogKey === null) {
      setCatalogState(null)
      return
    }
    setCatalogState((current) => (current?.key === catalogKey ? current : null))
    if (!open || !discoveryIdle) return
    void refresh()
    return () => {
      generationRef.current += 1
    }
  }, [catalogKey, discoveryIdle, open, refresh])

  const setAcpModelSelection = async (selection: AcpModelSelection): Promise<boolean> => {
    if (
      !open ||
      !discoveryIdle ||
      agentSessionId === null ||
      catalogKey === null ||
      catalog === null
    ) {
      return false
    }
    const generation = ++generationRef.current
    setLoading(true)
    setSelectionPending(true)
    setError(null)
    try {
      const updated = await window.desktop.agent.setAcpModelSelection({
        projectSessionId,
        agentSessionId,
        selection
      })
      if (generationRef.current !== generation) return false
      setSessions((current) => upsertSession(current, updated))
      setCatalogState((current) =>
        current?.key !== catalogKey
          ? current
          : {
              key: catalogKey,
              catalog: { ...current.catalog, selection, selectionStale: false } as AcpModelCatalog
            }
      )
      return true
    } catch (cause) {
      if (generationRef.current !== generation) return false
      reportRendererOperationError(cause, 'agent.acp-model-catalog.select')
      setError(errorMessage(cause))
      return false
    } finally {
      if (generationRef.current === generation) {
        setLoading(false)
        setSelectionPending(false)
      }
    }
  }

  return {
    catalog,
    loading,
    selectionPending,
    error,
    refresh,
    setAcpModelSelection
  }
}
