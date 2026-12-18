import { useEmbeddedWorkspace } from '@/features/workbench/embedded-workspace'
import { outlinePreviewGroups, previewGroupsToText } from '@/features/manuscript/metadata-preview'
import { SectionCopy } from '@/features/manuscript/section-copy'
import { useManuscriptCopy } from '@/features/manuscript/copy-manuscript-text'
import type {
  ManuscriptReferenceEntry,
  ManuscriptReferenceIndex,
  ManuscriptWorkspace,
  SectionStatus
} from '../../../shared/contracts/manuscript'
import {
  Bot,
  BookOpen,
  BookOpenText,
  BookMarked,
  CheckCircle2,
  Circle,
  CircleDot,
  ClipboardList,
  Copy,
  FileText,
  LibraryBig,
  NotebookPen,
  ListChecks,
  Images,
  ListTree,
  MessagesSquare,
  Pencil,
  Search,
  Settings2
} from 'lucide-react'
import { useEffect, useRef } from 'react'
import { PanelIconButton, PanelTitle, panelHeaderClassName } from '@/components/panel-header'
import { cn } from '@/lib/utils'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar
} from '@/components/ui/sidebar'

export type WorkspaceKind =
  | 'manuscript'
  | 'knowledge'
  | 'notebook'
  | 'checks'
  | 'assets'
  | 'references'
  | 'find'
  | 'writing_rules'
  | 'comments'

interface AppSidebarProps extends React.ComponentProps<typeof Sidebar> {
  toolOnly?: boolean
  v2?: boolean
  projectSessionId: string
  projectName: string
  workspace: ManuscriptWorkspace | undefined
  references: ManuscriptReferenceIndex
  referencesLoading: boolean
  referencesError: boolean
  activeWorkspace: WorkspaceKind
  activeSectionId: string | null
  onSelectSection(sectionId: string): void
  onOpenBrief(): void
  onOpenOutlineEditor(): void
  onOpenKnowledge(): void
  onOpenNotebook?(): void
  onOpenChecks(): void
  onOpenAssets(): void
  onOpenReferences(): void
  onOpenWritingRules(): void
  onOpenFind(): void
  onOpenComments(): void
  onCloseFind(): void
  onOpenReference(entry: ManuscriptReferenceEntry): void
  onOpenManuscript(): void
  onOpenSettings(): void
  findPanel: React.ReactNode
  writingRulesPanel: React.ReactNode
  commentsPanel: React.ReactNode
}

