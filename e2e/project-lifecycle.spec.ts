import {
  pressAppShortcut,
  openAppMenu,
  clickAppMenuItem,
  expectAppMenuItem,
  expectAppMenu
} from './application-menu'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  expect,
  expectActiveProject,
  launchApp,
  scenario,
  sectionEditor,
  test,
  WINDOW_PRESENTATION_ENV
} from './fixtures'
import { closeProject } from './helpers/project'
import { sendCompletion } from './helpers/mock-provider-sse'

async function clickAndExpectProject(
  page: Page,
  action: string,
  displayName: string,
  projectName?: string
): Promise<void> {
  await page.getByRole('button', { name: action, exact: true }).click()
  if (projectName !== undefined) {
    const dialog = page.getByRole('dialog', { name: 'Create project' })
    await dialog.getByLabel('Project name').fill(projectName)
    await dialog.getByRole('button', { name: 'Choose location' }).click()
  }
  await expectActiveProject(page, displayName)
}

async function clickRecentAndExpectProject(page: Page, displayName: string): Promise<void> {
  await page.getByRole('button', { name: `Open ${displayName}`, exact: true }).click()
  await expectActiveProject(page, displayName)
}

async function closeApp(app: ElectronApplication): Promise<void> {
  await app.close()
}

function errorToast(page: Page, message: string) {
  return page.locator('[data-sonner-toast][data-type="error"]').filter({ hasText: message })
}

async function expectWindowMaximized(app: ElectronApplication, maximized: boolean): Promise<void> {
  // macOS may make a hidden BrowserWindow visible when it is maximized. The
  // silent suite deliberately skips that OS presentation assertion; the
  // visible command continues to exercise the product window-state contract.
  if (maximized && process.env[WINDOW_PRESENTATION_ENV] !== 'interactive') return
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMaximized())
    )
    .toBe(maximized)
}

async function manuallyRestoreWindow(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.unmaximize())
  await expectWindowMaximized(app, false)
}

async function signInWithChatGPT(app: ElectronApplication, settings: Locator): Promise<void> {
  await app.evaluate(({ shell }) => {
    const state = globalThis as typeof globalThis & { openAIAuthorizationUrl?: string }
    shell.openExternal = async (url) => {
      state.openAIAuthorizationUrl = url
    }
    const realFetch = globalThis.fetch
    globalThis.fetch = (input, init) => {
      if (String(input) !== 'https://auth.openai.com/api/accounts/oauth/token') {
        return realFetch(input, init)
      }
      return Promise.resolve(
        Response.json({
          access_token: 'e2e-chatgpt-access',
          refresh_token: 'e2e-chatgpt-refresh',
          id_token: 'e2e-chatgpt-id',
          expires_in: 3600,
          scope: 'chatgpt.tokens.use.direct'
        })
      )
    }
  })

  await settings
    .getByTestId('agent-provider-list')
    .locator('[data-agent-provider-preset-id="builtin:openai"]')
    .click()
  await settings.getByRole('button', { name: 'Sign in', exact: true }).click()
  const signIn = settings.page().getByRole('dialog', { name: 'Provider sign-in' })
  await expect(signIn).toContainText('Complete login in your browser')

  const authorization = new URL(
    await app.evaluate(
      () =>
        (globalThis as typeof globalThis & { openAIAuthorizationUrl?: string })
          .openAIAuthorizationUrl ?? ''
    )
  )
  expect(authorization.origin).toBe('https://auth.openai.com')
  expect(authorization.searchParams.get('ext_agent_host_id')).toMatch(/^urn:uuid:[0-9a-f-]{36}$/)
  const callback = new URL(authorization.searchParams.get('redirect_uri') ?? '')
  expect(callback.origin).toBe('http://127.0.0.1:1455')
  callback.searchParams.set('state', authorization.searchParams.get('state') ?? '')
  callback.searchParams.set('code', 'e2e-chatgpt-code')
  callback.searchParams.set('client_id', 'e2e-chatgpt-client')
  expect((await fetch(callback)).status).toBe(200)
  await expect(signIn).toHaveCount(0)
  await expect(settings.getByText('Connected through OAuth', { exact: true })).toBeVisible()
}

