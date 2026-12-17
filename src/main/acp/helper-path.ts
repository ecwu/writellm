import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { acpError } from './errors'

/**
 * Resolves only WriteLLM's built byte-forwarder. The first path is the normal
 * packaged/development bundle layout; the others support source test runners.
 */
export function bundledAcpMcpHelperPath(): string {
  const candidates = [
    resolve(__dirname, 'acp-mcp-stdio.js'),
    resolve(__dirname, '../../../../out/main/acp-mcp-stdio.js'),
    resolve(process.cwd(), 'out/main/acp-mcp-stdio.js')
  ]
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    if (statSync(candidate).isFile()) return candidate
  }
  throw acpError(
    'ACP_MCP_UNSUPPORTED',
    new Error('The bundled ACP MCP stdio helper is missing. Build the application first.')
  )
}
