import type { AgentEventRecord, AgentRunRecord } from '../../../../shared/contracts/agent-ipc'
import {
  acpProgressPayloadSchema,
  type AcpAvailableCommand,
  type AcpProgressPayload
} from '../../../../shared/contracts/acp-progress'
import {
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  Circle,
  CircleDashed,
  ListCollapse,
  ListTodo
} from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { AgentDisclosure } from './agent-disclosure'

export interface ProgressItem {
  readonly event: AgentEventRecord
  readonly payload: AcpProgressPayload
}

/** Only the latest ACP run can supply currently invocable native commands. */
export function latestAcpCommands(
  events: readonly AgentEventRecord[],
  runs: readonly AgentRunRecord[]
): AcpAvailableCommand[] {
  const latestRun = [...runs]
    .sort((left, right) =>
      left.updatedAt === right.updatedAt
        ? left.startedAt.localeCompare(right.startedAt)
        : left.updatedAt.localeCompare(right.updatedAt)
    )
    .at(-1)
  if (latestRun?.harness.type !== 'acp') return []
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'acp_progress' || event.agentRunId !== latestRun.agentRunId) {
      continue
    }
    const parsed = acpProgressPayloadSchema.safeParse(event.payload)
    if (parsed.success && parsed.data.kind === 'commands') return parsed.data.commands
  }
  return []
}

export function AcpProgressItem({ item }: { item: ProgressItem }): React.JSX.Element | null {
  const { payload } = item
  switch (payload.kind) {
    case 'plan':
      return (
        <AgentDisclosure
          disclosureId={`acp-plan-${item.event.agentRunId ?? ''}-${payload.planId ?? 'default'}`}
          defaultOpen={payload.entries.some((entry) => entry.status === 'in_progress')}
          className='group/plan min-w-0'
          data-testid='acp-plan'
        >
          <div className='flex items-center gap-2'>
            <CollapsibleTrigger asChild>
              <Button variant='ghost' size='sm' className='justify-start'>
                <ListTodo data-icon='inline-start' />
                Harness plan · {payload.entries.length}{' '}
                {payload.entries.length === 1 ? 'step' : 'steps'}
                <ChevronDown data-icon='inline-end' />
              </Button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent className='pt-2'>
            <ol className='flex flex-col gap-2'>
              {payload.entries.map((entry) => (
                <li
                  key={`${entry.content}:${entry.status}:${entry.priority ?? ''}`}
                  className='flex items-start gap-2 text-sm'
                >
                  {entry.status === 'completed' ? (
                    <Check aria-hidden='true' className='mt-0.5 size-4 shrink-0' />
                  ) : entry.status === 'in_progress' ? (
                    <CircleDashed aria-hidden='true' className='mt-0.5 size-4 shrink-0' />
                  ) : (
                    <Circle aria-hidden='true' className='mt-0.5 size-4 shrink-0' />
                  )}
                  <span className='wrap-anywhere'>{entry.content}</span>
                  {entry.priority === undefined ? null : (
                    <Badge variant='outline'>{entry.priority}</Badge>
                  )}
                </li>
              ))}
            </ol>
          </CollapsibleContent>
        </AgentDisclosure>
      )
    case 'tool':
      return null
    case 'compaction':
      return (
        <AgentDisclosure
          disclosureId={`acp-compaction-${item.event.agentRunId ?? ''}-${payload.compactionId}`}
          defaultOpen={payload.status === 'in_progress' || payload.error !== undefined}
          data-testid='acp-compaction'
        >
          <div className='flex items-center gap-2'>
            <CollapsibleTrigger asChild>
              <Button variant='ghost' size='sm' className='justify-start'>
                <ListCollapse data-icon='inline-start' />
                Harness compaction · {payload.status.replace('_', ' ')}
                <ChevronDown data-icon='inline-end' />
              </Button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent className='flex flex-col gap-2 pt-2 text-sm'>
            {payload.summary === undefined || payload.summary.length === 0 ? null : (
              <p className='whitespace-pre-wrap wrap-anywhere'>{payload.summary}</p>
            )}
            {payload.error === undefined ? null : (
              <p className='text-destructive'>{payload.error}</p>
            )}
          </CollapsibleContent>
        </AgentDisclosure>
      )
    case 'thought':
      return (
        <AgentDisclosure
          disclosureId={`acp-thought-${item.event.agentRunId ?? ''}-${payload.messageId ?? item.event.agentEventId}`}
          data-testid='acp-thought'
        >
          <CollapsibleTrigger asChild>
            <Button variant='ghost' size='sm' className='justify-start'>
              <Brain data-icon='inline-start' />
              Harness reasoning
              <ChevronDown data-icon='inline-end' />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className='pt-2'>
            <pre className='max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere font-sans text-sm text-muted-foreground'>
              {payload.text}
            </pre>
          </CollapsibleContent>
        </AgentDisclosure>
      )
    case 'notice':
      return (
        <Alert variant={payload.severity === 'error' ? 'destructive' : 'default'}>
          <AlertCircle aria-hidden='true' />
          <AlertTitle>{payload.title}</AlertTitle>
          {payload.description === undefined ? null : (
            <AlertDescription>{payload.description}</AlertDescription>
          )}
        </Alert>
      )
    case 'usage':
    case 'commands':
    case 'session_info':
      return null
  }
}
