import { expect, test, type Page } from '@playwright/test'

async function fitsViewport(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
}

for (const seats of [6, 12]) {
  test(`${seats}-seat room: invite, ready, deal, private role and reload recovery`, async ({ page, browser }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto('/')
    await page.screenshot({ path: testInfo.outputPath('welcome.png'), fullPage: true })
    await page.getByLabel('What should we call you?').fill('Host')
    await page.getByRole('button', { name: `${seats} seats`, exact: false }).click()
    await page.getByRole('button', { name: 'Create my room' }).click()
    await expect(page.locator('.connection-connected')).toHaveCount(1)
    await fitsViewport(page)
    const code = await page.evaluate(() => sessionStorage.getItem('mafia.room'))
    expect(code).toBeTruthy()

    const guestContext = await browser.newContext({ viewport: page.viewportSize()! })
    try {
      const guest = await guestContext.newPage()
      guest.on('pageerror', error => errors.push(error.message))
      await guest.goto(new URL(`/?room=${code}`, page.url()).href)
      await guest.getByLabel('What should we call you?').fill('Friend')
      await expect(guest.getByLabel('Your room code')).toHaveValue(code!)
      await guest.getByRole('button', { name: 'Take my seat' }).click()
      await expect(guest.locator('.connection-connected')).toHaveCount(1)
      await guest.getByRole('button', { name: 'I’m ready', exact: true }).click()
      await page.getByRole('button', { name: 'I’m ready', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Deal the cards' })).toBeEnabled()
      await page.getByRole('button', { name: 'Deal the cards' }).click()
      await page.getByRole('button', { name: 'Reveal my role' }).click()
      const role = page.getByRole('dialog', { name: 'For your eyes only' })
      await expect(role).toBeVisible()
      await role.getByRole('button', { name: 'I know my part' }).click()
      await expect(role).not.toBeVisible()
      await page.reload()
      await expect(page.locator('.connection-connected')).toHaveCount(1)
      await expect(page.getByRole('button', { name: 'Your secret', exact: false })).toBeVisible()
      await fitsViewport(page)
      await expect(page.locator('.cinema-seat')).toHaveCount(seats)
      await page.screenshot({ path: testInfo.outputPath('table.png'), fullPage: true })
      await page.getByRole('button', { name: 'How to play', exact: true }).click()
      await expect(page.getByRole('dialog', { name: 'A little trust. A lot of trouble.' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog', { name: 'A little trust. A lot of trouble.' })).not.toBeVisible()
      await expect(page.getByRole('button', { name: 'How to play', exact: true })).toBeFocused()
      expect(errors).toEqual([])
    } finally { await guestContext.close() }
  })
}

test('vercel coordinator fallback completes creature customization and a full round through verdict', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/rooms**', route => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'The game server has not been connected yet.', code: 'COORDINATOR_UNCONFIGURED' }),
  }))

  await page.goto('/')
  await page.getByLabel('What should we call you?').fill('SoloPlayer')
  await page.getByRole('button', { name: /Customize your creature/ }).click()
  await page.getByRole('button', { name: 'Axolotl' }).click()
  await page.getByRole('button', { name: 'Create my room' }).click()

  await expect(page.locator('.connection-connected')).toHaveCount(1)
  await expect(page.locator('.creature-portrait')).toHaveCount(6)
  await fitsViewport(page)

  await page.getByRole('button', { name: 'I’m ready', exact: true }).click()
  await page.getByRole('button', { name: 'Deal the cards', exact: true }).click()
  await page.getByRole('button', { name: 'Reveal my role', exact: true }).click()
  const roleDialog = page.getByRole('dialog', { name: 'For your eyes only' })
  await expect(roleDialog).toBeVisible()
  await roleDialog.getByRole('button', { name: 'I know my part', exact: true }).click()

  // Progress through night/dawn to discussion, speak, call the vote, and vote.
  await expect(page.locator('.phase-night, .phase-dawn, .phase-discussion')).toHaveCount(1)
  const nightTarget = page.locator('.cinema-seat.is-selectable').first()
  if (await nightTarget.isVisible({ timeout: 2500 }).catch(() => false)) {
    await nightTarget.click()
    await page.getByRole('button', { name: 'Confirm my choice', exact: true }).click()
  }

  await expect(page.locator('.phase-discussion')).toHaveCount(1, { timeout: 20_000 })
  await page.getByRole('textbox', { name: 'Your statement to the table' }).fill('Let us compare who spoke first.')
  await page.getByRole('button', { name: 'Send statement', exact: true }).click()
  await page.getByRole('button', { name: 'Call the vote', exact: true }).click()

  await expect(page.locator('.phase-vote')).toHaveCount(1)
  await page.locator('.cinema-seat.is-selectable').first().click()
  await page.getByRole('button', { name: /Vote for / }).click()
  await expect(page.locator('.phase-verdict, .phase-game-over, .phase-night')).toHaveCount(1, { timeout: 15_000 })
  await page.reload()
  await expect(page.locator('.connection-connected')).toHaveCount(1)
  await fitsViewport(page)
  expect(errors).toEqual([])
})