export function AppSidebar({
  toolOnly = false,
  v2 = false,
  projectSessionId,
  projectName,
  workspace,
  references,
  referencesLoading,
  referencesError,
  activeWorkspace,
  activeSectionId,
  onSelectSection,
  onOpenBrief,
  onOpenOutlineEditor,
  onOpenKnowledge,
  onOpenNotebook,
  onOpenChecks,
  onOpenAssets,
  onOpenReferences,
  onOpenWritingRules,
  onOpenFind,
  onOpenComments,
  onCloseFind,
  onOpenReference,
  onOpenManuscript,
  onOpenSettings,
  findPanel,
  writingRulesPanel,
  commentsPanel,
  ...props
}: AppSidebarProps): React.JSX.Element {
  const { isMobile, openMobile, setOpen, setOpenMobile } = useSidebar()
  const findWasOpenOnMobileRef = useRef(false)
  const { copy, copying } = useManuscriptCopy('manuscript.outline.copy', projectSessionId)

  useEffect(() => {
    if (toolOnly || !['find', 'writing_rules', 'references', 'comments'].includes(activeWorkspace))
      return
    if (isMobile) setOpenMobile(true)
    else setOpen(true)
  }, [activeWorkspace, isMobile, setOpen, setOpenMobile, toolOnly])

  useEffect(() => {
    if (!isMobile || activeWorkspace !== 'find') {
      findWasOpenOnMobileRef.current = false
      return
    }
    if (openMobile) {
      findWasOpenOnMobileRef.current = true
    } else if (findWasOpenOnMobileRef.current) {
      findWasOpenOnMobileRef.current = false
      onCloseFind()
    }
  }, [activeWorkspace, isMobile, onCloseFind, openMobile])

  const content = (
    <Sidebar collapsible='none' className='min-w-0 flex-1 overflow-hidden'>
      {activeWorkspace === 'manuscript' || (!toolOnly && activeWorkspace === 'references') ? (
        <SidebarHeader className={cn(panelHeaderClassName, 'min-w-0 pr-2')}>
          <PanelTitle icon={ListTree} title={projectName} titleAttribute={projectName} as='div' />
          <PanelIconButton label='Brief' onClick={onOpenBrief}>
            <ClipboardList />
          </PanelIconButton>
          <PanelIconButton
            label='Copy outline'
            disabled={copying || !workspace?.sections.length}
            onClick={() => {
              if (!workspace?.sections.length) return
              const sections = workspace.sections.map(({ section }) => section)
              void copy(() => ({
                text: previewGroupsToText(outlinePreviewGroups(sections)),
                success: 'Outline copied.'
              }))
            }}
          >
            <Copy />
          </PanelIconButton>
          <PanelIconButton
            label={v2 ? 'Outline changes require Agent review' : 'Edit outline'}
            disabled={v2}
            onClick={onOpenOutlineEditor}
          >
            <Pencil />
          </PanelIconButton>
        </SidebarHeader>
      ) : activeWorkspace === 'references' ? (
        <SidebarHeader className={panelHeaderClassName}>
          <PanelTitle icon={BookOpenText} title='References' />
          {references.entries.length > 0 ? (
            <span className='shrink-0 text-xs text-muted-foreground tabular-nums'>
              {references.entries.length}
            </span>
          ) : null}
        </SidebarHeader>
      ) : null}
      <SidebarContent className={activeWorkspace === 'find' ? 'overflow-hidden' : undefined}>
        {activeWorkspace === 'comments' ? (
          <div className='flex min-h-0 flex-1'>{commentsPanel}</div>
        ) : null}
        {activeWorkspace === 'find' ? (
          findPanel
        ) : activeWorkspace === 'comments' ? null : activeWorkspace === 'writing_rules' ? (
          writingRulesPanel
        ) : (
          <SidebarGroup>
            <SidebarGroupLabel className='sr-only'>
              {activeWorkspace === 'references' ? 'References' : 'Outline'}
            </SidebarGroupLabel>
            <SidebarGroupContent>
              {activeWorkspace === 'references' ? (
                <ReferenceList
                  references={references}
                  loading={referencesLoading}
                  error={referencesError}
                  onOpenReference={onOpenReference}
                />
              ) : (
                <SidebarMenu>
                  {workspace?.sections.map(({ section, revision }) => (
                    <SidebarMenuItem
                      key={section.sectionId}
                      className='flex items-center'
                      style={{
                        paddingLeft: `${Math.min(5, Math.max(0, section.level - 1)) * 12}px`
                      }}
                    >
                      <SidebarMenuButton
                        isActive={section.sectionId === activeSectionId}
                        className='min-w-0 flex-1'
                        data-testid={`outline-section-${section.sectionId}`}
                        onClick={() => onSelectSection(section.sectionId)}
                      >
                        <SidebarStatusIcon status={section.status} />
                        <span className='min-w-0 flex-1 truncate'>{section.title}</span>
                        <span
                          className='shrink-0 text-xs text-muted-foreground tabular-nums'
                          data-testid={`outline-word-count-${section.sectionId}`}
                        >
                          {revision.wordCount}
                        </span>
                      </SidebarMenuButton>
                      <SectionCopy
                        projectSessionId={projectSessionId}
                        sectionId={section.sectionId}
                        format={v2 ? 'v2' : 'v1'}
                      />
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              )}
              {activeWorkspace !== 'references' && !workspace?.sections.length ? (
                <Empty className='gap-2 border-0 p-4'>
                  <EmptyHeader>
                    <EmptyMedia variant='icon'>
                      <FileText />
                    </EmptyMedia>
                    <EmptyTitle className='text-sm'>No sections yet</EmptyTitle>
                    <EmptyDescription>
                      {v2
                        ? 'Ask the Agent to draft an outline.'
                        : 'Create a section to start the outline.'}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : null}
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
    </Sidebar>
  )
  if (toolOnly) return content

  return (
    <Sidebar
      collapsible='icon'
      resizable
      className='top-10 bottom-0 h-auto overflow-hidden'
      {...props}
    >
      <div className='flex min-h-0 flex-1'>
        <WorkspaceRail
          v2={v2}
          activeWorkspace={activeWorkspace}
          onOpenKnowledge={onOpenKnowledge}
          onOpenNotebook={onOpenNotebook}
          onOpenChecks={onOpenChecks}
          onOpenAssets={onOpenAssets}
          onOpenReferences={() => {
            setOpen(true)
            onOpenReferences()
          }}
          onOpenWritingRules={() => {
            setOpen(true)
            onOpenWritingRules()
          }}
          onOpenFind={() => {
            setOpen(true)
            onOpenFind()
          }}
          onOpenComments={() => {
            setOpen(true)
            onOpenComments()
          }}
          onOpenManuscript={() => {
            setOpen(true)
            onOpenManuscript()
          }}
          onOpenSettings={onOpenSettings}
        />

        {content}
      </div>
    </Sidebar>
  )
}

function ReferenceList(props: {
  references: ManuscriptReferenceIndex
  loading: boolean
  error: boolean
  onOpenReference(entry: ManuscriptReferenceEntry): void
}): React.JSX.Element {
  if (props.loading) {
    return (
      <p className='px-2 py-4 text-sm text-muted-foreground' role='status'>
        Loading references…
      </p>
    )
  }
  if (props.error) {
    return (
      <p className='px-2 py-4 text-sm text-destructive' role='alert'>
        References could not be loaded. Retry by reopening this panel.
      </p>
    )
  }
  if (props.references.entries.length === 0) {
    return (
      <Empty className='gap-2 border-0 p-4'>
        <EmptyHeader>
          <EmptyMedia variant='icon'>
            <BookOpenText />
          </EmptyMedia>
          <EmptyTitle className='text-sm'>No references yet</EmptyTitle>
          <EmptyDescription>
            Canonical citations in the manuscript will appear here.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    <SidebarMenu aria-label='Manuscript references'>
      {props.references.entries.map((entry) => (
        <SidebarMenuItem key={entry.title}>
          <SidebarMenuButton
            className='h-auto min-w-0 items-start gap-2 py-2'
            tooltip={{ children: `Open source preview for ${entry.title}`, hidden: false }}
            onClick={() => props.onOpenReference(entry)}
          >
            <span className='shrink-0 font-medium tabular-nums'>[{entry.number}]</span>
            <span className='min-w-0 flex-1'>
              <span className='line-clamp-2 block leading-5'>{entry.title}</span>
              <span className='block text-xs text-muted-foreground'>
                {entry.count} {entry.count === 1 ? 'citation' : 'citations'}
              </span>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  )
}

function SidebarStatusIcon({ status }: { status: SectionStatus }): React.JSX.Element {
  const label =
    status === 'completed' ? 'Completed' : status === 'drafting' ? 'Drafting' : 'Planned'
  return (
    <>
      {status === 'completed' ? (
        <CheckCircle2 className='text-success' aria-hidden='true' />
      ) : status === 'drafting' ? (
        <CircleDot aria-hidden='true' />
      ) : (
        <Circle aria-hidden='true' />
      )}
      <span className='sr-only'>{label}</span>
    </>
  )
}

export function WorkspaceRail(props: {
  v2?: boolean
  agentOpen?: boolean
  onToggleAgent?(): void
  activeWorkspace: WorkspaceKind
  onOpenKnowledge(): void
  onOpenNotebook?(): void
  onOpenChecks(): void
  onOpenAssets(): void
  onOpenManuscript(): void
  onOpenReferences(): void
  onOpenWritingRules(): void
  onOpenFind(): void
  onOpenComments?(): void
  onOpenSettings(): void
}): React.JSX.Element | null {
  const embedded = useEmbeddedWorkspace()
  if (embedded) return null
  return (
    <Sidebar
      collapsible='none'
      className='w-[calc(var(--sidebar-width-icon)+1px)]! min-w-[calc(var(--sidebar-width-icon)+1px)]! max-w-[calc(var(--sidebar-width-icon)+1px)]! overflow-hidden border-r [&_[data-slot=sidebar-menu-button]>span]:hidden'
    >
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size='lg' tooltip='WriteLLM' className='md:h-8 md:p-0'>
              <div className='flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground'>
                <BookOpen className='size-4' />
              </div>
              <span className='font-medium'>WriteLLM</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent className='px-1.5 md:px-0'>
            <SidebarMenu>
              {props.onToggleAgent ? (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    aria-label='Agent'
                    aria-pressed={props.agentOpen}
                    data-testid='agent-rail-trigger'
                    tooltip={{ children: 'Agent', hidden: false }}
                    isActive={props.agentOpen}
                    className='px-2.5 md:px-2'
                    onClick={props.onToggleAgent}
                  >
                    <Bot />
                    <span>Agent</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ) : null}
              <SidebarMenuItem>
                <SidebarMenuButton
                  aria-label='Manuscript'
                  tooltip={{ children: 'Manuscript', hidden: false }}
                  isActive={props.activeWorkspace === 'manuscript'}
                  className='px-2.5 md:px-2'
                  onClick={props.onOpenManuscript}
                >
                  <ListTree />
                  <span>Manuscript</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  aria-label='Comments'
                  tooltip={{ children: 'Comments', hidden: false }}
                  isActive={props.activeWorkspace === 'comments'}
                  className='px-2.5 md:px-2'
                  onClick={props.onOpenComments}
                >
                  <MessagesSquare />
                  <span>Comments</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  aria-label='Find'
                  disabled={props.v2}
                  tooltip={{ children: 'Find', hidden: false }}
                  isActive={props.activeWorkspace === 'find'}
                  className='px-2.5 md:px-2'
                  onClick={props.onOpenFind}
                >
                  <Search />
                  <span>Find</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  aria-label='References'
                  tooltip={{ children: 'References', hidden: false }}
                  isActive={props.activeWorkspace === 'references'}
                  className='px-2.5 md:px-2'
                  onClick={props.onOpenReferences}
                >
                  <BookOpenText />
                  <span>References</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  aria-label='Knowledge'
                  tooltip={{ children: 'Knowledge', hidden: false }}
                  isActive={props.activeWorkspace === 'knowledge'}
                  className='px-2.5 md:px-2'
                  onClick={props.onOpenKnowledge}
                >
                  <LibraryBig />
                  <span>Knowledge</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  aria-label='Notebook'
                  tooltip={{ children: 'Notebook', hidden: false }}
                  isActive={props.activeWorkspace === 'notebook'}
                  className='px-2.5 md:px-2'
                  onClick={props.onOpenNotebook}
                >
                  <NotebookPen />
                  <span>Notebook</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  aria-label='Checks'
                  tooltip={{ children: 'Checks', hidden: false }}
                  isActive={props.activeWorkspace === 'checks'}
                  className='px-2.5 md:px-2'
                  onClick={props.onOpenChecks}
                >
                  <ListChecks />
                  <span>Checks</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  aria-label='Writing rules'
                  tooltip={{ children: 'Writing rules', hidden: false }}
                  isActive={props.activeWorkspace === 'writing_rules'}
                  className='px-2.5 md:px-2'
                  onClick={props.onOpenWritingRules}
                >
                  <BookMarked />
                  <span>Writing rules</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  aria-label='Images'
                  tooltip={{ children: 'Images', hidden: false }}
                  isActive={props.activeWorkspace === 'assets'}
                  className='px-2.5 md:px-2'
                  onClick={props.onOpenAssets}
                >
                  <Images />
                  <span>Images</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  aria-label='Settings'
                  tooltip={{ children: 'Settings', hidden: false }}
                  onClick={props.onOpenSettings}
                >
                  <Settings2 />
                  <span>Settings</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  )
}
