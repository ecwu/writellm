import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { citationNetworkBoundary } from './scripts/citation-network-boundary'

export default defineConfig({
  main: {
    plugins: [citationNetworkBoundary()],
    resolve: {
      alias: {
        'node-fetch': resolve('src/workers/network-denied.ts'),
        'sync-fetch': resolve('src/workers/network-denied.ts')
      }
    },
    build: {
      externalizeDeps: {
        exclude: [
          '@citation-js/core',
          '@citation-js/plugin-bibtex',
          '@citation-js/plugin-csl',
          '@earendil-works/pi-agent-core',
          '@earendil-works/pi-ai'
        ]
      },
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          'agent-worker': resolve('src/workers/agent-model.ts'),
          'logging-fixture': resolve('src/main/observability/logging-fixture.ts'),
          'index-worker': resolve('src/workers/index-worker.ts'),
          'background-worker': resolve('src/workers/background-worker.ts'),
          'acp-mcp-stdio': resolve('src/main/acp/mcp-stdio-entry.ts')
        }
      }
    }
  },
  preload: {
    build: {
      externalizeDeps: {
        exclude: ['zod']
      }
    }
  },
  renderer: {
    publicDir: resolve('src/renderer/public'),
    resolve: {
      alias: {
        '@': resolve('src/renderer/src'),
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react(), tailwindcss()]
  }
})
