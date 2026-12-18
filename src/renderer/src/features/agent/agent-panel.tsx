import type { AgentQuickActionRequest } from '../../../../shared/contracts/agent-quick-actions'
import type { AgentPanelSelection } from './agent-panel-logic'
import { AgentPanelView } from './agent-panel-view'
import { useAgentPanelController } from './use-agent-panel-controller'

export type { AgentPanelSelection } from './agent-panel-logic'

export interface AgentPanelQuickActionRequest {
  requestId: string
  quickAction: AgentQuickActionRequest
  selection: AgentPanelSelection
}

export interface AgentPanelPromptRequest {
  requestId: string
  prompt?: string
  commentThreadIds?: readonly string[]
}

export interface ManuscriptAgentContext {
  passage?: import('../../../../shared/contracts/editor-v2').V2Passage
  text: string
}

export interface AgentPanelProps {
  v2?: boolean
  v2HasBody?: boolean
  manuscriptContext?: ManuscriptAgentContext
  onManuscriptContextConsumed?(context: ManuscriptAgentContext): void
  onReviewManuscriptProposal?(proposalId: string, sectionId: string): Promise<void>
  sessionRequest?: { requestId: string; agentSessionId: string } | null
  onSessionRequestHandled?(): void
  open: boolean
  onOpenChange(open: boolean): void
  onOpenSettings(): void
  projectSessionId: string
  activeSectionId: string | null
  sectionTitles: Readonly<Record<string, string>>
  currentRevisionIds: Readonly<Record<string, string>>
  selection: AgentPanelSelection | null
  quickActionRequest?: AgentPanelQuickActionRequest | null
  promptRequest?: AgentPanelPromptRequest | null
  onPromptHandled?(requestId: string, started: boolean): void
  onQuickActionHandled?(requestId: string, started: boolean): void
  onFollowSection(sectionId: string): Promise<boolean>
  flushCurrent(): Promise<boolean>
  onError(message: string): void
}

export function AgentPanel(props: AgentPanelProps): React.JSX.Element {
  const controller = useAgentPanelController(props)
  return <AgentPanelView controller={controller} />
}
