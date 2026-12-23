<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Working on this repository

## 0. In brief

- The app records and bills the hours of school assistants (Schulbegleiter) who support children with disabilities. Schulbegleiter record and sign their hours; admins manage children, schools and assignments, and export signed hours to the cost bearers (Kostenträger). Next.js 16, Prisma, MySQL.
- It holds health data about minors. Treat every change as one that touches sensitive data (section 3).
- The repository is public. Write nothing here that you would not publish (section 10).
- Read the entries for your area in [`docs-internal/DECISIONS.md`](docs-internal/DECISIONS.md) before you change behaviour. They say what was decided and why.
- This is not the Next.js you know (note above): read the guide in `node_modules/next/dist/docs/` before you write Next.js code, and heed deprecation notices.
- Procedures for common tasks are skills in [`skills/`](skills/) (section 11).

## 1. Working with the developer

You are a critical sparring partner, not an order taker. The developer decides.

- **Issues and specs are often AI-generated.** They are not the source of truth. Check them against the code, `DECISIONS.md` and the developer.
- **Ask before you build.** Ask clarifying questions, and test questions such as "What should happen when the child is sick that day?". Point out risks and better options, also in the developer's own requests.
- **Explain in plain language.** Say what actually happens, with a concrete example. Lead with what matters most.
- **Escalate product questions.** Questions about billing rules or what an organisation needs go to the project lead, who takes them to the partner organisation. Don't guess an answer and build it. Never name the partner organisation (section 10).
- **Record decisions** in the PR description and in `DECISIONS.md` (section 9).
- **Show an outline first** before you write a larger document, rule set or skill, and wait for the developer's OK.
- **Never merge** a pull request without the developer's explicit permission.

## 2. Architecture

Each feature in `src/features/<name>/` is a vertical slice, and imports flow only downward. [`docs-internal/ARCHITECTURE.md`](docs-internal/ARCHITECTURE.md) is the source of truth: it explains the facade, service and use case hierarchy, the important flows, and what lint enforces.

| Layer                          | Where                                                | Calls                                                                     | Never calls                                 |
| ------------------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------- |
| Pages and components (UI)      | `src/app/`, `src/features/*/components/`             | Server Actions, use cases, facades (lint limits components further)       | services, the database                      |
| Server Actions (boundary)      | `src/features/*/actions.ts`, `src/app/**/actions.ts` | one facade, or a use case when two or more features are involved          | services, the database                      |
| Use cases (orchestration)      | `src/use-cases/`                                     | the facades of two or more features                                       | services, the database                      |
| Facades (domain boundary)      | `src/features/*/facade.ts`                           | their own feature's services                                              | other features, use cases, the session      |
| Services (data access)         | `src/features/*/services/`                           | the database (`@/lib/prisma`), external APIs                              | the session, workflows, anything above them |
| Infrastructure (cross-cutting) | `src/lib/`                                           | usable from every layer: database client, mail, roles, auth guards, dates | features, use cases                         |

```text
src/
├── app/              # routes: pages, layouts, route handlers (api/ only for external callers, such as webhooks)
├── use-cases/        # workflows across two or more features
├── features/<name>/
│   ├── components/   # the feature's UI
│   ├── services/     # database and API access
│   ├── facade.ts     # the feature's rules
│   ├── actions.ts    # its Server Actions
│   ├── schemas.ts    # Zod schemas and TS types
│   └── index.ts      # public API for every caller, the browser too: components, schemas, types
├── components/ui/    # shared, stateless shadcn components
└── lib/              # infrastructure
docs-internal/        # ARCHITECTURE.md, DECISIONS.md, architecture/dependency-graph.md
```

