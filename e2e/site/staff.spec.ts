import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { expectAccessible } from '@shadestack/e2e/a11y'
import { PREVIEW_FILE } from '@shadestack/e2e/site-paths'
import { STAFF } from '../site-seed.ts'

/*
 * Staff and managers of a location on SHADE's built site (SHADE decision 0011), with e2e/site-seed.ts's people: Ann
 * manages Zuid, Sam is staff of Noord, Max has no role. They sign in on the site's account page and use the Staff
 * starter, which the website plugin's site seed puts on /appointments-staff; SHADE checks their roles on every request.
 * Run with `pnpm test:site` after building SHADE.
 */

const { visitor } = JSON.parse(readFileSync(PREVIEW_FILE, 'utf8')) as { visitor: { email: string, password: string } }
const STAFF_PAGE = '/appointments-staff'

// SHADE's site tests switch a consent banner on; this visitor has chosen already.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('shade-consent', JSON.stringify({ asked: ['test-consent.embed'], granted: [], at: new Date().toISOString() })))
})

/** Signs in on the site's account page, as the person would (they all have Ann's password, the seed's doing). */
async function signIn(page: Page, email: string) {
  await page.goto('/account')
  // The website plugin's Sign in starter (an island since 31 October 2026): the page's one form.
  const form = page.getByRole('main')
  await form.getByLabel('E-mail').fill(email)
  await form.getByLabel('Wachtwoord').fill(visitor.password)
  await form.getByRole('button', { name: 'Inloggen' }).click()
  await expect(page.getByText('Ingelogd als')).toBeVisible()
}

test('without signing in, or without a role, the staff page shows no appointments', async ({ page }) => {
  await page.goto(STAFF_PAGE)
  await expect(page.getByText('Meld je aan met je account als medewerker')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Aanmelden' })).toHaveAttribute('href', '/account')

  await signIn(page, STAFF.newcomer)
  await page.goto(STAFF_PAGE)
  await expect(page.getByText('Je account is geen medewerker van een vestiging.')).toBeVisible()
  await expect(page.locator('main')).not.toContainText('Kees Noord')
  await expect(page.locator('main')).not.toContainText('Piet Zuid')
})

test('a staff member sees and cancels the appointments of their own location only', async ({ page }) => {
  await signIn(page, STAFF.staff)
  await page.goto(STAFF_PAGE)
  const item = page.getByRole('listitem').filter({ hasText: 'Kees Noord' })
  await expect(item).toContainText('Noord')
  // Zuid's appointment never reaches them, and they cannot give the staff role.
  await expect(page.locator('main')).not.toContainText('Piet Zuid')
  await expect(page.getByRole('button', { name: 'Medewerker maken' })).toHaveCount(0)
  await expectAccessible(page)

  await item.getByRole('button', { name: 'Annuleren' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'geannuleerd' })).toHaveText('De afspraak is geannuleerd; de bezoeker krijgt een e-mail.')
  await expect(item).toContainText('Geannuleerd')
  await expect(item.getByRole('button', { name: 'Annuleren' })).toHaveCount(0)
})

test('a manager sees their location and makes someone staff there, who then sees it too', async ({ page, browser }) => {
  await signIn(page, STAFF.manager)
  await page.goto(STAFF_PAGE)
  await expect(page.getByRole('listitem').filter({ hasText: 'Piet Zuid' })).toBeVisible()
  await expect(page.locator('main')).not.toContainText('Kees Noord')

  // Only their own locations to choose from.
  await expect(page.getByLabel('Vestiging').locator('option')).toHaveText(['Zuid'])
  const email = page.getByLabel('E-mailadres van hun account')
  // The staff form's own status, below it.
  const status = page.getByRole('status').last()
  await email.fill('niemand@voorbeeld.test')
  await page.getByRole('button', { name: 'Medewerker maken' }).click()
  await expect(status).toHaveText('Dat is niet gelukt. Heeft deze persoon een account met dit e-mailadres?')
  await email.fill(STAFF.newcomer)
  await page.getByRole('button', { name: 'Medewerker maken' }).click()
  await expect(status).toHaveText('Gelukt.')

  // Max, in their own browser, now sees Zuid's appointments and nothing of Noord.
  const other = await browser.newContext()
  try {
    const max = await other.newPage()
    await max.addInitScript(() => localStorage.setItem('shade-consent', JSON.stringify({ asked: ['test-consent.embed'], granted: [], at: new Date().toISOString() })))
    await signIn(max, STAFF.newcomer)
    await max.goto(STAFF_PAGE)
    await expect(max.getByRole('listitem').filter({ hasText: 'Piet Zuid' })).toBeVisible()
    await expect(max.locator('main')).not.toContainText('Kees Noord')

    // The manager takes it back; Max's session sees nothing on its next request.
    await email.fill(STAFF.newcomer)
    await page.getByRole('button', { name: 'Rol afnemen' }).click()
    await expect(status).toHaveText('Gelukt.')
    await max.reload()
    await expect(max.getByText('Je account is geen medewerker van een vestiging.')).toBeVisible()
  } finally {
    await other.close()
  }
})
