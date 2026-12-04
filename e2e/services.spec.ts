import { expect, test } from '@playwright/test'

/*
 * Services (batch BK1): an admin adds one with its length and price on the Services tab, the booking form then gets
 * it with the free times, which follow its length, and a booking needs it; removed again, unused, it is deleted. (A
 * booking waits for its visitor's confirmation by email, which can't be followed here; archiving a service on bookings
 * is in test/server/services.test.ts.) Leaves no service behind, so the other tests book as before.
 */
test('adds a service with its length and price, which the free times follow and bookings need, and removes it again', async ({ page }) => {
  expect((await page.request.put('/api/packages/catalog/appointments/enabled', { data: { enabled: true } })).ok()).toBe(true)
  await page.goto('/modules/appointments/appointments')
  await page.getByRole('tab', { name: 'Services' }).click()
  await expect(page.getByText('No services: every appointment takes the length set under Opening hours.')).toBeVisible()
  const form = page.getByTestId('appointment-service-form')
  await form.getByLabel('Name').fill('Grote beurt')
  await form.getByLabel('Length in minutes').fill('90')
  await form.getByLabel('Price').fill('109.00')
  await page.getByRole('button', { name: 'Add service' }).click()
  await expect(page.getByText('Service added').first()).toBeVisible()
  const service = page.getByTestId('appointment-service').filter({ hasText: 'Grote beurt' })
  await expect(service).toContainText('90 min')
  await expect(service).toContainText('109.00')

  // The booking form gets it, and its free times are 90 minutes long.
  const answer = await (await page.request.get('/api/v1/account/appointments/slots?offset=1&days=7&locale=en')).json() as { services: { id: string, label: string }[], serviceId: string, slots: { start: string, end: string }[] }
  expect(answer.services).toEqual([expect.objectContaining({ label: expect.stringMatching(/^Grote beurt \(90 min, €\s?109\.00\)$/) })])
  expect(answer.serviceId).toBe(answer.services[0]!.id)
  expect(Date.parse(answer.slots[0]!.end) - Date.parse(answer.slots[0]!.start)).toBe(90 * 60_000)
  const without = await page.request.post('/api/v1/account/appointments/book', { data: { start: answer.slots[0]!.start, fullName: `Fenna ${Date.now()}`, email: 'fenna@example.test', elapsedMs: 9000 } })
  expect(without.status()).toBe(422)

  await page.getByRole('button', { name: 'Remove the service Grote beurt' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByText('Service removed').first()).toBeVisible()
  await expect(service).toHaveCount(0)
})
