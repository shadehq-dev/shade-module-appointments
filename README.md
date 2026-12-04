<picture><source media="(prefers-color-scheme: dark)" srcset=".github/brand/shade-logo-white.svg"><img src=".github/brand/shade-logo-ink.svg" alt="SHADE" height="40"></picture>

# Appointments

A SHADE module (`appointments`): visitors book a free time on the website, the business keeps its opening hours and
sees the bookings in the admin, with confirmation emails. Built on SHADE's time rules and holds (decision 0002). It uses
SHADE only through `@shadestack/module-sdk`, and works with SHADE `^0.1.0`.

## Working on it
In the SHADE workspace (`shade-workspace`, with this repository at `modules/appointments`), SHADE's `.env` lists it:

```
SHADE_DEV_MODULES=../modules/appointments
```

`pnpm dev` in the workspace then loads it as if it were installed: its routes, tables, admin page, texts and its
booking block (in `astro dev` too). Switch it on under *Modules* in the admin.

```
pnpm test        # its tests, its texts in both languages included (the service tests need SHADE_TEST_DATABASE_URL)
pnpm typecheck
pnpm db:generate # a migration after changing server/appointments.sql.ts
pnpm test:e2e    # its admin in a browser: SHADE's test instance with this plugin installed as a package
pnpm test:site   # its booking block on SHADE's built site (content from e2e/site-seed.ts)
```

