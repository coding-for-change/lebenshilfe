<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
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
- **Lint enforces the layers** (`eslint-plugin-boundaries`, #385). If an import breaks a rule, refactor the code; never disable the rule. Where this file claims an enforcement that doesn't exist, add the enforcement rather than delete the claim.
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
  - `shiftTime` exists twice: in `src/lib/dates.ts` for the entry form's quarter-hour hint, and in `src/features/kostentraeger-export/format.ts` for the export. They already read a malformed time differently, and a fix needs both.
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
- `node scripts/check-action-guards.mjs --base origin/main`: every Server Action starts with its listed guard, and no entry got weaker without an approval.
- `node scripts/check-action-calls.mjs`: client code calls every Server Action through `runAction()`.
- `node scripts/check-admin-page-guards.mjs`: every page under `src/app/admin` checks admin access itself.
- `node scripts/generate-dependency-graph.mjs --check`: the dependency diagram is up to date.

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
- **No skip or focus markers:** `.skip`, `.only`, `skipIf`/`runIf`, `xit`/`xdescribe`, `fit` and `ctx.skip()` are refused, with no exception, also in `tests/db/`. No `.fails` or `.todo` either, and no coverage ignore hints. Tests describe only behaviour to keep. A known bug gets an issue (a security bug doesn't, section 10), and its test ships with the fix.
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

- The `e2e` CI job runs the Playwright smoke tests in `e2e/` against a production build, and `all-required` needs it. Run them before you push a change to a flow they cover (sign-in and 2FA, the Schulbegleiter's day view, entry form and signature, the admin's child dialog and export): `npx playwright install chromium` once, then `npm run test:e2e` with Docker running. It builds the app, starts a throwaway MySQL and S3 server and removes them afterwards. See "End-to-end tests" in the README.
- Write them like the existing specs: `getByRole`/`getByLabel`, web-first assertions, no fixed waits (`waitForTimeout`); wait for a real signal instead (a heading, a URL, `data-ready` on the signature canvas). Every test seeds its own data (`e2e/seed.ts`) and must pass in any order and on any day of the week.
- **Also stable by design:** "today" comes from the server's Berlin date, and nothing depends on the time of day. Specs in `e2e/admin/` run in a desktop browser, those in `e2e/schulbegleiter/` on a phone.
- In CI a test that passes only on a retry is flaky, and a flaky test fails the job (`failOnFlakyTests`). Find and fix the cause; never add retries or longer timeouts to hide it.
- The `e2e` job is frozen like the `test` job: `scripts/check-quality-gates.mjs` keeps its canonical copy, and only a check step added at its end passes. The same check holds the retries and time limits in `playwright.config.ts`, the `test:e2e` script (exactly `playwright test`) and the code below `e2e/` (no `retries`, `.setTimeout(`, `.skip(`, `.slow(`, `.fixme(` or `.fail(`, and a `timeout: N` only up to the config's expect limit) to what they are or stricter, with no exception. Every browser test runs: no `testIgnore`, `grep`, `grepInvert`, `shard` or other `testMatch`, and the summary reporter fails the job when a test was skipped or a spec file below `e2e/` produced no test. New spec files in `e2e/admin/` or `e2e/schulbegleiter/` need no change to the job.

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

CI and three agent hooks keep untested or vulnerable code from slipping in. They are built against mistakes and quiet shortcuts, not against attackers: CI is the gate, the hooks are a speed bump.

**The basic rule:** never weaken, skip or work around a check, test, threshold or CI step to make something pass. Fix the cause. If an exception seems unavoidable, explain in the chat what changes, why, and the risks, and wait for the developer's explicit yes.

- **Frozen in CI.** The `dependency-audit`, `test`, `e2e` and `all-required` jobs in `.github/workflows/ci.yml` must match the canonical copies in `scripts/check-dependency-policy.mjs` and `scripts/check-quality-gates.mjs`. The coverage thresholds in `vitest.config.mts` and the `--min 80` only go up, and the coverage scope (`scripts/coverage-scope.mjs`) only grows.
- **A stricter change** takes one PR: the job and its canonical copy change together. The hooks ask about the canonical copy, so it still needs the developer's yes.
- **A neutral change** to a frozen job (another Node or MySQL version, a renamed step) has no route yet. Planned: a recorded approval, like an npm override. Until then it needs a change to how the check compares, approved by the code owner.
- **An npm override** needs the developer's yes and an entry in `.github/dependency-overrides.json` (below).
- **A weaker guard for a Server Action** in `scripts/action-guards.json` needs the developer's yes and an approval record next to the entry (section 8).
- **The hooks.** `.claude/settings.json` runs `dependency-guard.mjs`, `quality-gate-guard.mjs` and `action-guards-guard.mjs` from `.claude/hooks/` before every Edit, Write, MultiEdit and Bash call. They ask the developer before a change to a guarded file or rule, and block it where no one would be asked. `.fails` and `.todo` are refused outright. If a hook asks or refuses, stop and explain; never work around it.

The full rules follow. The hooks guard the two subsections below and section 8 word for word, so any change to them asks the developer first.

### DEPENDENCY OVERRIDES AND THE AUDIT GATE

The CI dependency audit (`npm audit --audit-level=high --include=dev --include=optional --include=peer --offline=false --package-lock=true`) must pass because the vulnerable code is gone, not because it is hidden. It covers dev dependencies too: the production image ships them. It always asks the registry, and checks the versions locked in `package-lock.json`. When it fails, fix the cause, in this order:

1. Upgrade the package that pulls in the vulnerable dependency.
2. Replace that package, or remove it if we barely use it.
3. Only if neither is possible: an npm override, approved by a person.

Never do any of the following without first explaining it to the user in the chat and getting an explicit yes:

- add or change `overrides` in `package.json` (yarn `resolutions` and `pnpm.overrides` are not allowed at all)
- edit `.github/dependency-overrides.json`
- change the `on:` trigger or the workflow-level `env:`, add another top-level key such as `defaults:`, or change the `dependency-audit` job in `.github/workflows/ci.yml`: lowering `--audit-level`, dropping an `--include`, `--offline=false` or `--package-lock=true`, adding `continue-on-error`, `if:`, `|| true`, `env:`, `working-directory:`, `defaults:` or a step before or between the others, removing a step, or removing or changing the `shell: bash` of a step. Only two changes make the job stricter: a stricter `--audit-level` (`moderate`, `low` or `info` instead of `high`), and steps added after its last step that only run a command, with `run:` and `shell: bash` and at most a `name:` (no `if:`, `continue-on-error:`, `env:`, `uses:` or any other key). They need no reason beyond being stricter, but make each in the job and in its canonical copy in `scripts/check-dependency-policy.mjs` in the same pull request, so it becomes the floor that a later pull request cannot undo
- add or change an `.npmrc` in any folder of the repository. The repository must not have one: settings there such as `offline=true` or `package-lock=false` make the audit pass with vulnerable packages in the lockfile, and npm has too many settings to allow some safely. Adding one needs a deliberate change to `scripts/check-dependency-policy.mjs`, approved by the code owner.
- add or change an `npm-shrinkwrap.json` in any folder of the repository, also with `npm shrinkwrap`. The repository must not have one: npm reads it instead of `package-lock.json`, so the audit would check its versions while the Docker image installs the ones locked in `package-lock.json`. Adding one needs a deliberate change to `scripts/check-dependency-policy.mjs`, approved by the code owner.
- change npm's audit settings in your own `~/.npmrc` with `npm config set`: `audit`, `audit-level`, `omit`, `include`, `production`, `only`, `registry`, `offline`, `package-lock`, `userconfig` or `globalconfig`
- run `npm audit fix --force` (or `-f`)
- change `scripts/check-dependency-policy.mjs`, `.claude/hooks/dependency-guard.mjs`, `.claude/settings.json` or this section

The explanation must say what exactly changes, which advisory it addresses, why upgrading, replacing or removing the package is not possible, and what the risks are. An override forces a package version that its parent package was never released or tested with, so it can break that package at runtime; it can silence a finding while the vulnerable code stays reachable; and it hides that a dependency is unmaintained.

How this is enforced:

- **CI:** `scripts/check-dependency-policy.mjs` fails unless every override is approved in `.github/dependency-overrides.json` with the same value, a reason, the advisories it addresses, when it can go and a review date (a real day) at most a year ahead. It warns 30 days before that date and fails once it has passed. It also fails when the `dependency-audit` job, the workflow's `on:` or `env:` differ from the canonical copy kept in the script (only comments, blank lines and the version of an action may differ; every step that runs a command has `shell: bash`, because a step's own shell wins over any `defaults: run: shell:`, so a no-op shell there such as `"true {0}"` cannot make the check itself pass without running); when the workflow has a top-level line other than `name`, `run-name`, `on`, `permissions`, `env`, `concurrency` or `jobs` written plainly as `key:` (so no `defaults:`, in any YAML spelling); and when the repository contains an `.npmrc` or an `npm-shrinkwrap.json` in any folder and any letter case (outside `node_modules`, `.git` and folders with a checkout of their own). So any change to the audit job needs the same change in the script, a stricter one too. In a pull request the check also compares its canonical copy with the base branch's (`origin/$GITHUB_BASE_REF`; the audit job fetches the whole history): the job's copy may only be the same or stricter in the two ways above, `on:` and `env:` only the same. So the canonical copy is the floor: a later pull request that lowers a raised `--audit-level` or removes an added step fails, also when it changes the canonical copy back. Any other change to the canonical copy fails too, even with a person's yes; it needs a deliberate change to how the check compares, approved by the code owner. While the base branch has no copy of the check yet, and on a push to `main`, the check says so and skips this comparison.
- **Claude Code:** the PreToolUse hook `.claude/hooks/dependency-guard.mjs` asks the user before such a change, and blocks it in permission modes where no one would be asked. It lets the two stricter changes to the audit job through, measured against the file as it is (so undoing one asks), using the comparison of `scripts/check-dependency-policy.mjs`; any other change to the job asks, a comment or a blank line too, and so does every change while that script cannot be loaded. For an `.npmrc` that is any write, also an empty file or `npm config set --location=project`; for an `npm-shrinkwrap.json` any write too, also `npm shrinkwrap`. It reads the audit job the way YAML does, so a comment, also one at column 0, does not end it. When it cannot repeat an Edit of a guarded file (the text to replace is not there as it reads the file), it asks too. In shell commands it refuses a write of a guarded file that it can see for certain (a redirect, `sed -i`, `cp` or `mv` onto it, inline code), so Claude uses Edit and the user sees the diff. When it cannot tell what a command changes and the line names a guarded file, it asks, for example for `git checkout -- <path>`. Plain reads (`git status`, `cat`, `grep`, the tests) pass, and so does a file that is only named, as in a commit message. It is a speed bump, not the gate: a determined command can get past it.
- **If the hook cannot run** (no `node` on the PATH Claude Code sees, a checkout without the hook file, or a syntax error in it, such as merge-conflict markers), Claude Code blocks every Edit, Write and Bash call, because the hook is registered with `onFailure: "block"`. Fix it by hand in a terminal. Claude Code versions before 2.1.295 ignore `onFailure` and let the call through instead.

### TEST COVERAGE AND THE TEST GATES

CI must pass because the code is tested, not because a gate was lowered. When the coverage floor or the changed-lines gate fails, add or fix tests. The floor is the full run's coverage rounded down (73/70/67/73 when #485 set it); changed lines need at least 80%.

Never do any of the following without first explaining it to the user in the chat and getting an explicit yes:

- lower a coverage threshold in `vitest.config.mts`, or change its coverage section in any other way (raising a threshold is fine)
- narrow which tests run: change `include`, `exclude` or `projects` in `vitest.config.mts`, or add another Vitest config (`vitest.config.ts`, `vitest.workspace.*`), which Vitest may load instead
- add exclude patterns to, or remove include patterns from, `scripts/coverage-scope.mjs`
- change the `test`, `e2e` or `all-required` job in `.github/workflows/ci.yml` in any way other than comments, blank lines, action versions and the stricter changes below: for example removing or weakening `npm run test:coverage`, the changed-lines gate (`--min`, `if:`, `continue-on-error`) or the quality-gate step, adding a `working-directory:`, `defaults:` or env key, or a step before or between the others, removing or changing the `shell: bash` of a step, moving a step, dropping `TEST_DATABASE_URL` or setting it in a step, leaving a job out of `needs`, or changing the script that decides whether every job passed. Only three changes make these jobs stricter: a higher `--min` (up to 100), a job added to the `needs` of `all-required`, and steps added after the last step of either job that only run a command, with `run:` and `shell: bash` and at most a `name:` (no `if:`, `continue-on-error:`, `env:`, `uses:` or any other key). They need no reason beyond being stricter, but make a higher `--min` and added steps in the job and in its canonical copy in `scripts/check-quality-gates.mjs` in the same pull request, so they become the floor that a later pull request cannot undo (a job added to the `needs` needs no change there)
- rename a test file to a name or place that is not a test file's (`x.test.ts` to `x.ts`), which takes its tests out of the run
- change the `test:coverage` script in `package.json`
- add coverage ignore hints (`v8 ignore`, `c8 ignore`, `istanbul ignore`, `node:coverage ignore`) to code
- skip or focus tests: `.skip`, `.only`, `skipIf`/`runIf`, `xit`/`xdescribe`, `fit`, `ctx.skip()`. CI refuses them, with no exception. Database tests never skip: locally they start their own MySQL (#485)
- raise the browser tests' retries (at most 2 in CI) or time limits, or mark a browser test slow, fixme or expected to fail. A flaky test fails the job: fix its cause. New browser tests are always welcome
- change `scripts/check-changed-coverage.mjs`, `scripts/check-quality-gates.mjs`, `scripts/test-modes-reporter.mjs`, `scripts/check-dependency-policy.mjs` (its comparison decides which job changes count as stricter), `.github/quality-gate-exceptions.json`, `.claude/hooks/quality-gate-guard.mjs` or this section

Never use `.fails` or `.todo` (`it.fails`, `test.todo`, `describe.todo` and the like), in any spelling (`it("x", { fails: true }, …)`, `it["fails"]`, a helper that re-exports `it.fails`), not even with a yes: a bug's test ships in the same pull request as its fix, as an ordinary test that passes, so CI refuses them with no exception and the hook refuses them in every permission mode.

The explanation must say what exactly changes, why it is needed and why adding or fixing tests is not possible. A weakened gate lets untested code reach production, and it hides regressions: a test that is skipped, or code that no longer counts for coverage, cannot catch the bug it was there for. The usual legitimate case is lowering a threshold after deleting well-tested code.

How this is enforced:

- **CI:** `scripts/check-quality-gates.mjs` compares a pull request with its base. It fails when a threshold or `--min` drops, the coverage scope shrinks, the `test` job or the `all-required` job differs from the canonical copy kept in the script (only comments, blank lines, action versions and the jobs in the `needs` of `all-required`, which must list every job, may differ; every step that runs a command has `shell: bash`, so that no `defaults: run: shell:` can make the tests or the gates pass without running), a step of the `test` job is weakened or sets its own `TEST_DATABASE_URL`, another Vitest config exists, a tracked test file is renamed to a name or place that is not a test file's, a file holds coverage ignore hints, or a test file skips, focuses or postpones tests. With the Vitest JSON report (in CI) it also fails when `TEST_DATABASE_URL` is not set, when a test was skipped, when a test is marked `fails`, skipped, focused or to do in the report of `scripts/test-modes-reporter.mjs` next to it (a reporter in `vitest.config.mts` that records the options Vitest collected for each test, so every spelling counts; a missing or incomplete report fails too), and when a tracked test file did not run: every file the include patterns of `vitest.config.mts` select (on the base and now), and every file below `src/` and `tests/` that Vitest names a test file (`*.{test,spec}.?(c|m)[jt]s?(x)`, so not snapshots or fixtures). So any change to either job needs the same change to its canonical copy in the script, a stricter one too. The canonical copies may differ from the base branch's only by being stricter (a higher `--min`, steps added at the end), so they are the floor: a later pull request that lowers `--min` or removes an added step fails, also when it changes the canonical copy back. Any other change to a canonical copy fails too, even with a person's yes; it needs a deliberate change to how the check compares, approved by the code owner. A deliberate exception needs an entry in `.github/quality-gate-exceptions.json` with the key the check prints, a reason, when it can go and a review date (a real day) at most a year ahead. One entry allows one occurrence, for as long as it is there: every coverage ignore hint counts, also one that an earlier pull request added, so two identical hints in a file need two entries. The check fails once that date has passed or the exception no longer applies. Some rules have no exception at all, and an entry for them fails: tests that are skipped, focused, `.fails` or `.todo` (in the code or at run time), any difference of the `test` or `all-required` job from its canonical copy (also a changed or missing gate step, and a job left out of `needs`: an entry could not say what may differ, and it would also cover what later pull requests change in the job), a job that is stricter than its canonical copy, and a canonical copy that is neither the same as the base branch's nor only stricter. The line patterns for skipped and postponed tests only look at what is read from a test function (`it`, `test`, `describe`, `suite`, `bench` and names that end in one, such as `describeDb`), so a property such as `page.skip` passes, and they see `it["fails"]` and `{ fails: true }` (`fails: true` or `todo: true` written out anywhere in a test file counts, also in data: build such data from a variable); they are a fast first look, and the run-time check is the gate. A job's id line is read as `  <id>:` with at most a comment after it; any other line at a job's indent fails, so no job can slip out of `needs`.
- **The base branch's copy is a second opinion, not a guarantee.** In CI the check also runs the base branch's copies of itself and of `scripts/check-changed-coverage.mjs`, and fails when either fails, so loosening one of them alone does not help a pull request. But it runs only because the pull request's own copy calls it: a pull request that changes that copy can also drop the call, and code the test job runs before the check (tests, configs, npm scripts) could change it. These checks catch mistakes and quiet shortcuts, and make them visible in the review; only a workflow that pull requests cannot edit would make them tamper-proof.
- **A stricter change takes one pull request; any other change to a frozen job needs a change to the comparison.** A stricter change changes the job and its canonical copy together. This branch's copy of the check accepts that, because the canonical copy is only stricter than the base branch's; the base branch's copy compares the jobs with its own, older canonical copies and accepts a job that is only stricter than them, so the pull request passes there too. Any other change fails on both: on this branch's copy because a canonical copy may only get stricter, on the base branch's because it expects the old form of the jobs. No exception can allow it. A neutral change (for example a new digest of the MySQL image, or another Node version) has no route yet: the code owner has not decided on one, so until then it needs a deliberate change to how the check compares, approved by the code owner.
- **Claude Code:** the PreToolUse hook `.claude/hooks/quality-gate-guard.mjs` asks the user before such a change, and blocks it in permission modes where no one would be asked. It lets the three stricter changes to the `test` and `all-required` jobs through, measured against the file as it is (so lowering a raised `--min` asks); any other change to them asks, a comment or a blank line too, and so does the change to the canonical copy in the script that a stricter change needs. It refuses an edit that adds `.fails` or `.todo` to a test file in every permission mode, also as `{ fails: true }` or `it["fails"]`, and says why. It asks before a change to `scripts/test-modes-reporter.mjs`. It reads shell commands like the dependency guard does. If its shared code (`scripts/check-quality-gates.mjs`, `scripts/check-dependency-policy.mjs`, `.claude/hooks/dependency-guard.mjs`) cannot be loaded, for example during a merge conflict, it still asks about calls that name a guarded file or skip tests, still refuses an Edit or Write that puts `.fails` or `.todo` into code, and lets the others through with a warning.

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

| Skill                                    | When to use it                                                                                        |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [`review-pr`](skills/review-pr/SKILL.md) | An independent review of a pull request before the developer merges it, a re-review or a final review |
| `fix-bug-with-test`                      | Planned: fix a bug together with the test that fails on the old code                                  |
| `update-branch`                          | Planned: bring a branch or a stack of PRs up to date with its base                                    |
| `write-tests-for-area`                   | Planned: cover an area of the app with tests                                                          |
