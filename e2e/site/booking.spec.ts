import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { expectAccessible } from '@shadestack/e2e/a11y'
import { PREVIEW_FILE } from '@shadestack/e2e/site-paths'

/*
 * The booking block on SHADE's built site, with this plugin installed as a package and e2e/site-seed.ts's content
 * (SHADE's e2e/plugin-config.ts). Run with `pnpm test:site` after building SHADE.
 */

// SHADE's site tests switch a consent banner on; this visitor has chosen already.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('shade-consent', JSON.stringify({ asked: ['test-consent.embed'], granted: [], at: new Date().toISOString() })))
})

// The plugin's blocks were removed with SHADE's blocks (editor plan C9, 29 October 2026); the step after C9 brings
// them back as starter components the plugin gives the website editor. Kept, skipped, for then.
test.skip(true, 'The plugin blocks come back as starter components after editor plan C9')

test('booking without a time says so and goes to the times', async ({ page }) => {
  await page.goto('/maak-een-afspraak')
  const form = page.locator('form[data-booking]')
  await expect(form.getByRole('radio').first()).toBeVisible()
  await form.getByRole('button', { name: 'Boek' }).click()
  await expect(form.getByRole('status')).toHaveText('Kies eerst een tijd.')
  await expect(form.getByRole('radio').first()).toBeFocused()
})

test('a visitor books an appointment at a free time', async ({ page }) => {
  const { api, admin } = JSON.parse(readFileSync(PREVIEW_FILE, 'utf8')) as { api: string, admin: { email: string, password: string } }
  await page.goto('/maak-een-afspraak')
  const form = page.locator('form[data-booking]')
  // Free times load from the user API, grouped per day.
  const first = form.getByRole('radio').first()
  await expect(first).toBeVisible()
  const start = await first.getAttribute('value')
  // The form with its times meets WCAG 2.1 AA (decision 0016), like SHADE's own pages.
  await expectAccessible(page)
  await first.check()
  // The business has locations (e2e/site-seed.ts): one is chosen.
  await form.getByLabel('Vestiging').selectOption({ label: 'Zuid' })
  await form.getByLabel('Naam').fill('Ann de Vries')
  await form.getByLabel('E-mail').fill('ann@example.test')
  await page.waitForTimeout(3100)
  await form.getByRole('button', { name: 'Boek' }).click()
  await expect(form.getByRole('status')).toHaveText('Je afspraak staat vast.')
  // That time is no longer offered.
  await expect(form.locator(`input[value="${start}"]`)).toHaveCount(0)

  await page.goto(`${api}/login`)
  await page.getByLabel('Email').fill(admin.email)
  await page.getByLabel('Password').fill(admin.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).not.toHaveURL(/\/login/)
  const appointments = await (await page.request.get(`${api}/api/plugins/appointments/appointments`)).json() as { name: string, start: string, location: { name: string } | null }[]
  expect(appointments.filter(appointment => appointment.name === 'Ann de Vries')).toMatchObject([{ start, location: { name: 'Zuid' } }])
})
