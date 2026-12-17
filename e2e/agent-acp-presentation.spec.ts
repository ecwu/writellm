import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { AgentEventRecord } from '../src/shared/contracts/agent-ipc'
import { agentToggle } from './application-menu'
import { expect, expectActiveProject, launchApp, scenario, test } from './fixtures'
import { closeProject, createProject } from './helpers/project'

const FINAL_LINE = 'ACP_PRESENTATION_FINAL_LINE_7F9C2A'
const EARLY_STAGE =
  'I’ll inspect the current writing context before checking the remaining sections.'
const MIDDLE_STAGE = 'The first reads are complete. I’m checking the remaining context now.'
const INTERNAL_THOUGHT = 'ACP_INTERNAL_THOUGHT_NOT_ASSISTANT_TEXT'
const NARRATIVE_PROMPT = 'Run the deterministic ACP stage narrative proposal flow.'
const TOOL_ONLY_PROMPT = 'Run the deterministic ACP tool-only proposal flow.'
const MODEL_ID = 'fake/opencode-model'
const MODEL_LABEL = /fake\/opencode-model|Fake OpenCode Model/
const EFFORT_ID = 'high'
const STEP_SELECTOR =
  '[data-testid^="agent-activity-step-"], [data-testid^="agent-native-activity-step-"]'

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/**
 * Installs a PATH-discoverable `opencode` launcher. The launcher points at the
 * ESM helper through the current Node executable, so the fake process is a real
 * child with the same stdio contract as OpenCode ACP.
 */
