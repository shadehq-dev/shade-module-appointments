import { expect, test } from '@playwright/test'
import { setUpEmail } from '@shadestack/e2e/helpers'

test('sets opening hours, and sees and cancels a booking', async ({ page }) => {
  // Email must be set up before the module can be switched on.
  await setUpEmail(page.request)
  expect((await page.request.put('/api/packages/catalog/appointments/enabled', { data: { enabled: true } })).ok()).toBe(true)

  // A setting never saved shows its default (UI review 5e): the reminder a day before.
  await page.goto('/modules')
  await page.getByTestId('plugin-appointments').getByRole('link', { name: /Settings/ }).click()
  await expect(page.getByTestId('module-settings-form').getByLabel('Reminder', { exact: false })).toHaveValue('24')

  await page.goto('/modules/appointments/appointments')
  await page.getByRole('tab', { name: 'Opening hours' }).click()
  const editor = page.getByTestId('opening-hours-field')
  // Open every day, default 09:00–17:00.
  for (let day = 0; day < 7; day++) {
    const row = editor.getByTestId(`opening-hours-day-${day}`)
    if (await row.locator('input[type="time"]').count() === 0) await row.getByRole('button', { name: /Add opening hours/ }).click()
  }
  await expect(editor.getByLabel('Monday opens')).toHaveValue('09:00')
  // In the site's time zone, set under Settings (decision 2 of section 5).
  await expect(editor.getByTestId('opening-hours-time-zone')).toContainText('Europe/Amsterdam')
  // Closed every first Monday of the month from 2099 on: an exception that recurs.
  await editor.getByLabel('Date', { exact: true }).fill('2099-01-05')
  await editor.getByRole('button', { name: 'Add a date' }).click()
  await expect(editor.getByTestId('opening-hours-exception-0')).toContainText('2099-01-05')
  await page.getByTestId('appointments-booking-rules').getByLabel('Book at least … minutes ahead').fill('0')
  await page.getByRole('button', { name: 'Save opening hours' }).click()
  await expect(page.getByText('Opening hours saved').first()).toBeVisible()

  // A visitor books the first free time (the public route the site's booking form uses): it waits for the visitor to
  // confirm it with the link in their email (security review S5), and the business sees nothing of it until then.
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  const later = new Date(Date.now() + 8 * 86_400_000).toISOString().slice(0, 10)
  const { slots } = await (await page.request.get(`/api/v1/account/appointments/slots?from=${tomorrow}&to=${later}`)).json() as { slots: { start: string }[] }
  const pending = `Ann ${Date.now()}`
  const booked = await page.request.post('/api/v1/account/appointments/book', { data: { start: slots[0]!.start, fullName: pending, email: 'ann@example.test', elapsedMs: 9000 } })
  expect(booked.ok()).toBe(true)
  const listed = await (await page.request.get('/api/packages/appointments/appointments?all=true')).json() as { name: string }[]
  expect(listed.filter(appointment => appointment.name === pending)).toEqual([])

  // A confirmed appointment (its link can't be followed here): the list and the cancel as the API answers them.
  const name = 'Bea Bevestigd'
  const confirmed = { id: '00000000-0000-4000-8000-0000000000a1', location: null, start: slots[0]!.start, end: new Date(Date.parse(slots[0]!.start) + 1_800_000).toISOString(), name, email: 'bea@example.test', phone: '', note: '', status: 'confirmed', consent: null, createdAt: new Date().toISOString() }
  let canceled = false
  await page.route(/\/api\/plugins\/appointments\/appointments(\?.*)?$/, route => route.fulfill({ json: !canceled ? [confirmed] : new URL(route.request().url()).searchParams.get('all') ? [{ ...confirmed, status: 'canceled' }] : [] }))
  await page.route(`**/api/packages/appointments/appointments/${confirmed.id}/cancel`, (route) => {
    canceled = true
    return route.fulfill({ json: { ...confirmed, status: 'canceled' } })
  })
  await page.getByRole('tab', { name: 'Upcoming' }).click()
  await page.reload()
  const row = page.getByTestId('appointment').filter({ hasText: name })
  await expect(row).toBeVisible()
  // Opened beside the list: what the visitor gave.
  await row.getByRole('button', { name: new RegExp(`^Open the appointment of ${name}, `) }).click()
  await expect(page.getByTestId('appointment-detail')).toContainText('bea@example.test')
  await page.keyboard.press('Escape')
  // Each Cancel button is named for its appointment, so a screen reader tells them apart.
  await page.getByRole('button', { name: new RegExp(`^Cancel the appointment of ${name}, `) }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel appointment' }).click()
  await expect(page.getByText('Appointment canceled').first()).toBeVisible()
  await expect(row).toHaveCount(0)

  // Canceled appointments can be shown, marked as such, without a cancel button.
  await page.getByRole('switch', { name: 'Show cancelled appointments' }).click()
  await expect(row).toBeVisible()
  await expect(row.getByText('Cancelled', { exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
})

test('shows the appointments of today and tomorrow in the sidebar, and refuses overlapping hours', async ({ page }) => {
  // The module is on from the test above. Confirmed appointments soon (a booking counts once its visitor confirmed it,
  // which can't be done here): the count as the API answers it.
  expect((await page.request.get('/api/packages/appointments/appointments/soon-count')).ok()).toBe(true)
  await page.route('**/api/packages/appointments/appointments/soon-count', route => route.fulfill({ json: { count: 7 } }))
  await page.goto('/modules/appointments/appointments')
  await expect(page.getByRole('link', { name: /^Appointments/ }).first()).toContainText('7')

  // Two periods on one day that overlap are refused, with the reason.
  const refused = await page.request.put('/api/packages/appointments/opening-hours', { data: { rules: { week: [[{ from: '09:00', to: '12:00' }, { from: '11:00', to: '13:00' }], [], [], [], [], [], []] }, booking: {} } })
  expect(refused.status()).toBe(422)
  expect(JSON.stringify(await refused.json())).toContain('Periods on one day may not overlap')

})

test('a list that could not be loaded says so, instead of "no appointments", and loads again on retry', async ({ page }) => {
  await setUpEmail(page.request)
  expect((await page.request.put('/api/packages/catalog/appointments/enabled', { data: { enabled: true } })).ok()).toBe(true)
  const failed = { status: 500, json: { error: { code: 'INTERNAL', message: 'Something went wrong' } } }
  const alert = page.getByRole('alert').filter({ hasText: 'This could not be loaded.' })
  let fail = true
  await page.route('**/api/packages/appointments/appointments?*', route => (fail ? route.fulfill(failed) : route.fallback()))
  await page.route('**/api/packages/appointments/appointments', route => (fail ? route.fulfill(failed) : route.fallback()))
  await page.route('**/api/packages/appointments/opening-hours', route => (fail ? route.fulfill(failed) : route.fallback()))
  await page.route('**/api/packages/appointments/locations', route => (fail ? route.fulfill(failed) : route.fallback()))

  await page.goto('/modules/appointments/appointments')
  await expect(alert).toBeVisible()
  await expect(page.getByText('No appointments')).toHaveCount(0)
  await page.getByRole('tab', { name: 'Opening hours' }).click()
  await expect(alert).toBeVisible()
  await expect(page.getByTestId('opening-hours-field')).toHaveCount(0)
  await page.getByRole('tab', { name: 'Locations' }).click()
  await expect(alert).toBeVisible()
  await expect(page.getByTestId('appointment-location')).toHaveCount(0)

  fail = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(alert).toHaveCount(0)
  await page.getByRole('tab', { name: 'Opening hours' }).click()
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByTestId('opening-hours-field')).toBeVisible()
})

test('offers no Cancel button for an appointment that has started', async ({ page }) => {
  await setUpEmail(page.request)
  expect((await page.request.put('/api/packages/catalog/appointments/enabled', { data: { enabled: true } })).ok()).toBe(true)
  const appointment = (id: string, name: string, offsetMs: number) => ({
    id, location: null, start: new Date(Date.now() + offsetMs).toISOString(), end: new Date(Date.now() + offsetMs + 1800_000).toISOString(),
    name, email: 'x@example.test', phone: '', note: '', status: 'confirmed', consent: null, createdAt: new Date().toISOString()
  })
  const list = [appointment('00000000-0000-4000-8000-000000000001', 'Early Erik', -3600_000), appointment('00000000-0000-4000-8000-000000000002', 'Later Lotte', 3600_000)]
  await page.route(/\/api\/plugins\/appointments\/appointments(\?.*)?$/, route => route.fulfill({ json: list }))
  await page.goto('/modules/appointments/appointments')
  await expect(page.getByTestId('appointment')).toHaveCount(2)
  await expect(page.getByTestId('appointment').filter({ hasText: 'Early Erik' }).getByRole('button', { name: 'Cancel' })).toHaveCount(0)
  await expect(page.getByTestId('appointment').filter({ hasText: 'Later Lotte' }).getByRole('button', { name: 'Cancel' })).toHaveCount(1)
})

test('refuses opening hours saved on a screen loaded before someone else saved them, and reloads them (the concurrency pass)', async ({ page }) => {
  await setUpEmail(page.request)
  expect((await page.request.put('/api/packages/catalog/appointments/enabled', { data: { enabled: true } })).ok()).toBe(true)
  await page.goto('/modules/appointments/appointments')
  await page.getByRole('tab', { name: 'Opening hours' }).click()
  const editor = page.getByTestId('opening-hours-field')
  await expect(editor).toBeVisible()

  // Meanwhile another admin closes a day, from the hours as they are.
  interface Hours { rules: { week: unknown[], exceptions: { date: string, note: string }[] }, rulesUpdatedAt: string | null, booking: Record<string, number>, bookingUpdatedAt: string }
  const save = (hours: Hours, exceptions: unknown[]) => page.request.put('/api/packages/appointments/opening-hours', { data: { rules: { ...hours.rules, exceptions, baseUpdatedAt: hours.rulesUpdatedAt }, booking: { ...hours.booking, baseUpdatedAt: hours.bookingUpdatedAt } } })
  const hours = await (await page.request.get('/api/packages/appointments/opening-hours')).json() as Hours
  const closed = [...hours.rules.exceptions.filter(day => day.date !== '2099-12-24'), { kind: 'closed', date: '2099-12-24', note: 'Kerstavond' }]
  expect((await save(hours, closed)).ok()).toBe(true)

  try {
    await page.getByTestId('appointments-booking-rules').getByLabel('Book at least … minutes ahead').fill('15')
    await page.getByRole('button', { name: 'Save opening hours' }).click()
    const changed = page.getByTestId('appointments-hours-changed')
    await expect(changed).toContainText('Someone else changed the opening hours meanwhile')
    await changed.getByRole('button', { name: 'Reload the opening hours' }).click()
    await expect(changed).toHaveCount(0)
    // Their closed day is there, and nothing of this screen's was saved.
    await expect(editor.getByLabel('Why, on 2099-12-24')).toHaveValue('Kerstavond')
  } finally {
    const now = await (await page.request.get('/api/packages/appointments/opening-hours')).json() as Hours
    await save(now, now.rules.exceptions.filter(day => day.date !== '2099-12-24'))
  }
})
