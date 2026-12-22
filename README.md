# Lebenshilfe

Time tracking and administration for school support (_Schulbegleitung_) at
Lebenshilfe München.

School assistants (_Schulbegleiter_) record the hours they spend with the children they
support and sign every entry. Administrators manage children, schools, assignments and
substitutes, and export signed hours for billing to the cost bearers (_Kostenträger_).

## Features

<table>
  <tr>
    <td width="70%"><img src="docs/images/admin/uebersicht.png" alt="Admin area overview" /></td>
    <td width="30%"><img src="docs/images/schulbegleiter/neuer-eintrag.png" alt="New time entry on a phone" /></td>
  </tr>
  <tr>
    <td align="center">Admin area</td>
    <td align="center">Schulbegleiter: new entry</td>
  </tr>
</table>

**For Schulbegleiter** (`/`, mobile-first)

- Record entries: work (_Arbeit_), indirect work (_Indirekt_), sick days (_Krank_) and
  substitute days (_Vertretung_). Each entry is signed on screen.
- Day, week and month views of their own entries and timetable.
- Report a child as sick.
- Close a month (_Monatsabschluss_) with the supervisor's signature. Closed months are
  locked.

**For admins and owners** (`/admin`)

| Area                   | What it covers                                                             |
| ---------------------- | -------------------------------------------------------------------------- |
| Schulbegleiter         | Profiles, invitations, weekly hours, pools, workshop attendance            |
| Kinder                 | Master data, school, Kostenträger, assignments, timetable, history         |
| Schulen / Ferienpläne  | Schools with address lookup, holiday plans shared between schools          |
| Pools / Workshops      | Pools of children and assistants per school, training workshops            |
| Handlungsbedarf        | To-do list: open substitute and indirect-work requests to assign           |
| Karte                  | Map of all assignments on a given day (Google Maps, with consent)          |
| Benutzerverwaltung     | Users, roles, invitations, two-factor reset                                |

End-user documentation (German) lives in [`docs/`](docs/) as a Mintlify site. Preview it
with `npm run docs:dev`.

Developer documentation: [`AGENTS.md`](AGENTS.md) (how to work on this repository),
[`docs-internal/ARCHITECTURE.md`](docs-internal/ARCHITECTURE.md), the decision log
[`docs-internal/DECISIONS.md`](docs-internal/DECISIONS.md) and the generated
[dependency diagram](docs-internal/architecture/dependency-graph.md) of use cases and features.

## Local setup

### Prerequisites