The browser tests need SHADE built first (`pnpm --dir ../../shade build`, or `pnpm build` in `shade/apps/admin`
and `shade/apps/api`), Postgres (`SHADE_TEST_DATABASE_URL`) and Redis (SHADE's test Redis, which starts on its own while Docker runs; or `E2E_REDIS_URL`). Its Dutch block labels and error messages are in
`admin/locales/labels.nl.json` and `errors.nl.json`, next to its admin texts.

## Releasing it
```
pnpm package                                           # dist/appointments-<version>.shade-module.json
pnpm exec shade-module sign dist/appointments-<version>.shade-module.json --name <key name> --key <private key file>
```

An instance installs the signed package on its Modules screen when it trusts the key (`SHADE_TRUSTED_MODULE_KEYS`).
Anyone can build this module from its source and sign it with a key of their own; an instance trusts the keys its operator sets in `SHADE_TRUSTED_MODULE_KEYS`, or an admin approves the package.
The private key never goes in this repository. Raise `version` in `module.ts` and `package.json` for every release,
and in `client/package.json` with a section in `client/CHANGELOG.md`: pushing the tag `v<version>` publishes the
client package for frontends to npm, with provenance (`.github/workflows/release.yml`).

See *Writing a module* in the SHADE docs, and *Appointments* for what it does.

## Code and tests

Keep this section true in the same pull request as the code it describes.

What [Appointments (module)](https://docs.shadehq.dev/guide/modules/appointments) in the docs is made of in the code, and its tests.

### Code

- Paths are from this repository's root.
  - `locales/<language>.json`: everything a visitor reads, in the files the server code (`messages`: `notify.…`, `links.…`) and the starters (`starters.…`) take their texts from; a new language is one more file here, no code.
  - `admin/locales/`: its admin texts, and `errors.nl.json` with the Dutch of its error
    messages.
  - `module.ts`: manifest (`capabilities: { http, email, notify, accounts, personalData, adminPlaces, subscribe }`, with `accounts`
    optional, setting `recipients`, table, routes, admin page and sidebar, permissions, guards). Its personal data
    source hands over every stored field of a person's appointments: the location's name, the language, `canceledAt`
    and the IP hash too, found and erased by contact. A booking refers to the visitor's contact (SHADE decision 0002
    point 24, `contactReference`, migration `0001_contacts.sql`), found or added on booking; the confirm link confirms
    the contact (`confirmContact`); a signed-in account's own are `ownedByContact`. The People screen's panel
    `appointments` (`admin/ContactAppointments.vue`, `GET /api/packages/appointments/contacts/:id/appointments`,
    `appointments.read`) lists a contact's latest 20. Guests book with account
    accounts off; the host routes and a visitor's own (`/my/*`, `server/routes.ts`) answer only while `accounts` is on, which SHADE's route
    controller checks before the handler runs. SHADE's time rules and holds are business parts: no capability.
  - `server/calendar.ts` (batch E1, decision 0002 point 22: what SHADE's calendars did): the opening hours are SHADE's
    time rules, the business's (`default`) and a location's own (`location:<id>`), which falls back to the business's
    (`rulesFor`); the booking rules (`BookingRules`: slot length, places, buffer, notice, days ahead) are the table
    `appointments_calendar`, one row per location with the same fallback (`calendarOf(ctx, locationId)`,
    `saveBookingRules`, `deleteBookingRules`; Dimitri, 18 November 2026); `freeSlots` cuts the opening hours into slots
    and counts what SHADE's holds hold on the location's resource (`resourceOf`: `calendar:location:<id>`, or
    `calendar:default` without locations; `heldRanges`, one read); `slotAt` checks a time is a bookable slot; `takeSlot` holds it (capacity and buffer under the holds' lock)
    and confirms the hold at once (CONFLICT `appointments.errors.cannotBook` / `fullyBooked`); `freeSlot` releases it.
    Each location has its own places. Saving a location's tab gives it its own hours and rules; `useBusinessHours`
    takes both away again. With services (batch BK1) the slot length is the grid times start on, and an appointment
    takes its service's length (`minutes` on `freeSlots`, `slotAt` and `takeSlot`; a time ends within the same opening
    period); one hold covers its whole length, with the location's buffer. A time counts the places most in use at one
    moment of it (SHADE's `peakHeld` over `heldRanges`, as `hold` counts): with 2 places a 90-minute appointment fits
    where two 30-minute ones follow each other inside it.
  - `server/services.ts` (batch BK1): the services visitors book, each with its own length (5 to 480 minutes, in steps
    of 5) and, when the business shows one, its price (SHADE's `Money`, VAT included, in euros, the currency kept per
    row: the business has no currency setting). Every service is offered at every location. `offeredServices` (not
    archived, in the business's order), `chosenService` (VALIDATION on `serviceId`), `listServices`, `createService`,
    `updateService` (also `archived: false`, putting one back), `removeService` (deleted when no booking names it,
    archived otherwise) and `moveService` (one place up or down). A booking keeps its service and its price as it was
    booked (`serviceColumns`, the service locked `for key share` until it is stored); a move keeps its length. Without
    services the module books as before: one length, the slot length, and no service question.
  - `shared/actions.ts`: `APPOINTMENTS_ACTIONS`, the permission names.
  - `shared/schema.ts`: `Appointment` (with `service` and the `price` booked at), `Location`, `LocationInput`, `Service`,
    `ServiceInput`, `ServiceChange`, `MoveServiceInput`, `MoneyAmount`, `BookInput` (`fullName`, `serviceId`,
    `locationId`: a form's controls can't be called `name` or `location`), `SlotsQuery` (`serviceId`), `ListAppointmentsQuery`,
    `HostMemberInput` (`locationId`), `HostCancelInput`, `MyCancelInput`, `HostLocation`, and what the routes the
    starters call say they answer (SHADE decision 0015): `SlotsAnswer`, `HostLocationsAnswer`, `HostAppointmentsAnswer`,
    `MyAppointmentsAnswer`.
  - `server/sockets.ts`: the public socket `/slots/live` (`slotsSocket`, topic `slots`, one message type `refresh`, answered `refreshed`) and
    `announceSlot`, which tells its listeners a time was taken or freed (from confirming and both ways of cancelling, within their
    transaction; a courtesy that never stops a booking, a failure recorded in SHADE's error log as a warning, scope `live free times`).
    Tests: `test/server/sockets.test.ts`, `test/server/service.test.ts`.
  - `server/starters.ts`: the Booking, Host, My appointments and Free times, live starter components as data (`STARTERS`,
    `appointments-booking`, `appointments-host`, `appointments-my-appointments`, for the account page, and `appointments-free-times`, which listens to the socket), given to the website editor with `contributes: { website: { starters } }` (SHADE decision
    0012): client islands that call the routes below and keep what they answer, their texts keys in `locales/` (`t('starters.…')`), their
    own styles from the theme's variables, Booking's card look a class (`appointments-booking-card`). Their formulas are
    written as expression trees, built with the website module's SDK (`@shadestack/module-website/sdk`, an optional
    peer it bundles: without the website module installed the starters are simply not registered, and bookings still
    work; SHADE decision website:0001 point 13) and checked in `test/server/starters.test.ts` with its `checkComponent`
    (`@shadestack/module-website/sdk/testing`).
  - `module.ts` also declares account roles in `accounts.roles` (SHADE decision 0009): `host` per `locations` (can
    `bookings.read`, `bookings.manage`) and `manager` (includes `host`, can `host.assign`, can give `host`).
  - Confirm by email (security review S5): `book` stores a booking from the site as `pending` (no hold,
    `hold_id` empty; refused with CONFLICT `appointments.errors.timeTaken` when the time is not free now) and
    emails the visitor a confirm link (`notifyPending`: when, the site's name and the link, nothing the visitor typed).
    The link is SHADE's signed link (decision 0002 point 21.8, batch EB3): `issueLink` with the purpose
    `appointment-confirm`, the appointment as its subject, the contact it is sent to, one use and a day's life; SHADE
    keeps only its keyed hash, checks it, and following it confirms the contact (decision 0002 point 24.3).
    `confirmOwnAppointment` gets what SHADE opened (`OpenedLink`: the appointment's id, the uses left, `use`), then
    takes the time with `takeSlot` (the holds' lock) and confirms, audits (`appointments.confirm`) and plans the reminder in one transaction, holding the
    location (`for key share`, concurrency pass A2); then the visitor's confirmation with the cancel link and the
    business's notification go out, with the cancel and reschedule links. A time taken meanwhile, or one that has started, is `gone`; a link older than
    `CONFIRM_WITHIN_MS` (an hour) is `expired`: the visitor books again. Pending bookings are left out of every list,
    count, cancel and reminder, and the retention kind `appointments` deletes them an hour after they were made (the
    retention job runs hourly).
  - The visitor's links (`server/links.ts`, the manifest part `links`): the purposes `appointment-confirm`,
    `appointment-cancel` and `appointment-reschedule`, each a `view` (looking, `{ look: true }`) and a `redeem` (the
    button), answering SHADE's `LinkView` with this module's words in the language booked in, never HTML. SHADE serves
    them on its own link page (`/api/v1/account/links`) or the frontend's links page (Settings, Other frontends).
  - Reschedule (moved here from BK3): `rescheduleOwnAppointment` offers the free times of the next 14 days (60 at most,
    the current one left out, at its own location's hours) as the link's one choice; pressing the button takes the new
    time under the holds' lock (`takeSlot`, CONFLICT → `gone`, the link still works), frees the old one, uses the link (one move per link)
    and plans the reminder again in one transaction, audited `appointments.reschedule-own`; then the visitor gets the
    confirmation of the new time with new links and the `.ics` (the same UID, a higher SEQUENCE: seconds since 2026),
    and the business hears what moved where (`notifyRescheduled`).
  - The waitlist (batch E1, SHADE's holds, decision 0002 point 21.5): `POST /api/v1/account/appointments/waitlist`
    (`joinWaitlist`, the booking form's fields, protected as booking is) puts a visitor in line for a time of the
    location that is full (CONFLICT `appointments.errors.timeFree` when it is free): a `waiting` row with its claim
    (`claim_id`, holder `contact:<id>`), nothing emailed. When room comes free, SHADE's `holds.hold.freed` reaches the
    manifest part `on` (`offerFreedTime`): `offerNext` holds the time for the first in line for *Offer a freed time
    for* (`offerMinutes`, 30 by default) and the visitor is emailed an `appointment-accept` link (`notifyOffered`, no
    text they typed). `acceptOwnOffer` confirms the offer's hold and books the appointment with its reminder in one
    transaction (`gone` when the offer lapsed), then the confirmation and the business's notification go out. A lapsed
    offer frees the time again, so the next in line is offered it. With services a visitor waits for their service's
    length, and SHADE lines up only claims of the very same range: each range waited for that overlaps the freed time
    (with the buffer) is offered in turn, the one whose first visitor waits longest first (batch BK1). The Booking
    starter asks for a service first when there are any; Free times, live shows the first service's. Waiting rows are in no list or count; the
    retention kind deletes them once their time has started; erasing a person withdraws their claims. The admin's
    waitlist screens and a site starter button are BK3's. `GET /slots` lists the full times apart (`full`, from
    `bookableTimes` in `server/calendar.ts`), so a page can offer them to wait for.
  - `server/service.ts`: `listSlots` (with `locationId`: that location's hours; with `serviceId`: that service's
    length, the first service's without; it answers the services with their price and a `label` in the page's
    language), `book`, `joinWaitlist`, `offerFreedTime`, `acceptOwnOffer`, `confirmOwnAppointment`, `listAppointments`, `cancelAppointment`, `getOpeningHours`,
    `updateOpeningHours`, `useBusinessHours`, `upcomingCount`, `recipientsOf`; locations: `listLocations`,
    `createLocation`, `deleteLocation`; host on the site: `hostLocations` (from `request.account.roles`),
    `hostAppointments` and `hostCancel` (`inScope`), `changeHost` (`assignAccountRole`); a visitor's own on the site:
    `myAppointments` and `myCancel`, the appointments booked with the account's verified address, as a guest too.
  - `server/notify.ts`: `notifyPending`, `notifyBooked`, `notifyCanceled`, `reminderMessage`, `logEmailFailure` (a failed
    email logged with the appointment's id and the kind of error, never the error's text, which names the recipient).
  - `server/ics.ts` (BK5): the appointment as an iCalendar file (RFC 5545), written by hand: `PUBLISH` with the
    visitor's confirmation, `CANCEL` (same UID, `SEQUENCE:1`, the visitor as attendee) with their cancellation. The UID
    is the appointment's id; times in UTC, so no VTIMEZONE; text escaped, lines folded at 75 octets, CRLF. Only when,
    where (the site's name and the location's) and the business as organiser (the first recipient), never the
    visitor's name, note or cancel link. `calendarAttachment` in `notify.ts` makes it an email attachment.
  - The visitor's confirmation is an email an admin may edit (`server/email-templates.ts`, manifest `emailTemplates`, SHADE decision 0013 point 25: `appointments.booking-confirmation`, English and Dutch); `notifyBooked` writes it with `composeModuleEmail` and always attaches the `.ics` (the cancel paragraph is filled in as text).
  - Reminders: `confirmOwnAppointment` plans one with SHADE's `notify` in the confirmation's transaction (key `reminder:<appointment id>`,
    at the start minus the `reminderHours` setting, 24 by default; none at 0 or when that time has passed), and every
    cancel calls it off with `cancelNotification` in its transaction. `replanReminders` plans the reminders still
    waiting again (taken back with `cancelNotification`, planned with `notify` under the same key; at 0 only taken
    back; one whose new time has passed goes at once; one already sent is never sent again): after `reminderHours`
    changed (the event `packages.module.settings-changed`, heard in `on` with the `subscribe` capability) and after a location was removed (its appointments' reminders no
    longer name it; locations cannot be renamed). Capability `notify: { methods: ['email'] }`
    (Notify). SHADE decides a reminder's notification methods when it goes (decision 0002 point 9.6): the ones the visitor chose
    on their account, email while they chose nothing, falling back to email when a chosen one can't take it. A
    signed-in visitor sees and chooses them through `/my/reminders` (`notifyChoices`, `chooseNotificationMethods`: only
    their own, among the notification methods this module declares; email is the only one so far).
  - `server/appointments.sql.ts`, `migrations/0000_appointments.sql` (one baseline since 17 November 2026): the tables.
  - `admin/AppointmentsPage.vue`, `admin/locales/{en,nl}.json`.
- API routes (`server/routes.ts`; admin routes use the session or a token, module off = 404):

| Method and path | Auth | Service |
|---|---|---|
| `GET /api/v1/account/appointments/slots?from&to` or `?offset&days` | public, 120 / 10 min / IP | `listSlots` (`locale`: the page's language; `serviceId`) → `SlotsAnswer`: `{ timeZone, from, to, lastDate, slots, days, full, earlier, later, locations, services, serviceId, requireConsent, consentText }` (`full`: the bookable times that are full, each with its day, for the waitlist) |
| `POST /api/v1/account/appointments/book` | public, 5 / 10 min / IP | `book` → `{ ok: true }`: a pending booking and an email with its confirm link |
| `GET /api/v1/account/appointments/host/locations` | visitor | `hostLocations` → `{ locations: [{ id, name, manage, assign }], assignable }` |
| `GET /api/v1/account/appointments/host/appointments` | visitor, `bookings.read` | `hostAppointments` → `{ appointments }`, each with its location's name, `canceled` and whether they may `cancel` it (not once it has started) |
| `POST /api/v1/account/appointments/host/cancel` (`{ id }`, was `/host/appointments/:id/cancel`) | visitor, `bookings.manage`, 30 / min | `hostCancel` → `{ ok: true }` |
| `POST /api/v1/account/appointments/host/members` | visitor, `host.assign`, 20 / min | `changeHost` → `{ ok: true }` |
| `GET /api/v1/account/appointments/my/reminders` | visitor | `notifyChoices` → `{ methods }`: each notification method the reminders can take (`name`, `chosen`, `ready`) |
| `PUT /api/v1/account/appointments/my/reminders` | visitor | `chooseNotificationMethods` with `{ methods }`, the visitor's own choice (rate limited 10 per 10 minutes) → `{ methods }` |
| `GET /api/v1/account/appointments/my/appointments` | visitor | `myAppointments` → `{ appointments }`, those booked with the account's address from today, each with its location's name, `canceled` and whether they may `cancel` it |
| `POST /api/v1/account/appointments/my/cancel` (`{ id }`) | visitor, 10 / 10 min | `myCancel` → `{ ok: true }`; the visitor and the business are emailed, as with the cancel link |
| `GET /api/packages/appointments/locations` | `appointments.read` | `listLocations` |
| `POST /api/packages/appointments/locations` | `appointments.manage` | `createLocation` |
| `DELETE /api/packages/appointments/locations/:id` | `appointments.manage` | `deleteLocation` |
| `GET /api/packages/appointments/appointments?all` | `appointments.read` | `listAppointments` |
| `GET /api/packages/appointments/appointments/soon-count` | `appointments.read` | `soonCount` → `{ count }`: confirmed ones until the end of tomorrow (the sidebar badge, the dashboard module) |
| `POST /api/packages/appointments/appointments/:id/cancel` | `appointments.manage` | `cancelAppointment` (CONFLICT once it has started) |
| `GET /api/packages/appointments/services` | `appointments.read` | `listServices`: every service, the archived ones last |
| `POST /api/packages/appointments/services` | `appointments.manage` | `createService` with `{ name, description, minutes, price }`, last in the list |
| `PATCH /api/packages/appointments/services/:id` | `appointments.manage` | `updateService`: any of those, or `{ archived: false }` to put it back |
| `DELETE /api/packages/appointments/services/:id` | `appointments.manage` | `removeService` → `{ archived }`: deleted, or archived when bookings name it |
| `POST /api/packages/appointments/services/:id/move` | `appointments.manage` | `moveService` with `{ direction: 'up' \| 'down' }` → the list |
| `GET /api/packages/appointments/opening-hours?locationId` | `appointments.read` | `getOpeningHours`: the business's or a location's opening hours (`own` false: it follows the business's), the booking rules, each with its `updatedAt` |
| `PUT /api/packages/appointments/opening-hours?locationId` | `appointments.manage` | `updateOpeningHours`: `{ rules, booking }` in one transaction (SHADE's `saveTimeRules` and `saveBookingRules`; each with `baseUpdatedAt`, a half saved since is not overwritten: CONFLICT, which the Opening hours tab shows with a reload) |
| `DELETE /api/packages/appointments/opening-hours?locationId` | `appointments.manage` | `useBusinessHours`: the location follows the business's hours again |

- Table `appointments_locations`: `id`, `name`, `created_at`; the scope of the host and manager groups.
- Table `appointments_services` (migration `0004_services.sql`, batch BK1): `id`, `name`, `description`,
  `duration_minutes` (5 to 480, in steps of 5), `price_amount` (minor units, VAT included; null: no price shown),
  `price_currency` (`EUR`), `position`, `archived_at`, `created_at`, `updated_at`.
- Table `appointments_calendar` (migration `0002_calendar_holds_waitlist.sql`): `key` (`default`), `slot_minutes`,
  `capacity`, `buffer_minutes`, `notice_minutes`, `days_ahead` (checked in their ranges), `updated_at`.
- Table `appointments_bookings`: `id`, `hold_id` (SHADE's hold on the time; empty only while `pending` or `waiting`,
  a database check; `booking_id` went in `0003_booking_id_goes.sql`), `claim_id` (its waitlist claim), `location_id`
  (on delete set null), `service_id` (on delete set null), `price_amount` and `price_currency` (the price booked at,
  both or neither, a database check), `starts_at`,
  `ends_at`, `name`, `email`, `phone`, `note`, `locale`, `status` (`pending`/`waiting`/`confirmed`/`canceled`), `ip_hash`,
  `created_at`, `canceled_at`; index on `starts_at`. The time itself is SHADE's hold, the opening hours SHADE's
  time rules (`time_rules`).
- Audit actions: `appointments.book`, `appointments.confirm`, `appointments.manage`, `appointments.host-cancel`, `appointments.cancel-own` (the cancel link, and a visitor on the
  site, with their account's id in `meta.account`) (SHADE audits the groups as
  `accounts.roles`); saving the Opening hours tab is audited `appointments.manage` (target `appointment-hours`), with
  SHADE's `time-rules.update` for the hours; a change on the Services tab `appointments.manage` (target
  `appointment-service`); `appointments.waitlist` when a visitor joins one. See [Audit](https://docs.shadehq.dev/guide/accounts-and-security/audit).
- No events are emitted.

- `client/`: `@shadestack/appointments-client`, booking for frontends without the website module (SHADE decision 0016
  point 3): typed functions for the visitor routes (`src/routes.ts`, the JSON types in `src/types.ts`), the stores
  `createBooking`, `createMyAppointments` and `createReminderChoice`, and the visitor error texts (`locales/`). A
  package of its own in the workspace (`modules/*/client`), with its peer `@shadestack/client` and nothing else at run
  time, released with the module at its version (`.github/workflows/release.yml`, the workspace's
  `pnpm release:client modules/appointments`). It imports nothing of the module; its README is the contract.

### Tests

- `modules/appointments/test/contract/` (the client package against the routes): `client-routes.test.ts` (Postgres)
  runs the client's stores and route functions on the real route handlers, served as SHADE's account API serves them
  (the declared answer, SHADE's error bodies, 401 for nobody signed in): a booking confirmed, the waitlist of the time
  then taken, a taken time refused with its key, a post too fast dropped by the spam check, a visitor's own
  appointments cancelled and their reminders chosen; `client-types.test.ts` (in `pnpm typecheck`) holds the client's
  types to `z.output` of each answer and the fields of `z.input` of each input; `client-locales.test.ts` holds its
  error texts to the admin's. The package's own tests are in `client/test/` (`pnpm test` in `client/`).
- `modules/appointments/test/server/services.test.ts` (Postgres integration, batch BK1): an admin adds, changes, orders
  and removes services (a wrong length or currency refused, `ai` FORBIDDEN; one on a booking archived and put back);
  `GET /slots` gives times as long as the chosen service on the slot grid, the first service's without a choice, and
  each service's price and label in the page's language; a booking needs a service, holds its whole length, keeps its
  price when the price changes, and names it in the confirmation, the business's email and the `.ics`; with 2 places a
  90-minute service is offered and booked beside two 30-minute ones that follow each other; a move keeps
  its length; a longer time waited for is offered when a shorter booking inside it is cancelled.
- `modules/appointments/test/module.test.ts` (unit): the manifest passes the loader checks, and its texts are complete
  in English and Dutch (`checkModuleTexts`).
- `modules/appointments/test/server/service.test.ts`: "plans a reminder with each booking, sends it a day before, and calls
  it off when the appointment is cancelled" (its time, what it says, sent when due, none at 0 or too late); "moves the
  planned reminders when their hours change…" (moved with the hours through `packages.module.settings-changed`, which SHADE delivers on its worker as the
  module itself (SHADE decision 0014; the test runs it with `runQueuedJobs`), needing no grant of its own;
  called off at 0 and not brought back; rewritten without a removed location).
- `modules/appointments/test/server/service.test.ts`: "lets a signed-in visitor choose their reminders' notification methods, only their
  own, and the reminder goes through them" (email chosen while nothing is, a notification method not offered and someone else's
  request refused, `methods` on the reminder).
- `modules/appointments/test/server/notify.test.ts`: `whenText` in Dutch and English (unit).
- `modules/appointments/test/server/service.test.ts`: "holds no time until the visitor confirms…" (pending: no time,
  no list, no reminder, one email with the link and without the typed name; a wrong token or another purpose's
  refused; look, confirm, a second click; the confirmation's cancel and reschedule links) and "tells a visitor whose
  time was taken meanwhile to book again…" (`gone`, `expired` after an hour, removed by retention); the cancel link,
  a started appointment, and "lets visitors move their own appointment…" (the times offered, a time not free, the move,
  the reminder, both emails, one move per link). Links are followed with the testing entry's `openLink` and
  `followLink`, as SHADE's page does. The other tests book through `booked`, which confirms as the visitor does.
  `links.test.ts`: the links' views (unit).
- `modules/appointments/test/server/service.test.ts` (Postgres integration):
  a confirmed booking is stored with a hashed IP, emails the visitor (Dutch subject, reply-to the business) and the business
  (reply-to the visitor) and takes the time, a second booking of it is CONFLICT; honeypot and too-fast bookings
  store and send nothing; editors list and cancel (the visitor gets the English cancellation, the time is free
  again), `ai` is FORBIDDEN; editors read the opening hours, `ai` cannot change them; switching off with an
  appointment in the next 24 hours is CONFLICT (only when such a slot exists at test time); the badge counts today
  and tomorrow, the list starts at the start of today in the site's time zone, and paging counts from the
  business's today; with *Require consent* on, a booking without consent is refused; the consent text per language
  from the setting, a text of the visitor's own refused and the business's kept (S9); with locations a booking needs
  one, and removing one leaves its appointments without; host see and cancel only their own location's
  appointments (another's is NOT_FOUND); a manager gives and takes `host` only in their own location, never
  themselves, and host give nothing; a signed-in visitor sees and cancels only the appointments booked with their
  account's address (in any letters; someone else's is NOT_FOUND), and the business hears.
- `modules/appointments/e2e/appointments.spec.ts` (Playwright): switches the module on, opens every day in **Opening hours**
  and saves (with the site's time zone shown), books through the public route and does not see the pending booking;
  cancels a confirmed appointment (the API's answers mocked: a confirm link can't be followed here) on **Upcoming** and
  finds it again with *Show canceled appointments*; the sidebar count (mocked too); overlapping periods refused.
- `modules/appointments/e2e/services.spec.ts` (Playwright): adds a service on **Services** with its length and price,
  the free times follow its length and a booking needs it, and it is removed again.
- `modules/appointments/e2e/locations.spec.ts` (Playwright): adds a location on **Locations**, a booking then needs
  it, and it can be removed again.
- `modules/appointments/e2e/switch.spec.ts` (Playwright): switching it on (sidebar **Appointments** appears, its
  route answers 200) and off through the dialog (impact report, **Switch off** disabled until the name is typed when
  appointments are kept, the route answers 404 again), and its admin page saying it is switched off.
- `test/server/service.test.ts` also: `GET /slots`'s answer per day fits `SlotsAnswer`, with earlier and later days.
- `modules/appointments/e2e/site/booking.spec.ts`, on `/appointments-booking` (the website module's site seed adds
  each given starter and puts it on a page of its own): the free times per day, the locations, Later and Earlier, axe;
  booking without the details sends nothing and goes to what is missing; a visitor picks the first free time and a
  location, fills in name and email, ticks the consent box (the seed asks for consent; its text is the setting's, in
  the page's language), books, is told to confirm it by email, the time stays free and the admin API
  doesn't have it yet; a confirm link that does not work answers 404 with a page saying so.
- `modules/appointments/e2e/site/host.spec.ts`, on `/appointments-host`, with `e2e/site-seed.ts`'s people (Ann
  manages Zuid, Sam is host of Noord, Max has no role), signed in on the site's account page: signed out they are asked
  to sign in, without a role told so; Sam sees and cancels Noord's appointment and never Zuid's; Ann sees Zuid's, is
  refused an unknown address, makes Max host (who then sees Zuid's appointments in his own browser) and takes it back
  (Max's next load shows nothing).
- `modules/appointments/e2e/site/mine.spec.ts`, on `/account` (the website module's site seed puts My appointments
  there): signed out it asks to sign in; Max, signed in, sees his own appointment at Noord (booked as a guest) and
  nobody else's, passes axe, and cancels it.
- The browser tests run against SHADE's test instance with appointments installed as a package (`pnpm test:e2e`,
  `pnpm test:site`; see [Its browser tests](https://docs.shadehq.dev/developers/modules/sdk-and-tooling#its-browser-tests)).

## Behaviour in detail

Facts the guide used to give, kept here for developers.

- Booking input (`BookInput`): `start` an ISO date-time with offset; `locale` up to 10 characters; invalid input is
  VALIDATION. SHADE's spam check (`SpamCheckFields`, `isSpam` and `SPAM_CHECK_RATE_LIMIT` from the module SDK): a filled-in
  `website` field, or a form submitted less than 3 seconds after the page loaded: a normal success answer, nothing stored, no email. `book` answers 409 when the time was just booked and 429
  after the rate limit; with *Require consent* on it is refused without consent or with a text that is none of the setting
  `consentTexts` (per language; `DEFAULT_CONSENT_TEXTS` when empty, checked with SHADE's `acceptedText`), and the
  business's text is what is kept, with SHADE's proof of it (`acceptTerms`, decision 0002 point 21.11: terms `booking`,
  the appointment, no right of withdrawal) (VALIDATION
  on `consent`; security review S9), with locations without a
  known location (VALIDATION on `locationId`).
- `book` stores the pending appointment and the audit entry `appointments.book` in one transaction; the time is held
  only on confirming. The business's opening hours are made closed the first time they are needed.
- Emails go through the email service with kind `appointments`; the visitor's language is Dutch for `nl*` locales,
  English otherwise; line breaks are removed from values that end up in email headers.
- Visitor cancel (`cancelOwnAppointment`): SHADE's signed link (`appointment-cancel`, working until the appointment
  starts); a wrong link answers SHADE's page for links that do not work (404); posting cancels, uses the link and frees
  the time in one transaction, audited `appointments.cancel-own`; SHADE's rate limits, 30 views and 10 uses per 10
  minutes per IP. Host routes: 60 requests a minute per visitor.
- `cancelAppointment` and `hostCancel` refuse (CONFLICT) an appointment that has started, like the visitor's own cancel (`past`); the admin page and the host route's `cancel` flag leave the button out for it.
- `cancelAppointment` sets `status` `canceled` with `canceled_at`, audits `appointments.manage` and releases its
  hold in one transaction, then emails; an already canceled one is returned unchanged without email; an unknown id is
  NOT_FOUND. `listAppointments` returns at most 500. `appointments_bookings.ip_hash` is the visitor's IP as a key for
  bookings alone (SHADE's `visitorKey`, purpose `appointments.bookings`), empty without a vault. Locations are audited as `appointments.manage` on target
  `appointment-location`. The sidebar count comes from `GET /api/packages/appointments/appointments/soon-count`.
  Editors' grants are `permissions.grants.editor` in `module.ts`; the module registers no MCP tools.

## Licence

Apache-2.0, like SHADE: see `LICENSE` and `NOTICE`.

RG Digital made the name SHADE and its logo. See [BRAND.md](https://github.com/shadehq-dev/shade/blob/main/BRAND.md).
