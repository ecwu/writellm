import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EditorFlushRequest } from '../../../../shared/contracts/manuscript'
import { registerV2DraftFlush } from '../editor-v2/flush'
import { useWorkspaceFinalFlush } from './use-workspace-final-flush'

const subscription = vi.hoisted(() => ({
  receive: null as ((request: EditorFlushRequest) => void) | null
}))

vi.mock('@/hooks/use-desktop-subscription', () => ({
  useDesktopSubscription: (_subscribe: unknown, receive: (request: EditorFlushRequest) => void) => {
    subscription.receive = receive
  }
}))

vi.mock('../../diagnostics', () => ({ reportRendererOperationError: vi.fn() }))

const request = {
  projectSessionId: '4acb5a24-6fd3-4f90-b65b-c4be20a0f38e',
  sectionId: '7c752043-da80-4006-972d-09573a56749c',
  sectionRevisionId: '59416101-d26d-4ec1-a068-b2c83f93c55c',
  closingToken: 'ecabd583-1f91-4d05-9adc-78e4ad1b1887',
  bodyRequired: true
}

function Workspace(props: {
  saveLayout: (closingToken: string) => Promise<void>
  onFailure: () => void
}): null {
  useWorkspaceFinalFlush({
    projectSessionId: request.projectSessionId,
    workspaceKey: ['workspace'],
    v2: true,
    editorRef: { current: null },
    activeSectionIdRef: { current: null },
    saveLayout: props.saveLayout,
    saveMetadata: async () => true,
    onFailure: props.onFailure
  })
  return null
}

function installFlush() {
  const acknowledgeFlush = vi.fn(async () => {})
  const saveLayout = vi.fn(async () => {})
  const onFailure = vi.fn()
  vi.stubGlobal('window', { desktop: { editor: { acknowledgeFlush } } })

  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Workspace saveLayout={saveLayout} onFailure={onFailure} />
    </QueryClientProvider>
  )
  return { acknowledgeFlush, saveLayout, onFailure }
}

afterEach(() => {
  vi.unstubAllGlobals()
  subscription.receive = null
})

describe('Editor V2 final flush', () => {
  it.each(['close', 'snapshot', 'export', 'mutation'] as const)(
    'saves the draft with the %s token before acknowledging the requested revision',
    async (purpose) => {
      const { acknowledgeFlush, saveLayout } = installFlush()
      const flushDraft = vi.fn(async () => {})
      const unregister = registerV2DraftFlush(flushDraft)
      try {
        subscription.receive?.({ ...request, purpose })
        await vi.waitFor(() =>
          expect(acknowledgeFlush).toHaveBeenCalledWith({ ...request, purpose })
        )
        expect(saveLayout).toHaveBeenCalledWith(request.closingToken)
        expect(flushDraft).toHaveBeenCalledWith(request.closingToken)
        expect(flushDraft).toHaveBeenCalledBefore(acknowledgeFlush)
      } finally {
        unregister()
      }
    }
  )

  it('withholds acknowledgement when the draft could not be saved', async () => {
    const { acknowledgeFlush, onFailure } = installFlush()
    const unregister = registerV2DraftFlush(async () => {
      throw new Error('Draft save failed')
    })
    try {
      subscription.receive?.(request)
      await vi.waitFor(() => expect(onFailure).toHaveBeenCalledOnce())
      expect(acknowledgeFlush).not.toHaveBeenCalled()
    } finally {
      unregister()
    }
  })
})