- [Node.js](https://nodejs.org/) 22 or newer (CI uses 22, the Docker image uses 26)
- [Docker](https://www.docker.com/) for the database, mail and file-storage containers

### 1. Install dependencies

```bash
npm install
npx prisma generate
```

The second command generates the Prisma client into `src/generated/prisma` (since Prisma
7, installing no longer does). Run it again whenever `prisma/schema.prisma` changes;
`npm run db:migrate` and `npm run db:push` run it for you.

The Prisma CLI does not read `.env` files: the npm scripts pass the variables in. For a
command of your own, do the same, e.g. `npx dotenv -e .env -- prisma studio`. Its
settings are in `prisma.config.ts`; the app's database client is in `src/lib/prisma.ts`. Both read
`DATABASE_URL` with the rules in `src/lib/database-url.ts`, so `prisma migrate deploy` refuses a URL
that the app would refuse.

### 2. Configure environment variables

```bash
cp .env.example .env
```

Generate a secret and paste it into `BETTER_AUTH_SECRET` in `.env`:

```bash
openssl rand -base64 32
```

The other defaults match `docker-compose.yml` and work as they are. The Google Maps key
is optional; without it, school address lookup and the map stay empty.

### 3. Create and seed the database

```bash
npm run db:seed
```

This starts the containers, rebuilds the database from the migrations in
`prisma/migrations` (`prisma migrate reset`) and fills it with test data
(`scripts/seed.ts`). It **deletes all local data**, so run it again whenever you want a
fresh start.

Scripts in `scripts/` run with `npx tsx --tsconfig tsconfig.scripts.json`: server code
starts with `import "server-only"`, which throws outside Next.js, and that tsconfig maps
it to an empty stub for the scripts only.

> [!NOTE]
> **Upgrading from MySQL 8.0.** The local database runs Percona Server 8.4 LTS, the same
> server as production (it was MySQL 8.0 before). A database volume that MySQL 8.0
> created can't be reused: the new image runs as another user and stops at its first
> start with a "Permission denied" error (and Compose keeps restarting it). Reset only
> the database volume once, then load the test data again:
>
> ```bash
> docker compose rm -sf db
> docker volume ls --filter name=_mysql   # e.g. lebenshilfe_mysql
> docker volume rm lebenshilfe_mysql      # the name the line above shows
> npm run db:seed
> ```
>
> `docker compose down -v` would also work, but it deletes the file storage volume
> (uploaded signatures) too. Pull the new image first (`docker compose pull db`) if
> Docker does not.

> [!WARNING]
> **Known issue: MinIO images are no longer available.** MinIO removed the
> `minio/minio` and `minio/mc` images from Docker Hub, so `docker compose up` and
> `npm run db:seed` currently fail. Until `docker-compose.yml` is updated, start only the
> database and mail server and run the two seed steps yourself:
>
> ```bash
> docker compose up -d --wait db mailpit
> npx dotenv -e .env -- prisma migrate reset --force
> BETTER_AUTH_URL=http://localhost:3000 npx dotenv -e .env -- npx tsx --tsconfig tsconfig.scripts.json scripts/seed.ts
> ```
>
> The app runs, but signing entries fails because signatures are stored in S3 (MinIO).

### 4. Start the dev server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Test accounts

All seeded accounts use the password `Lebenshilfe-Dev-2026!`.

| Email                          | Role                           |
| ------------------------------ | ------------------------------ |
| `owner@lebenshilfe.de`         | Owner                          |
| `admin@lebenshilfe.de`         | Admin                          |
| `anna.schmidt@lebenshilfe.de`  | Schulbegleiter (also `ben.weber@…`, `clara.becker@…`) |

**Roles:** `SCHOOL_ASSISTANT` (Schulbegleiter), `ADMIN`, and `OWNER` (everything an admin
can do, plus managing owners). Users join only through an invitation.

Admins and owners must set up two-factor authentication on their first login. Use any
authenticator app (TOTP); there is no bypass in development. Re-seeding resets it, so
remove the old entry from your authenticator app afterwards.

### Local services

| Service      | URL / port                                       | Purpose                                         |
| ------------ | ------------------------------------------------ | ----------------------------------------------- |
| App          | [localhost:3000](http://localhost:3000)          | Next.js dev server                              |
| MySQL 8.4    | `localhost:3306` (user `root`, pw `lebenshilfe`) | Database `lebenshilfe_dev`                      |
| Mailpit      | [localhost:8025](http://localhost:8025)          | Catches all outgoing mail (invitations, resets) |
| MinIO        | [localhost:9001](http://localhost:9001)          | S3-compatible storage for signatures            |

## Running the tests

```bash
npm test               # all tests once (Vitest), the database tests included
npm run test:coverage  # the same, plus the coverage report in coverage/
npx vitest run src/lib/dates.test.ts   # single files; no database starts without tests/db files
```

**Database tests** (`tests/db`) run against a real MySQL and empty every table before each
test, so they need a database of their own. Locally you need nothing but a running
**Docker**: when a run includes files below `tests/db/` and `TEST_DATABASE_URL` is not set,
the test run starts a throwaway MySQL container itself, with the same image as CI (read
from `.github/workflows/ci.yml`: `mysql:8.0` with a pinned digest; moving it to 8.4
is still to do, see #542), the label
`lebenshilfe-test-db=1`, a free port on 127.0.0.1 and server options that skip the flushes
to disk that only matter after a crash. It waits for the health check,
applies the migrations, runs the tests against it and removes the container with its
volume when the run ends: after a pass or a failure, and on Ctrl-C, `SIGTERM` or `SIGHUP`,
also while the container is still being created. The start adds about 10–15 seconds to a
run (the very first one also downloads the image). A crash, Ctrl-\ (`SIGQUIT`), `kill -9`,
or a Docker that does not answer within 15 seconds can leave a container behind; the next
run that starts a database removes it. Other containers are never touched. Several runs
can go in parallel: each gets its own container.

Test files run in parallel. Each Vitest worker gets a database of its own on the test
MySQL, named after the test database with the worker's number (`lebenshilfe_w1_test`,
`lebenshilfe_w2_test`, …), so no two files empty the same tables. Before the first test,
the run copies the migrated test database's tables and migration history into each of
them (no `prisma migrate deploy` per worker), checks every copy against the original, and
drops them at the end.

Without Docker and without `TEST_DATABASE_URL` the run **fails** and says so: the database
tests never skip. To use a database of your own instead (as CI does), set
`TEST_DATABASE_URL`; then nothing starts. Its name must end in `_test` or start with
`test_` (any other name is refused), it needs the migrations, and its user must be able to
read `performance_schema` (the lock tests watch lock waits there), to create and drop
the workers' databases next to it, and to create users and run `FLUSH PRIVILEGES` (the
reconnect test, `tests/db/reconnect.test.ts`, signs in as a user of its own after the
server forgot its password, as after a restart, and the TLS test,
`tests/db/database-tls.test.ts`, as users of its own with and without TLS). Its server
must offer TLS, as MySQL 8 does by default with a certificate it makes itself. A database you keep running also saves the container
start of every run. With the `db` container running
(`docker compose up -d --wait db`):

```bash
export TEST_DATABASE_URL=mysql://root:lebenshilfe@127.0.0.1:3306/lebenshilfe_test
DATABASE_URL=$TEST_DATABASE_URL npx prisma migrate deploy  # creates the database, applies the migrations
npm run test:coverage
```

Don't share one database between two runs at the same time: each empties the tables under
the other (and makes the workers' databases anew). In CI the test job sets `TEST_DATABASE_URL` to its MySQL service; a missing one
fails the run there, without starting a container. There the tests' global setup also
switches off the service's flushes to disk (`SET GLOBAL`); your own server keeps its
settings.

**Coverage.** `npm run test:coverage` fails when the coverage of the whole codebase drops
below the floor in `vitest.config.mts`. CI then checks the lines your pull request
changes:

```bash
node scripts/check-changed-coverage.mjs --base origin/main --min 80
```

Run it after `npm run test:coverage`, with the branch your pull request targets as the base.
It fails when the tests ran less than 80% of the code around the changed lines and the
places where lines were deleted, and it lists the lines that still need tests. For each it
counts the innermost statement or function around it, and every branch: changing a
function's signature, or deleting a check from it, needs a test that calls that function.

A test must also have **reached** the place. This applies to a deleted line, a changed comment
or blank line, and a line of code in a function's body that is no statement of its own (such
as `const {` … `} =`). The gate reads the file to find the block the place sits in (the
`{ … }` of a function, an `if` or `else`, a `try` or `catch`, a loop), and in that block:

- the next statement after the place must have run (but see the limit on a call that threw,
  below);
- at the end of the block, the statement before the place must have run. If that is an `if`
  that can `return`, `throw`, `break` or `continue` (a guard), the tests must have run it
  every way, as any branch, and one of its paths must stay in the block: a path that can
  leave proves nothing, even when it ran, so an `if` that leaves the block both ways lets no
  test through. This is strict on purpose: the coverage report can't show that a test got
  past a guard. For an `if` without `else`, "condition false" is worked out as (the `if`
  ran) minus (its then-part ran), and the `if` counts as run when a call before it, or its
  own condition, threw. So a test that stopped before the guard looks exactly like one that
  got past it, and a guard right before a changed place needs a test for each of its paths.
  A visible false failure is safer than a silent false pass;
- statements inside a function or event handler in that block don't count: they run when
  something calls them, not because a test passed the place.

Calling the function is not enough: a test that stops at an early "not found" does not reach
a check further down, so deleting or commenting out that check fails. For you as an author
this means that these fail too, unless a test runs the code there:

- a changed comment, blank line, local type or destructuring line in a function that no
  test calls, or below a `return`, `throw` or guard where every test of it stops (not below
  a call that threw: see below);
- a changed signature or parameter type of a function that no test calls;
- a comment changed, or the last line deleted, in a `catch` block or loop body that has no
  statements left: coverage can't show that a test entered it;
- a place at the end of a block right after a guard, until the tests run the guard every
  way, even when every test got past it (see above).

So a comment-only or refactoring change in untested code needs tests for that code first.

Coverage only shows that code ran, so the gate can't see:

- a changed or deleted rule in code that a test reached, when no test checks that rule;
- code after a call that threw. Coverage comes from V8, which counts code in blocks, not
  statements: after a plain call that throws (an assert, `Schema.parse()`, `redirect()`),
  the statements that follow in the same block count as run, up to the next `if`, loop,
  `try`, `return` or `await`. So a deleted line, a changed comment or a changed line of code
  there passes when every test stopped at the call, also in the middle of a block. Example:
  the only test of a facade method passes invalid input, so `VertretungSchema.parse(input)`
  throws, and a comment changed below that call passes. Statement-level coverage (the
  istanbul provider) would catch this; switching to it is a follow-up. It reaches one step
  further: an `if` without `else` after such a call, or whose own condition threw, counts its
  "condition false" path as run. So once a test took a guard's other path, a test that threw
  before the guard still counts as having got past it;
- at the end of a block, a statement before the place that ran but never let a test through:
  a call that threw every time (also inside an `if`), or a loop, `switch` or `try` that
  returned, threw or broke out (`break label`, `continue label`) every time;
- between two `case`s of a `switch`, the next case's first statement stands in, which also
  runs when that case matches;
- code right after a `return` or `throw`, which never runs: a change there passes once that
  statement ran;
- a deletion at the top level of a file, or a whole method deleted from a facade (only the
  facade object counts, which ran on import);
- an optional call (`a?.b(x)`), which is no branch: when `a` was undefined in every test, a
  changed argument in the call that never happened passes;
- changed import lines; module-level constants (a Zod schema) count as covered once a test
  imports the file.

### End-to-end tests

A small Playwright suite checks that the core flows work together in a real browser,
against a production build: signing in and out (2FA and its first setup for admins),
"Passwort vergessen", recording and signing work on a phone (overlaps refused, indirect
service), an admin's correction that the Schulbegleiter signs or rejects, the hand-over
of a month, the Einsatznachweis as XLSX and PDF (with unsigned entries, per
Schulbegleiter), and the access rules. Specs in `e2e/admin/` run in a desktop browser,
those in `e2e/schulbegleiter/` on a phone; a flow across both roles opens the other
role's browser next to it and lives in the folder of the role that starts it.
Everything a unit or database test can check belongs in `tests/` (Vitest).
The suite is a required check: the `e2e` job in CI must pass before a pull request can
be merged.

```bash
npx playwright install chromium   # once
npm run test:e2e                  # Docker must be running
```

The run builds the app and starts it on a free port; the tests start once its login
page answers. It starts a throwaway MySQL and S3 server (RustFS) in Docker, with their
data in memory, waits until their health checks pass, and removes them afterwards.
Every setting the app reads is overridden with a test value from `e2e/env.ts`, so your
`.env` does not apply. Mail goes to a small SMTP catcher that the run starts on this
machine (`e2e/mail.ts`), where the tests read it (the reset link), so no mail leaves
the machine. The password-reset tests make the app ask Have I Been Pwned about the new
password, as in production. A unit test
(`tests/unit/e2e-env.test.ts`) fails when the app starts reading a variable that is
not listed there. Every test empties the database and seeds its own data
(`e2e/seed.ts`, accounts in `e2e/test-data.ts`), so the tests pass in any order. The
browser and the app keep the real time; the flows record and export today's work, or
on a weekend Friday's. The run needs the internet: Docker pulls the images on the
first run, and the build downloads the Inter font from Google.

Writing a test: find elements by role or label (`getByRole`, `getByLabel`), use
Playwright's web-first assertions (`await expect(locator).toBeVisible()` and the like),
and never wait a fixed time (`waitForTimeout`): wait for a real signal instead, such as
a heading, a URL or `data-ready` on the signature field.

In CI the job builds the app the same way, with MySQL and S3 as service containers. A
failed test runs again, at most twice, only for diagnosis. A test that passes only on a
retry is **flaky**, and a flaky test **fails the job** like a failed one: the job summary
lists it with the error of each failed attempt, and it gets an error annotation. Find and
fix the cause; never raise the retries or the timeouts to hide it. Every browser test
must run: a skipped test, or a spec file below `e2e/` that produced no test, fails the
job too. The `playwright-report` artifact of the run holds the report with the trace of every attempt
of a test that failed at least once (the passing retry too), and a screenshot and a
video of every failed attempt.

- After a failure, `npx playwright show-report` shows the trace, a screenshot and a
  video of each failed test.
- To check a change for flakiness, run the suite several times the way CI does, each
  time with a fresh build:
  `for i in 1 2 3 4 5; do rm -rf .next && CI=1 npm run test:e2e || break; done`.
- To watch the tests, run `npx playwright test --ui` or `npm run test:e2e -- --headed`.
- If a run was killed, remove its containers with
  `docker rm -f -v $(docker ps -aq --filter label=lebenshilfe-e2e)`.

## Tech stack

| Layer          | Technology                                                                                      |
| -------------- | ----------------------------------------------------------------------------------------------- |
| Framework      | [Next.js](https://nextjs.org/) 16 (App Router, Server Actions), React 19 with the React Compiler |
| Language       | TypeScript                                                                                      |
| Database       | MySQL 8.4 (Percona Server, Docker Compose locally)                                              |
| ORM            | [Prisma](https://www.prisma.io/) 6 with migrations in `prisma/migrations`                       |
| Authentication | [Better Auth](https://www.better-auth.com/): invitation-based sign-up, TOTP two-factor           |
| Validation     | [Zod](https://zod.dev/)                                                                         |
| Styling / UI   | [Tailwind CSS](https://tailwindcss.com/) 4, [shadcn/ui](https://ui.shadcn.com/) on Radix         |
| File storage   | S3-compatible object storage (MinIO locally) for signatures                                     |
| Email          | React Email templates, sent via Mailpit (local) or [Resend](https://resend.com/)                |
| Tooling        | ESLint with `eslint-plugin-boundaries`, Prettier, Husky + lint-staged                           |