async function installFakeOpenCode(testRoot: string): Promise<string> {
  const binDirectory = join(testRoot, 'fake-acp-bin')
  await mkdir(binDirectory, { recursive: true })
  const harnessPath = join(process.cwd(), 'e2e', 'helpers', 'fake-acp-harness.mjs')
  const launcherPath = join(binDirectory, 'opencode')
  await writeFile(
    launcherPath,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(harnessPath)} "$@"\n`,
    'utf8'
  )
  await chmod(launcherPath, 0o755)
  return binDirectory
}

async function conversationTruth(page: Page) {
  return await page.evaluate(async () => {
    const project = (await window.desktop.projects.lifecycle()).activeProject
    if (project === undefined || project === null) throw new Error('Project is not open')
    const projectSessionId = project.projectSessionId
    const session = (await window.desktop.agent.listSessions({ projectSessionId }))[0]
    if (session === undefined) throw new Error('Agent session is missing')
    const input = { projectSessionId, agentSessionId: session.agentSessionId }
    const [runs, proposals] = await Promise.all([
      window.desktop.agent.listRuns(input),
      window.desktop.agent.listProposals(input)
    ])
    const events: AgentEventRecord[] = []
    let afterSequence = 0
    for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
      const page = await window.desktop.agent.listEvents({ ...input, afterSequence, limit: 50 })
      events.push(...page.events)
      if (!page.hasMore) return { session, runs, events, proposals }
      if (page.nextAfterSequence <= afterSequence) {
        throw new Error('Agent event pagination did not advance')
      }
      afterSequence = page.nextAfterSequence
    }
    throw new Error('Agent event pagination exceeded its guard')
  })
}

async function waitForCompletedRun(page: Page): Promise<void> {
  await expect
    .poll(
      async () =>
        await page.evaluate(async () => {
          const project = (await window.desktop.projects.lifecycle()).activeProject
          if (project === undefined || project === null) throw new Error('Project is not open')
          const session = (
            await window.desktop.agent.listSessions({
              projectSessionId: project.projectSessionId
            })
          )[0]
          if (session === undefined) throw new Error('Agent session is missing')
          const run = (
            await window.desktop.agent.listRuns({
              projectSessionId: project.projectSessionId,
              agentSessionId: session.agentSessionId
            })
          )[0]
          if (run?.status === 'failed') throw new Error(run.errorCode ?? 'ACP run failed')
          if (run?.status === 'interrupted') throw new Error('ACP run was interrupted')
          return run?.status ?? 'running'
        }),
      { timeout: 240_000, intervals: [500, 1_000, 2_000] }
    )
    .toBe('completed')
}

async function selectFakeOpenCode(page: Page): Promise<Locator> {
  if ((await agentToggle(page).getAttribute('aria-pressed')) !== 'true') {
    await agentToggle(page).click()
  }
  const panel = page.getByTestId('agent-panel')
  await panel.getByTestId('agent-harness-selector').click()
  await page.getByTestId('agent-harness-option-opencode').click()
  const modelSelector = panel.getByTestId('agent-acp-model-selector')
  await expect(modelSelector).toBeEnabled({ timeout: 60_000 })
  await expect(modelSelector).not.toContainText('Loading models')
  await modelSelector.click()
  const picker = page.getByTestId('agent-acp-model-picker')
  await picker.locator(`[data-model-id="${MODEL_ID}"]`).click()
  await picker.locator(`[data-effort-id="${EFFORT_ID}"]`).click()
  await expect(modelSelector).toContainText(MODEL_LABEL)
  await expect(modelSelector).toContainText('High')
  return panel
}

async function waitForProposalStatus(
  page: Page,
  status: 'pending' | 'applied',
  excludedProposalId?: string
): Promise<void> {
  await expect
    .poll(
      async () => {
        const truth = await conversationTruth(page)
        const run = truth.runs[0]
        if (run?.status === 'failed') throw new Error(run.errorCode ?? 'ACP run failed')
        if (run?.status === 'interrupted') throw new Error('ACP run was interrupted')
        return truth.proposals.some(
          (proposal) => proposal.status === status && proposal.proposalId !== excludedProposalId
        )
      },
      { timeout: 120_000, intervals: [250, 500, 1_000] }
    )
    .toBe(true)
}

async function applyOnlyAfterRequiredRefresh(page: Page, panel: Locator): Promise<void> {
  const refresh = panel.getByRole('button', { name: 'Refresh proposal', exact: true })
  if (await refresh.isVisible()) {
    const outdated = (await conversationTruth(page)).proposals.find(
      (proposal) => proposal.status === 'pending'
    )
    await refresh.click()
    await waitForProposalStatus(page, 'pending', outdated?.proposalId)
  }
  await expect(panel.getByTestId('agent-review-bar')).toBeVisible()
  await panel.getByRole('button', { name: 'More review actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Apply only', exact: true }).click()
}

async function reopenProject(page: Page, projectName: string): Promise<void> {
  await closeProject(page, true)
  await page.getByRole('button', { name: `Open ${projectName}`, exact: true }).click()
  await expectActiveProject(page, projectName)
  if (!(await page.getByTestId('agent-panel').isVisible())) await agentToggle(page).click()
  await expect(page.getByTestId('agent-panel')).toBeVisible()
}

async function expectApplicationOutcome(
  panel: Locator,
  expected: 'pending' | 'applied'
): Promise<string> {
  const outcome = panel.getByTestId('agent-application-outcome')
  await expect(outcome).toHaveCount(1)
  await expect(outcome).toBeVisible()
  await expect(outcome).toContainText('WriteLLM')
  await expect(outcome).toContainText('Untitled Section')
  await expect(outcome).toContainText(
    expected === 'pending' ? /waiting for (your )?review/i : /saved|written to/i
  )
  const text = (await outcome.textContent())?.trim() ?? ''
  expect(text.length).toBeGreaterThan(40)
  return text
}

async function expectCollapsedToolsAndSeparatedComposer(panel: Locator): Promise<void> {
  await expect(
    panel.locator(
      '[data-testid="agent-activity-group"] [data-slot="collapsible-trigger"][data-state="open"]'
    )
  ).toHaveCount(0)
  const geometry = await panel.evaluate((element) => {
    const viewport = element.querySelector(
      '[data-testid="agent-event-timeline"] [data-slot="message-scroller-viewport"]'
    )
    const composer = element.querySelector('[data-testid="agent-composer"]')
    if (viewport === null || composer === null) return null
    const viewportRect = viewport.getBoundingClientRect()
    const composerRect = composer.getBoundingClientRect()
    return { viewportBottom: viewportRect.bottom, composerTop: composerRect.top }
  })
  expect(geometry).not.toBeNull()
  expect(geometry?.composerTop).toBeGreaterThanOrEqual((geometry?.viewportBottom ?? 0) - 2)
}

async function expandActivityGroups(panel: Locator): Promise<Locator> {
  const groups = panel.getByTestId('agent-activity-group')
  await expect(groups.first()).toBeVisible({ timeout: 30_000 })
  const count = await groups.count()
  for (let index = 0; index < count; index += 1) {
    const group = groups.nth(index)
    const trigger = group.locator('[data-slot="collapsible-trigger"], button').first()
    if ((await trigger.getAttribute('data-state')) !== 'open') {
      await trigger.click()
      await expect(trigger).toHaveAttribute('data-state', 'open')
    }
  }
  return groups
}

/** Matches only text with real client rects, excluding collapsed diagnostic bodies. */
async function hasVisibleText(container: Locator, pattern: RegExp): Promise<boolean> {
  return await container.evaluate((element, source) => {
    const matcher = new RegExp(source, 'i')
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (!matcher.test(node.nodeValue ?? '')) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      if ([...range.getClientRects()].some((rect) => rect.width > 0 && rect.height > 0)) {
        return true
      }
    }
    return false
  }, pattern.source)
}

test(
  'keeps ACP native activity inside the bounded desktop Agent timeline',
  scenario('agent.acp-presentation-layout', ['@packaged']),
  async ({ testRoot }, testInfo) => {
    test.setTimeout(300_000)
    const binDirectory = await installFakeOpenCode(testRoot)
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot],
      env: { PATH: `${binDirectory}:${process.env.PATH ?? ''}` }
    })
    try {
      const browserWindow = await launched.app.browserWindow(launched.page)
      await browserWindow.evaluate((window) => {
        window.unmaximize()
        window.setContentSize(1440, 1000)
      })
      await expect
        .poll(() =>
          launched.page.evaluate(() => ({
            width: window.innerWidth,
            height: window.innerHeight
          }))
        )
        .toEqual({ width: 1440, height: 1000 })

      await createProject(launched.page, 'ACP presentation layout')
      if ((await agentToggle(launched.page).getAttribute('aria-pressed')) !== 'true') {
        await agentToggle(launched.page).click()
      }
      const panel = launched.page.getByTestId('agent-panel')
      await panel.getByTestId('agent-harness-selector').click()
      await launched.page.getByTestId('agent-harness-option-opencode').click()

      const modelSelector = panel.getByTestId('agent-acp-model-selector')
      await expect(modelSelector).toBeVisible({ timeout: 60_000 })
      await expect(modelSelector).toBeEnabled({ timeout: 60_000 })
      await expect(modelSelector).not.toContainText('Loading models')
      await modelSelector.click()
      const picker = launched.page.getByTestId('agent-acp-model-picker')
      await expect(picker).toBeVisible()
      await picker.locator(`[data-model-id="${MODEL_ID}"]`).click()
      await picker.locator(`[data-effort-id="${EFFORT_ID}"]`).click()
      await expect(modelSelector).toContainText(MODEL_LABEL)
      await expect(modelSelector).toContainText('High')

      const composerInput = panel.locator('#agent-message')
      await expect(composerInput).toBeEnabled({ timeout: 60_000 })
      await composerInput.fill(
        'Run the synthetic parallel read sweep and finish with the deterministic final line.'
      )
      const send = panel.getByRole('button', { name: 'Send', exact: true })
      await expect(send).toBeVisible()
      await send.click()

      await waitForCompletedRun(launched.page)
      await expect(panel.getByTestId('agent-status')).toContainText('Ready')

      const truth = await conversationTruth(launched.page)
      expect(truth.session.harness).toEqual({ type: 'acp', agent: 'opencode' })
      expect(truth.runs[0]).toMatchObject({
        status: 'completed',
        interactionMode: 'write',
        harness: { type: 'acp', agent: 'opencode' },
        acpModel: {
          method: 'config',
          model: { value: MODEL_ID },
          effort: { value: EFFORT_ID }
        }
      })
      const toolCalls = truth.events.filter((event) => event.type === 'tool_call')
      expect(toolCalls).toHaveLength(22)
      const assistantMessages = truth.events.filter(
        (event) => event.type === 'assistant_message' && typeof event.payload.content === 'string'
      )
      const earlyMessage = assistantMessages.find((event) => event.payload.content === EARLY_STAGE)
      const middleMessage = assistantMessages.find(
        (event) => event.payload.content === MIDDLE_STAGE
      )
      const finalMessage = assistantMessages.find((event) =>
        String(event.payload.content).includes(FINAL_LINE)
      )
      expect(earlyMessage).toBeDefined()
      expect(middleMessage).toBeDefined()
      expect(finalMessage).toBeDefined()
      expect(assistantMessages).toHaveLength(3)
      expect(earlyMessage?.sequence).toBeLessThan(toolCalls[0]?.sequence ?? 0)
      expect(toolCalls.some((event) => event.sequence < (middleMessage?.sequence ?? 0))).toBe(true)
      expect(toolCalls.some((event) => event.sequence > (middleMessage?.sequence ?? 0))).toBe(true)
      expect(finalMessage?.sequence).toBeGreaterThan(toolCalls.at(-1)?.sequence ?? 0)
      expect(
        truth.events.some(
          (event) => event.type === 'acp_progress' && event.payload.kind === 'thought'
        )
      ).toBe(false)
      const failedResults = truth.events.filter(
        (event) => event.type === 'tool_result' && event.payload.isError === true
      )
      expect(failedResults).toHaveLength(2)
      const nativeToolUpdates = truth.events.filter(
        (event) => event.type === 'acp_progress' && event.payload.kind === 'tool'
      )
      expect(nativeToolUpdates).toHaveLength(76)
      const nativeOutcomes = new Map<string, unknown>()
      for (const event of nativeToolUpdates) {
        nativeOutcomes.set(String(event.payload.toolCallId), event.payload.status)
      }
      // Twenty successes, two typed errors, three pre-dispatch errors, and one
      // intentionally unmatched native error. No continuation-race failures.
      expect([...nativeOutcomes.values()].filter((status) => status === 'completed')).toHaveLength(
        20
      )
      expect([...nativeOutcomes.values()].filter((status) => status === 'failed')).toHaveLength(6)
      expect(
        truth.events.some(
          (event) =>
            event.type === 'assistant_message' &&
            typeof event.payload.content === 'string' &&
            event.payload.content.includes(FINAL_LINE)
        )
      ).toBe(true)
      // No proposal tool ran. Native display status must not invent review state.
      expect(truth.proposals).toEqual([])

      const timeline = panel.getByTestId('agent-event-timeline')
      await expect(timeline).toBeVisible()
      const viewport = timeline.locator('[data-slot="message-scroller-viewport"]')
      await expect(viewport).toBeVisible()
      await expect(panel.getByText(EARLY_STAGE, { exact: true })).toHaveCount(1)
      await expect(panel.getByText(MIDDLE_STAGE, { exact: true })).toHaveCount(1)
      await expect(panel.getByText(INTERNAL_THOUGHT, { exact: true })).toHaveCount(0)
      const collapsedNarrative = (await timeline.textContent()) ?? ''
      expect(collapsedNarrative.indexOf(EARLY_STAGE)).toBeLessThan(
        collapsedNarrative.indexOf(MIDDLE_STAGE)
      )
      expect(collapsedNarrative.indexOf(MIDDLE_STAGE)).toBeLessThan(
        collapsedNarrative.indexOf(FINAL_LINE)
      )

      const groups = await expandActivityGroups(panel)
      const stepIds = await panel.locator(STEP_SELECTOR).evaluateAll((nodes) =>
        nodes.flatMap((node) => {
          if (!(node instanceof HTMLElement)) return []
          const style = globalThis.getComputedStyle(node)
          const rect = node.getBoundingClientRect()
          const visible =
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            rect.width > 0 &&
            rect.height > 0
          return visible ? [node.getAttribute('data-testid')] : []
        })
      )
      const stepCount = stepIds.length
      expect(stepCount).toBeGreaterThanOrEqual(20)
      // A native row plus a real typed row for every call would exceed this
      // bound. Only the four early/orphan native failures may add rows.
      expect(stepCount).toBeLessThanOrEqual(30)
      expect(new Set(stepIds).size).toBe(stepIds.length)
      await expect(panel.getByTestId('acp-progress-list')).toHaveCount(0)
      // The native failure has no matching typed tool result. It must remain a
      // first-class timeline row rather than disappearing with raw progress.
      const unmatchedFailure = panel.getByTestId(
        'agent-native-activity-step-fake-native-orphan-read-section'
      )
      await unmatchedFailure.scrollIntoViewIfNeeded()
      await expect(unmatchedFailure).toBeVisible()
      await expect(panel.getByText(/No matching WriteLLM tool result was recorded/i)).toHaveCount(4)
      expect(await hasVisibleText(panel, /writellm_/i)).toBe(false)

      const successfulGroup = groups.filter({ hasNotText: /failed/i }).first()
      const collapseGroup = (await successfulGroup.count()) > 0 ? successfulGroup : groups.first()
      const collapseTrigger = collapseGroup
        .locator('[data-slot="collapsible-trigger"], button')
        .first()
      await expect(collapseTrigger).toHaveAttribute('data-state', 'open')
      await collapseTrigger.click()
      await expect(collapseTrigger).toHaveAttribute('data-state', 'closed')

      await expect(panel.getByText(/failed/i).first()).toBeAttached()

      await collapseTrigger.focus()
      await expect(collapseTrigger).toBeFocused()
      await collapseTrigger.press('Enter')
      await expect(collapseTrigger).toHaveAttribute('data-state', 'open')
      await collapseTrigger.press('Space')
      await expect(collapseTrigger).toHaveAttribute('data-state', 'closed')
      await collapseTrigger.press('Enter')
      await expect(collapseTrigger).toHaveAttribute('data-state', 'open')

      const geometry = await launched.page.evaluate((selector) => {
        const panelElement = document.querySelector('[data-testid="agent-panel"]')
        const viewportElement = document.querySelector(
          '[data-testid="agent-event-timeline"] [data-slot="message-scroller-viewport"]'
        )
        const composerElement = document.querySelector('[data-testid="agent-composer"]')
        if (panelElement === null || viewportElement === null || composerElement === null) {
          return null
        }
        const viewportRect = viewportElement.getBoundingClientRect()
        const composerRect = composerElement.getBoundingClientRect()
        const style = globalThis.getComputedStyle(viewportElement)
        const composerPoints = [
          [composerRect.left + composerRect.width / 2, composerRect.top + 4],
          [composerRect.left + composerRect.width / 2, composerRect.top + composerRect.height / 2],
          [composerRect.right - 8, composerRect.bottom - 4]
        ]
        const composerOwnsPoints = composerPoints.every(([x, y]) => {
          const hit = document.elementFromPoint(x, y)
          return hit !== null && composerElement.contains(hit)
        })
        const boundaryHit = document.elementFromPoint(
          viewportRect.left + viewportRect.width / 2,
          viewportRect.bottom - 2
        )
        const timelineOwnsBoundary =
          boundaryHit !== null &&
          boundaryHit.closest('[data-testid="agent-event-timeline"]') !== null
        let overlappingRows = 0
        for (const node of panelElement.querySelectorAll(selector)) {
          const rect = node.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          const visibleTop = Math.max(rect.top, viewportRect.top)
          const visibleBottom = Math.min(rect.bottom, viewportRect.bottom)
          if (visibleBottom <= visibleTop) continue
          if (
            visibleTop < composerRect.bottom &&
            visibleBottom > composerRect.top &&
            rect.left < composerRect.right &&
            rect.right > composerRect.left
          ) {
            overlappingRows += 1
          }
        }
        return {
          clientHeight: viewportElement.clientHeight,
          scrollHeight: viewportElement.scrollHeight,
          panelClientHeight: panelElement.clientHeight,
          panelScrollHeight: panelElement.scrollHeight,
          overflowY: style.overflowY,
          windowHeight: window.innerHeight,
          viewportBottom: viewportRect.bottom,
          composerTop: composerRect.top,
          composerBottom: composerRect.bottom,
          composerOwnsPoints,
          timelineOwnsBoundary,
          overlappingRows
        }
      }, STEP_SELECTOR)
      if (geometry === null) throw new Error('Agent presentation geometry is missing')
      expect(geometry.clientHeight).toBeGreaterThan(200)
      expect(geometry.clientHeight).toBeLessThanOrEqual(geometry.windowHeight * 0.85)
      expect(geometry.scrollHeight).toBeGreaterThan(geometry.clientHeight * 1.5)
      expect(geometry.panelScrollHeight).toBeLessThanOrEqual(geometry.panelClientHeight + 1)
      expect(geometry.overflowY).toMatch(/^(auto|scroll)$/)
      expect(geometry.composerTop).toBeGreaterThanOrEqual(geometry.viewportBottom - 2)
      expect(geometry.composerBottom).toBeLessThanOrEqual(geometry.windowHeight + 1)
      expect(geometry.composerOwnsPoints).toBe(true)
      expect(geometry.timelineOwnsBoundary).toBe(true)
      expect(geometry.overlappingRows).toBe(0)

      const composer = panel.getByTestId('agent-composer')
      await expect(composer).toBeVisible()
      await expect(composer.locator('#agent-message')).toBeVisible()
      await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeVisible()

      const finalLine = panel.getByText(FINAL_LINE, { exact: true })
      await expect(finalLine).toHaveCount(1)
      await viewport.evaluate((element) => {
        element.scrollTop = element.scrollHeight
      })
      await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
      await expect(finalLine).toBeInViewport()

      const evidenceDirectory =
        process.env.WRITELLM_ACP_PRESENTATION_EVIDENCE_DIRECTORY ?? testInfo.outputPath()
      await mkdir(evidenceDirectory, { recursive: true })
      await writeFile(
        join(evidenceDirectory, 'layout-evidence.json'),
        `${JSON.stringify(
          {
            geometry,
            durableToolCalls: toolCalls.length,
            durableFailures: failedResults.length,
            nativeCompleted: [...nativeOutcomes.values()].filter((status) => status === 'completed')
              .length,
            nativeFailed: [...nativeOutcomes.values()].filter((status) => status === 'failed')
              .length,
            finalLineReachable: true,
            proposalCount: truth.proposals.length
          },
          null,
          2
        )}\n`
      )
      await launched.page.screenshot({
        path: join(evidenceDirectory, 'full-app.png'),
        animations: 'disabled'
      })
      await panel.screenshot({
        path: join(evidenceDirectory, 'agent-panel.png'),
        animations: 'disabled'
      })
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'preserves ACP stage narrative and the durable review outcome across reopen',
  scenario('agent.acp-presentation-narrative-review', ['@packaged']),
  async ({ testRoot }, testInfo) => {
    test.setTimeout(300_000)
    const projectName = 'ACP narrative review'
    const binDirectory = await installFakeOpenCode(testRoot)
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot],
      env: { PATH: `${binDirectory}:${process.env.PATH ?? ''}` }
    })
    const evidenceDirectory =
      process.env.WRITELLM_ACP_PRESENTATION_EVIDENCE_DIRECTORY ?? testInfo.outputPath()
    try {
      await createProject(launched.page, projectName)
      const panel = await selectFakeOpenCode(launched.page)
      await panel.locator('#agent-message').fill(NARRATIVE_PROMPT)
      await panel.getByRole('button', { name: 'Send', exact: true }).click()
      await waitForProposalStatus(launched.page, 'pending')
      await waitForCompletedRun(launched.page)
      await expect(panel.getByTestId('agent-review-bar')).toBeVisible()

      const truth = await conversationTruth(launched.page)
      const assistantMessages = truth.events.filter(
        (event) => event.type === 'assistant_message' && typeof event.payload.content === 'string'
      )
      expect(assistantMessages.map((event) => event.payload.content)).toEqual([
        'I’ll read the outline, then prepare a reviewable addition to the first section.',
        'I found Untitled Section. The proposed paragraph is ready for your review.'
      ])
      const toolCalls = truth.events.filter((event) => event.type === 'tool_call')
      expect(toolCalls.map((event) => event.payload.toolName)).toEqual([
        'read_outline',
        'submit_section_change'
      ])
      expect(assistantMessages[0]?.sequence).toBeLessThan(toolCalls[0]?.sequence ?? 0)
      expect(assistantMessages[1]?.sequence).toBeGreaterThan(toolCalls[0]?.sequence ?? 0)
      expect(assistantMessages[1]?.sequence).toBeLessThan(toolCalls[1]?.sequence ?? 0)
      expect(
        truth.events.some(
          (event) => event.type === 'acp_progress' && event.payload.kind === 'thought'
        )
      ).toBe(false)
      expect(truth.proposals).toHaveLength(1)
      expect(truth.proposals[0]).toMatchObject({ kind: 'section_patch', status: 'pending' })

      for (const content of assistantMessages.map((event) => String(event.payload.content))) {
        await expect(panel.getByText(content, { exact: true })).toHaveCount(1)
      }
      await expect(panel.getByText(INTERNAL_THOUGHT, { exact: true })).toHaveCount(0)
      const pendingOutcome = await expectApplicationOutcome(panel, 'pending')
      await expectCollapsedToolsAndSeparatedComposer(panel)
      await mkdir(evidenceDirectory, { recursive: true })
      await launched.page.screenshot({
        path: join(evidenceDirectory, 'narrative-pending.png'),
        animations: 'disabled'
      })

      await reopenProject(launched.page, projectName)
      for (const content of assistantMessages.map((event) => String(event.payload.content))) {
        await expect(panel.getByText(content, { exact: true })).toHaveCount(1)
      }
      expect(await expectApplicationOutcome(panel, 'pending')).toBe(pendingOutcome)

      await applyOnlyAfterRequiredRefresh(launched.page, panel)
      await waitForProposalStatus(launched.page, 'applied')
      const appliedOutcome = await expectApplicationOutcome(panel, 'applied')
      expect(appliedOutcome).not.toBe(pendingOutcome)
      await reopenProject(launched.page, projectName)
      expect(await expectApplicationOutcome(panel, 'applied')).toBe(appliedOutcome)
      await expectCollapsedToolsAndSeparatedComposer(panel)
      await launched.page.screenshot({
        path: join(evidenceDirectory, 'narrative-applied-reopened.png'),
        animations: 'disabled'
      })
      await writeFile(
        join(evidenceDirectory, 'narrative-evidence.json'),
        `${JSON.stringify(
          {
            assistantSequence: assistantMessages.map((event) => event.sequence),
            toolSequence: toolCalls.map((event) => event.sequence),
            pendingOutcome,
            appliedOutcome,
            proposalStatus: 'applied',
            reopenPreservedNarrativeAndOutcome: true
          },
          null,
          2
        )}\n`
      )
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'explains a tool-only ACP proposal before and after it is actually saved',
  scenario('agent.acp-presentation-tool-only-outcome', ['@packaged']),
  async ({ testRoot }, testInfo) => {
    test.setTimeout(300_000)
    const projectName = 'ACP tool-only outcome'
    const binDirectory = await installFakeOpenCode(testRoot)
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot],
      env: { PATH: `${binDirectory}:${process.env.PATH ?? ''}` }
    })
    const evidenceDirectory =
      process.env.WRITELLM_ACP_PRESENTATION_EVIDENCE_DIRECTORY ?? testInfo.outputPath()
    try {
      await createProject(launched.page, projectName)
      const panel = await selectFakeOpenCode(launched.page)
      await panel.locator('#agent-message').fill(TOOL_ONLY_PROMPT)
      await panel.getByRole('button', { name: 'Send', exact: true }).click()
      await waitForProposalStatus(launched.page, 'pending')
      await waitForCompletedRun(launched.page)
      await expect(panel.getByTestId('agent-review-bar')).toBeVisible()

      const pendingTruth = await conversationTruth(launched.page)
      expect(pendingTruth.events.filter((event) => event.type === 'assistant_message')).toEqual([])
      expect(pendingTruth.proposals).toHaveLength(1)
      expect(pendingTruth.proposals[0]).toMatchObject({ kind: 'section_patch', status: 'pending' })
      const pendingOutcome = await expectApplicationOutcome(panel, 'pending')
      await expectCollapsedToolsAndSeparatedComposer(panel)
      await mkdir(evidenceDirectory, { recursive: true })
      await launched.page.screenshot({
        path: join(evidenceDirectory, 'tool-only-pending.png'),
        animations: 'disabled'
      })

      await reopenProject(launched.page, projectName)
      expect(await expectApplicationOutcome(panel, 'pending')).toBe(pendingOutcome)
      await applyOnlyAfterRequiredRefresh(launched.page, panel)
      await waitForProposalStatus(launched.page, 'applied')
      const appliedOutcome = await expectApplicationOutcome(panel, 'applied')
      const applied = await launched.page.evaluate(async () => {
        const project = (await window.desktop.projects.lifecycle()).activeProject
        if (project === undefined || project === null) throw new Error('Project is not open')
        const projectSessionId = project.projectSessionId
        const workspace = await window.desktop.manuscript.workspace({ projectSessionId })
        const section = workspace.sections.find(
          (entry) => entry.section.title === 'Untitled Section'
        )
        if (section === undefined) throw new Error('Untitled Section is missing')
        const loaded = await window.desktop.editor.loadSection({
          projectSessionId,
          sectionId: section.section.sectionId
        })
        return loaded.revision
      })
      expect(applied.source).toBe('agent')
      expect(JSON.stringify(applied.content)).toContain(
        'ACP tool-only turn produced this reviewed paragraph.'
      )

      await reopenProject(launched.page, projectName)
      expect(await expectApplicationOutcome(panel, 'applied')).toBe(appliedOutcome)
      await expectCollapsedToolsAndSeparatedComposer(panel)
      await launched.page.screenshot({
        path: join(evidenceDirectory, 'tool-only-applied-reopened.png'),
        animations: 'disabled'
      })
      await writeFile(
        join(evidenceDirectory, 'tool-only-evidence.json'),
        `${JSON.stringify(
          {
            providerAssistantMessages: 0,
            pendingOutcome,
            appliedOutcome,
            appliedRevisionId: applied.sectionRevisionId,
            reopenPreservedOutcome: true
          },
          null,
          2
        )}\n`
      )
    } finally {
      await launched.app.close()
    }
  }
)
