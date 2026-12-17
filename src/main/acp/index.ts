import type { AcpNativeModelCatalog } from '../../shared/contracts/acp-harness'
import { acpPreferredModeIds, getAcpLaunchSpec } from './catalog'
import { runAcpModelDiscovery, type AcpModelDiscoveryOptions } from './discovery'
import { AcpJsonRpcConnection } from './json-rpc'
import { bundledAcpMcpHelperPath } from './helper-path'
import { launchAcpProcess } from './launcher'
import { createAcpMcpStdioHost } from './mcp-stdio-host'
import { runAcpTurn } from './turn'
import type { AcpTurnOptions, AcpTurnResult } from './types'

export { AcpTurnError } from './errors'
export type {
  AcpContinuationAuthorization,
  AcpContinuationRequest,
  AcpHarnessId,
  AcpModelToolSpec,
  AcpAvailableCommand,
  AcpAvailableCommandsEvent,
  AcpCompactionEvent,
  AcpCompactionSummaryEvent,
  AcpNoticeEvent,
  AcpPlanEntry,
  AcpPlanEvent,
  AcpPlanRemovedEvent,
  AcpPlanUpdateEvent,
  AcpSessionInfoEvent,
  AcpStopReason,
  AcpUsageEvent,
  AcpTextEvent,
  AcpThoughtEvent,
  AcpToolCallEvent,
  AcpToolCallStatus,
  AcpToolRequest,
  AcpToolResponse,
  AcpTransportMode,
  AcpTurnEvent,
  AcpTurnLogger,
  AcpTurnOptions,
  AcpTurnResult
} from './types'

/**
 * Runs one prompt with one selected harness. The returned promise settles only after
 * MCP work and the JSON-RPC connection are closed, managed process-group cleanup has
 * finished where supported, and the child exit has been observed.
 */
export async function startAcpTurn(options: AcpTurnOptions): Promise<AcpTurnResult> {
  const spec = getAcpLaunchSpec(options.harnessId)
  return await runAcpTurn(options, {
    preferredModeIds: acpPreferredModeIds(spec, options.interactionMode ?? 'write'),
    launch: (launchOptions) =>
      launchAcpProcess({
        ...launchOptions,
        ...(options.harnessId === 'opencode'
          ? { openCodeProfile: options.interactionMode ?? 'write' }
          : {}),
        signal: options.signal
      }),
    connect: (connectOptions) => new AcpJsonRpcConnection(connectOptions),
    createStdioHost: (stdioOptions) =>
      createAcpMcpStdioHost({
        ...stdioOptions,
        executablePath: process.execPath,
        helperPath: bundledAcpMcpHelperPath()
      })
  })
}

/** Discovers native models without prompting or exposing a native session ID. */
export async function discoverAcpModelCatalog(
  options: AcpModelDiscoveryOptions
): Promise<AcpNativeModelCatalog> {
  getAcpLaunchSpec(options.harnessId)
  return await runAcpModelDiscovery(options, {
    launch: (launchOptions) =>
      launchAcpProcess({
        ...launchOptions,
        ...(options.harnessId === 'opencode' ? { openCodeProfile: 'plan' } : {}),
        signal: options.signal
      }),
    connect: (connectOptions) => new AcpJsonRpcConnection(connectOptions)
  })
}
