<picture><source media="(prefers-color-scheme: dark)" srcset=".github/brand/shade-logo-white.svg"><img src=".github/brand/shade-logo-ink.svg" alt="SHADE" height="40"></picture>

# Appointments

A SHADE plugin (`appointments`): visitors book a free time on the website, the business keeps its opening hours and
sees the bookings in the admin, with confirmation emails. Built on SHADE's calendars (decision 0010). It uses
SHADE only through `@shadestack/plugin-sdk`, and works with SHADE `^0.1.0`.

## Working on it
In the SHADE workspace (`shade-workspace`, with this repository at `plugins/appointments`), SHADE's `.env` lists it:

```
SHADE_DEV_PLUGINS=../plugins/appointments
```

`pnpm dev` in the workspace then loads it as if it were installed: its routes, tables, admin page, texts and its
booking block (in `astro dev` too). Switch it on under *Plugins* in the admin.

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
pnpm package                                           # dist/appointments-<version>.shade-plugin.json
pnpm exec shade-plugin sign dist/appointments-<version>.shade-plugin.json --name <key name> --key <private key file>
```

An instance installs the signed package on its Plugins screen when it trusts the key (`SHADE_TRUSTED_PLUGIN_KEYS`).
The private key never goes in this repository. Raise `version` in `plugin.ts` and `package.json` for every release.

See *Writing a plugin* in the SHADE docs, and *Appointments* for what it does.

## Licence

Apache-2.0, like SHADE: see `LICENSE` and `NOTICE`.

The name SHADE and its logo belong to RG Digital and are not covered by the licence: see [TRADEMARKS.md](https://github.com/shadehq-dev/shade/blob/main/TRADEMARKS.md).
