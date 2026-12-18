import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { Plugin } from 'vite'
import { citationNetworkBoundary } from './scripts/citation-network-boundary'

function pdfViewerAssets(): Plugin {
  const require = createRequire(import.meta.url)
  const packageRoot = resolve(require.resolve('pdfjs-dist/package.json'), '..')
  const assets = new Map([
    ['pdfjs/pdf.worker.mjs', resolve(packageRoot, 'build/pdf.worker.mjs')],
    ['pdfjs/LICENSE', resolve(packageRoot, 'LICENSE')]
  ])
  for (const directory of ['cmaps', 'standard_fonts', 'wasm']) {
    for (const name of readdirSync(resolve(packageRoot, directory))) {
      if (
        directory === 'wasm' &&
        !name.endsWith('_nowasm_fallback.js') &&
        !name.startsWith('LICENSE')
      ) {
        continue
      }
      assets.set(`pdfjs/${directory}/${name}`, resolve(packageRoot, directory, name))
    }
  }
  return {
    name: 'pdf-viewer-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const key = request.url?.split('?', 1)[0].slice(1) ?? ''
        const file = assets.get(key)
        if (!file) return next()
        response.setHeader(
          'Content-Type',
          /\.m?js$/.test(file) ? 'text/javascript' : 'application/octet-stream'
        )
        response.end(readFileSync(file))
      })
    },
    generateBundle() {
      for (const [fileName, file] of assets) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(file) })
      }
    }
  }
}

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
    plugins: [react(), tailwindcss(), pdfViewerAssets()]
  }
})