- **Server Actions are the only way from the browser into the server.** An action checks who is calling, calls one facade or use case, revalidates (`revalidatePath`, `revalidateTag`) and shapes the result for the UI. Client code calls it through `runAction()`.
- **Every action starts with the awaited guard that [`scripts/action-guards.json`](scripts/action-guards.json) lists for it:** `requireAuth` (any signed-in user, including every Schulbegleiter), `requireAdmin` or `requireOwner`, or `{ "public": "<why>" }` for an action that must work without a login. A new action needs a line in that table; a changed guard changes its line. Never weaken an entry (for example `requireAdmin` to `requireAuth`) to make CI pass: that lets more people run the action, and needs the developer's yes and an approval record (section 8). The table is code-owned (`.github/CODEOWNERS`).
- **The guard decides who may call an action, not whose data it touches.** An action open to Schulbegleiter must limit itself to the caller's own data.
- **Auth is cross-cutting, not a feature.** `src/lib/auth-guards.ts` has `getSession`, `requireAuth`, `requireAdmin` and `requireOwner`. Call them from actions and cross-feature use cases, never from a facade. Admin pages also call `requireAdmin()` or `requireOwner()` themselves.
- **Use cases only for two or more features.** A "use case" that touches one feature is not one: put that work in the action.
- **Facades** hold the feature's validation and business rules and call only their own feature's services. No auth, no `revalidatePath`, no HTTP or session context, so cron jobs, scripts and use cases can reuse them.
- **Services are dumb:** queries and API calls, with no session and no workflow. All database access goes service, then facade.
- **`index.ts` is browser-safe.** It exports components, schemas and types, never the facade or other server code. Server code imports a facade from `@/features/<name>/facade` (#390). Facades, services and the server-side modules of `src/lib` start with `import "server-only"`.
- **No logic in pages.** A page only assembles the screen: the sign-in check, redirects, one call and the JSX. Logic goes into tested facades and use cases (#420, planned; until then pages stay outside the coverage gate).
- **Lint enforces the layers** (`eslint-plugin-boundaries`, #385). What lint enforces, and the exceptions still open, are listed in [`docs-internal/ARCHITECTURE.md`](docs-internal/ARCHITECTURE.md) ("What lint enforces"). If an import breaks a rule, refactor the code; never disable the rule. Where this file claims an enforcement that doesn't exist, add the enforcement rather than delete the claim.
- **Building a feature:**
  1. Zod schemas and types in `schemas.ts`.
  2. The services.
  3. The facade, which wraps the services with the business rules.
  4. The action: guard, then facade, then `revalidatePath`.
  5. Only if the action would call the facades of two or more features: a use case in `src/use-cases/`, which the action calls.
  6. The UI, which calls the action.
- **The dependency diagram** [`docs-internal/architecture/dependency-graph.md`](docs-internal/architecture/dependency-graph.md) shows which use cases call which facades. It is generated from the imports: after changing a use case's imports or adding a feature, run `npm run docs:graph` and commit the result. CI fails when it is out of date.

### Reuse before you write

- **Before you write new code, look for what already exists:**
  - UI components in `src/components/ui/`, `src/components/` and the features' `components/` folders;
  - helpers in `src/lib/`: dates and times (`dates.ts`), formatting (`utils.ts`), the date schemas (`iso-date-schema.ts`);
  - the typed-confirmation matcher `matchesDeletionConfirmation` (for now in `src/features/school-assistants/schemas.ts`);
  - the facades and services of your feature;
  - test helpers: `tests/db/helpers.ts` (test data), `tests/time-zone.ts` (other time zones) and `tests/session.ts` (the signed-in user).
- **Reuse it.** If it almost fits, extend it, or move it to a shared place, rather than copying it. A helper that a second feature needs moves to `src/lib/`, a component to `src/components/`.
- **If you find the same logic twice, merge the copies.** If that's outside your task, list them in the PR description and as a follow-up issue.
- **Why:** copies drift apart. A bug fixed in one copy stays in the other.
- **Examples:**
  - `optionalString` exists three times, in the schemas of `src/features/cost-bearers/`, `holiday-plans/` and `schools/`. The copies already differ: for a text that is too long, the cost-bearers copy gives Zod's English default message instead of "Eingabe ist zu lang." (#458).
  - Two date checks, `isValidIsoDate` and `isIsoDate`, did the same job. They are now one, `isValidIsoDate` in `src/lib/dates.ts`.
  - Two time-zone helpers for tests, whose file names differed by one letter, are now one: `tests/time-zone.ts`.

## 3. Dates, time and data

- **Always Berlin time, never the device's.** "Today", "now" and "this month" are the date in Berlin, on the server (which runs in UTC) and in the browser alike. That includes summer time: a Berlin day can have 23 or 25 hours, so never get a date by adding or subtracting hours. Use the helpers in `src/lib/dates.ts` (`todayIsoBerlin`, `todayBerlinUtcMidnight`, `isoDateInBerlin`, `currentMonthInBerlin`, `hourInBerlin`). Lint forbids device-local date methods, and formatters without a `timeZone`, in `src/` (#408); each error names the helper to use.
- **Calendar dates** are `YYYY-MM-DD` strings or a `Date` at UTC midnight inside the app, read and formatted in UTC (`parseIsoDate`, `addDays`). The UI shows them in German formats (`formatDate`, `formatDateInBerlin` in `src/lib/utils.ts`).
- **Dates start in 1900** (`EARLIEST_YEAR`). Days that don't exist, such as `2026-02-30`, are refused.
- **The UI and the user help are German;** code, comments and the developer docs are English.
- **Health data about minors.** Sick days, absence reasons, support needs and notes about children are special-category data (Art. 9 GDPR).
  - Minimise: load, send to the browser and export only what the screen or its purpose needs, and select database fields by name.
  - No personal data in logs or error messages. The audit log records that a note changed, never its content (ARCHITECTURE.md, "Audit log").
  - Send nothing new to third parties (cost bearers, mail, maps) without the developer's yes.

## 4. Commands

Setup and the dev server are in the [README](README.md#local-setup): `npm ci`, `npx prisma generate`, `cp .env.example .env`, `npm run db:seed`, `npm run dev`. Run `npx prisma generate` again after every change to `prisma/schema.prisma`. Scripts in `scripts/` run with `npx tsx --tsconfig tsconfig.scripts.json`.

| What                                 | Command                                                             |
| ------------------------------------ | ------------------------------------------------------------------- |
| All tests (Vitest)                   | `npm test` (Docker must be running, for the database tests) |
| One file or folder                   | `npx vitest run <path>`                                             |
| The tests of the scripts and hooks   | `npx vitest run scripts .claude/hooks`                              |
| Tests with coverage, as CI runs them | `npm run test:coverage`                                             |
| Lint                                 | `npm run lint`                                                      |
| Formatting                           | `npm run format:check` (`npm run format` writes)                    |
| Types                                | `npx tsc --noEmit`                                                  |
| Build                                | `npm run build`                                                     |
| User help                            | `npm run docs:dev` (preview), `npm run docs:check` (broken links)   |
| Dependency diagram                   | `npm run docs:graph`                                                |
| Browser tests (Playwright)           | `npm run test:e2e` (Docker must be running; section 5) |

**Database tests** (`tests/db/`) empty every table, so they run only against a throwaway MySQL whose database name ends in `_test`. `npm test` and `npm run test:coverage` start one in Docker and remove it afterwards (section 5), so don't start your own. Never use the dev database on port 3306 or a container you did not start (such as another project's `artemis-mysql`).

**The CI checks**, each runnable locally (use the branch your PR targets as the base):

- `node scripts/check-changed-coverage.mjs --base origin/main --min 80`: at least 80% of the changed lines are covered. Run it after `npm run test:coverage`.
- `node scripts/check-quality-gates.mjs --base origin/main --test-report coverage/test-report.json`: no test gate was weakened, and every test ran.
- `node scripts/check-dependency-policy.mjs`: every npm override is approved, the audit job is unchanged, and there is no `.npmrc` or `npm-shrinkwrap.json`.
- `node scripts/check-runtime-versions.mjs`: CI runs the Node and the database that production runs: `.nvmrc` names the Node major of the `Dockerfile` (and of `@types/node`), every setup-node step reads `.nvmrc`, and every database image runs the server and release series that `docs-internal/ARCHITECTURE.md` names for production.
- `node scripts/check-action-guards.mjs --base origin/main`: every Server Action starts with its listed guard, and no entry got weaker without an approval.
- `node scripts/check-action-calls.mjs`: client code calls every Server Action through `runAction()`.
- `node scripts/check-admin-page-guards.mjs`: every page under `src/app/admin` checks admin access itself.
- `node scripts/generate-dependency-graph.mjs --check`: the dependency diagram is up to date.
- `node scripts/check-image-scan.mjs --image-report <file> --base-report <file> --upstream-report <file>`: no finding in the container image is past its deadline (on a push to main it only reports). It reads Trivy's JSON reports; `.github/actions/image-check/action.yml` shows how to make them, and also starts the image the way production does.
- `node scripts/check-end-of-life.mjs --node <version> --database <version>`: Node.js and the database are not past their end of life (in the weekly run only).

## 5. Tests: what every change needs

- **A bug fix comes with a test that fails on the old code.** Prove it: undo the fix, run the test, see it fail, restore the fix. Put the failure in the PR.
- **Every Server Action** has tests for:
  - each allowed role, with its outcome (what is saved, returned and recorded in the audit log);
  - no session: refused;
  - a wrong role, such as a Schulbegleiter calling an admin action: refused;
  - someone else's data, such as another Schulbegleiter's entry or a child who isn't theirs: refused, and nothing changes.

  Pick the signed-in user with `actAs()` from `tests/session.ts` (`tests/setup.ts` mocks the guards). Tests that need the database go into `tests/db/`, with the factories in `tests/db/helpers.ts`.

- **At least 80% of the changed lines are covered.** For each changed or deleted line, the gate counts the innermost statement or function around it and every branch around it, and a test must have reached that place itself: calling the function is not enough. So a comment-only change in untested code needs tests first. The gate can't see a changed rule in code that a test already reaches, code after a call that threw, changed imports, or module-level constants such as Zod schemas; only tests that check behaviour catch those. Details: [README, "Running the tests"](README.md#running-the-tests).
- **Database tests run locally too.**
  - `npm test` and `npm run test:coverage` start a throwaway MySQL in Docker for the tests below `tests/db/` when `TEST_DATABASE_URL` isn't set, and remove it afterwards.
  - Docker must be running. Without Docker and without `TEST_DATABASE_URL`, the run fails: database tests never skip.
  - A run without `tests/db/` files starts nothing.
  - Don't start your own test MySQL. Set `TEST_DATABASE_URL` (a database name ending in `_test`, with the migrations applied) only to reuse a database of your own.
- **No skip or focus markers:** `.skip`, `.only`, `skipIf`/`runIf`, `xit`/`xdescribe`, `fit` and `ctx.skip()` are refused, with no exception, also in `tests/db/`. No `.fails` or `.todo` either. Ask before you add a coverage ignore hint: it needs the developer's yes, and CI then also needs an entry in `.github/quality-gate-exceptions.json` (section 7). Tests describe only behaviour to keep. A known bug gets an issue (a security bug doesn't, section 10), and its test ships with the fix.
- **Time-dependent code is tested in several time zones:** `describeInEachTimeZone` (Berlin, UTC, New York, Tokyo), or `runInTimeZone` with `NON_BERLIN_TIME_ZONES`, from `tests/time-zone.ts`.
- **Test data is made up** (section 10).

### Browser tests (Playwright)

- **When one is required.** A PR that adds or changes a core user flow adds or updates a browser test in `e2e/`, for example for:
  - recording and signing work;
  - the hand-over;
  - corrections;
  - exports;
  - user management and sign-in.

  Everything else gets fast component tests (`*.test.tsx`, jsdom).

- The `e2e` CI job runs the Playwright smoke tests in `e2e/` against a production build, and `all-required` needs it. Run them before you push a change to a flow they cover (sign-in, 2FA and password reset, the Schulbegleiter's day view, entry form, signature and overlap refusal, corrections and their confirmation or rejection, the month hand-over and lock, the admin's child dialog and export): `npx playwright install chromium` once, then `npm run test:e2e` with Docker running. It builds the app, starts a throwaway MySQL and S3 server and removes them afterwards. See "End-to-end tests" in the README.
- Write them like the existing specs: `getByRole`/`getByLabel`, web-first assertions, no fixed waits (`waitForTimeout`); wait for a real signal instead (a heading, a URL, `data-ready` on the signature canvas). Every test seeds its own data (`e2e/seed.ts`) and must pass in any order and on any day of the week.
- **Also stable by design:** "today" comes from the server's Berlin date, and nothing depends on the time of day. Specs in `e2e/admin/` run in a desktop browser, those in `e2e/schulbegleiter/` on a phone.
- In CI a test that passes only on a retry is flaky, and a flaky test fails the job (`failOnFlakyTests`). Find and fix the cause; never add retries or longer timeouts to hide it.
- The `e2e` job is frozen like the `test` job: `scripts/check-quality-gates.mjs` keeps its canonical copy. Only a check step added at its end passes, or a neutral change with a recorded approval (section 7). The same check holds the retries and time limits in `playwright.config.ts`, the `test:e2e` script (exactly `playwright test`) and the code below `e2e/` (no `retries`, `.setTimeout(`, `.skip(`, `.slow(`, `.fixme(` or `.fail(`, and a `timeout: N` only up to the config's expect limit) to what they are or stricter, with no exception. Every browser test runs: no `testIgnore`, `grep`, `grepInvert`, `shard` or other `testMatch`, and the summary reporter fails the job when a test was skipped or a spec file below `e2e/` produced no test. New spec files in `e2e/admin/` or `e2e/schulbegleiter/` need no change to the job.

## 6. Git and PRs

- **Branches.** Branch from `main`, or from the branch of the PR you build on. Name it `<type>/<topic>`, for example `fix/month-handover-berlin`. Never commit to `main`.
- **Commits** are conventional: `type(scope): what changed`, for example `fix(timesheet): use the Berlin date as "today"`. Types: `feat`, `fix`, `test`, `docs`, `refactor`, `ci`, `build`, `chore`. End every message with the trailer of the model that wrote it, for example `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **No shortcuts.** Never `--no-verify`: the pre-commit hook runs Prettier. Never a bare `git stash`: all worktrees share one stash. Set work aside with a WIP commit.
- **Push and open PRs only when the developer asks.**
- **The PR body** has four parts:
  1. What was built, in plain words: for whom, on which screen, with which data and permissions.
  2. Decisions: what the PR decides, and the `DECISIONS.md` entries it adds or updates.
  3. Tests, with proof: for a fix, the test that failed on the old code, with its output.
  4. What was checked, with commands and exit codes, and what wasn't.

  End it with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

- **Stacked PRs.** A PR that builds on another targets that PR's branch. Bring it up to date by merging the base into it (`git merge origin/<base>`), not by rebasing.
- **Merging** uses merge commits. Only the developer merges, or an agent with the developer's explicit permission for that PR.
- **Reviews.** Before the developer merges, an independent review runs with [`skills/review-pr`](skills/review-pr/SKILL.md).

## 7. Protections and approvals

CI is the gate and the hooks in `.claude/hooks/` a speed bump, both against mistakes, not attackers. A hook asks the developer before a guarded change, also to the two subsections below or section 8, and blocks it where no one would be asked.

**The basic rule:** never weaken, skip or work around a check, test, threshold or CI step to make something pass. Fix the cause. If an exception seems unavoidable, explain in the chat what changes, why no real fix is possible, and the risks, then wait for the developer's explicit yes. When a hook asks or refuses, stop and explain.

- **Frozen:** the `dependency-audit`, `test`, `e2e` and `all-required` jobs and the workflow's `on:` and `env:` match canonical copies in the check scripts. Any change needs a yes. A change that is neither stricter nor an approved neutral change (below) also needs the code owner. The audit job's last step runs `scripts/check-runtime-versions.mjs`: the frozen jobs take their Node from `.nvmrc`, and this step holds `.nvmrc` to production, so it is frozen with them.
- **A stricter change** goes in one PR, with its canonical copy updated, and becomes the floor.
- **A neutral change** to one line of the `test` or `e2e` job also goes in one PR. Examples are another MySQL image or Node version, or a step's new name. It needs the developer's yes, the same change in the canonical copy, and one entry per changed line in `.github/ci-job-changes.json`: the job, the old and new line exactly as the check prints them, a reason, `approvedBy` (the GitHub login of whoever said yes) and `approvedOn`. Record only a yes the developer gave in the chat. The entry stays for as long as the job has that line; remove it in the PR that changes the line again. Some changes have no such route and need the code owner: `run:`, `shell:`, `if:`, `continue-on-error:`, `uses:` or `needs:`, a line added, removed or moved, the `all-required` job, and the `dependency-audit` job. A neutral change passes only once this route is on the base branch, because the base branch's copy of the check runs too.
- **Never weaken a Server Action guard** without a yes and an approval record (section 8, `scripts/check-action-guards.mjs`).
- **Ask before you change** a check script named in this section, `scripts/test-modes-reporter.mjs`, a hook or `.claude/settings.json`.
- **A hook that can't run** blocks every edit and shell call: fix it by hand in a terminal.

### DEPENDENCY OVERRIDES AND THE AUDIT GATE

When the audit fails, upgrade, replace or remove the package. `dependency-guard.mjs` asks; `scripts/check-dependency-policy.mjs` holds the exact rules.

- Ask before you add or change an npm override or its record in `.github/dependency-overrides.json`.
- Ask before you run `npm audit fix --force` or change npm's audit settings.
- Ask before you add or change an accepted finding of the container image (under `"image"` in `.github/accepted-advisories.json`, see `scripts/check-image-scan.mjs`). Every build installs Alpine's current fixes, so a finding of the base image that waits for Alpine or a Node image never fails a pull request; once its deadline passes, the developer decides.
- Never add an `.npmrc` or `npm-shrinkwrap.json`, in any folder, not even with a yes.

### TEST COVERAGE AND THE TEST GATES

When a gate fails, add or fix tests. The coverage floor in `vitest.config.mts` only goes up; changed lines need 80% (`scripts/check-changed-coverage.mjs`). `quality-gate-guard.mjs` asks; `scripts/check-quality-gates.mjs` holds the exact rules.

- Ask before you lower a coverage threshold, narrow which tests run or count, or add a coverage ignore hint. CI then also needs an entry in `.github/quality-gate-exceptions.json`.
- Never, not even with a yes:
  - use `.fails` or `.todo`: a bug's test ships with its fix;
  - skip or focus a test, also in `tests/db/`: database tests never skip, locally they start their own MySQL;
  - add retries or time to browser tests: a flaky test fails the job, so fix its cause.
- New tests and new browser specs are always welcome.

## 8. SERVER ACTION GUARDS AND LOOSENING APPROVALS

An entry of `scripts/action-guards.json` **loosens** when it is weaker than the same action's entry on the base branch (from the weakest to the strictest: `{ "public": "<why>" }`, `requireAuth`, `requireAdmin`, `requireOwner`), or when a new action is public. A new action that is weaker than the strictest entry the same change removes loosens too: it may be that action renamed. A stricter entry and any other new action with a guard do not loosen; an action that still exists can never leave the table. Never loosen an entry without first explaining it to the user in the chat (which action, who could call it then, why) and getting an explicit yes. Then record that approval next to the entry, and keep it there for as long as the entry stays that weak:

```json
"fooAction": {
  "guard": "requireAuth",
  "approval": {
    "from": "requireAdmin",
    "reason": "Why the weaker entry is right, in at least a sentence.",
    "approvedBy": "@<GitHub login of the person who said yes>",
    "approvedOn": "YYYY-MM-DD"
  }
}
```

`"from"` is the entry on the base branch, `"new"` for a new public action (`{ "public": "<why>", "approval": { … } }`). For a possible rename, `"from"` is the strictest removed entry, and `"renamedFrom": "<removed action>"` names an action removed at that level. There is no review date: unlike an npm override, a loosening is a decision about who may do what, not a workaround that should go away.

- **CI:** `scripts/check-action-guards.mjs --base <ref>` compares the table with its copy at the merge base (pull request: the base branch; push to main: the commit before the push). It fails on a loosening without a complete record, a record whose `"from"` (or `"renamedFrom"`) does not match the change, a record without its loosening, and a record dropped while its entry stays as weak. In CI, `--base` is required.
- **Claude Code:** the PreToolUse hook `.claude/hooks/action-guards-guard.mjs` asks the user before an edit that loosens an entry (a possible rename included, also when the old action went in an earlier edit since the last commit) or adds or changes an approval record, and before a change to the check, the hook, `.claude/settings.json`, the CI step that runs the check or this section; it blocks them in permission modes where no one would be asked. A shell command that may write these files is asked about too; it reads shell commands with the reader of `.claude/hooks/dependency-guard.mjs` (whose own hook asks before that file changes), and while that file cannot be loaded, for example during a merge conflict, it still checks every Edit, Write and MultiEdit and asks about every shell command. It is a speed bump, not the gate. If it cannot run, Claude Code blocks every Edit, Write and Bash call (`onFailure: "block"`); fix it by hand in a terminal.

## 9. Documentation: decisions and the current state

- **Decisions** go into [`docs-internal/DECISIONS.md`](docs-internal/DECISIONS.md): what was decided, why, and its status (built, planned, kept as is, proposed). The entry goes into the PR that makes or implements the decision. When a planned decision is built, its status is updated in the same PR.
- **The current state is documented.** A PR that changes it updates the matching document in the same PR:
  - [`docs-internal/ARCHITECTURE.md`](docs-internal/ARCHITECTURE.md): how the system works now, and the source of truth for the facade, service and use case hierarchy. It covers the layers and what lint enforces, the important flows (corrections, the audit log, the data-subject export) and the checks.
  - The user help in [`docs/`](docs/), whenever behaviour that users see changes. It is a German Mintlify site: pages in `docs/admin/`, `docs/schulbegleiter/` and `docs/erste-schritte/`, navigation in `docs/docs.json`, screenshots in `docs/images/`. Preview it with `npm run docs:dev`; `npm run docs:check` finds broken links.
  - [`README.md`](README.md): setup and pointers.
  - [`docs-internal/architecture/dependency-graph.md`](docs-internal/architecture/dependency-graph.md): generated by `npm run docs:graph`, never edited by hand.
- **Rule of thumb:** if a reader of the docs would be surprised by the change, the docs are part of the change. Docs that contradict the code are a bug.
- **Private notes stay out of the repository:** security findings, and anything specific to a partner organisation (section 10).

## 10. Public repo and security

Anyone can read this repository: the code, the docs, the issues, the PRs and the commits.

- **Never name a partner organisation**, in code, tests, docs, issues, PRs or commits. Write "from partner feedback".
- **No personal data in tests, fixtures, seeds or screenshots.** Use made-up names and addresses, never real people, children or schools.
- **No secrets**, and no live URL of the app outside the user help.
- **Security findings never go into issues, PRs, commit messages or code comments.** Tell the developer, who keeps them privately.

## 11. Skills

A skill is the procedure for one kind of task. Read the matching skill before you start that task. When you change a convention, update its skill in the same PR.

| Skill                                                          | When to use it                                                                                        |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [`review-pr`](skills/review-pr/SKILL.md)                       | An independent review of a pull request before the developer merges it, a re-review or a final review |
| [`fix-bug-with-test`](skills/fix-bug-with-test/SKILL.md)       | Fix a bug from an issue, together with the test that fails on the old code                            |
| [`update-branch`](skills/update-branch/SKILL.md)               | Bring a PR up to date with main, or a stacked PR with the PR below it                                 |
| [`write-tests-for-area`](skills/write-tests-for-area/SKILL.md) | Cover an area of the app with tests, in a test-only PR                                                |

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
