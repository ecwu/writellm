import type { AcpDisplayContent, AcpTurnEvent } from '../acp/types'
import type { AcpProgressPayload } from '../../shared/contracts/acp-progress'

interface CompactionState {
  status: string
  summary: string
  error?: string
}

function bounded(value: string, maximum: number): string {
  return value.length <= maximum ? value : value.slice(0, maximum)
}

function displayText(content: readonly AcpDisplayContent[] | null | undefined): string | undefined {
  if (content == null) return content === null ? '' : undefined
  return content
    .flatMap((block) => {
      if (block.type === 'text') return [block.text]
      if (block.type === 'diff') return [block.newText]
      return []
    })
    .join('')
}

/** Maps native ACP activity to bounded presentation data, never execution evidence. */
export class AcpProgressMapper {
  readonly #compactions = new Map<string, CompactionState>()

  map(event: AcpTurnEvent, timestamp: number): AcpProgressPayload | undefined {
    const base = { schemaVersion: 1 as const, timestamp }
    switch (event.type) {
      case 'text':
      case 'thought':
        return undefined
      case 'tool_call':
        return {
          ...base,
          kind: 'tool',
          toolCallId: event.toolCallId,
          title: bounded(event.title, 4_096),
          status: event.status,
          ...(event.kind === undefined ? {} : { toolKind: bounded(event.kind, 128) }),
          ...(event.name === undefined ? {} : { name: bounded(event.name, 256) })
        }
      case 'plan':
        return {
          ...base,
          kind: 'plan',
          operation: 'replace',
          entries: event.entries.map((entry) => ({
            content: bounded(entry.content, 4_096),
            status: entry.status,
            ...(entry.priority === undefined ? {} : { priority: entry.priority })
          }))
        }
      case 'plan_update':
        return {
          ...base,
          kind: 'plan',
          planId: event.plan.planId,
          operation: 'update',
          entries:
            event.plan.type === 'items'
              ? event.plan.entries.map((entry) => ({
                  content: bounded(entry.content, 4_096),
                  status: entry.status,
                  ...(entry.priority === undefined ? {} : { priority: entry.priority })
                }))
              : [{ content: bounded(event.plan.content, 4_096), status: 'in_progress' }]
        }
      case 'plan_removed':
        return { ...base, kind: 'plan', planId: event.planId, operation: 'remove', entries: [] }
      case 'usage':
        return {
          ...base,
          kind: 'usage',
          used: event.used,
          size: event.size,
          ...(event.cost === undefined ? {} : { cost: event.cost })
        }
      case 'available_commands':
        return {
          ...base,
          kind: 'commands',
          commands: event.commands.map((command) => ({
            name: bounded(command.name, 128),
            description: bounded(command.description, 4_096),
            ...(command.input === undefined
              ? {}
              : { input: { hint: bounded(command.input.hint, 1_024) } })
          }))
        }
      case 'session_info':
        return {
          ...base,
          kind: 'session_info',
          ...(event.title === undefined
            ? {}
            : { title: event.title === null ? null : bounded(event.title, 500) }),
          ...(event.updatedAt === undefined ? {} : { updatedAt: event.updatedAt })
        }
      case 'notice':
        return {
          ...base,
          kind: 'notice',
          severity: bounded(event.severity, 32),
          title: bounded(event.title, 1_024),
          ...(event.description == null ? {} : { description: bounded(event.description, 4_096) })
        }
      case 'compaction': {
        const previous = this.#compactions.get(event.compactionId)
        const replacement = displayText(event.summary)
        const next: CompactionState = {
          status: bounded(event.status, 64),
          summary: bounded(replacement ?? previous?.summary ?? '', 262_144),
          ...(event.error == null
            ? previous?.error === undefined
              ? {}
              : { error: previous.error }
            : { error: bounded(event.error, 4_096) })
        }
        this.#compactions.set(event.compactionId, next)
        return this.#compactionPayload(event.compactionId, next, base)
      }
      case 'compaction_summary': {
        const previous = this.#compactions.get(event.compactionId) ?? {
          status: 'in_progress',
          summary: ''
        }
        const next: CompactionState = {
          ...previous,
          summary: bounded(`${previous.summary}${displayText([event.content]) ?? ''}`, 262_144)
        }
        this.#compactions.set(event.compactionId, next)
        return this.#compactionPayload(event.compactionId, next, base)
      }
      case 'subagent':
      case 'session_message':
      case 'session_message_chunk':
        throw new Error('ACP sent an unadvertised subagent event')
    }
  }

  #compactionPayload(
    compactionId: string,
    state: CompactionState,
    base: { schemaVersion: 1; timestamp: number }
  ): AcpProgressPayload {
    return {
      ...base,
      kind: 'compaction',
      compactionId,
      status: state.status,
      ...(state.summary.length === 0 ? {} : { summary: state.summary }),
      ...(state.error === undefined ? {} : { error: state.error })
    }
  }
}
