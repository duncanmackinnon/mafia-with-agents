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
      await expect(page.getByRole('dialog', { name: 'How to play' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog', { name: 'How to play' })).not.toBeVisible()
      await expect(page.getByRole('button', { name: 'How to play', exact: true })).toBeFocused()
      expect(errors).toEqual([])
    } finally { await guestContext.close() }
  })
}

test('browser fallback customizes a creature, finishes a match, and starts a rematch', async ({ page }) => {
  test.setTimeout(90_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/rooms**', route => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'The game server has not been connected yet.', code: 'COORDINATOR_UNCONFIGURED' }),
  }))

  await page.clock.install()
  await page.goto('/')
  await page.getByLabel('What should we call you?').fill('SoloPlayer')
  await page.getByRole('button', { name: /Customize your creature/ }).click()
  await page.getByRole('button', { name: 'Axolotl' }).click()
  await page.getByRole('button', { name: 'Turn creature right' }).click()
  await page.getByRole('button', { name: 'Reset creature pose' }).click()
  await page.getByRole('button', { name: 'Create my room' }).click()

  await expect(page.locator('.connection-connected')).toHaveCount(1)
  await expect(page.getByText('Online invitations are unavailable.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copy room code' })).toHaveCount(0)
  await expect(page.locator('.creature-portrait')).toHaveCount(6)
  await fitsViewport(page)

  await page.getByRole('button', { name: 'I’m ready', exact: true }).click()
  await page.getByRole('button', { name: 'Deal the cards', exact: true }).click()
  await page.getByRole('button', { name: 'Reveal my role', exact: true }).click()
  const roleDialog = page.getByRole('dialog', { name: 'For your eyes only' })
  await expect(roleDialog).toBeVisible()
  await roleDialog.getByRole('button', { name: 'I know my part', exact: true }).click()

  await expect(page.locator('.phase-discussion')).toHaveCount(1)
  const openingStatement = page.getByRole('textbox', { name: 'Your statement to the table' })
  await openingStatement.fill('Good evening everyone, ready before Night 1.')
  await page.getByRole('button', { name: 'Send statement', exact: true }).click()
  await page.getByRole('button', { name: 'Begin Night 1', exact: true }).click()

  await expect(page.locator('.phase-night, .phase-dawn, .phase-discussion')).toHaveCount(1)
  const nightTarget = page.locator('.cinema-seat.is-selectable').first()
  if (await nightTarget.isVisible()) {
    await nightTarget.click()
    await page.getByRole('button', { name: 'Confirm my choice', exact: true }).click()
  }

  await expect(page.locator('.phase-discussion')).toHaveCount(1, { timeout: 20_000 })
  const statement = page.getByRole('textbox', { name: 'Your statement to the table' })
  if (await statement.isVisible()) {
    await statement.fill('Let us compare who spoke first.')
    await page.getByRole('button', { name: 'Send statement', exact: true }).click()
    await page.getByRole('button', { name: 'Call the vote', exact: true }).click()
    await page.clock.fastForward(180_000)
  } else {
    await page.clock.fastForward(180_000)
  }

  await expect(page.locator('.phase-vote')).toHaveCount(1)
  const voteTarget = page.locator('.cinema-seat.is-selectable').first()
  if (await voteTarget.isVisible()) {
    await voteTarget.click()
    await page.getByRole('button', { name: /Vote for / }).click()
  }
  await expect(page.locator('.phase-verdict, .phase-game-over, .phase-night')).toHaveCount(1, { timeout: 15_000 })
  await page.reload()
  await expect(page.locator('.connection-connected')).toHaveCount(1)
  await fitsViewport(page)

  const openRecord = page.getByRole('button', { name: /^Town record/ })
  if (await openRecord.isVisible()) {
    await openRecord.click()
    const record = page.getByRole('dialog', { name: 'Town record' })
    await record.getByRole('button', { name: 'Key events' }).click()
    await expect(record.getByRole('button', { name: 'Key events' })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await expect(openRecord).toBeFocused()
  } else {
    const record = page.getByRole('region', { name: 'Town record' })
    await record.getByRole('button', { name: 'Key events' }).click()
    await expect(record.getByRole('button', { name: 'Key events' })).toHaveAttribute('aria-pressed', 'true')
  }

  const match = page.locator('.room-experience')
  const rematch = page.getByRole('button', { name: 'Set up rematch' })
  for (let phases = 0; phases < 28 && !await rematch.isVisible(); phases++) {
    const phase = (await match.getAttribute('class'))?.split(' ').find((name) => name.startsWith('phase-'))
    if (phase === 'phase-night' || phase === 'phase-vote') {
      const target = page.locator('.cinema-seat.is-selectable').first()
      if (await target.isVisible()) {
        await target.click()
        await page.getByRole('button', { name: phase === 'phase-night' ? 'Confirm my choice' : /^Vote for / }).click()
      }
      await page.clock.runFor(4_000)
    }
    if (phase === 'phase-discussion' && await page.getByRole('button', { name: 'Call the vote' }).isVisible()) {
      await page.getByRole('button', { name: 'Call the vote' }).click()
    }
    if ((await match.getAttribute('class'))?.split(' ').includes(phase ?? '')) {
      const phaseDuration = phase === 'phase-discussion' ? 180_000 : phase === 'phase-night' ? 45_000 : phase === 'phase-vote' ? 30_000 : 8_000
      await page.clock.fastForward(phaseDuration + 1_000)
      await expect(match).not.toHaveClass(new RegExp(`\\b${phase}\\b`))
    }
  }
  await expect(page.getByRole('heading', { name: /The (town|Mafia) wins/ })).toBeVisible()
  await rematch.click()
  await expect(page.getByRole('heading', { name: '0 of 1 ready' })).toBeVisible()
  await expect(page.locator('.cinema-seat.is-self .creature-portrait')).toHaveAttribute('data-creature', /^cr1-4/)

  await page.getByRole('button', { name: 'Leave room' }).click()
  await page.getByRole('dialog', { name: 'Leave this room?' }).getByRole('button', { name: 'Leave room' }).click()
  await expect(page.getByRole('heading', { name: 'Take a seat' })).toBeVisible()
  expect(errors).toEqual([])
})
