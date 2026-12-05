# Thrive Bank

A Guardian-only, mobile-first family Star Ledger. Stars are symbolic family
value; Thrive Bank is not a real bank and has no child-operated mode.

This repository includes the application and synthetic tests. It does not
include production deployment automation. Project code and documentation are
available under the [MIT License](LICENSE). Third-party dependencies retain
their own licenses.

## Local development

### Quick local testing

Start Docker Desktop and use a Linux Docker environment for the application
and browser, not a macOS-hosted test server. Run this inside that environment:

```bash
npm ci
npm run dev:test
```

In its browser, open http://127.0.0.1:3400, enter a test email such as `test@example.com`, and
request a sign-in code. The code fills in automatically; click **Enter Thrive
Bank**. No real email or curl command is needed. Use the same email to return
to your Household during that server session.

This uses an isolated temporary PostgreSQL database, not your configured
development database. Stop with Ctrl+C; its data is removed. Autofill is
disabled outside the isolated local test configuration, including production.

### Configured development database

1. Copy `.env.example` to `.env.local` and set a PostgreSQL connection and
   Better Auth secret.
2. Apply the schema and start Next.js:

```bash
npm ci
node --env-file=.env.local node_modules/drizzle-kit/bin.cjs migrate
npm run dev
```

Pass `.env.local` explicitly when migrating the local database. The bare
`npm run db:migrate` command loads `.env`, which may point at a different
environment (including Neon); it does not automatically use Next.js's
development environment-file precedence. Deployed migrations should use an
explicitly selected `DATABASE_URL`.

Use `EMAIL_DELIVERY=resend`, `RESEND_API_KEY`, and `AUTH_EMAIL_FROM` in deployed
environments. Automated browser tests use the file-backed fake adapter; it is
blocked when `NODE_ENV=production`. With `EMAIL_DELIVERY=file`, the development
React debug channel is disabled so service-worker snapshots can hydrate without
a live debugging connection during offline browser tests. Normal development
and production configuration are unchanged.

## Verification

Run all local verification inside Docker, never directly on macOS. Keep the
application, test runner, and browsers together in Linux, using Node 22 and
Playwright browsers matching `package-lock.json`. The container needs Docker
access because integration tests provision an isolated real PostgreSQL database.
Run as an unprivileged user: permission-failure fixtures must not inherit root's
ability to read files with no read permissions.

Inside that environment:

```bash
npm run release:check
```

For tablet coverage alone, run `npm run test:e2e -- --project=tablet-safari` in
the same unprivileged Linux container.

Cold-offline browser journeys use an isolated loopback origin proxy from
`tests/support/offline-browser.ts`. This tests real failed requests while still
allowing service-worker responses; WebKit's emulated offline mode also blocks
those responses. Point `PLAYWRIGHT_TEST_BASE_URL` at the local test application.

History loads an initial snapshot with an opaque cursor, then persists complete
incremental Ledger Entries under the Guardian and Household boundary. Follow
`hasMore` on `/changes` until the page stream is drained; each response includes
Correction links and current Available and Reserved Stars. Sign-out removes this
saved History along with queued commands and cached pages, revokes other open
tabs, and prevents their in-flight responses from restoring cleared data. A
non-personal device generation marker remains to invalidate suspended tabs;
authorized pages carry the generation from their request, not their arrival.
Offline History can switch between previously saved Child Profiles and reload
the selected child's ledger using the same authorized Household shell. Home
and History shells coexist only for the last authorized Household, so offline
navigation between them does not discard either screen.

The versioned REST interface is documented at `/api/openapi.json`.

## GitHub Actions

The [Release checks workflow](.github/workflows/release-checks.yml) runs
`npm ci`, `npm run lint`, `npm run typecheck`, `npm run test`, and
`npm run build:check` on pull requests into `main` and pushes to `main`.
The test command includes the Testcontainers PostgreSQL integration suite.
These automatic runs do not install or run phone browsers.

To run the phone suites, open **Actions**, select **Release checks**, and
choose **Run workflow** on `main` in `nickletgo/thrive-bank`. Only a manual
run on that repository's `refs/heads/main` runs `mobile-chrome` and
`mobile-safari`. Each project runs once, alongside the application checks.
The **Release gate** passes only if all three jobs pass. CI does not run
`tablet-safari`.

The workflow does not use production credentials or deploy. A passing gate
does not publish an application or change the live site.

## Isolated builds and browser tests

The browser suite starts its own isolated PostgreSQL container and
loopback-only application on port 3400, with a fake email adapter. It never uses
your configured development database. Set `PLAYWRIGHT_TEST_BASE_URL` only to
deliberately use an already-running test application. `npm run build:check`
uses non-deployable local configuration and a separate `.next-release` output,
leaving an existing development server's build directory alone.
Build and development commands also generate the public service worker from
`src/service-worker.js` with an application-source fingerprint, so application
releases trigger the explicit opt-in update experience.

## Household data lifecycle

Open **Manage**, then **Child Profiles**, to archive or restore a Child Profile.
Home shows Child Profiles with **Award stars** and **Redeem**. **Manage** links to
dedicated **Catalog** and **Child Profiles** pages; Bank Day reviews, pending
Redemptions, and Household settings remain on **Manage**. Management navigation
and **Back to Manage** preserve the selected Household.
Archiving preserves earned Stars and complete History, but
removes the Child Profile from the active Home view and prevents new activity.
Resolve earlier Tentative Actions and pending Redemptions before archiving.
History includes archived Child Profiles; restore one before making Corrections.

**Delete Household** requires the Household's exact name and permanently erases
its owned records. Offline deletion remains a Tentative Action until server
acceptance. Acceptance clears that Household's queued actions and saved History,
invalidates saved navigation documents, and revokes other open tabs displaying
it. Other Households retain their records and queued actions. Content-free
device tombstones prevent delayed responses from recreating erased data.

Archive, restore, and deletion use `/api/v1/households/{id}/commands`.
`GET /api/v1/households/{id}/child-profiles?includeArchived=true` includes archived
profiles; the default remains active-only. A minimal server deletion receipt
allows the original deletion command to be retried without retaining the
Household's name or history. Other access through deleted identifiers or old
sync cursors is rejected.
