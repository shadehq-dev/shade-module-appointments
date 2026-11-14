import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { expectAccessible } from '@shadestack/e2e/a11y'
import { PREVIEW_FILE } from '@shadestack/e2e/site-paths'
import { STAFF } from '../site-seed.ts'

/*
 * A visitor's own appointments on SHADE's built site (the Features page's "bookings of their own"), with
 * e2e/site-seed.ts's people: Max booked at Noord as a guest, with his account's address. He signs in on the site's
 * account page, where the website plugin's site seed also puts this plugin's My appointments starter. Run with
 * `pnpm test:site` after building SHADE.
 */

const { visitor } = JSON.parse(readFileSync(PREVIEW_FILE, 'utf8')) as { visitor: { email: string, password: string } }

// SHADE's site tests switch a consent banner on; this visitor has chosen already.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('shade-consent', JSON.stringify({ asked: ['test-consent.embed'], granted: [], at: new Date().toISOString() })))
})

/** Signs in on the site's account page, as the person would (they all have Ann's password, the seed's doing). */
async function signIn(page: Page, email: string) {
  await page.goto('/account')
  const form = page.getByRole('main')
  await form.getByLabel('E-mail').fill(email)
  await form.getByLabel('Wachtwoord').fill(visitor.password)
  await form.getByRole('button', { name: 'Inloggen' }).click()
  await expect(page.getByText('Ingelogd als')).toBeVisible()
}

test('signed out, the account page asks to sign in; signed in, it lists the visitor\'s own appointments, which they cancel', async ({ page }) => {
  await page.goto('/account')
  await expect(page.getByText('Meld je aan om je afspraken te zien.')).toBeVisible()

  await signIn(page, STAFF.newcomer)
  const item = page.getByRole('listitem').filter({ hasText: 'Noord' })
  await expect(item).toHaveCount(1)
  // Nobody else's.
  await expect(page.locator('main')).not.toContainText('Zuid')
  await expectAccessible(page)

  await item.getByRole('button', { name: 'Annuleren' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'geannuleerd' })).toHaveText('Je afspraak is geannuleerd. Je krijgt een e-mail.')
  await expect(item).toContainText('Geannuleerd')
  await expect(item.getByRole('button', { name: 'Annuleren' })).toHaveCount(0)
})
