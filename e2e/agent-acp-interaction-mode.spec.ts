import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { MutationProposalRecord } from '../src/shared/contracts/agent-mutations'
import { agentToggle } from './application-menu'
import { expect, expectActiveProject, launchApp, scenario, test } from './fixtures'
import { closeProject, createProject } from './helpers/project'

const PROJECT_NAME = 'Synthetic ACP interaction project'
const PROMPT =
  'write a new section about the new ACP connection. Give a brief stage update before tool calls and before each proposal, and state which section is waiting for review.'
const CLARIFICATION =
  'Use Agent Client Protocol (ACP), specifically the new OpenCode ACP connection in WriteLLM. Cover native session connection and resume, typed WriteLLM tools, and review-before-apply manuscript changes. Use those implementation details and do not request source material.'
const MODEL_ID = 'hmsy-relay/kimi-k3.1-pro'

interface AcpModeEvidence {
  event: string
  harnessId: string
  interactionMode: string
  nativeModeId: string | null
  resumed: boolean
}

async function conversationTruth(page: Page) {
  return await page.evaluate(async () => {
    const project = (await window.desktop.projects.lifecycle()).activeProject
    if (project === undefined || project === null) throw new Error('Project is not open')
    const projectSessionId = project.projectSessionId
    const session = (await window.desktop.agent.listSessions({ projectSessionId }))[0]
    if (session === undefined) throw new Error('Agent session is missing')
    const input = { projectSessionId, agentSessionId: session.agentSessionId }
    const [runs, events, proposals, workspace] = await Promise.all([
      window.desktop.agent.listRuns(input),
      window.desktop.agent.listEvents(input),
      window.desktop.agent.listProposals(input),
      window.desktop.manuscript.workspace({ projectSessionId })
    ])
    return { session, runs, events: events.events, proposals, workspace }
  })
}

async function answerClarification(
  page: Page,
  truth: Awaited<ReturnType<typeof conversationTruth>>,
  alreadyAnswered: boolean
): Promise<boolean> {
  if (truth.session.workflowState !== 'awaiting_input') return false
  if (alreadyAnswered) throw new Error('ACP requested an unexpected additional clarification')
  const questionnaire = page.getByTestId('agent-questionnaire')
  for (let index = 0; index < 3; index += 1) {
    const input = questionnaire.locator('input[placeholder="Type another answer…"]:visible')
    await expect(input).toBeVisible()
    await input.fill(CLARIFICATION)
    const next = questionnaire.getByRole('button', { name: 'Next', exact: true })
    if (await next.isVisible()) {
      await next.click()
      continue
    }
    await questionnaire.getByRole('button', { name: 'Answer', exact: true }).click()
    return true
  }
  throw new Error('ACP clarification exceeded three questions')
}

async function waitForLatestRun(page: Page, status: string): Promise<void> {
  let answered = false
  await expect
    .poll(
      async () => {
        const truth = await conversationTruth(page)
        answered = (await answerClarification(page, truth, answered)) || answered
        const run = truth.runs[0]
        if (run?.status === 'failed') throw new Error(run.errorCode ?? 'ACP run failed')
        if (run?.status === 'interrupted') throw new Error('ACP run was interrupted')
        return run?.status ?? 'missing'
      },
      { timeout: 180_000 }
    )
    .toBe(status)
}

async function waitForPendingProposal(page: Page, excludedProposalId?: string): Promise<void> {
  let answered = false
  await expect
    .poll(
      async () => {
        const truth = await conversationTruth(page)
        answered = (await answerClarification(page, truth, answered)) || answered
        const run = truth.runs[0]
        if (run?.status === 'failed') throw new Error(run.errorCode ?? 'ACP run failed')
        if (run?.status === 'interrupted') throw new Error('ACP run was interrupted')
        return truth.proposals.some(
          (proposal) => proposal.proposalId !== excludedProposalId && proposal.status === 'pending'
        )
      },
      { timeout: 180_000 }
    )
    .toBe(true)
}

