# @shadestack/appointments-client

The appointments plugin's visitor routes for any frontend, without the website plugin: a typed function per route and
framework-free stores for a booking form, a visitor's own appointments and their reminders. It holds no server code,
no Zod and no framework; it needs `@shadestack/client` (a peer) and nothing else.

```
pnpm add @shadestack/appointments-client @shadestack/client
```

## Versions

Released from this repository with the plugin, at the plugin's version: `@shadestack/appointments-client@0.1.x` fits
the appointments plugin `0.1.x`.

## What it has

- Route functions, each a typed call of `callAccountRoute` (`/api/v1/account/appointments/*`) taking the route's input
  and `{ baseUrl, fetch, headers, signal }`: `listSlots(query)`, `book(input)`, `joinWaitlist(input)`,
  `listMyAppointments()`, `cancelMyAppointment(id)`, `getMyReminders()`, `setMyReminders(methods)`. A refusal throws
  `ShadeApiError` (from `@shadestack/client`) with its status, code, key and issues.
- `createBooking({ days, locale, serviceId, locationId, live })`: `load`, `earlier`, `later`, `chooseService`,
  `chooseLocation`, `choose(start)`, `formOpened`, `book(details)`, `joinWaitlist(details)`, `refresh`, `close`.
  The full times are in `data.slots.full` (each with its day); `choose` one and `joinWaitlist(details)` puts the
  visitor in line for it. `book` sends SHADE's spam fields (`elapsedMs` since the store was made or `formOpened()`, the `website` honeypot as
  given) and, with `consent: true`, the consent text `GET /slots` gave. `live` opens the socket `/slots/live` in the
  browser on the first `load` and reads the times again on each `slot` message.
- `createMyAppointments()`: `load`, `cancel(id)`.
- `createReminderChoice()`: `load`, `choose(methods)`.
- `locales/en.json` and `locales/nl.json`: the words for the error keys a visitor can meet
  (`appointments.errors.timeTaken`, `cannotBook`, `fullyBooked`, `timeFree`), as the admin has them.

Each store is `{ store, ...actions }`, made per use (never at module level: one visitor's state would reach another's
page on a server). `store` follows `@shadestack/client/store`'s contract: `subscribe` tells a new listener at once,
`getSnapshot` gives the same object until it changes, and the state `{ status, data, error }` is replaced, never
changed in place. A failed action rejects and also sets `error` (`status`, `code`, `key`, `message`, and `fields`: the
refused fields' messages by field). On a server nothing opens: no socket, no storage. Nothing is kept in the browser:
a time is held only once the visitor confirms it with the link in their email.

## Tests

- `client/test/` (unit, `pnpm test` here): the route functions' addresses and bodies; the stores against a fake
  `fetch` and socket (state transitions, paging, the newest answer winning, spam fields, a refusal's key and fields,
  the times read again after a taken time, the socket only in a browser and only with `live`).
- `test/contract/client-routes.test.ts` in the plugin (Postgres): the stores and route functions against the plugin's real
  route handlers and declared answers: booking, the waitlist, a taken time, the spam check, a visitor's own
  appointments and reminders.
- `test/contract/client-types.test.ts` in the plugin (`pnpm typecheck`): each answer type equals the route's declared answer
  schema, and each input names exactly the fields the route takes.
- `test/contract/client-locales.test.ts` in the plugin: the error texts are the admin's.
