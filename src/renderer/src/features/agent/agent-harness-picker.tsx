import { Bot, ChevronDown } from 'lucide-react'
import type { AcpHarness } from '../../../../shared/contracts/acp-harness'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'

type AcpAgent = Extract<AcpHarness, { type: 'acp' }>['agent']

export type AgentHarnessId = 'pi' | AcpAgent

export type AgentHarnessAvailabilityEntry = {
  available: boolean
  /** Shown beside the choice only when it cannot be selected. */
  reason?: string
}

export type AgentHarnessAvailability = Partial<
  Record<AgentHarnessId, AgentHarnessAvailabilityEntry>
>

export const AGENT_HARNESS_OPTIONS = [
  { id: 'pi', label: 'Pi' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'codex', label: 'Codex' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'antigravity', label: 'Antigravity' }
] as const satisfies readonly { id: AgentHarnessId; label: string }[]

export type AgentHarnessOptionState = {
  id: AgentHarnessId
  label: string
  selected: boolean
  disabled: boolean
  reason: string | null
}

export function agentHarnessValue(id: AgentHarnessId): AcpHarness {
  return id === 'pi' ? { type: 'pi' } : { type: 'acp', agent: id }
}

export function agentHarnessId(value: AcpHarness): AgentHarnessId {
  return value.type === 'pi' ? 'pi' : value.agent
}

export function agentHarnessLabel(value: AcpHarness): string {
  const id = agentHarnessId(value)
  return AGENT_HARNESS_OPTIONS.find((option) => option.id === id)?.label ?? id
}

export function isAgentHarnessAvailable(
  id: AgentHarnessId,
  availability?: AgentHarnessAvailability
): boolean {
  return availability?.[id]?.available !== false
}

export function agentHarnessUnavailableReason(
  id: AgentHarnessId,
  availability?: AgentHarnessAvailability
): string | null {
  const entry = availability?.[id]
  if (entry?.available !== false || entry.reason === undefined) return null
  const reason = entry.reason.trim()
  return reason.length > 0 ? reason : null
}

export function agentHarnessOptionStates(
  value: AcpHarness,
  availability?: AgentHarnessAvailability
): AgentHarnessOptionState[] {
  const selectedId = agentHarnessId(value)
  return AGENT_HARNESS_OPTIONS.map((option) => ({
    ...option,
    selected: option.id === selectedId,
    disabled: !isAgentHarnessAvailable(option.id, availability),
    reason: agentHarnessUnavailableReason(option.id, availability)
  }))
}

export function selectAgentHarness(
  id: AgentHarnessId,
  onValueChange: (value: AcpHarness) => void | Promise<void>,
  availability?: AgentHarnessAvailability
): boolean {
  if (!isAgentHarnessAvailable(id, availability)) return false
  void onValueChange(agentHarnessValue(id))
  return true
}

export function AgentHarnessPicker({
  value,
  onValueChange,
  disabled = false,
  availability
}: {
  value: AcpHarness
  onValueChange: (value: AcpHarness) => void | Promise<void>
  disabled?: boolean
  availability?: AgentHarnessAvailability
}): React.JSX.Element {
  const options = agentHarnessOptionStates(value, availability)
  const selected = options.find((option) => option.selected)
  const label = selected?.label ?? agentHarnessLabel(value)

  const choose = (id: string): void => {
    const option = options.find((candidate) => candidate.id === id)
    if (option === undefined) return
    void selectAgentHarness(option.id, onValueChange, availability)
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant='outline'
          size='sm'
          className='h-7 max-w-40 justify-start'
          aria-label={`Agent harness: ${label}`}
          data-testid='agent-harness-selector'
          disabled={disabled}
          title={selected?.reason ?? undefined}
        >
          <Bot />
          <span className='min-w-0 flex-1 truncate text-left'>{label}</span>
          <ChevronDown data-icon='inline-end' />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='start' className='min-w-44' data-testid='agent-harness-menu'>
        <DropdownMenuRadioGroup
          aria-label='Agent harness'
          value={selected?.id ?? agentHarnessId(value)}
          onValueChange={choose}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem
              key={option.id}
              value={option.id}
              disabled={option.disabled}
              data-testid={`agent-harness-option-${option.id}`}
            >
              <span className='flex min-w-0 flex-col'>
                <span>{option.label}</span>
                {option.reason === null ? null : (
                  <span className='text-xs text-muted-foreground'>{option.reason}</span>
                )}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
