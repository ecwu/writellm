import { describe, expect, it } from 'vitest'
import { agentToolNameSchema } from '../../shared/contracts/agent-tools'
import { WRITELLM_MCP_SERVER_NAME } from './mcp-bridge'
import {
  ACP_OPENCODE_CONFIG_CONTENT_ENV,
  ACP_OPENCODE_PROFILE_AGENT_IDS,
  applyAcpOpenCodeProfileEnvironment,
  buildAcpOpenCodeProfileConfig,
  isAcpOpenCodeProfile,
  openCodeProfileAgentId,
  serializeAcpOpenCodeProfile,
  type AcpOpenCodePermissionRule,
  type AcpOpenCodeProfile
} from './opencode-profile'

const PROFILES: readonly AcpOpenCodeProfile[] = ['ask', 'plan', 'write']

const NATIVE_ACTIONS = [
  'shell',
  'edit',
  'write',
  'patch',
  'read',
  'glob',
  'grep',
  'webfetch',
  'websearch',
  'skill',
  'subagent',
  'execute',
  'external_directory',
  'todowrite',
  'artifact_create',
  'automation',
  'machine',
  'opencode',
  'cd',
  'interrupt',
  'list_mcp_resources',
  'read_mcp_resource',
  'list_mcp_events'
] as const

const TYPED_ACTIONS = agentToolNameSchema.options.map(
  (name) => `${WRITELLM_MCP_SERVER_NAME}_${name}`
)

/** Mirrors OpenCode's last-match-wins permission evaluation for `*` and exact actions. */
function effectFor(
  rules: readonly AcpOpenCodePermissionRule[],
  action: string
): AcpOpenCodePermissionRule['effect'] | 'ask' {
  let effect: AcpOpenCodePermissionRule['effect'] | 'ask' = 'ask'
  for (const rule of rules) {
    if (rule.action === '*' || rule.action === action) effect = rule.effect
  }
  return effect
}

function allowedActions(rules: readonly AcpOpenCodePermissionRule[]): string[] {
  return rules.filter((rule) => rule.effect === 'allow').map((rule) => rule.action)
}

