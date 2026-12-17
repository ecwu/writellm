import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { useKnowledgeLibrary } from './use-knowledge-library'

type Library = ReturnType<typeof useKnowledgeLibrary>

function Probe({ read }: { read(library: Library): void }) {
  read(useKnowledgeLibrary('session', vi.fn()))
  return null
}

function fixture(bibliographySnapshot: () => Promise<unknown>, readTitle: () => string) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } })
  const listReferences = vi.fn(async () => [{ title: readTitle() }])
  vi.stubGlobal('window', { desktop: { knowledge: { bibliographySnapshot, listReferences } } })
  onTestFinished(() => {
    client.clear()
    vi.unstubAllGlobals()
  })

  const render = () => {
    let library: Library | undefined
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <Probe
          read={(value) => {
            library = value
          }}
        />
      </QueryClientProvider>
    )
    if (library === undefined) throw new Error('Knowledge library did not render')
    return library
  }
  return { render, listReferences }
}

describe('Knowledge library on project open', () => {
  it('waits for the initial metadata sync before caching titles, without delaying file reads', async () => {
    let title = 'Old title'
    const { render, listReferences } = fixture(
      async () => {
        title = 'Revised title'
        return { candidates: [] }
      },
      () => title
    )
    const initial = render()
    expect(initial.itemsQuery.isEnabled).toBe(true)
    expect(initial.referencesQuery.isEnabled).toBe(false)
    await initial.connectorQuery.refetch()
    const synced = render()
    expect(synced.referencesQuery.isEnabled).toBe(true)
    await synced.referencesQuery.refetch()
    expect(render().references[0]?.title).toBe('Revised title')
    expect(listReferences).toHaveBeenCalledTimes(1)
  })

  it.each(['missing', 'disconnected'])(
    'reads local titles when the export is %s',
    async (state) => {
      const { render } = fixture(
        async () => {
          if (state === 'missing') throw new Error('Export unavailable')
          return null
        },
        () => 'Local title'
      )
      const request = render().connectorQuery.refetch({ throwOnError: true })
      if (state === 'missing') await expect(request).rejects.toThrow('Export unavailable')
      else await expect(request).resolves.toMatchObject({ data: null })
      const local = render()
      expect(local.referencesQuery.isEnabled).toBe(true)
      await local.referencesQuery.refetch()
      expect(render().references[0]?.title).toBe('Local title')
    }
  )
})
