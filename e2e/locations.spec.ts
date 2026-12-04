import { expect, test } from '@playwright/test'

/*
 * The business's locations (SHADE decision 0009's scope for the host and booking-manager roles): an admin adds one, a
 * visitor must then choose it when booking, and it can be removed again. (A booking waits for its visitor's confirmation
 * by email, which can't be followed here; that removing a location leaves its appointments without one is in
 * test/server/service.test.ts.) Leaves no location behind, so the other tests book as before.
 */
test('adds a location that bookings then need, and removes it again', async ({ page }) => {
  expect((await page.request.put('/api/packages/catalog/appointments/enabled', { data: { enabled: true } })).ok()).toBe(true)
  await page.goto('/modules/appointments/appointments')
  await page.getByRole('tab', { name: 'Locations' }).click()
  await expect(page.getByText('No locations: appointments are the business\'s as a whole.')).toBeVisible()
  await page.getByLabel('Name of the location').fill('Voorbeeld')
  await page.getByRole('button', { name: 'Add location' }).click()
  await expect(page.getByText('Location added').first()).toBeVisible()
  const location = page.getByTestId('appointment-location').filter({ hasText: 'Voorbeeld' })
  await expect(location).toBeVisible()

  // Booking now needs one of the locations, which the booking form gets with the free times.
  const { slots, locations } = await (await page.request.get('/api/v1/account/appointments/slots?offset=1&days=7')).json() as { slots: { start: string }[], locations: { id: string, name: string }[] }
  expect(locations.map(item => item.name)).toEqual(['Voorbeeld'])
  const name = `Lotte ${Date.now()}`
  const without = await page.request.post('/api/v1/account/appointments/book', { data: { start: slots[0]!.start, fullName: name, email: 'lotte@example.test', elapsedMs: 9000 } })
  expect(without.status()).toBe(422)
  expect((await page.request.post('/api/v1/account/appointments/book', { data: { start: slots[0]!.start, locationId: locations[0]!.id, fullName: name, email: 'lotte@example.test', elapsedMs: 9000 } })).ok()).toBe(true)

  await page.getByRole('tab', { name: 'Locations' }).click()
  await page.getByRole('button', { name: 'Remove the location Voorbeeld' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByText('Location removed').first()).toBeVisible()
  await expect(location).toHaveCount(0)
  // The booking is still pending: the business doesn't see it, and it keeps nobody from switching the module off.
  const list = await (await page.request.get('/api/packages/appointments/appointments?all=true')).json() as { name: string }[]
  expect(list.filter(item => item.name === name)).toEqual([])
})
