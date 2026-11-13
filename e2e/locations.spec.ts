import { expect, test } from '@playwright/test'

/*
 * The business's locations (SHADE decision 0011's scope for the staff and manager roles): an admin adds one, a
 * visitor must then choose it when booking, and removing it leaves its appointments without a location. Leaves no
 * location behind, so the other tests book as before.
 */
test('adds a location that bookings then need, and removes it again', async ({ page }) => {
  expect((await page.request.put('/api/plugins/catalog/appointments/enabled', { data: { enabled: true } })).ok()).toBe(true)
  await page.goto('/plugins/appointments/appointments')
  await page.getByRole('tab', { name: 'Locations' }).click()
  await expect(page.getByText('No locations: appointments are the business\'s as a whole.')).toBeVisible()
  await page.getByLabel('Name of the location').fill('Voorbeeld')
  await page.getByRole('button', { name: 'Add location' }).click()
  await expect(page.getByText('Location added').first()).toBeVisible()
  const location = page.getByTestId('appointment-location').filter({ hasText: 'Voorbeeld' })
  await expect(location).toBeVisible()

  // Booking now needs one of the locations, which the booking form gets with the free times.
  const { slots, locations } = await (await page.request.get('/api/v1/user/appointments/slots?offset=1&days=7')).json() as { slots: { start: string }[], locations: { id: string, name: string }[] }
  expect(locations.map(item => item.name)).toEqual(['Voorbeeld'])
  const name = `Lotte ${Date.now()}`
  const without = await page.request.post('/api/v1/user/appointments/book', { data: { start: slots[0]!.start, fullName: name, email: 'lotte@example.test', elapsedMs: 9000 } })
  expect(without.status()).toBe(422)
  expect((await page.request.post('/api/v1/user/appointments/book', { data: { start: slots[0]!.start, locationId: locations[0]!.id, fullName: name, email: 'lotte@example.test', elapsedMs: 9000 } })).ok()).toBe(true)
  await page.reload()
  await expect(page.getByTestId('appointment').filter({ hasText: name })).toContainText('Voorbeeld')

  await page.getByRole('tab', { name: 'Locations' }).click()
  await page.getByRole('button', { name: 'Remove the location Voorbeeld' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByText('Location removed').first()).toBeVisible()
  await expect(location).toHaveCount(0)

  // Cancel the appointment again: it would keep the plugin from being switched off (switch.spec).
  const list = await (await page.request.get('/api/plugins/appointments/appointments')).json() as { id: string, name: string, location: unknown }[]
  const booked = list.filter(item => item.name === name)
  expect(booked).toMatchObject([{ location: null }])
  for (const appointment of booked) expect((await page.request.post(`/api/plugins/appointments/appointments/${appointment.id}/cancel`)).ok()).toBe(true)
})
