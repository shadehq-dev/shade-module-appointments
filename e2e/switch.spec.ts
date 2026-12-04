import { expect, test } from '@playwright/test'
import { setUpEmail } from '@shadestack/e2e/helpers'

test('switches appointments on and off, after showing what it affects', async ({ page }) => {
  // Its entry in the main sidebar (the Bookings row, which opens the view holding it), read in a second tab on the
  // dashboard: the Modules screen shows the settings menu, which lists every module's settings, on or off.
  const inWork = async () => {
    const other = await page.context().newPage()
    await other.goto('/')
    await expect(other.getByTestId('work-nav')).toBeVisible()
    const count = await other.getByTestId('work-nav').getByRole('button', { name: 'Bookings', exact: true }).count()
    await other.close()
    return count
  }

  await setUpEmail(page.request)
  // Start from off, whatever earlier tests did.
  await page.request.post('/api/packages/catalog/appointments/turn-off')

  // Off until an admin switches it on: no sidebar entry, its routes answer 404.
  await page.goto('/modules')
  const card = page.getByTestId('plugin-appointments')
  await expect(card.getByRole('switch', { name: 'Appointments on' })).not.toBeChecked()
  expect(await inWork()).toBe(0)
  expect((await page.request.get('/api/packages/appointments/appointments')).status()).toBe(404)

  await card.getByRole('switch', { name: 'Appointments on' }).click()
  await expect(card.getByText('On', { exact: true })).toBeVisible()
  await expect.poll(inWork).toBe(1)
  expect((await page.request.get('/api/packages/appointments/appointments')).status()).toBe(200)

  // Switching off shows what it affects first.
  await card.getByRole('switch', { name: 'Appointments on' }).click()
  const dialog = page.getByRole('dialog', { name: 'Switch Appointments off?' })
  await expect(dialog.getByTestId('plugin-impact')).toBeVisible()
  // Its data is kept, so nothing is typed (only uninstalling asks for the name).
  await dialog.getByRole('button', { name: 'Switch off' }).click()
  await expect(card.getByRole('switch', { name: 'Appointments on' })).not.toBeChecked()
  await expect.poll(inWork).toBe(0)
  expect((await page.request.get('/api/packages/appointments/appointments')).status()).toBe(404)
  // Its admin page is gone too, not just its sidebar entry.
  await page.goto('/modules/appointments/appointments')
  await expect(page.getByText('This module is switched off.')).toBeVisible()
})
