import { expect, test } from '@playwright/test'
import { setUpEmail } from '@shadestack/e2e/helpers'

test('switches appointments on and off, after showing what it affects', async ({ page }) => {
  const sidebar = page.getByRole('navigation').first()

  await setUpEmail(page.request)
  // Start from off, whatever earlier tests did.
  await page.request.post('/api/plugins/catalog/appointments/turn-off', { data: { confirm: 'appointments' } })

  // Off until an admin switches it on: no sidebar entry, its routes answer 404.
  await page.goto('/plugins')
  const card = page.getByTestId('plugin-appointments')
  await expect(card.getByRole('switch', { name: 'Appointments on' })).not.toBeChecked()
  await expect(sidebar.getByRole('link', { name: 'Appointments' })).toHaveCount(0)
  expect((await page.request.get('/api/plugins/appointments/appointments')).status()).toBe(404)

  await card.getByRole('switch', { name: 'Appointments on' }).click()
  await expect(card.getByText('On', { exact: true })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Appointments' })).toBeVisible()
  expect((await page.request.get('/api/plugins/appointments/appointments')).status()).toBe(200)

  // Switching off shows what it affects first.
  await card.getByRole('switch', { name: 'Appointments on' }).click()
  const dialog = page.getByRole('dialog', { name: 'Switch Appointments off?' })
  await expect(dialog.getByTestId('plugin-impact')).toBeVisible()
  // When earlier tests left appointments, its data is kept and the name must be typed.
  const confirm = dialog.getByLabel('Type appointments to switch Appointments off')
  if (await confirm.count()) {
    await expect(dialog.getByRole('button', { name: 'Switch off' })).toBeDisabled()
    await confirm.fill('appointments')
  }
  await dialog.getByRole('button', { name: 'Switch off' }).click()
  await expect(card.getByRole('switch', { name: 'Appointments on' })).not.toBeChecked()
  await expect(sidebar.getByRole('link', { name: 'Appointments' })).toHaveCount(0)
  expect((await page.request.get('/api/plugins/appointments/appointments')).status()).toBe(404)
  // Its admin page is gone too, not just its sidebar entry.
  await page.goto('/plugins/appointments/appointments')
  await expect(page.getByText('This plugin is switched off.')).toBeVisible()
})