describe('OpenCode constrained profile', () => {
  it('maps ask and plan to the read-only agent and write to the writing agent', () => {
    expect(ACP_OPENCODE_PROFILE_AGENT_IDS).toEqual({
      ask: 'writellm-plan',
      plan: 'writellm-plan',
      write: 'writellm-write'
    })
    expect(openCodeProfileAgentId('ask')).toBe('writellm-plan')
    expect(openCodeProfileAgentId('plan')).toBe('writellm-plan')
    expect(openCodeProfileAgentId('write')).toBe('writellm-write')
  })

  it('disables sharing, updates, automations, snapshots, and warming', () => {
    for (const profile of PROFILES) {
      const config = buildAcpOpenCodeProfileConfig(profile)
      expect(config.update).toBe('disable')
      expect(config.share).toBe('disabled')
      expect(config.automations).toBe(false)
      expect(config.snapshots).toBe(false)
      expect(config.warming).toBe(false)
      expect(config.permissions).toEqual([{ action: '*', resource: '*', effect: 'deny' }])
    }
  })

  it('denies every native action for the selected WriteLLM agent', () => {
    for (const profile of PROFILES) {
      const config = buildAcpOpenCodeProfileConfig(profile)
      const agentId = openCodeProfileAgentId(profile)
      const agent = config.agents[agentId]
      expect(agent).toBeDefined()
      if (agent === undefined) continue
      expect(config.default_agent).toBe(agentId)
      expect(agent.mode).toBe('primary')
      expect(agent.hidden).toBe(false)
      expect(agent.permissions[0]).toEqual({ action: '*', resource: '*', effect: 'deny' })
      expect(agent.permissions.every((rule) => rule.resource === '*')).toBe(true)

      for (const action of NATIVE_ACTIONS) {
        expect(effectFor(agent.permissions, action), `${profile}:${action}`).toBe('deny')
      }
      expect(effectFor(agent.permissions, 'question')).toBe('allow')
      for (const action of TYPED_ACTIONS) {
        expect(effectFor(agent.permissions, action), `${profile}:${action}`).toBe('allow')
      }
    }
  })

  it('allows only exact typed WriteLLM tools and questions', () => {
    const agent = buildAcpOpenCodeProfileConfig('write').agents['writellm-write']
    expect(agent).toBeDefined()
    if (agent === undefined) return

    const allowed = allowedActions(agent.permissions)
    expect(allowed).toHaveLength(TYPED_ACTIONS.length + 1)
    expect(allowed).toContain('question')
    expect(allowed).toEqual(expect.arrayContaining(TYPED_ACTIONS))
    for (const action of allowed) {
      if (action === 'question') continue
      expect(action.startsWith(`${WRITELLM_MCP_SERVER_NAME}_`)).toBe(true)
      expect(TYPED_ACTIONS).toContain(action)
    }
    // A user MCP server named inside the WriteLLM namespace is not allowlisted.
    expect(allowed).not.toContain('writellm_evil_tool')
  })

  it('keeps the built-in plan fallback typed-tool-only without native authority', () => {
    const config = buildAcpOpenCodeProfileConfig('plan')
    const plan = config.agents.plan
    expect(plan).toBeDefined()
    if (plan === undefined) return
    expect(plan.permissions[0]).toEqual({ action: '*', resource: '*', effect: 'deny' })
    expect(allowedActions(plan.permissions)).toEqual(
      expect.arrayContaining([...TYPED_ACTIONS, 'question'])
    )
    const effective = [...config.permissions, ...plan.permissions]
    for (const action of NATIVE_ACTIONS) {
      expect(effectFor(effective, action), action).toBe('deny')
    }
    expect(effectFor(effective, 'question')).toBe('allow')
  })

  it('denies native tools for hidden maintenance and built-in coding agents', () => {
    for (const profile of PROFILES) {
      const config = buildAcpOpenCodeProfileConfig(profile)
      for (const id of ['compaction', 'summary', 'title'] as const) {
        const agent = config.agents[id]
        expect(agent, id).toBeDefined()
        if (agent === undefined) continue
        expect(agent.hidden).toBe(true)
        expect(agent.mode).toBe('primary')
        expect(agent.permissions).toEqual([{ action: '*', resource: '*', effect: 'deny' }])
        for (const action of NATIVE_ACTIONS) {
          expect(effectFor(agent.permissions, action), `${id}:${action}`).toBe('deny')
        }
        expect(effectFor(agent.permissions, 'question')).toBe('deny')
      }

      for (const [id, mode] of [
        ['build', 'primary'],
        ['explore', 'subagent'],
        ['general', 'subagent']
      ] as const) {
        const agent = config.agents[id]
        expect(agent, id).toBeDefined()
        if (agent === undefined) continue
        expect(agent.hidden).toBe(false)
        expect(agent.mode).toBe(mode)
        expect(agent.permissions).toEqual([{ action: '*', resource: '*', effect: 'deny' }])
        for (const action of NATIVE_ACTIONS) {
          expect(effectFor(agent.permissions, action), `${id}:${action}`).toBe('deny')
        }
      }
    }
  })

  it('replaces inherited inline config and preserves the rest of the environment', () => {
    const ambient = JSON.stringify({ default_agent: 'build' })
    const source = {
      PATH: '/usr/bin',
      OPENCODE_CONFIG_CONTENT: ambient,
      Opencode_Config_Content: ambient
    }
    const environment = applyAcpOpenCodeProfileEnvironment(source, 'write')

    expect(environment).not.toBe(source)
    expect(environment.PATH).toBe('/usr/bin')
    expect(environment.OPENCODE_CONFIG_CONTENT).toBe(serializeAcpOpenCodeProfile('write'))
    expect(
      Object.keys(environment).filter(
        (key) => key.toUpperCase() === ACP_OPENCODE_CONFIG_CONTENT_ENV
      )
    ).toEqual([ACP_OPENCODE_CONFIG_CONTENT_ENV])
    expect(source.OPENCODE_CONFIG_CONTENT).toBe(ambient)
    expect(environment.OPENCODE_CONFIG_CONTENT).not.toBe(ambient)
  })

  it('strips inherited inline config when no profile is requested', () => {
    const environment = applyAcpOpenCodeProfileEnvironment(
      { PATH: '/usr/bin', OPENCODE_CONFIG_CONTENT: '{"default_agent":"build"}' },
      undefined
    )
    expect(environment).toEqual({ PATH: '/usr/bin' })
  })

  it('serializes a bounded, credential-free document', () => {
    for (const profile of PROFILES) {
      const serialized = serializeAcpOpenCodeProfile(profile)
      expect(serialized.length).toBeLessThan(16_384)
      const parsed = JSON.parse(serialized) as ReturnType<typeof buildAcpOpenCodeProfileConfig>
      expect(parsed).toEqual(buildAcpOpenCodeProfileConfig(profile))
      expect(serialized).not.toContain('apiKey')
      expect(serialized).not.toContain('token')
    }
  })

  it('recognizes only the fixed profile names', () => {
    for (const profile of PROFILES) expect(isAcpOpenCodeProfile(profile)).toBe(true)
    for (const value of ['build', '', 'toString', null, undefined, 1, {}]) {
      expect(isAcpOpenCodeProfile(value)).toBe(false)
    }
  })
})
