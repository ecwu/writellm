import { pressAppShortcut } from './application-menu'
import { agentToggle } from './application-menu'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, launchApp, scenario, sectionEditor, test } from './fixtures'
import { configureAgentProvider, createProject } from './helpers/project'
import { sendCompletion as sendSharedCompletion } from './helpers/mock-provider-sse'

test(
  'runs an exact selection quick action through the normal Agent conversation',
  scenario('agent.selection-quick-actions'),
  async ({ testRoot }) => {
    const agentRequests: unknown[] = []
    const server = createServer((request, response) => {
      if (request.method === 'GET' && request.url === '/v1/models') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end('{"data":[{"id":"quick-writer","displayName":"Quick Writer"}]}')
        return
      }
      if (request.method === 'POST' && request.url === '/v1/chat/completions') {
        const chunks: Buffer[] = []
        request.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        request.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString()) as {
            messages?: Array<{ role?: string; content?: unknown }>
          }
          if (JSON.stringify(body).includes('Create a concise title for the delimited')) {
            sendCompletion(response, 'Evidence review')
            return
          }
          agentRequests.push(body)
          sendCompletion(
            response,
            'The selected claim is clear but has no linked project evidence. Review completed; no manuscript change is proposed.'
          )
        })
        return
      }
      response.writeHead(404)
      response.end()
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const port = (server.address() as AddressInfo).port
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await configureAgentProvider(launched.page, `http://127.0.0.1:${port}/v1`, {
        providerName: 'Quick action Agent',
        apiKey: 'e2e-secret'
      })
      await createProject(launched.page, 'Quick action project')
      await launched.page.getByLabel('Section title').fill('Evidence notes')
      await launched.page.getByLabel('Section title').press('Tab')
      const editor = sectionEditor(launched.page)
      await editor.fill('This exact claim needs evidence.')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')

      if ((await agentToggle(launched.page).getAttribute('aria-pressed')) !== 'true')
        await agentToggle(launched.page).click()
      const panel = launched.page.getByTestId('agent-panel')
      await panel.getByTestId('agent-conversation-menu').click()
      await launched.page.getByRole('menuitem', { name: 'Details', exact: true }).click()
      const details = launched.page.getByRole('dialog', { name: 'Agent details' })
      await details.getByLabel('Agent model').click()
      const modelPicker = launched.page.getByTestId('agent-model-picker')
      await modelPicker.getByRole('option', { name: /Quick Writer/ }).click()
      await details.getByRole('button', { name: 'Close', exact: true }).click()
      const composer = panel.locator('#agent-message')
      await expect(composer).toBeVisible()
      await composer.focus()
      for (const modifier of ['Control', 'Meta']) {
        for (const extra of ['', 'Shift+', 'Alt+', 'Alt+Shift+']) {
          for (const key of ['b', 'j']) {
            await composer.press(`${modifier}+${extra}${key}`)
            await expect(
              launched.page.getByRole('button', { name: 'Move Outline', exact: true })
            ).toBeVisible()
            await expect(agentToggle(launched.page)).toHaveAttribute('aria-pressed', 'true')
          }
        }
      }
      await composer.fill('')
      await launched.page.getByRole('button', { name: 'Close writing agent' }).click()

      const quickActionTrigger = launched.page.getByRole('button', {
        name: 'Open Agent quick actions'
      })
      const selectClaim = async (): Promise<void> => {
        await editor.locator('p').first().click()
        await launched.page.keyboard.press(
          process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home'
        )
        await launched.page.keyboard.press(
          process.platform === 'darwin' ? 'Meta+Shift+ArrowRight' : 'Shift+End'
        )
        await expect
          .poll(() => launched.page.evaluate(() => window.getSelection()?.toString()))
          .toBe('This exact claim needs evidence.')
        await expect(quickActionTrigger).toBeVisible()
      }
      const quickActions = launched.page.getByRole('menu', {
        name: 'Quick AI actions',
        exact: true
      })

      await editor.click()
      await selectClaim()
      // An extra modifier is not the quick-action shortcut.
      await pressAppShortcut(launched.page, 'ControlOrMeta+Alt+Shift+k')
      await expect(launched.page.getByRole('menuitem', { name: /Check evidence/ })).toHaveCount(0)

      await selectClaim()
      // Restore editor focus and selection before dispatching each Chromium shortcut.
      await expect(async () => {
        await selectClaim()
        await expect(editor).toBeFocused()
        await pressAppShortcut(launched.page, 'ControlOrMeta+Shift+k')
        await expect(quickActions).toBeVisible({ timeout: 1_000 })
      }).toPass()
      await launched.page.keyboard.press('Escape')
      await expect(quickActions).toBeHidden()

      // A mouse click on the toolbar trigger must keep the toolbar and its menu mounted.
      await selectClaim()
      await quickActionTrigger.click()
      await expect(quickActions).toBeVisible()
      await launched.page.getByRole('menuitem', { name: /Check evidence/ }).click()

      await expect(panel).toBeVisible()
      await expect(panel.getByText('Quick action · Check evidence', { exact: true })).toBeVisible()
      await expect(panel.getByText('Captured selection', { exact: true })).toBeVisible()
      await expect(
        panel.getByText('This exact claim needs evidence.', { exact: true })
      ).toBeVisible()
      await expect(
        panel.getByText(
          'The selected claim is clear but has no linked project evidence. Review completed; no manuscript change is proposed.',
          { exact: true }
        )
      ).toBeVisible()
      await expect(panel.getByTestId('agent-status')).toContainText('Ready')
      await expect(panel.getByRole('button', { name: /Apply/ })).toHaveCount(0)

      const truth = await launched.page.evaluate(async () => {
        const project = (await window.desktop.projects.lifecycle()).activeProject
        if (project === undefined || project === null) throw new Error('Project is not open')
        const session = (
          await window.desktop.agent.listSessions({ projectSessionId: project.projectSessionId })
        )[0]
        if (session === undefined) throw new Error('Agent session is missing')
        const runs = await window.desktop.agent.listRuns({
          projectSessionId: project.projectSessionId,
          agentSessionId: session.agentSessionId
        })
        const proposals = await window.desktop.agent.listProposals({
          projectSessionId: project.projectSessionId,
          agentSessionId: session.agentSessionId
        })
        return { session, runs, proposals }
      })
      expect(truth.runs[0]?.editorContext).toMatchObject({
        selectedText: 'This exact claim needs evidence.',
        selectedBlockIds: expect.arrayContaining([expect.any(String)])
      })
      expect(truth.proposals).toEqual([])
      expect(agentRequests).toHaveLength(1)
      const requestText = JSON.stringify(agentRequests[0])
      expect(requestText).toContain('QUICK_ACTION_SELECTION')
      expect(requestText).toContain('This exact claim needs evidence.')
      expect(requestText).toContain('review-only response with no proposal is a successful outcome')
    } finally {
      await launched.app.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
)