test(
  'configures provider metadata without returning a credential',
  scenario('app.provider-settings-persist-without-secret'),
  async ({ testRoot }) => {
    test.setTimeout(180_000)
    let authorizationHeader: string | undefined
    let connectionRequests = 0
    let discovery: 'first' | 'second' | 'failed' = 'first'
    const server = createServer((request, response) => {
      authorizationHeader = request.headers.authorization
      if (request.url === '/v1/models' && authorizationHeader === 'Bearer e2e-secret') {
        if (discovery === 'failed') {
          response.writeHead(502, { 'content-type': 'application/json' })
          response.end('{"error":"discovery unavailable"}')
          return
        }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(
          discovery === 'first'
            ? '{"data":[{"id":"writer-e2e","displayName":"Writer E2E"}]}'
            : '{"data":[{"id":"new-writer-e2e","displayName":"New Writer E2E"}]}'
        )
        return
      }
      if (request.url === '/v1/chat/completions' && authorizationHeader === 'Bearer e2e-secret') {
        connectionRequests += 1
        sendCompletion(response, 'OK', { model: 'manual-writer' })
        return
      }
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end('{"error":"unauthorized"}')
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const port = (server.address() as AddressInfo).port
    try {
      const userData = join(testRoot, 'provider-user-data')
      const portableProject = join(testRoot, 'Portable no key.writellm')
      await mkdir(userData)
      const first = await launchApp({ userData, dialogPaths: [testRoot] })
      try {
        const providerToDisable = await first.page.evaluate(async () => {
          const presetId = 'builtin:openai-codex'
          const initial = (await window.desktop.providers.snapshot()).agentCatalog.presets.find(
            (preset) => preset.presetId === presetId
          )
          if (initial === undefined) throw new Error('Expected the packaged OpenAI Codex provider')
          if (!initial.enabled) {
            await window.desktop.providers.setAgentProviderEnabled({ presetId, enabled: true })
          }
          const enabled = (await window.desktop.providers.snapshot()).agentCatalog.presets.find(
            (preset) => preset.presetId === presetId
          )
          if (enabled === undefined || !enabled.enabled) {
            throw new Error('Expected the OpenAI Codex provider to be enabled')
          }
          return enabled
        })
        await first.page.getByRole('button', { name: 'Settings', exact: true }).click()
        const dialog = first.page.getByRole('dialog', { name: 'Settings' })
        await dialog.getByRole('option', { name: /^Agent/ }).click()
        const providerList = dialog.getByTestId('agent-provider-list')
        await providerList
          .locator(`[data-agent-provider-preset-id="${providerToDisable.presetId}"]`)
          .click()
        const providerEnabledSwitch = dialog.getByRole('switch', {
          name: 'Enabled',
          exact: true
        })
        const settingsClose = dialog.getByRole('button', { name: 'Close settings', exact: true })
        await expect(providerEnabledSwitch).toBeChecked()
        await expect(settingsClose).toBeVisible()
        const [enabledBounds, closeBounds] = await Promise.all([
          providerEnabledSwitch.boundingBox(),
          settingsClose.boundingBox()
        ])
        expect(enabledBounds).not.toBeNull()
        expect(closeBounds).not.toBeNull()
        expect(
          (closeBounds?.x ?? 0) - ((enabledBounds?.x ?? 0) + (enabledBounds?.width ?? 0))
        ).toBeGreaterThanOrEqual(8)
        expect(
          Math.abs(
            (closeBounds?.y ?? 0) +
              (closeBounds?.height ?? 0) / 2 -
              ((enabledBounds?.y ?? 0) + (enabledBounds?.height ?? 0) / 2)
          )
        ).toBeLessThanOrEqual(2)
        await providerEnabledSwitch.click()
        await expect(providerEnabledSwitch).not.toBeChecked()
        await expect(
          dialog.getByRole('heading', { name: providerToDisable.name, exact: true })
        ).toBeVisible()
        const expectedProviderOrder = await first.page.evaluate(async () => {
          const presets = (await window.desktop.providers.snapshot()).agentCatalog.presets
          return [...presets]
            .sort((left, right) => Number(right.enabled) - Number(left.enabled))
            .map((preset) => preset.presetId)
        })
        await expect
          .poll(() =>
            providerList
              .getByRole('button')
              .evaluateAll((buttons) =>
                buttons.map((button) => button.getAttribute('data-agent-provider-preset-id'))
              )
          )
          .toEqual(expectedProviderOrder)
        const settingsProviderSearch = dialog.getByLabel('Search Agent sources')
        await settingsProviderSearch.fill(providerToDisable.name)
        await expect(providerList.getByRole('button')).toHaveCount(1)
        await expect(providerList.getByRole('button')).toHaveAttribute(
          'data-agent-provider-preset-id',
          providerToDisable.presetId
        )
        await settingsProviderSearch.clear()
        const packagedLogoGlyph = dialog
          .getByRole('button', { name: /Together/ })
          .locator('[data-slot="provider-logo-glyph"]')
        await expect(packagedLogoGlyph).toBeVisible()
        expect(
          await packagedLogoGlyph.evaluate((element) => getComputedStyle(element).maskImage)
        ).not.toBe('none')
        const initialFallback = dialog
          .locator('[data-provider-logo-state="initial"]')
          .filter({ visible: true })
          .first()
        await expect(initialFallback).toHaveText(/^\S$/)
        await expect(initialFallback.locator('[data-slot="provider-logo-glyph"]')).toHaveCount(0)
        await providerList.locator('[data-agent-provider-preset-id="builtin:openai-codex"]').click()
        await dialog.getByRole('button', { name: 'Sign in', exact: true }).click()
        const providerSignIn = first.page.getByRole('dialog', { name: 'Provider sign-in' })
        await expect(providerSignIn).toContainText('Select OpenAI Codex login method:')
        await expect(providerSignIn.getByRole('combobox')).toContainText(
          'Choose an account or login method'
        )
        await providerSignIn.getByRole('button', { name: 'Cancel', exact: true }).click()
        await expect(providerSignIn).toHaveCount(0)
        const signInErrorToast = errorToast(first.page, 'Provider sign-in did not complete.')
        await expect(signInErrorToast).toContainText('Action failed')
        await expect(dialog).toBeVisible()
        const toaster = first.page.locator('[data-sonner-toaster]')
        await expect(toaster).toHaveAttribute('data-y-position', 'bottom')
        await expect(toaster).toHaveAttribute('data-x-position', 'right')
        await expect(first.page.locator('section[aria-label^="Notifications"]')).toHaveCount(1)
        await expect(toaster).toHaveAttribute(
          'data-sonner-theme',
          await first.page.evaluate(() => document.documentElement.dataset.theme ?? 'light')
        )
        await dialog.getByRole('option', { name: 'General', exact: true }).click()
        await dialog.getByRole('radio', { name: 'Dark', exact: true }).click()
        await expect(toaster).toHaveAttribute('data-sonner-theme', 'dark')
        await dialog.getByRole('option', { name: /^Agent/ }).click()
        await providerList.locator('[data-agent-provider-preset-id="builtin:openai-codex"]').click()
        await expect(
          dialog.getByRole('heading', { name: providerToDisable.name, exact: true })
        ).toBeVisible()
        await dialog.getByRole('button', { name: 'Sign in', exact: true }).click()
        await expect(providerSignIn).toContainText('Select OpenAI Codex login method:')
        await providerSignIn.getByRole('button', { name: 'Cancel', exact: true }).click()
        await expect(providerSignIn).toHaveCount(0)
        await expect(signInErrorToast).toHaveCount(1)
        await signInErrorToast.getByRole('button', { name: 'Close toast' }).click()
        await expect(signInErrorToast).toHaveCount(0)
        await expect(dialog).toBeVisible()
        await signInWithChatGPT(first.app, dialog)
        await dialog.getByRole('button', { name: 'Add source' }).click()
        const addProvider = first.page.getByRole('dialog', { name: 'Add source' })
        await addProvider.getByLabel('Source name').fill('Loopback Agent')
        await addProvider.getByRole('button', { name: 'Continue' }).click()
        await dialog.getByLabel('Base URL').fill(`http://127.0.0.1:${port}/v1`)
        await dialog.getByRole('button', { name: 'Provider logo' }).click()
        await first.page.getByPlaceholder('Search Provider logos…').fill('DeepSeek')
        await first.page.getByRole('option', { name: /DeepSeek deepseek/ }).click()
        await dialog.getByLabel('API key').fill('e2e-secret')
        await dialog.getByRole('button', { name: 'Save source' }).click()
        const fetchModels = dialog.getByRole('button', { name: 'Fetch Loopback Agent models' })
        const defaultModel = dialog.getByLabel('Default model', { exact: true })
        const discoveredModelSwitch = dialog.getByRole('switch', {
          name: 'Enable Writer E2E',
          exact: true
        })
        await fetchModels.click()
        await expect(discoveredModelSwitch).toBeVisible()
        await expect(discoveredModelSwitch).not.toBeChecked()
        await expect(defaultModel).toHaveText('Choose a model')
        await discoveredModelSwitch.click()
        await expect(discoveredModelSwitch).toBeChecked()
        await dialog.getByRole('button', { name: 'Set Writer E2E as default', exact: true }).click()
        await expect(defaultModel).toHaveText('Loopback Agent · Writer E2E')
        discovery = 'second'
        await fetchModels.click()
        const newWriter = dialog.getByRole('switch', { name: 'Enable New Writer E2E', exact: true })
        await expect(newWriter).toBeVisible()
        await expect(newWriter).not.toBeChecked()
        await expect(discoveredModelSwitch).toBeChecked()
        await expect(defaultModel).toHaveText('Loopback Agent · Writer E2E')
        discovery = 'failed'
        await fetchModels.click()
        await expect(
          dialog.getByText('Model discovery failed. The last successful catalog was retained.', {
            exact: true
          })
        ).toBeVisible()
        await expect(newWriter).toBeVisible()
        await expect(discoveredModelSwitch).toBeChecked()
        await expect(defaultModel).toHaveText('Loopback Agent · Writer E2E')
        discovery = 'first'
        await fetchModels.click()
        await expect(
          dialog.getByText('Model discovery failed. The last successful catalog was retained.', {
            exact: true
          })
        ).toHaveCount(0)
        await dialog.getByRole('button', { name: 'Add model' }).click()
        const addModel = first.page.getByRole('dialog', { name: 'Add model' })
        await addModel.getByLabel('Model ID').fill('manual-writer')
        await addModel.getByLabel('Display name').fill('Manual Writer')
        await addModel.getByRole('button', { name: 'Advanced model metadata' }).click()
        await addModel.getByLabel('Context window').fill('65536')
        await addModel.getByLabel('Maximum output').fill('4096')
        await addModel.getByRole('switch', { name: 'Reasoning model' }).click()
        await addModel.getByRole('switch', { name: 'Image input' }).click()
        await addModel.getByRole('button', { name: 'Save model' }).click()
        await defaultModel.focus()
        await defaultModel.press('Enter')
        const defaultModelSearch = first.page
          .getByRole('dialog', { name: 'Default model' })
          .getByPlaceholder('Search models…')
        await defaultModelSearch.fill('manual-writer')
        await expect(
          first.page.getByRole('option', { name: 'Manual Writer', exact: true })
        ).toBeVisible()
        await defaultModelSearch.press('Enter')
        await expect(defaultModel).toHaveText('Loopback Agent · Manual Writer')
        await defaultModel.click()
        await first.page.getByRole('button', { name: 'Clear default model', exact: true }).click()
        await expect(defaultModel).toHaveText('Choose a model')
        await dialog.getByRole('button', { name: 'Set Manual Writer as default' }).click()
        await expect(defaultModel).toHaveText('Loopback Agent · Manual Writer')
        expect(connectionRequests).toBe(0)
        await dialog.getByRole('button', { name: 'Test connection', exact: true }).click()
        await expect(dialog.getByText('Connection succeeded.', { exact: true })).toBeVisible()
        expect(connectionRequests).toBe(1)
        const manualModelSwitch = dialog.getByRole('switch', { name: 'Enable Manual Writer' })
        await manualModelSwitch.click()
        await expect(dialog.getByText('Default model cleared.', { exact: true })).toBeVisible()
        await expect(defaultModel).toHaveText('Choose a model')
        await manualModelSwitch.click()
        await dialog.getByRole('button', { name: 'Set Manual Writer as default' }).click()
        await expect(defaultModel).toHaveText('Loopback Agent · Manual Writer')
        await discoveredModelSwitch.click()
        await expect(discoveredModelSwitch).not.toBeChecked()
        await expect
          .poll(async () => {
            const catalog = (await first.page.evaluate(() => window.desktop.providers.snapshot()))
              .agentCatalog
            return {
              defaultModel: catalog.defaultSelection?.modelId,
              discoveredEnabled: catalog.presets
                .find((preset) => preset.name === 'Loopback Agent')
                ?.models.find((model) => model.id === 'writer-e2e')?.enabled
            }
          })
          .toEqual({ defaultModel: 'manual-writer', discoveredEnabled: false })
        await expect(dialog.getByRole('switch', { name: 'Enable Manual Writer' })).toBeChecked()
        await dialog.getByLabel('Source name').fill('Discarded Agent source name')
        await settingsClose.click()
        const leavePrompt = first.page.getByRole('alertdialog', {
          name: 'Save changes before leaving?'
        })
        await leavePrompt.getByRole('button', { name: 'Keep editing', exact: true }).click()
        await expect(dialog.getByLabel('Source name')).toHaveValue('Discarded Agent source name')
        await providerList.locator('[data-agent-provider-preset-id="builtin:openai-codex"]').click()
        await leavePrompt.getByRole('button', { name: 'Discard', exact: true }).click()
        await expect(
          dialog.getByRole('heading', { name: providerToDisable.name, exact: true })
        ).toBeVisible()
        await expect(defaultModel).toHaveText('Loopback Agent · Manual Writer')
        await providerList.getByRole('button', { name: 'Loopback Agent', exact: true }).click()
        await expect(dialog.getByLabel('Source name')).toHaveValue('Loopback Agent')
        expect(connectionRequests).toBe(1)
        await dialog.getByLabel('Source name').fill('Loopback Agent Renamed')
        await expect(
          dialog.getByRole('heading', { name: 'Loopback Agent Renamed', exact: true })
        ).toBeVisible()
        await expect(
          providerList.getByRole('button', { name: /Loopback Agent Renamed/ })
        ).toBeVisible()
        await dialog
          .getByTestId('agent-provider-list')
          .getByRole('button', { name: /Loopback Agent Renamed/ })
          .click()
        await expect(dialog.getByText('Unsaved changes', { exact: true })).toBeVisible()
        await dialog.getByRole('button', { name: 'Save changes' }).click()
        await expect
          .poll(async () => {
            const catalog = (await first.page.evaluate(() => window.desktop.providers.snapshot()))
              .agentCatalog
            return catalog.presets.find((preset) => preset.name === 'Loopback Agent Renamed')
              ?.catalogStatus
          })
          .toBe('current')
        expect(authorizationHeader).toBe('Bearer e2e-secret')
        await first.page.keyboard.press('Escape')

        await first.page.getByRole('button', { name: 'Settings', exact: true }).click()
        const imageDialog = first.page.getByRole('dialog', { name: 'Settings' })
        await imageDialog.getByRole('option', { name: /^Image Generation/ }).click()
        await expect(imageDialog.getByText('No image source selected')).toBeVisible()
        const addImageSource = async (name: string, type: RegExp): Promise<void> => {
          await imageDialog.getByRole('button', { name: 'Add source' }).first().click()
          const addDialog = first.page.getByRole('dialog', { name: 'Add image source' })
          await addDialog.getByLabel('Source name').fill(name)
          await addDialog.getByLabel('Source type').click()
          await first.page.getByRole('option', { name: type }).click()
          await addDialog.getByRole('button', { name: 'Continue' }).click()
        }
        const imageSourceList = imageDialog.getByTestId('image-source-list')

        await addImageSource('Gemini', /^Google Gemini$/)
        await expect(imageDialog.getByLabel('Base URL')).toHaveCount(0)
        await imageDialog.getByLabel('API key').fill('e2e-gemini-secret')
        await imageDialog.getByRole('button', { name: 'Save source' }).click()
        await expect(imageDialog.getByLabel('API key')).toHaveAttribute('placeholder', /Stored/)
        const defaultImageModel = imageDialog.getByLabel('Default model', { exact: true })
        await expect(defaultImageModel).toHaveText('Choose a model')
        await expect(imageDialog.getByText('gemini-3.1-flash-lite-image').first()).toBeVisible()

        await addImageSource('Image gateway', /^OpenAI Images$/)
        await expect(imageDialog.getByLabel('Base URL')).toHaveAttribute(
          'placeholder',
          'https://api.openai.com/v1'
        )
        await imageDialog.getByLabel('Base URL').fill('https://gateway.example.test/v1')
        await imageDialog.getByLabel('API key').fill('e2e-gateway-secret')
        await imageDialog.getByRole('button', { name: 'Save source' }).click()
        await expect(imageDialog.getByLabel('API key')).toHaveAttribute('placeholder', /Stored/)
        await imageDialog.getByRole('button', { name: 'Add model' }).click()
        const modelDialog = first.page.getByRole('dialog', { name: 'Add image model' })
        await modelDialog.getByLabel('Model ID').fill('gpt-image-3')
        await modelDialog.getByLabel('Display name').fill('GPT Image 3')
        await modelDialog.getByLabel('Supports 2K output').click()
        await modelDialog.getByRole('button', { name: 'Save model' }).click()
        await expect(imageDialog.getByText('gpt-image-3 · 1K, 2K')).toBeVisible()
        await expect(defaultImageModel).toHaveText('Choose a model')
        await imageSourceList.getByRole('button', { name: /^Gemini/ }).click()
        await defaultImageModel.press('Enter')
        const imageModelSearch = first.page.getByRole('combobox', { name: 'Search models' })
        await expect(imageModelSearch).toBeFocused()
        await imageModelSearch.fill('gpt-image-3')
        await expect(
          first.page.getByRole('option', { name: 'GPT Image 3', exact: true })
        ).toBeVisible()
        await imageModelSearch.press('Enter')
        await expect(defaultImageModel).toHaveText('Image gateway · GPT Image 3')
        await expect(
          imageDialog.getByRole('heading', { name: 'Gemini', exact: true })
        ).toBeVisible()
        await expect(
          imageSourceList
            .getByRole('button', { name: /^Image gateway/ })
            .getByLabel('Default source')
        ).toBeVisible()
        await defaultImageModel.press('Enter')
        await first.page.getByRole('button', { name: 'Clear default model' }).press('Enter')
        await expect(defaultImageModel).toHaveText('Choose a model')
        await imageSourceList.getByRole('button', { name: /^Image gateway/ }).click()
        await imageDialog.getByRole('button', { name: 'Set GPT Image 3 as default' }).click()
        await expect(defaultImageModel).toHaveText('Image gateway · GPT Image 3')

        await addImageSource('Vertex', /^Google Vertex AI$/)
        await imageDialog.getByLabel('Google Cloud Project ID').fill('e2e-vertex-project')
        await expect(imageDialog.getByText('Application Default Credentials')).toBeVisible()
        await expect(imageDialog.getByText(/gcloud auth application-default login/)).toBeVisible()
        await expect(imageDialog.locator('input[type="password"]')).toHaveCount(0)
        await imageDialog.getByRole('button', { name: 'Save source' }).click()
        await expect(imageDialog.getByText('Nano Banana Pro')).toBeVisible()

        await imageSourceList.getByRole('button', { name: /^Image gateway/ }).click()
        await imageDialog.getByRole('button', { name: 'Remove source' }).click()
        await first.page
          .getByRole('alertdialog', { name: 'Remove Image gateway?' })
          .getByRole('button', { name: 'Remove source' })
          .click()
        await expect(imageSourceList.getByRole('button', { name: /^Image gateway/ })).toHaveCount(0)
        await expect(defaultImageModel).toHaveText('Choose a model')
        await expect(imageDialog.getByText(/Default model cleared/)).toBeVisible()
        await expect
          .poll(async () => {
            const catalog = (await first.page.evaluate(() => window.desktop.providers.snapshot()))
              .imageCatalog
            return {
              defaultSelection: catalog.defaultSelection,
              sources: catalog.sources.map((source) => [source.name, source.available]),
              leakedSecret: /e2e-(?:gemini|gateway)-secret/.test(JSON.stringify(catalog))
            }
          })
          .toEqual({
            defaultSelection: null,
            sources: [
              ['Gemini', true],
              ['Vertex', true]
            ],
            leakedSecret: false
          })

        await imageSourceList.getByRole('button', { name: /^Gemini/ }).click()
        await imageDialog.getByRole('button', { name: 'Set gemini-3-pro-image as default' }).click()
        await expect(
          imageSourceList.getByRole('button', { name: /^Gemini/ }).getByLabel('Default source')
        ).toBeVisible()
        await first.page.keyboard.press('Escape')

        await clickAndExpectProject(
          first.page,
          'Create project',
          'Portable no key',
          'Portable no key'
        )
        if (!(await first.page.getByTestId('agent-panel').isVisible()))
          await first.page.getByRole('button', { name: 'Agent', exact: true }).click()
        const panel = first.page.getByTestId('agent-panel')
        await panel.getByTestId('agent-conversation-menu').click()
        await first.page.getByRole('menuitem', { name: 'Details', exact: true }).click()
        const agentDetails = first.page.getByRole('dialog', { name: 'Agent details' })
        await expect(agentDetails.getByLabel('Image model')).toContainText(
          'Use default (Gemini · gemini-3-pro-image)'
        )
        await agentDetails.getByLabel('Image model').click()
        await first.page.getByRole('option', { name: 'Nano Banana Pro' }).click()
        await expect(agentDetails.getByLabel('Image model')).toContainText('Nano Banana Pro')
        await expect(agentDetails.getByLabel('Agent model')).toContainText('Manual Writer')
        await expect(
          agentDetails.getByLabel('Agent model').locator('[data-provider-logo-id="deepseek"]')
        ).toBeVisible()
        await agentDetails.getByLabel('Agent model').click()
        const modelPicker = first.page.getByTestId('agent-model-picker')
        await modelPicker
          .getByRole('toolbar', { name: 'Providers' })
          .getByRole('button', { name: 'Loopback Agent Renamed', exact: true })
          .click()
        const modelSearch = modelPicker.getByPlaceholder('Search models…')
        await modelSearch.fill('Manual')
        await modelSearch.press('ArrowDown')
        await modelSearch.press('Enter')
        await expect(modelPicker).toHaveCount(0)
        await first.page.keyboard.press('Escape')
        await first.page.getByLabel('Close writing agent').click()

        await first.page.getByRole('button', { name: 'Settings', exact: true }).click()
        await dialog.getByRole('option', { name: /^Agent/ }).click()
        await dialog.getByRole('button', { name: 'Add source' }).click()
        await addProvider.getByLabel('Source name').fill('Remote HTTP Agent')
        await addProvider.getByRole('button', { name: 'Continue' }).click()
        await dialog.getByLabel('Base URL').fill('http://model.example.test:8080/v1')
        await dialog.getByRole('button', { name: 'Save source' }).click()
        await expect(
          dialog.getByRole('heading', { name: 'Remote HTTP Agent', exact: true })
        ).toBeVisible()
      } finally {
        await closeApp(first.app)
      }

      const restarted = await launchApp({ userData })
      try {
        await restarted.page.getByRole('button', { name: 'Settings', exact: true }).click()
        const dialog = restarted.page.getByRole('dialog', { name: 'Settings' })
        const agentSummary = dialog.getByRole('region', { name: 'Agent', exact: true })
        await expect(agentSummary.locator('[data-provider-logo-id="deepseek"]')).toBeVisible()
        const imageSummary = dialog.getByRole('region', { name: 'Image Generation', exact: true })
        await expect(imageSummary.locator('[data-provider-logo-id="google"]')).toBeVisible()
        await expect(imageSummary.locator('[data-provider-logo-id="google-vertex"]')).toBeVisible()
        await expect(agentSummary).toContainText('enabled model')
        await expect(agentSummary).toContainText('Default · Loopback Agent Renamed · Manual Writer')
        await dialog.getByRole('option', { name: /^Agent/ }).click()
        await dialog.getByRole('button', { name: /Remote HTTP Agent/ }).click()
        await expect(dialog.getByLabel('Base URL')).toHaveValue('http://model.example.test:8080/v1')
        await dialog
          .getByTestId('agent-provider-list')
          .getByRole('button', { name: /Loopback Agent Renamed/ })
          .click()
        const providerHeading = dialog.getByRole('heading', { name: 'Loopback Agent Renamed' })
        await expect(providerHeading).toBeVisible()
        await expect(
          dialog.locator('[data-provider-logo-id="deepseek"]').filter({ visible: true }).first()
        ).toBeVisible()
        await expect(dialog.getByRole('switch', { name: 'Enable Manual Writer' })).toBeChecked()
        await expect(dialog.getByLabel('Default model', { exact: true })).toHaveText(
          'Loopback Agent Renamed · Manual Writer'
        )
        const publicCatalog = await restarted.page.evaluate(
          async () => (await window.desktop.providers.snapshot()).agentCatalog
        )
        expect(
          publicCatalog.presets.find((preset) => preset.presetId === 'builtin:openai')
        ).toMatchObject({ authConfigured: true, authSource: 'OAuth' })
        expect(JSON.stringify(publicCatalog)).not.toContain('e2e-chatgpt-')
        expect(
          publicCatalog.presets.find((preset) => preset.name === 'Loopback Agent Renamed')
        ).toMatchObject({
          baseUrl: `http://127.0.0.1:${port}/v1`,
          logoId: 'deepseek',
          logoOverrideId: 'deepseek',
          models: expect.arrayContaining([
            expect.objectContaining({ id: 'writer-e2e', enabled: false, source: 'discovered' }),
            expect.objectContaining({
              id: 'manual-writer',
              enabled: true,
              source: 'manual',
              contextWindow: 65_536,
              maxTokens: 4_096,
              reasoning: true,
              input: ['text', 'image']
            })
          ])
        })
        expect(publicCatalog.defaultSelection).toEqual({
          presetId: publicCatalog.presets.find((preset) => preset.name === 'Loopback Agent Renamed')
            ?.presetId,
          modelId: 'manual-writer'
        })
        expect(JSON.stringify(publicCatalog)).not.toContain('e2e-secret')

        await dialog.getByRole('button', { name: /Remote HTTP Agent/ }).click()
        await dialog.getByLabel('API key', { exact: true }).fill('duplicate-source-fixture-key')
        await dialog.getByRole('button', { name: 'Save changes', exact: true }).click()
        await dialog.getByRole('button', { name: 'Add model', exact: true }).click()
        const duplicateModel = restarted.page.getByRole('dialog', { name: 'Add model' })
        await duplicateModel.getByLabel('Model ID').fill('manual-writer')
        await duplicateModel.getByLabel('Display name').fill('Manual Writer')
        await duplicateModel.getByRole('button', { name: 'Save model', exact: true }).click()
        const restartedDefault = dialog.getByLabel('Default model', { exact: true })
        await expect(restartedDefault).toHaveText('Loopback Agent Renamed · Manual Writer')
        await restartedDefault.click()
        const defaultPicker = restarted.page.getByRole('dialog', { name: 'Default model' })
        await defaultPicker.getByPlaceholder('Search models…').fill('Manual Writer')
        const loopbackOption = defaultPicker
          .getByRole('group', { name: 'Loopback Agent Renamed' })
          .getByRole('option', { name: /^Manual Writer/ })
        const remoteOption = defaultPicker
          .getByRole('group', { name: 'Remote HTTP Agent' })
          .getByRole('option', { name: /^Manual Writer/ })
        await expect(loopbackOption).toBeVisible()
        await expect(remoteOption).toBeVisible()
        await remoteOption.click()
        await expect(restartedDefault).toHaveText('Remote HTTP Agent · Manual Writer')
        await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click()
        await expect(restartedDefault).toHaveAccessibleDescription(
          'Configure authentication for this source.'
        )
        await expect(restartedDefault).toHaveText('Remote HTTP Agent · Manual Writer')
        await restartedDefault.click()
        await defaultPicker.getByRole('button', { name: 'Clear default model' }).click()
        await expect(restartedDefault).toHaveText('Choose a model')
        expect(
          (await restarted.page.evaluate(() => window.desktop.providers.snapshot())).agentCatalog
            .defaultSelection
        ).toBeNull()
        await restarted.page.keyboard.press('Escape')

        await restarted.page.getByRole('button', { name: 'Settings', exact: true }).click()
        const imageDialog = restarted.page.getByRole('dialog', { name: 'Settings' })
        await imageDialog.getByRole('option', { name: /^Image Generation/ }).click()
        const restartedSources = imageDialog.getByTestId('image-source-list')
        await expect(
          restartedSources.getByRole('button', { name: /^Gemini/ }).getByLabel('Default source')
        ).toBeVisible()
        await expect(restartedSources.getByRole('button', { name: /^Image gateway/ })).toHaveCount(
          0
        )
        await expect(imageDialog.getByLabel('Base URL')).toHaveCount(0)
        await expect(imageDialog.getByLabel('API key')).toHaveValue('')
        await expect(imageDialog.getByLabel('API key')).toHaveAttribute('placeholder', /Stored/)
        await expect(
          imageDialog.getByRole('button', { name: 'Set gemini-3-pro-image as default' })
        ).toBeVisible()
        await restartedSources.getByRole('button', { name: /^Vertex/ }).click()
        await expect(imageDialog.getByLabel('Google Cloud Project ID')).toHaveValue(
          'e2e-vertex-project'
        )
        await expect(imageDialog.getByText('Application Default Credentials')).toBeVisible()
        await expect(imageDialog.locator('input[type="password"]')).toHaveCount(0)
      } finally {
        await closeApp(restarted.app)
      }

      const freshUserData = join(testRoot, 'fresh-provider-user-data')
      await mkdir(freshUserData)
      const portable = await launchApp({ userData: freshUserData, dialogPaths: [portableProject] })
      try {
        await clickAndExpectProject(portable.page, 'Open project', 'Portable no key')
        await expect(sectionEditor(portable.page)).toBeVisible()
      } finally {
        await closeApp(portable.app)
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  }
)

test(
  'creates, removes recent pointers, returns to chooser, and safely quits across restarts',
  scenario('project.lifecycle-restart', ['@critical', '@packaged']),
  async ({ testRoot }, testInfo) => {
    const userData = join(testRoot, 'user-data')
    const alpha = join(testRoot, 'Alpha project.writellm')

    const first = await launchApp({
      userData,
      dialogPaths: [testRoot, testRoot, alpha]
    })
    const firstProcess = first.app.process()
    try {
      await expectAppMenu(first.page)
      await first.page.getByRole('button', { name: 'Settings', exact: true }).click()
      await expect(first.page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
      await expect(first.page.getByRole('heading', { name: 'Overview' })).toBeVisible()
      await first.page.keyboard.press('Escape')

      await expectWindowMaximized(first.app, true)
      await manuallyRestoreWindow(first.app)
      await clickAndExpectProject(first.page, 'Create project', 'Alpha project', 'Alpha project')
      await expectWindowMaximized(first.app, false)
      await expectAppMenu(first.page)
      await first.page.getByRole('button', { name: 'Manuscript', exact: true }).click()
      await expect(first.page.getByText('Untitled Section', { exact: true }).first()).toBeVisible()
      const editor = sectionEditor(first.page)
      await expect(editor).toBeVisible()
      await editor.click()
      await first.page.keyboard.type('Close flush persistence')
      const firstAlphaSession = await first.page.evaluate(
        async () => (await window.desktop.projects.lifecycle()).activeProject?.projectSessionId
      )
      await closeProject(first.page)
      await expect(first.page.getByRole('heading', { name: /Open a workspace/ })).toBeVisible()
      await expectWindowMaximized(first.app, false)
      await clickAndExpectProject(first.page, 'Create project', 'Beta project', 'Beta project')
      await expectWindowMaximized(first.app, false)
      await closeProject(first.page)
      await expect(first.page.getByRole('heading', { name: /Open a workspace/ })).toBeVisible()
      await expectWindowMaximized(first.app, false)
      await clickAndExpectProject(first.page, 'Open project', 'Alpha project')
      await expectWindowMaximized(first.app, false)
      const reopenedAlphaSession = await first.page.evaluate(
        async () => (await window.desktop.projects.lifecycle()).activeProject?.projectSessionId
      )
      expect(reopenedAlphaSession).not.toBe(firstAlphaSession)
      await expect(
        first.page.evaluate(async (projectSessionId) => {
          try {
            await window.desktop.projects.close({ projectSessionId })
            return false
          } catch {
            return true
          }
        }, firstAlphaSession as string)
      ).resolves.toBe(true)
      await expectActiveProject(first.page, 'Alpha project')
      await expect(sectionEditor(first.page)).toContainText('Close flush persistence')
      await openAppMenu(first.page, 'Project')
      await expectAppMenuItem(first.page, 'Switch project', { visible: false }, false)
      await first.page.keyboard.press('Escape')
      await closeProject(first.page)
      await clickRecentAndExpectProject(first.page, 'Beta project')
      await closeProject(first.page)
      const alphaManifest = await readFile(join(alpha, 'writellm.project.json'), 'utf8')
      await first.page
        .getByRole('button', { name: 'Remove Alpha project from recent projects', exact: true })
        .click()
      await expect(
        first.page.getByRole('button', { name: 'Open Alpha project', exact: true })
      ).toHaveCount(0)
      expect(await readFile(join(alpha, 'writellm.project.json'), 'utf8')).toBe(alphaManifest)
      await expect(
        first.page.getByRole('button', { name: 'Create project', exact: true })
      ).toBeEnabled()
      await first.page.screenshot({ path: testInfo.outputPath('project-chooser.png') })
      await openAppMenu(first.page, 'Project')
      await first.page.screenshot({ path: testInfo.outputPath('project-menu.png') })
      const exited = first.app.waitForEvent('close')
      await clickAppMenuItem(first.page, 'Quit WriteLLM', false)
      await exited
    } finally {
      if (firstProcess.exitCode === null) await closeApp(first.app)
    }

    const restarted = await launchApp({ userData, dialogPaths: [alpha] })
    const restartedProcess = restarted.app.process()
    try {
      await expectWindowMaximized(restarted.app, true)
      await expect(restarted.page.getByRole('heading', { name: /Open a workspace/ })).toBeVisible()
      await expect(
        restarted.page.getByRole('button', { name: 'Open Beta project', exact: true })
      ).toBeVisible()
      await expect(
        restarted.page.getByRole('button', { name: 'Open Alpha project', exact: true })
      ).toHaveCount(0)
      await clickAndExpectProject(restarted.page, 'Open project', 'Alpha project')
      await expect(sectionEditor(restarted.page)).toContainText('Close flush persistence')
      await closeProject(restarted.page)
      await expect(
        restarted.page.getByRole('button', { name: 'Open Alpha project', exact: true })
      ).toBeVisible()
      await manuallyRestoreWindow(restarted.app)
      await clickRecentAndExpectProject(restarted.page, 'Beta project')
      await expectWindowMaximized(restarted.app, false)
      await sectionEditor(restarted.page).click()
      await restarted.page.keyboard.type('Quit flush persistence')
      await openAppMenu(restarted.page, 'Project')
      const exited = restarted.app.waitForEvent('close')
      await clickAppMenuItem(restarted.page, 'Quit WriteLLM', false)
      await exited
    } finally {
      if (restartedProcess.exitCode === null) await closeApp(restarted.app)
    }
    const afterQuit = await launchApp({ userData })
    try {
      await clickRecentAndExpectProject(afterQuit.page, 'Beta project')
      await expect(sectionEditor(afterQuit.page)).toContainText('Quit flush persistence')
    } finally {
      await closeApp(afterQuit.app)
    }
  }
)

test(
  'exports durable whole-manuscript and section artifacts',
  scenario('manuscript.exports-durable', ['@packaged']),
  async ({ testRoot }) => {
    const projectName = 'Durable exports'
    const projectRoot = join(testRoot, `${projectName}.writellm`)
    const nativeManuscriptExport = join(testRoot, 'Native manuscript')
    const markdownManuscriptExport = join(testRoot, 'Markdown manuscript')
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, nativeManuscriptExport, markdownManuscriptExport]
    })

    try {
      await clickAndExpectProject(launched.page, 'Create project', projectName, projectName)
      await launched.page.getByRole('button', { name: 'Manuscript', exact: true }).click()
      const editor = sectionEditor(launched.page)
      await editor.click()
      await launched.page.keyboard.type('Export final flush')

      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await launched.page.evaluate(async () => {
        const projectSessionId = (await window.desktop.projects.lifecycle()).activeProject
          ?.projectSessionId
        if (!projectSessionId) throw new Error('Project session missing')
        await window.desktop.projects.exportManuscript({ projectSessionId, kind: 'native' })
      })
      await openAppMenu(launched.page, 'Project')
      await clickAppMenuItem(launched.page, 'Export…')
      const dialog = launched.page.getByRole('dialog', { name: 'Export manuscript' })
      await dialog.getByRole('combobox', { name: 'Format' }).click()
      await launched.page.getByRole('option', { name: 'Markdown (.md)' }).click()
      await dialog.getByRole('button', { name: /^Export Markdown/ }).click()
      const markdownCompletion = launched.page.getByRole('dialog', {
        name: 'Manuscript exported'
      })
      await expect(markdownCompletion).toContainText('Markdown manuscript')
      await markdownCompletion.getByRole('button', { name: 'Done', exact: true }).click()

      const nativeManifestText = await readFile(
        join(nativeManuscriptExport, 'writellm.manuscript-export.json'),
        'utf8'
      )
      const markdownManifestText = await readFile(
        join(markdownManuscriptExport, 'writellm.manuscript-export.json'),
        'utf8'
      )
      expect(nativeManifestText).not.toContain(projectRoot)
      expect(markdownManifestText).not.toContain(projectRoot)
      await expect(
        readFile(join(nativeManuscriptExport, 'manuscript.json'), 'utf8')
      ).resolves.toContain('Export final flush')
      await expect(
        readFile(join(markdownManuscriptExport, 'manuscript.md'), 'utf8')
      ).resolves.toContain('Export final flush')
      await expect(
        readFile(join(markdownManuscriptExport, 'writellm.loss-report.json'), 'utf8')
      ).resolves.toContain('"formatVersion":1')

      const exportInput = await launched.page.evaluate(async () => {
        const lifecycle = await window.desktop.projects.lifecycle()
        const projectSessionId = lifecycle.activeProject?.projectSessionId
        if (!projectSessionId) throw new Error('Project session missing')
        const workspace = await window.desktop.manuscript.workspace({ projectSessionId })
        const sectionId = workspace.sections[0]?.section.sectionId
        if (!sectionId) throw new Error('Section missing')
        const current = await window.desktop.editor.loadSection({ projectSessionId, sectionId })
        return {
          projectSessionId,
          sectionId,
          sectionRevisionId: current.revision.sectionRevisionId,
          contentHash: current.revision.contentHash
        }
      })
      await launched.page.evaluate(async (input) => {
        await window.desktop.editor.exportMarkdown(input)
        await window.desktop.editor.exportNativeJson({
          projectSessionId: input.projectSessionId,
          sectionId: input.sectionId
        })
      }, exportInput)

      const exportsDirectory = join(projectRoot, 'manuscript', 'exports')
      await expect
        .poll(async () => {
          const names = await readdir(exportsDirectory)
          return {
            markdown: names.some((name) => name.endsWith('.md')),
            native: names.some((name) => name.endsWith('.blocknote.json')),
            temporary: names.some((name) => name.endsWith('.tmp'))
          }
        })
        .toEqual({ markdown: true, native: true, temporary: false })
      const materializations = await readdir(join(projectRoot, 'manuscript', 'sections'))
      expect(materializations).toHaveLength(1)
    } finally {
      await closeApp(launched.app)
    }
  }
)

test(
  'creates in a non-empty parent and retries after an existing-name conflict',
  scenario('project.create-conflict-preserves-data'),
  async ({ testRoot }) => {
    const parent = join(testRoot, 'Projects')
    const conflict = join(parent, 'Existing.writellm')
    const accepted = join(parent, 'New project.writellm')
    const existingContent = 'do not modify'
    await mkdir(parent)
    await mkdir(conflict)
    await writeFile(join(parent, 'existing.txt'), existingContent)
    await writeFile(join(conflict, 'existing.txt'), existingContent)

    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [parent, parent]
    })
    try {
      await launched.page.getByRole('button', { name: 'Create project' }).click()
      await launched.page.getByRole('dialog').getByLabel('Project name').fill('Existing')
      await launched.page
        .getByRole('dialog')
        .getByRole('button', { name: 'Choose location' })
        .click()
      await expect(
        errorToast(launched.page, 'WriteLLM could not create the project')
      ).toContainText('Action failed')
      await expect(launched.page.getByRole('heading', { name: 'Open a workspace' })).toBeVisible()
      await expect(readFile(join(conflict, 'existing.txt'), 'utf8')).resolves.toBe(existingContent)

      await clickAndExpectProject(launched.page, 'Create project', 'New project', 'New project')
      await expect(readFile(join(parent, 'existing.txt'), 'utf8')).resolves.toBe(existingContent)
      await expect(readFile(join(accepted, 'writellm.project.json'), 'utf8')).resolves.toContain(
        'writellm-project'
      )
    } finally {
      await closeApp(launched.app)
    }
  }
)

