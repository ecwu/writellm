import { agentToolNameSchema } from '../../shared/contracts/agent-tools'
import { WRITELLM_MCP_SERVER_NAME } from './mcp-bridge'

/**
 * Fixed native OpenCode agent selected for each WriteLLM interaction mode.
 *
 * OpenCode 2.4.5 advertises every primary, non-hidden `agents` entry as an ACP
 * mode, and evaluates that agent's native permission ruleset before exposing a
 * tool to the model. Ask and Plan are read-only on the WriteLLM side, so they
 * share the same native read-only agent. Write uses a separate agent with the
 * same native ceiling: reviewed typed WriteLLM tools, never native edits.
 */
export const ACP_OPENCODE_PROFILE_AGENT_IDS = Object.freeze({
  ask: 'writellm-plan',
  plan: 'writellm-plan',
  write: 'writellm-write'
} as const)

export type AcpOpenCodeProfile = keyof typeof ACP_OPENCODE_PROFILE_AGENT_IDS

/** OpenCode's fixed inline config channel, read by the CLI before `acp` starts. */
export const ACP_OPENCODE_CONFIG_CONTENT_ENV = 'OPENCODE_CONFIG_CONTENT'

export interface AcpOpenCodePermissionRule {
  readonly action: string
  readonly resource: string
  readonly effect: 'allow' | 'deny'
}

export interface AcpOpenCodeAgentConfig {
  readonly description?: string
  readonly mode?: 'primary' | 'subagent'
  readonly hidden?: boolean
  readonly permissions: readonly AcpOpenCodePermissionRule[]
}

export interface AcpOpenCodeProfileConfig {
  readonly default_agent: string
  readonly update: 'disable'
  readonly share: 'disabled'
  readonly automations: false
  readonly snapshots: false
  readonly warming: false
  /**
   * Last-match-wins fallback applied to every OpenCode agent. WriteLLM agents
   * append their own rules after it; selecting any other agent stays inert.
   */
  readonly permissions: readonly AcpOpenCodePermissionRule[]
  readonly agents: Readonly<Record<string, AcpOpenCodeAgentConfig>>
}

const DENY_ALL: AcpOpenCodePermissionRule = Object.freeze({
  action: '*',
  resource: '*',
  effect: 'deny'
})

const ALLOW_QUESTION: AcpOpenCodePermissionRule = Object.freeze({
  action: 'question',
  resource: '*',
  effect: 'allow'
})

/**
 * Exact typed tool actions. A `writellm_*` wildcard would also expose a
 * user-configured MCP server whose name starts with the WriteLLM namespace.
 */
const TYPED_TOOL_ALLOW_RULES: readonly AcpOpenCodePermissionRule[] = Object.freeze(
  agentToolNameSchema.options.map((name) =>
    Object.freeze({
      action: `${WRITELLM_MCP_SERVER_NAME}_${name}`,
      resource: '*',
      effect: 'allow' as const
    })
  )
)

const WRITE_AGENT_DESCRIPTION =
  'WriteLLM writing agent. Use only WriteLLM typed tools; native edit, shell, filesystem, web, skill, and subagent tools are unavailable.'
const READ_ONLY_AGENT_DESCRIPTION =
  'WriteLLM read-only agent. Use only WriteLLM typed tools; native edit, shell, filesystem, web, skill, and subagent tools are unavailable.'

/**
 * Hidden OpenCode maintenance agents are not ACP modes, but they still run in
 * this process. Deny their native tools explicitly as well as through the
 * top-level fallback so title, summary, and compaction work cannot retain
 * broad authority if the built-in registration order changes.
 */
const HIDDEN_MAINTENANCE_AGENTS = ['compaction', 'summary', 'title'] as const

/**
 * Built-in coding agents are not selected by WriteLLM, but a native command can
 * name one. Deny their tools explicitly so a late user-config allow cannot
 * restore native authority after the top-level fallback.
 */
const BUILTIN_CODING_AGENTS = [
  { id: 'build', mode: 'primary' },
  { id: 'explore', mode: 'subagent' },
  { id: 'general', mode: 'subagent' }
] as const

function constrainedAgent(description: string): AcpOpenCodeAgentConfig {
  return Object.freeze({
    description,
    mode: 'primary',
    hidden: false,
    permissions: Object.freeze([DENY_ALL, ...TYPED_TOOL_ALLOW_RULES, ALLOW_QUESTION])
  })
}

function deniedAgent(mode: 'primary' | 'subagent', hidden: boolean): AcpOpenCodeAgentConfig {
  return Object.freeze({
    mode,
    hidden,
    permissions: Object.freeze([DENY_ALL])
  })
}

/**
 * Builds the fixed OpenCode document injected through
 * `OPENCODE_CONFIG_CONTENT`. It is pure and contains no user, project, or
 * credential data.
 */
export function buildAcpOpenCodeProfileConfig(
  profile: AcpOpenCodeProfile
): AcpOpenCodeProfileConfig {
  return {
    default_agent: openCodeProfileAgentId(profile),
    update: 'disable',
    share: 'disabled',
    automations: false,
    snapshots: false,
    warming: false,
    permissions: Object.freeze([DENY_ALL]),
    agents: Object.freeze({
      // Keep a caller that still negotiates OpenCode's built-in Plan mode
      // functional with typed reads. The deny is repeated per agent so a user
      // config allow cannot restore native tools after the top-level fallback.
      plan: Object.freeze({
        permissions: Object.freeze([DENY_ALL, ...TYPED_TOOL_ALLOW_RULES, ALLOW_QUESTION])
      }),
      'writellm-write': constrainedAgent(WRITE_AGENT_DESCRIPTION),
      'writellm-plan': constrainedAgent(READ_ONLY_AGENT_DESCRIPTION),
      ...Object.fromEntries(
        BUILTIN_CODING_AGENTS.map((agent) => [agent.id, deniedAgent(agent.mode, false)])
      ),
      ...Object.fromEntries(
        HIDDEN_MAINTENANCE_AGENTS.map((id) => [id, deniedAgent('primary', true)])
      )
    })
  }
}

export function serializeAcpOpenCodeProfile(profile: AcpOpenCodeProfile): string {
  return JSON.stringify(buildAcpOpenCodeProfileConfig(profile))
}

/**
 * Returns a copied environment with any inherited `OPENCODE_CONFIG_CONTENT`
 * removed. A requested profile becomes the only inline config document, so an
 * ambient variable cannot replace the fixed agent definition.
 */
export function applyAcpOpenCodeProfileEnvironment(
  source: NodeJS.ProcessEnv,
  profile: AcpOpenCodeProfile | undefined
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue
    if (key.toUpperCase() === ACP_OPENCODE_CONFIG_CONTENT_ENV) continue
    environment[key] = value
  }
  if (profile !== undefined) {
    environment[ACP_OPENCODE_CONFIG_CONTENT_ENV] = serializeAcpOpenCodeProfile(profile)
  }
  return environment
}

export function openCodeProfileAgentId(profile: AcpOpenCodeProfile): string {
  return ACP_OPENCODE_PROFILE_AGENT_IDS[profile]
}

export function isAcpOpenCodeProfile(value: unknown): value is AcpOpenCodeProfile {
  return typeof value === 'string' && Object.hasOwn(ACP_OPENCODE_PROFILE_AGENT_IDS, value)
}
