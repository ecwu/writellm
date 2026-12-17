import type { AgentInteractionMode } from '../../shared/contracts/agent'
import { acpError } from './errors'
import { ACP_OPENCODE_PROFILE_AGENT_IDS } from './opencode-profile'
import type { AcpHarnessId } from './types'

export type AcpPreferredModeId = 'plan' | 'read-only' | 'writellm-plan' | 'writellm-write'

export interface AcpLaunchSpec {
  readonly id: AcpHarnessId
  readonly command: string
  readonly args: readonly string[]
  /** Candidate mode only. Negotiate against the modes advertised by the agent. */
  readonly preferredModeId?: AcpPreferredModeId
  /** OpenCode uses distinct constrained primary profiles for read-only and reviewed writing turns. */
  readonly preferredModeIds?: Readonly<Record<AgentInteractionMode, readonly AcpPreferredModeId[]>>
}

function launchSpec(
  id: AcpHarnessId,
  command: string,
  args: readonly string[],
  preferredModeId?: AcpPreferredModeId,
  preferredModeIds?: Readonly<Record<AgentInteractionMode, readonly AcpPreferredModeId[]>>
): AcpLaunchSpec {
  return Object.freeze({
    id,
    command,
    args: Object.freeze([...args]),
    preferredModeId,
    ...(preferredModeIds === undefined ? {} : { preferredModeIds })
  })
}

const OPENCODE_INTERACTION_MODES: Readonly<
  Record<AgentInteractionMode, readonly AcpPreferredModeId[]>
> = Object.freeze({
  ask: Object.freeze([ACP_OPENCODE_PROFILE_AGENT_IDS.ask] as const),
  plan: Object.freeze([ACP_OPENCODE_PROFILE_AGENT_IDS.plan] as const),
  write: Object.freeze([ACP_OPENCODE_PROFILE_AGENT_IDS.write] as const)
})

export const ACP_LAUNCHERS: Readonly<Record<AcpHarnessId, AcpLaunchSpec>> = Object.freeze({
  opencode: launchSpec('opencode', 'opencode', ['acp'], undefined, OPENCODE_INTERACTION_MODES),
  codex: launchSpec('codex', 'codex-acp', [], 'read-only'),
  'claude-code': launchSpec('claude-code', 'claude-agent-acp', [], 'plan'),
  antigravity: launchSpec('antigravity', 'agy', ['acp', '--sandbox'])
})

export function getAcpLaunchSpec(id: string): AcpLaunchSpec {
  if (typeof id !== 'string' || !Object.hasOwn(ACP_LAUNCHERS, id)) {
    throw acpError('ACP_UNSUPPORTED_HARNESS')
  }
  return ACP_LAUNCHERS[id as AcpHarnessId]
}

export function acpPreferredModeIds(
  spec: AcpLaunchSpec,
  interactionMode: AgentInteractionMode
): readonly string[] {
  const mapped = spec.preferredModeIds?.[interactionMode]
  if (mapped !== undefined) return mapped
  return spec.preferredModeId === undefined ? [] : [spec.preferredModeId]
}
