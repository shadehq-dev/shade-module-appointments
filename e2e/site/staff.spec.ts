import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { expectAccessible } from '@shadestack/e2e/a11y'
import { PREVIEW_FILE } from '@shadestack/e2e/site-paths'
import { STAFF } from '../site-seed'

/*
 * Staff and managers of a location on SHADE's built site (SHADE decision 0011), with e2e/site-seed.ts's people: Ann
 * manages Zuid, Sam is staff of Noord, Max has no role. They sign in on the site's account page and use the staff
 * block on /medewerkers; SHADE checks their roles on every request. Run with `pnpm test:site` after building SHADE.
 */

const { visitor } = JSON.parse(readFileSync(PREVIEW_FILE, 'utf8')) as { visitor: { email: string, password: string } }

// SHADE's site tests switch a consent banner on; this visitor has chosen already.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('shade-consent', JSON.stringify({ asked: ['test-consent.embed'], granted: [], at: new Date().toISOString() })))
})

/** Signs in on the site's account page, as the person would (they all have Ann's password, the seed's doing). */
async function signIn(page: Page, email: string) {
  await page.goto('/account')
  const form = page.locator('form[data-form="sign-in"]')
  await form.getByLabel('E-mail').fill(email)
  await form.getByLabel('Wachtwoord').fill(visitor.password)
  await form.getByRole('button', { name: 'Inloggen' }).click()
  await expect(page.getByText('Ingelogd als')).toBeVisible()
}

// The plugin's blocks were removed with SHADE's blocks (editor plan C9, 29 October 2026); the step after C9 brings
// them back as starter components the plugin gives the website editor. Kept, skipped, for then.
test.skip(true, 'The plugin blocks come back as starter components after editor plan C9')

test('without signing in, or without a role, the staff page shows no appointments', async ({ page }) => {
  await page.goto('/medewerkers')
  const block = page.locator('[data-staff]')
  await expect(block.getByRole('status')).toHaveText('Log in om de afspraken van je vestiging te zien.')
  await expect(block.getByRole('link', { name: 'Naar inloggen' })).toBeVisible()

  await signIn(page, STAFF.newcomer)
  await page.goto('/medewerkers')
  await expect(block.getByRole('status')).toHaveText('Je hebt hier geen toegang toe: je bent geen medewerker van een vestiging.')
  await expect(block).not.toContainText('Kees Noord')
  await expect(block).not.toContainText('Piet Zuid')
})

test('a staff member sees and cancels the appointments of their own location only', async ({ page }) => {
  await signIn(page, STAFF.staff)
  await page.goto('/medewerkers')
  const block = page.locator('[data-staff]')
  const noord = block.locator('[data-location="Noord"]')
  await expect(noord).toContainText('Kees Noord')
  // Zuid's appointment never reaches them, and they cannot give the staff role.
  await expect(block).not.toContainText('Piet Zuid')
  await expect(block.locator('[data-location="Zuid"]')).toHaveCount(0)
  await expect(block.locator('form[data-members]')).toBeHidden()
  await expectAccessible(page)

  await noord.getByRole('button', { name: 'Annuleren: Kees Noord' }).click()
  await expect(block.getByRole('status')).toHaveText('De afspraak is geannuleerd.')
  await expect(noord.locator('[data-status="canceled"]')).toContainText('Kees Noord')
  await expect(noord.getByRole('button', { name: 'Annuleren: Kees Noord' })).toHaveCount(0)
})

test('a manager sees their location and makes someone staff there, who then sees it too', async ({ page, browser }) => {
  await signIn(page, STAFF.manager)
  await page.goto('/medewerkers')
  const block = page.locator('[data-staff]')
  await expect(block.locator('[data-location="Zuid"]')).toContainText('Piet Zuid')
  await expect(block).not.toContainText('Kees Noord')

  const form = block.locator('form[data-members]')
  await expect(form.getByLabel('Vestiging')).toHaveValue(/.+/)
  // Only their own locations to choose from.
  await expect(form.getByLabel('Vestiging').locator('option')).toHaveText(['Zuid'])
  await form.getByLabel('E-mailadres').fill('niemand@voorbeeld.test')
  await form.getByRole('button', { name: 'Medewerker maken' }).click()
  await expect(block.getByRole('status')).toHaveText('Er is geen bevestigd account met dat e-mailadres.')
  // Never themselves.
  await form.getByLabel('E-mailadres').fill(STAFF.manager)
  await form.getByRole('button', { name: 'Medewerker maken' }).click()
  await expect(block.getByRole('status')).toHaveText('Dat mag je niet.')
  await form.getByLabel('E-mailadres').fill(STAFF.newcomer)
  await form.getByRole('button', { name: 'Medewerker maken' }).click()
  await expect(block.getByRole('status')).toHaveText('Die persoon is nu medewerker.')

  // Max, in their own browser, now sees Zuid's appointments and nothing of Noord.
  const other = await browser.newContext()
  try {
    const max = await other.newPage()
    await max.addInitScript(() => localStorage.setItem('shade-consent', JSON.stringify({ asked: ['test-consent.embed'], granted: [], at: new Date().toISOString() })))
    await signIn(max, STAFF.newcomer)
    await max.goto('/medewerkers')
    await expect(max.locator('[data-staff] [data-location="Zuid"]')).toContainText('Piet Zuid')
    await expect(max.locator('[data-staff]')).not.toContainText('Kees Noord')

    // The manager takes it back; Max's session sees nothing on its next request.
    await form.getByLabel('E-mailadres').fill(STAFF.newcomer)
    await form.getByRole('button', { name: 'Medewerker af' }).click()
    await expect(block.getByRole('status')).toHaveText('Die persoon is geen medewerker meer.')
    await max.reload()
    await expect(max.locator('[data-staff]').getByRole('status')).toHaveText('Je hebt hier geen toegang toe: je bent geen medewerker van een vestiging.')
  } finally {
    await other.close()
  }
})