test(
  'opens a moved root with the stable manifest project ID',
  scenario('project.moved-root-keeps-identity', ['@packaged']),
  async ({ testRoot }) => {
    const userData = join(testRoot, 'user-data')
    const original = join(testRoot, 'Original name.writellm')
    const moved = join(testRoot, 'Moved name.writellm')

    const creating = await launchApp({ userData, dialogPaths: [testRoot] })
    let originalProjectId: string
    try {
      await clickAndExpectProject(creating.page, 'Create project', 'Original name', 'Original name')
      originalProjectId = JSON.parse(
        await readFile(join(original, 'writellm.project.json'), 'utf8')
      ).projectId
    } finally {
      await closeApp(creating.app)
    }

    await rename(original, moved)
    const reopening = await launchApp({ userData, dialogPaths: [moved] })
    try {
      await clickAndExpectProject(reopening.page, 'Open project', 'Moved name')
      const movedProjectId = JSON.parse(
        await readFile(join(moved, 'writellm.project.json'), 'utf8')
      ).projectId
      expect(movedProjectId).toBe(originalProjectId)
    } finally {
      await closeApp(reopening.app)
    }
  }
)

test(
  'diagnoses a moved project and rebuilds its missing manifest in a copy',
  scenario('project.recovers-missing-manifest', ['@packaged']),
  async ({ testRoot }) => {
    const name = 'Manifest recovery'
    const originalRoot = join(testRoot, `${name}.writellm`)
    const movedParent = join(testRoot, 'moved')
    const movedRoot = join(movedParent, `${name}.writellm`)
    const copyParent = join(testRoot, 'recovery-output')
    await mkdir(movedParent)
    await mkdir(copyParent)

    const userData = join(testRoot, 'user-data')
    const creating = await launchApp({ userData, dialogPaths: [testRoot] })
    try {
      await clickAndExpectProject(creating.page, 'Create project', name, name)
    } finally {
      await closeApp(creating.app)
    }
    const manifest = await readFile(join(originalRoot, 'writellm.project.json'), 'utf8')
    await rename(originalRoot, movedRoot)
    await rm(join(movedRoot, 'writellm.project.json'))
    await writeFile(join(movedRoot, 'recovery-note.txt'), 'File kept with the recovered project')

    const { app, page } = await launchApp({ userData, dialogPaths: [movedRoot, copyParent] })
    try {
      await page.getByRole('button', { name: `Open ${name}`, exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Project diagnostics' })).toBeVisible()
      const diagnosis = page.getByRole('status').filter({ hasText: 'Recovery required' })
      await expect(diagnosis).toContainText('Project folder not found')
      await page.getByRole('button', { name: 'Locate project folder', exact: true }).click()
      await expect(diagnosis).toContainText('Project manifest is missing')
      await page.getByRole('button', { name: 'Rebuild manifest in a copy', exact: true }).click()

      await expectActiveProject(page, name)
      await expect(sectionEditor(page)).toBeVisible()
      const recoveryFolders = await readdir(copyParent)
      expect(recoveryFolders).toHaveLength(1)
      const [recoveryFolder] = recoveryFolders
      if (recoveryFolder === undefined) throw new Error('Recovery folder was not created')
      const copyRoot = join(copyParent, recoveryFolder, `${name}.writellm`)
      expect(await readFile(join(copyRoot, 'writellm.project.json'), 'utf8')).toBe(manifest)
      expect(await readFile(join(copyRoot, 'recovery-note.txt'), 'utf8')).toBe(
        'File kept with the recovered project'
      )
      await expect(readFile(join(movedRoot, 'writellm.project.json'))).rejects.toMatchObject({
        code: 'ENOENT'
      })
    } finally {
      await closeApp(app)
    }
  }
)

test(
  'rebuilds a missing manifest in the original project and reopens it',
  scenario('project.rebuilds-manifest-in-place', ['@packaged']),
  async ({ testRoot }) => {
    const name = 'Repair here'
    const userData = join(testRoot, 'user-data')
    const root = join(testRoot, `${name}.writellm`)
    const manifestPath = join(root, 'writellm.project.json')
    const checkpointRefPath = join(root, '.writellm', 'history.git', 'refs', 'heads', 'main')
    const creating = await launchApp({ userData, dialogPaths: [testRoot] })
    try {
      await clickAndExpectProject(creating.page, 'Create project', name, name)
    } finally {
      await closeApp(creating.app)
    }
    const manifest = await readFile(manifestPath, 'utf8')
    const checkpointRef = await readFile(checkpointRefPath, 'utf8')
    await rm(manifestPath)

    const { app, page } = await launchApp({ userData })
    try {
      await page.getByRole('button', { name: `Open ${name}`, exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Project diagnostics' })).toBeVisible()
      await page.getByRole('button', { name: 'Rebuild manifest here', exact: true }).click()
      await expectActiveProject(page, name)
      await expect(sectionEditor(page)).toBeVisible()
      expect(await readFile(manifestPath, 'utf8')).toBe(manifest)
      expect(await readFile(checkpointRefPath, 'utf8')).toBe(checkpointRef)
    } finally {
      await closeApp(app)
    }
  }
)

test(
  'recovers a stale project lock and reopens the project',
  scenario('project.recovers-stale-lock', ['@packaged']),
  async ({ testRoot }) => {
    const userData = join(testRoot, 'user-data')
    const projectName = 'Stale lock project'
    const projectRoot = join(testRoot, `${projectName}.writellm`)
    const creating = await launchApp({ userData, dialogPaths: [testRoot] })

    try {
      await clickAndExpectProject(creating.page, 'Create project', projectName, projectName)
      await closeProject(creating.page)
      await expect(creating.page.getByRole('heading', { name: /Open a workspace/ })).toBeVisible()
    } finally {
      await closeApp(creating.app)
    }

    const ownerToken = '11111111-1111-4111-8111-111111111111'
    const lockDirectory = join(projectRoot, '.writellm', 'write.lock')
    await mkdir(lockDirectory)
    await writeFile(
      join(lockDirectory, `${ownerToken}.json`),
      JSON.stringify({
        ownerToken,
        pid: 1234,
        host: 'stale-e2e-host',
        acquiredAt: '2000-01-01T00:00:00.000Z',
        heartbeatAt: '2000-01-01T00:00:00.000Z'
      })
    )

    const recovering = await launchApp({ userData })
    try {
      await recovering.page
        .getByRole('button', { name: `Open ${projectName}`, exact: true })
        .click()

      const recoveryAlert = recovering.page
        .getByRole('status')
        .filter({ hasText: 'Recovery required' })
      await expect(recoveryAlert).toContainText('Another WriteLLM process still holds')
      await recovering.page.getByRole('button', { name: 'Recover stale lock', exact: true }).click()

      await expectActiveProject(recovering.page, projectName)
      await expect(sectionEditor(recovering.page)).toBeVisible()
    } finally {
      await closeApp(recovering.app)
    }
  }
)

test(
  'rejects lock contention across two application processes',
  scenario('project.rejects-live-lock-contention', ['@packaged']),
  async ({ testRoot }) => {
    const projectRoot = join(testRoot, 'Contended project.writellm')

    const owner = await launchApp({
      userData: join(testRoot, 'owner-user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await clickAndExpectProject(
        owner.page,
        'Create project',
        'Contended project',
        'Contended project'
      )

      const contender = await launchApp({
        userData: join(testRoot, 'contender-user-data'),
        dialogPaths: [projectRoot]
      })
      try {
        await contender.page.getByRole('button', { name: 'Open project' }).click()
        await expect(
          errorToast(contender.page, 'WriteLLM could not open the project')
        ).toContainText('Action failed')
        await expect(
          contender.page.getByRole('heading', { name: 'Project diagnostics' })
        ).toBeVisible()
        await expect(
          contender.page.getByRole('status').filter({ hasText: 'Recovery required' })
        ).toBeVisible()
        await expect(
          contender.page.getByRole('button', { name: 'Recover stale lock', exact: true })
        ).toBeVisible()
        await expectActiveProject(owner.page, 'Contended project')
      } finally {
        await closeApp(contender.app)
      }
    } finally {
      await closeApp(owner.app)
    }
  }
)