for (const harness of ['opencode', 'codex'] as const) {
  test(
    `creates and applies a reviewed quick-action draft with ${harness}`,
    scenario(`agent.acp-${harness}-quick-action`),
    async ({ testRoot }) => {
      test.skip(
        process.env.WRITELLM_ACP_LIVE !== harness,
        `Set WRITELLM_ACP_LIVE=${harness} for this local harness scenario`
      )
      test.setTimeout(240_000)
      const adapterBin = join(process.cwd(), '.cache/acp-codex-adapter/node_modules/.bin')
      const launched = await launchApp({
        userData: join(testRoot, 'user-data'),
        dialogPaths: [testRoot],
        env: harness === 'codex' ? { PATH: `${adapterBin}:${process.env.PATH ?? ''}` } : undefined
      })
      try {
        await createProject(launched.page, `ACP ${harness} quick action`)
        const editor = sectionEditor(launched.page)
        await editor.fill('This exact sentence needs a clearer revision.')
        await pressAppShortcut(launched.page, 'ControlOrMeta+s')

        if ((await agentToggle(launched.page).getAttribute('aria-pressed')) !== 'true')
          await agentToggle(launched.page).click()
        const panel = launched.page.getByTestId('agent-panel')
        await panel.getByTestId('agent-harness-selector').click()
        await launched.page.getByTestId(`agent-harness-option-${harness}`).click()
        await expect(panel.getByTestId('agent-harness-selector')).toContainText(
          harness === 'opencode' ? 'OpenCode' : 'Codex'
        )
        const modelSelector = panel.getByTestId('agent-acp-model-selector')
        await expect(modelSelector).toBeVisible({ timeout: 60_000 })
        await expect(modelSelector).toBeEnabled({ timeout: 60_000 })
        await expect(modelSelector).not.toContainText('Loading models')

        await editor.locator('p').first().click()
        await launched.page.keyboard.press(
          process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home'
        )
        await launched.page.keyboard.press(
          process.platform === 'darwin' ? 'Meta+Shift+ArrowRight' : 'Shift+End'
        )
        await expect
          .poll(() => launched.page.evaluate(() => window.getSelection()?.toString()))
          .toBe('This exact sentence needs a clearer revision.')
        await launched.page.getByRole('button', { name: 'Open Agent quick actions' }).click()
        await launched.page
          .getByRole('menu', { name: 'Quick AI actions', exact: true })
          .getByRole('menuitem', { name: /^Rewrite/ })
          .click()

        await expect(panel.getByText('Quick action · Rewrite', { exact: true })).toBeVisible()
        await expect(panel.getByTestId('agent-review-bar')).toBeVisible({ timeout: 180_000 })
        const before = await launched.page.evaluate(async () => {
          const project = (await window.desktop.projects.lifecycle()).activeProject
          if (project === undefined || project === null) throw new Error('Project is not open')
          const session = (
            await window.desktop.agent.listSessions({ projectSessionId: project.projectSessionId })
          )[0]
          if (session === undefined) throw new Error('Agent session is missing')
          const runs = await window.desktop.agent.listRuns({
            projectSessionId: project.projectSessionId,
            agentSessionId: session.agentSessionId
          })
          const proposals = await window.desktop.agent.listProposals({
            projectSessionId: project.projectSessionId,
            agentSessionId: session.agentSessionId
          })
          return { session, runs, proposals }
        })
        expect(before.session.harness).toEqual({ type: 'acp', agent: harness })
        expect(before.runs[0]?.harness).toEqual({ type: 'acp', agent: harness })
        expect(before.proposals[0]).toMatchObject({ kind: 'section_patch', status: 'pending' })
        const afterText = before.proposals[0]?.payload.preview.afterText
        expect(afterText?.trim().length).toBeGreaterThan(0)
        const pendingOutcome = panel.getByTestId('agent-application-outcome')
        await expect(pendingOutcome).toContainText('WriteLLM')
        await expect(pendingOutcome).toContainText('Untitled Section')
        await expect(pendingOutcome).toContainText(/waiting for (your )?review/i)

        await panel.getByRole('button', { name: 'More review actions', exact: true }).click()
        await launched.page.getByRole('menuitem', { name: 'Apply only', exact: true }).click()
        await expect(panel.getByTestId('agent-review-bar')).toHaveCount(0)
        await expect.poll(async () => (await editor.textContent()) ?? '').toContain(afterText ?? '')
        const appliedOutcome = panel.getByTestId('agent-application-outcome')
        await expect(appliedOutcome).toContainText('WriteLLM')
        await expect(appliedOutcome).toContainText('Untitled Section')
        await expect(appliedOutcome).toContainText(/saved|written to/i)
      } finally {
        await launched.app.close()
      }
    }
  )
}

function sendCompletion(response: ServerResponse, content: string): void {
  sendSharedCompletion(response, content, {
    id: 'quick-action-response',
    model: 'quick-writer',
    requestId: null,
    promptTokens: 20,
    completionTokens: 12
  })
}
