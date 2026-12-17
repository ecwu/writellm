import { join } from 'node:path'
import { agentToggle } from './application-menu'
import { expect, launchApp, scenario, test } from './fixtures'
import { createProject } from './helpers/project'

const cases = [
  {
    harness: 'opencode',
    label: 'OpenCode',
    modelId: 'hmsy-relay/kimi-k3.1-pro',
    modelLabel: /hmsy-relay \/ kimi-k3\.1-pro/,
    effortId: 'high',
    effortLabel: 'High',
    response: 'OPENCODE_MODEL_OK'
  },
  {
    harness: 'codex',
    label: 'Codex',
    modelId: 'gpt-6.2-sol',
    modelLabel: /6.2 Sol/,
    effortId: 'low',
    effortLabel: 'Low',
    response: 'CODEX_MODEL_OK'
  }
] as const

for (const fixture of cases) {
  test(
    `selects and applies a native model and effort with ${fixture.label}`,
    scenario(`agent.acp-${fixture.harness}-model-selection`),
    async ({ testRoot }) => {
      test.skip(
        process.env.WRITELLM_ACP_LIVE !== fixture.harness,
        `Set WRITELLM_ACP_LIVE=${fixture.harness} for this local harness scenario`
      )
      test.setTimeout(300_000)
      const adapterBin = join(process.cwd(), '.cache/acp-codex-adapter/node_modules/.bin')
      const launched = await launchApp({
        userData: join(testRoot, 'user-data'),
        dialogPaths: [testRoot],
        env:
          fixture.harness === 'codex'
            ? { PATH: `${adapterBin}:${process.env.PATH ?? ''}` }
            : undefined
      })
      try {
        await createProject(launched.page, `ACP ${fixture.label} model selection`)
        if ((await agentToggle(launched.page).getAttribute('aria-pressed')) !== 'true')
          await agentToggle(launched.page).click()
        const panel = launched.page.getByTestId('agent-panel')
        await panel.getByTestId('agent-harness-selector').click()
        await launched.page.getByTestId(`agent-harness-option-${fixture.harness}`).click()

        const selector = panel.getByTestId('agent-acp-model-selector')
        await expect(selector).toBeVisible({ timeout: 60_000 })
        await expect(selector).toBeEnabled({ timeout: 60_000 })
        await expect(selector).not.toContainText('Loading models')
        await selector.click()
        const picker = launched.page.getByTestId('agent-acp-model-picker')
        await expect(picker).toBeVisible()
        const model = picker.locator(`[data-model-id="${fixture.modelId}"]`)
        await expect(model).toBeVisible()
        await model.click()
        await expect(selector).toContainText(fixture.modelLabel)
        const effort = picker.locator(`[data-effort-id="${fixture.effortId}"]`)
        await expect(effort).toBeVisible()
        await effort.click()
        await expect(selector).toContainText(fixture.effortLabel)

        await panel.getByTestId('agent-harness-selector').click()
        await launched.page.getByTestId('agent-harness-option-pi').click()
        await panel.getByTestId('agent-harness-selector').click()
        await launched.page.getByTestId(`agent-harness-option-${fixture.harness}`).click()
        await expect(selector).toContainText(fixture.modelLabel, { timeout: 60_000 })
        await expect(selector).toContainText(fixture.effortLabel, { timeout: 60_000 })
        await expect(selector).toBeEnabled({ timeout: 60_000 })
        const beforePrompt = await launched.page.evaluate(async () => {
          const project = (await window.desktop.projects.lifecycle()).activeProject
          if (project === undefined || project === null) throw new Error('Project is not open')
          const session = (
            await window.desktop.agent.listSessions({ projectSessionId: project.projectSessionId })
          )[0]
          if (session === undefined) throw new Error('Agent session is missing')
          return await window.desktop.agent.listRuns({
            projectSessionId: project.projectSessionId,
            agentSessionId: session.agentSessionId
          })
        })
        expect(beforePrompt).toEqual([])

        const composer = panel.locator('#agent-message')
        await expect(composer).toBeEnabled({ timeout: 60_000 })
        await composer.fill(
          `Reply with exactly ${fixture.response} and nothing else. Do not use tools.`
        )
        await panel.getByRole('button', { name: 'Send', exact: true }).click()
        await expect
          .poll(
            async () =>
              await launched.page.evaluate(async () => {
                const project = (await window.desktop.projects.lifecycle()).activeProject
                if (project === undefined || project === null)
                  throw new Error('Project is not open')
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
                if (run?.status === 'failed') {
                  throw new Error(`ACP run failed: ${run.errorCode ?? 'unknown'}`)
                }
                if (run?.status === 'interrupted') throw new Error('ACP run was interrupted')
                return run?.status ?? 'running'
              }),
            { timeout: 180_000 }
          )
          .toBe('completed')
        await expect(panel.getByText(fixture.response, { exact: true })).toBeVisible()
        await expect(panel.getByTestId('agent-status')).toContainText('Ready')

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
          const catalog = await window.desktop.agent.acpModelCatalog({
            projectSessionId: project.projectSessionId,
            agentSessionId: session.agentSessionId
          })
          return { session, runs, catalog }
        })
        expect(truth.runs[0]).toMatchObject({
          status: 'completed',
          modelId: fixture.modelId,
          acpModel: {
            method: 'config',
            model: { value: fixture.modelId },
            effort: { value: fixture.effortId }
          }
        })
        expect(truth.catalog).toMatchObject({
          selectionStale: false,
          selection: {
            model: { value: fixture.modelId },
            effort: { value: fixture.effortId }
          }
        })
        if (fixture.harness === 'opencode') {
          expect(truth.catalog.current).toMatchObject({
            model: { value: fixture.modelId },
            effort: { value: fixture.effortId }
          })
        } else {
          // codex-acp reports the account default again on a fresh resume. The turn applies and
          // verifies this saved selection before prompting instead of treating resume as evidence.
          expect(truth.catalog.current).toMatchObject({ method: 'config' })
        }
      } finally {
        await launched.app.close()
      }
    }
  )
}