async function waitForAppliedProposal(page: Page, proposalId: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const truth = await conversationTruth(page)
        const proposal = truth.proposals.find((candidate) => candidate.proposalId === proposalId)
        if (proposal?.status === 'failed' || proposal?.status === 'conflicted') {
          throw new Error(`Proposal application failed with ${proposal.status}`)
        }
        if (proposal?.status === 'rejected' || proposal?.status === 'superseded') {
          throw new Error(`Proposal application was ${proposal.status}`)
        }
        return proposal?.status ?? 'missing'
      },
      { timeout: 60_000 }
    )
    .toBe('applied')
}

async function readModeEvidence(logDirectory: string): Promise<AcpModeEvidence[]> {
  let names: string[]
  try {
    names = await readdir(logDirectory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const logs = await Promise.all(
    names
      .filter((name) => name.endsWith('.log'))
      .map(async (name) => await readFile(join(logDirectory, name), 'utf8'))
  )
  return logs.flatMap((log) =>
    log.split('\n').flatMap((line) => {
      if (!line.includes('"event":"acp.turn.mode_verified"')) return []
      try {
        const parsed = JSON.parse(line) as AcpModeEvidence
        return parsed.event === 'acp.turn.mode_verified' ? [parsed] : []
      } catch (error) {
        if (error instanceof SyntaxError) return []
        throw error
      }
    })
  )
}

async function readFailureEvidence(logDirectory: string): Promise<unknown[]> {
  let names: string[]
  try {
    names = await readdir(logDirectory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const logs = await Promise.all(
    names
      .filter((name) => name.endsWith('.log'))
      .map(async (name) => await readFile(join(logDirectory, name), 'utf8'))
  )
  return logs.flatMap((log) =>
    log.split('\n').flatMap((line) => {
      if (!line.includes('"event"') || !line.includes('failed')) return []
      try {
        const entry = JSON.parse(line) as {
          event?: string
          code?: string
          message?: string
          err?: { name?: string; code?: string; message?: string }
        }
        if (!entry.event?.includes('failed')) return []
        return [
          {
            event: entry.event,
            code: entry.code,
            message: entry.message,
            error: entry.err
              ? {
                  name: entry.err.name,
                  code: entry.err.code,
                  message: entry.err.message
                }
              : undefined
          }
        ]
      } catch (error) {
        if (error instanceof SyntaxError) return []
        throw error
      }
    })
  )
}

function outlineCreationTitle(proposal: MutationProposalRecord): string | null {
  if (proposal.payload.kind !== 'outline_patch') return null
  const presentation = proposal.payload.preview.presentation
  if (presentation?.kind !== 'outline_operations') return null
  const created = presentation.operations.find((operation) => operation.type === 'create')
  return created?.type === 'create' ? created.section.title : null
}

function documentText(value: unknown): string {
  if (Array.isArray(value)) return value.map(documentText).filter(Boolean).join(' ')
  if (typeof value !== 'object' || value === null) return ''
  const record = value as Record<string, unknown>
  return [
    typeof record.text === 'string' ? record.text : '',
    documentText(record.content),
    documentText(record.children)
  ]
    .filter(Boolean)
    .join(' ')
}

async function hasVisibleText(container: Locator, text: string): Promise<boolean> {
  return await container.evaluate((element, needle) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (!node.nodeValue?.includes(needle)) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      return [...range.getClientRects()].some((rect) => rect.width > 0 && rect.height > 0)
    }
    return false
  }, text)
}

async function expectVisibleStageText(
  panel: Locator,
  messages: ReadonlyArray<{ agentEventId: string; content: string }>
): Promise<string> {
  for (const message of messages) {
    const excerpt = message.content
      .replaceAll(/\s+/gu, ' ')
      .trim()
      .replace(/^[^\p{L}\p{N}]*/u, '')
      .slice(0, 12)
    if (excerpt.length === 0) continue
    const item = panel.locator(`[data-event-id="${message.agentEventId}"]`)
    if ((await item.count()) !== 1) continue
    await item.scrollIntoViewIfNeeded()
    if (await hasVisibleText(item, excerpt)) return excerpt
  }
  throw new Error('No authentic ACP stage text is visible in the writing conversation')
}

async function expectApplicationOutcome(
  panel: Locator,
  sectionTitle: string,
  expected: 'pending' | 'applied'
): Promise<string> {
  const outcome = panel.getByTestId('agent-application-outcome')
  await expect(outcome).toHaveCount(1)
  await outcome.scrollIntoViewIfNeeded()
  await expect(outcome).toContainText('WriteLLM')
  await expect(outcome).toContainText(sectionTitle)
  await expect(outcome).toContainText(
    expected === 'pending' ? /waiting for (your )?review/i : /saved|written to/i
  )
  return ((await outcome.textContent()) ?? '').trim()
}

async function expectCollapsedToolsAndSeparatedComposer(panel: Locator): Promise<void> {
  const openTriggers = panel.locator(
    '[data-testid="agent-activity-group"] [data-slot="collapsible-trigger"][data-state="open"]'
  )
  while ((await openTriggers.count()) > 0) await openTriggers.first().click()
  await expect(openTriggers).toHaveCount(0)
  const geometry = await panel.evaluate((element) => {
    const viewport = element.querySelector(
      '[data-testid="agent-event-timeline"] [data-slot="message-scroller-viewport"]'
    )
    const composer = element.querySelector('[data-testid="agent-composer"]')
    if (viewport === null || composer === null) return null
    return {
      viewportBottom: viewport.getBoundingClientRect().bottom,
      composerTop: composer.getBoundingClientRect().top
    }
  })
  expect(geometry).not.toBeNull()
  expect(geometry?.composerTop).toBeGreaterThanOrEqual((geometry?.viewportBottom ?? 0) - 2)
}

test(
  'applies Plan restrictions and resumes the same OpenCode conversation in constrained Write',
  scenario('agent.acp-opencode-interaction-modes'),
  async ({ testRoot }) => {
    test.skip(
      process.env.WRITELLM_ACP_LIVE !== 'opencode',
      'Set WRITELLM_ACP_LIVE=opencode for this local harness scenario'
    )
    test.setTimeout(600_000)
    const logDirectory = join(testRoot, 'logs')
    const evidenceDirectory = process.env.WRITELLM_ACP_EVIDENCE_DIRECTORY
    let pendingOutcome = ''
    let appliedOutcome = ''
    let visibleStageText = ''
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot],
      env: { WRITELLM_E2E_LOG_DIRECTORY: logDirectory }
    })
    try {
      await createProject(launched.page, PROJECT_NAME)
      if ((await agentToggle(launched.page).getAttribute('aria-pressed')) !== 'true') {
        await agentToggle(launched.page).click()
      }
      const panel = launched.page.getByTestId('agent-panel')
      await panel.getByTestId('agent-harness-selector').click()
      await launched.page.getByTestId('agent-harness-option-opencode').click()
      const modelSelector = panel.getByTestId('agent-acp-model-selector')
      await expect(modelSelector).toBeEnabled({ timeout: 60_000 })
      await expect(modelSelector).not.toContainText('Loading models')
      await modelSelector.click()
      const modelPicker = launched.page.getByTestId('agent-acp-model-picker')
      await modelPicker.locator(`[data-model-id="${MODEL_ID}"]`).click()
      await modelPicker.locator('[data-effort-id="high"]').click()
      await expect(modelSelector).toContainText('High')

      const modeSelector = panel.getByTestId('agent-interaction-mode-selector')
      await modeSelector.click()
      await launched.page.getByRole('menuitemradio', { name: /Plan Build a writing plan/ }).click()
      await expect(modeSelector).toContainText('Plan')
      const composer = panel.locator('#agent-message')
      await expect(composer).toBeEnabled({ timeout: 60_000 })
      const beforePlan = await conversationTruth(launched.page)
      await composer.fill(PROMPT)
      await panel.getByRole('button', { name: 'Send', exact: true }).click()
      await waitForLatestRun(launched.page, 'completed')

      const planned = await conversationTruth(launched.page)
      expect(planned.runs[0]).toMatchObject({ interactionMode: 'plan', status: 'completed' })
      expect(planned.proposals).toEqual([])
      expect(planned.workspace.outlineVersion).toBe(beforePlan.workspace.outlineVersion)
      expect(planned.workspace.sections.map((item) => item.section.title)).toEqual(
        beforePlan.workspace.sections.map((item) => item.section.title)
      )
      expect(
        planned.events.flatMap((event) =>
          event.type === 'tool_call' && typeof event.payload.toolName === 'string'
            ? [event.payload.toolName]
            : []
        )
      ).not.toContainEqual('submit_outline_change')
      expect(
        planned.events.flatMap((event) =>
          event.type === 'tool_call' && typeof event.payload.toolName === 'string'
            ? [event.payload.toolName]
            : []
        )
      ).not.toContainEqual('submit_section_change')
      await expect
        .poll(async () =>
          (await readModeEvidence(logDirectory)).some(
            (entry) =>
              entry.interactionMode === 'plan' &&
              entry.nativeModeId === 'writellm-plan' &&
              entry.resumed === false
          )
        )
        .toBe(true)
      await expect(panel.getByTestId('acp-usage')).toHaveCount(0)
      const planUsage = panel.getByTestId('agent-context-usage')
      await expect(planUsage).toBeVisible({ timeout: 60_000 })
      await planUsage.focus()
      await expect(launched.page.getByRole('tooltip')).toContainText('tokens used')
      await expect(launched.page.getByRole('tooltip')).toContainText('Session cost')
      await composer.click()

      await modeSelector.click()
      await launched.page
        .getByRole('menuitemradio', { name: /Write Propose manuscript changes/ })
        .click()
      await expect(modeSelector).toContainText('Write')
      await composer.fill(PROMPT)
      await panel.getByRole('button', { name: 'Send', exact: true }).click()
      await waitForPendingProposal(launched.page)
      await expect(panel.getByTestId('agent-review-bar')).toBeVisible()
      await expect
        .poll(async () =>
          (await readModeEvidence(logDirectory)).some(
            (entry) =>
              entry.interactionMode === 'write' &&
              entry.nativeModeId === 'writellm-write' &&
              entry.resumed === true
          )
        )
        .toBe(true)

      const outlineTruth = await conversationTruth(launched.page)
      expect(outlineTruth.session.agentSessionId).toBe(planned.session.agentSessionId)
      expect(outlineTruth.runs[0]).toMatchObject({ interactionMode: 'write', status: 'completed' })
      let outlineProposal = outlineTruth.proposals.find((proposal) => proposal.status === 'pending')
      let createdTitle =
        outlineProposal === undefined ? null : outlineCreationTitle(outlineProposal)
      if (outlineProposal !== undefined && createdTitle === null) {
        await panel
          .getByLabel('Review feedback')
          .fill(
            'Do not rename or repurpose Untitled Section. Create a separate new section about the new ACP connection, then add its body content.'
          )
        await panel.getByRole('button', { name: 'Request changes', exact: true }).click()
        await waitForPendingProposal(launched.page, outlineProposal.proposalId)
        outlineProposal = (await conversationTruth(launched.page)).proposals.find(
          (proposal) => proposal.status === 'pending'
        )
        createdTitle = outlineProposal === undefined ? null : outlineCreationTitle(outlineProposal)
      }
      if (outlineProposal?.payload.kind !== 'outline_patch' || createdTitle === null) {
        throw new Error('Write did not create a reviewable new-section outline proposal')
      }
      expect(createdTitle).toMatch(/ACP|connection/i)
      expect(outlineProposal.payload.mutation.operations).toContainEqual(
        expect.objectContaining({ type: 'createSection' })
      )
      const writeRunId = outlineTruth.runs[0]?.agentRunId
      const stageMessages = outlineTruth.events.flatMap((event) =>
        event.agentRunId === writeRunId &&
        event.type === 'assistant_message' &&
        typeof event.payload.content === 'string' &&
        event.payload.content.trim().length > 0
          ? [{ agentEventId: event.agentEventId, content: event.payload.content }]
          : []
      )
      expect(stageMessages.length).toBeGreaterThan(0)
      visibleStageText = await expectVisibleStageText(panel, stageMessages)
      pendingOutcome = await expectApplicationOutcome(panel, createdTitle, 'pending')
      await expectCollapsedToolsAndSeparatedComposer(panel)

      await panel.getByRole('button', { name: 'Apply & continue', exact: true }).click()
      await waitForPendingProposal(launched.page, outlineProposal.proposalId)
      const bodyTruth = await conversationTruth(launched.page)
      const bodyProposal = bodyTruth.proposals.find(
        (proposal) =>
          proposal.proposalId !== outlineProposal.proposalId && proposal.status === 'pending'
      )
      if (bodyProposal?.payload.kind !== 'section_patch') {
        throw new Error('Write did not create a reviewable section-body proposal')
      }
      const afterText = bodyProposal.payload.preview.afterText
      const bodySectionId = bodyProposal.payload.mutation.sectionId
      expect(afterText.trim().length).toBeGreaterThan(120)
      expect(afterText).toMatch(/ACP/)
      expect(afterText).toMatch(/connection|connect|protocol|tool|review/i)
      expect(bodyTruth.workspace.sections.map((item) => item.section.title)).toContain(createdTitle)

      await panel.getByRole('button', { name: 'More review actions', exact: true }).click()
      await launched.page.getByRole('menuitem', { name: 'Apply only', exact: true }).click()
      let firstOutcome: string | undefined
      await expect
        .poll(
          async () => {
            const truth = await conversationTruth(launched.page)
            firstOutcome = truth.proposals.find(
              (proposal) => proposal.proposalId === bodyProposal.proposalId
            )?.status
            return firstOutcome
          },
          { timeout: 60_000 }
        )
        .toMatch(/^(applied|superseded)$/)
      let appliedBodyProposal = bodyProposal
      if (firstOutcome === 'superseded') {
        const refreshed = (await conversationTruth(launched.page)).proposals.find(
          (proposal) =>
            proposal.status === 'pending' &&
            proposal.payload.kind === 'section_patch' &&
            proposal.payload.mutation.sectionId === bodySectionId
        )
        if (refreshed?.payload.kind !== 'section_patch') {
          throw new Error('The superseded body proposal has no matching reviewed replacement')
        }
        const refreshedText = refreshed.payload.preview.afterText
        expect(refreshedText.trim().length).toBeGreaterThan(120)
        expect(refreshedText).toMatch(/ACP/)
        expect(refreshedText).toMatch(/connection|connect|protocol|tool|review/i)
        appliedBodyProposal = refreshed
        await panel.getByRole('button', { name: 'More review actions', exact: true }).click()
        await launched.page.getByRole('menuitem', { name: 'Apply only', exact: true }).click()
      }
      await waitForAppliedProposal(launched.page, appliedBodyProposal.proposalId)
      await expect(panel.getByTestId('agent-review-bar')).toHaveCount(0)
      await expect(panel.getByTestId('acp-usage')).toHaveCount(0)

      const applied = await launched.page.evaluate(async (title) => {
        const project = (await window.desktop.projects.lifecycle()).activeProject
        if (project === undefined || project === null) throw new Error('Project is not open')
        const projectSessionId = project.projectSessionId
        const workspace = await window.desktop.manuscript.workspace({ projectSessionId })
        const created = workspace.sections.find((item) => item.section.title === title)
        if (created === undefined) throw new Error('Applied section is missing from the workspace')
        const loaded = await window.desktop.editor.loadSection({
          projectSessionId,
          sectionId: created.section.sectionId
        })
        const session = (await window.desktop.agent.listSessions({ projectSessionId }))[0]
        if (session === undefined) throw new Error('Agent session is missing')
        const proposals = await window.desktop.agent.listProposals({
          projectSessionId,
          agentSessionId: session.agentSessionId
        })
        return { created, loaded, proposals }
      }, createdTitle)
      expect(applied.created.section.title).toBe(createdTitle)
      expect(applied.loaded.revision.source).toBe('agent')
      expect(applied.loaded.revision.agentProposalId).toBe(appliedBodyProposal.proposalId)
      expect(applied.loaded.revision.wordCount).toBeGreaterThan(20)
      const appliedText = documentText(applied.loaded.revision.content)
      expect(appliedText).toContain('ACP')
      expect(appliedText).toMatch(/connection|connect|protocol|tool|review/i)
      expect(
        applied.proposals.find((proposal) => proposal.proposalId === appliedBodyProposal.proposalId)
      ).toMatchObject({ status: 'applied' })

      await panel.getByTestId('agent-conversation-menu').click()
      await launched.page.getByRole('menuitem', { name: 'Details', exact: true }).click()
      const details = launched.page.getByRole('dialog', { name: 'Agent details' })
      await expect(details).toBeVisible()
      await expect(details.getByText('Tokens', { exact: true })).toHaveCount(0)
      await expect(details.getByText('Context', { exact: true })).toHaveCount(0)
      await details.getByRole('button', { name: 'Close', exact: true }).click()

      const finalTruth = await conversationTruth(launched.page)
      const latestRunId = finalTruth.runs[0]?.agentRunId
      const latestRunHasUsage = finalTruth.events.some(
        (event) =>
          event.agentRunId === latestRunId &&
          event.type === 'acp_progress' &&
          event.payload.kind === 'usage'
      )
      const finalUsage = launched.page.getByTestId('agent-context-usage')
      if (latestRunHasUsage) {
        await expect(finalUsage).toBeVisible()
        await finalUsage.focus()
        await expect(launched.page.getByRole('tooltip')).toContainText('Session cost')
      } else {
        await expect(finalUsage).toHaveCount(0)
      }

      appliedOutcome = await expectApplicationOutcome(panel, createdTitle, 'applied')
      await expectCollapsedToolsAndSeparatedComposer(panel)
      await closeProject(launched.page, true)
      await launched.page.getByRole('button', { name: `Open ${PROJECT_NAME}`, exact: true }).click()
      await expectActiveProject(launched.page, PROJECT_NAME)
      if (!(await panel.isVisible())) await agentToggle(launched.page).click()
      await expect(panel).toBeVisible()
      expect(await expectVisibleStageText(panel, stageMessages)).toBe(visibleStageText)
      expect(await expectApplicationOutcome(panel, createdTitle, 'applied')).toBe(appliedOutcome)
      await expectCollapsedToolsAndSeparatedComposer(panel)

      if (evidenceDirectory !== undefined) {
        await mkdir(evidenceDirectory, { recursive: true })
        await writeFile(
          join(evidenceDirectory, 'interaction-mode-result.json'),
          `${JSON.stringify(
            {
              prompt: PROMPT,
              modelId: MODEL_ID,
              plan: {
                runId: planned.runs[0]?.agentRunId,
                outlineVersionBefore: beforePlan.workspace.outlineVersion,
                outlineVersionAfter: planned.workspace.outlineVersion,
                proposalCount: planned.proposals.length
              },
              write: {
                sectionTitle: createdTitle,
                outlineProposalId: outlineProposal.proposalId,
                bodyProposalId: appliedBodyProposal.proposalId,
                bodyProposalStatus: applied.proposals.find(
                  (proposal) => proposal.proposalId === appliedBodyProposal.proposalId
                )?.status,
                appliedRevisionId: applied.loaded.revision.sectionRevisionId,
                appliedText
              },
              presentation: {
                visibleStageText,
                pendingOutcome,
                appliedOutcome,
                reopenPreservedStageAndOutcome: true
              },
              modeEvidence: await readModeEvidence(logDirectory)
            },
            null,
            2
          )}\n`
        )
        await launched.page.screenshot({
          path: join(evidenceDirectory, 'interaction-mode-applied.png'),
          animations: 'disabled',
          fullPage: true
        })
      }
    } finally {
      if (evidenceDirectory !== undefined) {
        await mkdir(evidenceDirectory, { recursive: true })
        let diagnosticTruth: unknown
        try {
          diagnosticTruth = await conversationTruth(launched.page)
        } catch (error) {
          diagnosticTruth = {
            readError: error instanceof Error ? error.message : String(error)
          }
        }
        await writeFile(
          join(evidenceDirectory, 'conversation-truth.json'),
          `${JSON.stringify(diagnosticTruth, null, 2)}\n`
        )
        await writeFile(
          join(evidenceDirectory, 'mode-evidence.json'),
          `${JSON.stringify(await readModeEvidence(logDirectory), null, 2)}\n`
        )
        await writeFile(
          join(evidenceDirectory, 'failure-evidence.json'),
          `${JSON.stringify(await readFailureEvidence(logDirectory), null, 2)}\n`
        )
      }
      await launched.app.close()
    }
  }
)
