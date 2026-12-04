import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { expectAccessible } from '@shadestack/e2e/a11y'
import { PREVIEW_FILE } from '@shadestack/e2e/site-paths'
import { signIn } from '@shadestack/e2e/helpers'

/*
 * The Booking starter on SHADE's built site, with this module installed as a package and e2e/site-seed.ts's content
 * (SHADE's e2e/module-config.ts): the website module's site seed adds it to the library and puts it on its own page,
 * /appointments-booking, with its defaults. An interactive part that loads the free times from the account API and sends
 * its form there. Run with `pnpm test:site` after building SHADE.
 */

// SHADE's site tests switch a consent banner on; this visitor has chosen already.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('shade-consent', JSON.stringify({ asked: ['test-consent.embed'], granted: [], at: new Date().toISOString() })))
})

test('pages through the free times, grouped per day, a location first', async ({ page }) => {
  await page.goto('/appointments-booking')
  await expect(page.getByRole('heading', { name: 'Maak een afspraak' })).toBeVisible()
  const first = page.getByRole('radio').first()
  await expect(first).toBeVisible()
  // The business has locations (e2e/site-seed.ts): one is chosen from them.
  await expect(page.getByLabel('Vestiging').locator('option')).toHaveText(['Kies een vestiging', 'Noord', 'Zuid'])
  // Each day as the page's language writes it, its times below it.
  await expect(page.getByRole('group').nth(1)).toContainText(/(maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag)/)
  const today = await first.getAttribute('value')
  await expect(page.getByRole('button', { name: 'Eerder' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Later' }).click()
  await expect(page.getByRole('radio').first()).not.toHaveAttribute('value', today!)
  await page.getByRole('button', { name: 'Eerder' }).click()
  await expect(page.getByRole('radio').first()).toHaveAttribute('value', today!)
  // The form with its times meets WCAG 2.1 AA (decision 0015), like SHADE's own pages.
  await expectAccessible(page)
})

test('booking without the details sends nothing and goes to what is missing', async ({ page }) => {
  await page.goto('/appointments-booking')
  await expect(page.getByRole('radio').first()).toBeVisible()
  await page.getByRole('button', { name: 'Boek' }).click()
  await expect(page.getByLabel('Vestiging')).toBeFocused()
  await expect(page.getByRole('status')).toHaveText('')
  // Sent without its details, the form still meets WCAG 2.1 AA (decision 0015).
  await expectAccessible(page)
})

test('a visitor books a free time, and is asked to confirm it by email (security review S5)', async ({ page }) => {
  const { api, admin } = JSON.parse(readFileSync(PREVIEW_FILE, 'utf8')) as { api: string, admin: { email: string, password: string } }
  // The page's clock, so the time a person takes to fill in the form passes at once.
  await page.clock.install()
  await page.goto('/appointments-booking')
  const first = page.getByRole('radio').first()
  await expect(first).toBeVisible()
  const start = await first.getAttribute('value')
  await page.getByLabel('Vestiging').selectOption({ label: 'Zuid' })
  await first.check()
  await page.getByLabel('Naam').fill('Ann de Vries')
  await page.getByLabel('E-mail').fill('ann@example.test')
  // The business asks for consent (e2e/site-seed.ts): the box shows its text in the page's language (security review S9).
  await page.getByLabel('Ik ga akkoord dat mijn gegevens voor deze afspraak worden gebruikt.').check()
  // A form sent within three seconds is a bot's: the module drops it quietly.
  await page.clock.fastForward(3100)
  await page.getByRole('button', { name: 'Boek' }).click()
  // The booking waits for the email's first try, here to a mail server that doesn't exist.
  await expect(page.getByRole('status')).toHaveText('Kijk in je e-mail: bevestig je afspraak met de link die we je stuurden. Pas dan staat de tijd voor je vast.', { timeout: 30_000 })
  // The times load again: the time is held only once the visitor confirms it with the link in the email.
  await expect(page.locator(`input[value="${start}"]`)).toHaveCount(1)
  // Sent, with what to do next said, the form meets WCAG 2.1 AA.
  await expectAccessible(page)

  // The business sees nothing of it until then.
  await signIn(page, admin.email, admin.password, { at: api })
  const appointments = await (await page.request.get(`${api}/api/packages/appointments/appointments?all=true`)).json() as { name: string }[]
  expect(appointments.filter(appointment => appointment.name === 'Ann de Vries')).toEqual([])
})

test('a confirm link that does not work says so, without confirming anything', async ({ page }) => {
  const { api } = JSON.parse(readFileSync(PREVIEW_FILE, 'utf8')) as { api: string }
  // SHADE's page for signed links (decision 0002 point 21.8), in the site's language: nothing tells what the link was for.
  const answer = await page.goto(`${api}/api/v1/account/links?owner=appointments&purpose=appointment-confirm&token=not-the-token`)
  expect(answer!.status()).toBe(404)
  await expect(page.getByRole('heading', { name: 'Deze link werkt niet' })).toBeVisible()
  await expect(page.getByRole('button')).toHaveCount(0)
  await expectAccessible(page)
})
