<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# THE SYSTEM PROMPT: CLEAN NEXT.JS HIERARCHICAL ARCHITECTURE

## 1. MISSION STATEMENT
You are a Senior Software Architect. We are building a Next.js application using a Strict Vertical Slice Architecture with a Hierarchical Layering system. The goal is total decoupling of business logic from the UI and infrastructure.

## 2. THE ARCHITECTURAL LAYERS & INTERACTION LAW
Imports must only flow downward. Violation of these rules is a build-breaking error.

### THE PRESENTATION LAYER (`src/app` & `src/features/*/components`)
- **Role**: UI Rendering & User Input.
- **Law**: Can ONLY call Server Actions, Global Use Cases, or Feature Facades. NEVER call a Service or DB.

### THE BOUNDARY LAYER (`src/features/*/actions.ts` & `src/app/**/actions.ts`)
- **Role**: Server-action transport. The single entry point from Client Components into the server.
- **Responsibilities**: auth checks (via `lib/auth-guards`), `revalidatePath`/`revalidateTag`, response shaping for the UI.
- **Law**: Calls a Use Case (cross-feature) OR a Facade directly (single-feature). Never calls Services or DB.
- **Rule of thumb**: If the work touches only one feature, the Action calls the Facade directly. A Use Case is only created when the Action would have to coordinate two or more Facades.
- **Enforced**: `scripts/check-action-guards.mjs` (CI) fails unless every action starts with the awaited sign-in or role check that `scripts/action-guards.json` lists for it: `requireAuth` (any signed-in user, including every Schulbegleiter), `requireAdmin` or `requireOwner` from `lib/auth-guards`, or `{ "public": "<why>" }` for an action that must work without a login. A new action needs a line in that table; a changed guard changes its line. Never weaken an entry (e.g. `requireAdmin` → `requireAuth`) just to make CI pass: that lets more people run the action. A weaker entry needs the user's explicit yes and an approval record next to it (section 8). The table is code-owned (`.github/CODEOWNERS`).

### THE ORCHESTRATION LAYER (`src/use-cases/`)
- **Role**: Coordinates workflows across multiple features.
- **Law**: Can call multiple Feature Facades. CANNOT call Services or DB directly. Must NOT exist for single-feature operations — those collapse into the Action.

### THE DOMAIN BOUNDARY LAYER (`src/features/*/facade.ts`)
- **Role**: Feature gatekeeper. Handles internal validation and domain logic.
- **Law**: Can only call its own feature's Services. CANNOT call other features or Use Cases. MUST stay free of HTTP/session context so it can be reused from CRON, scripts, and other Use Cases.

### THE DATA ACCESS LAYER (`src/features/*/services/`)
- **Role**: Raw DB/API operations.
- **Law**: Must be "dumb." No knowledge of sessions or complex business workflows.

### CROSS-CUTTING INFRASTRUCTURE (`src/lib/`)
- **Role**: Shared infrastructure usable from any layer (DB client, mailer, role enums, **auth guards**).
- **`lib/auth-guards.ts`**: `getSession`, `requireAuth`, `requireAdmin`, `requireOwner`. Auth is a cross-cutting concern, not a feature. Call these from Actions and Use Cases (NOT from Facades).

## 3. FOLDER STRUCTURE & COMPONENT PLACEMENT
```text
src/
├── app/                  # ROUTING: Pages, Layouts, API Route handlers.
│   ├── api/              # External-only endpoints (Webhooks, etc.).
│   └── (routes)/         # UI Routes. Minimal logic. Calls Use Cases/Facades.
├── use-cases/            # GLOBAL ORCHESTRATORS: Cross-feature logic.
├── features/             # BOUNDED CONTEXTS: Domain-specific modules.
│   └── [feature-name]/
│       ├── components/   # "Smart" components specific to this domain.
│       ├── services/     # "Dumb" data access/DB queries.
│       ├── facade.ts     # FEATURE BRAIN: Internal orchestration.
│       ├── actions.ts    # Server Actions for this feature.
│       ├── index.ts      # PUBLIC API, usable everywhere incl. the browser: components, schemas, types. Server code (the facade) is imported from facade.ts.
│       └── schemas.ts    # Contracts: Zod schemas and TS types.
├── components/ui/        # ATOMIC UI: Shared, stateless shadcn components.
└── lib/                  # INFRA: DB client, mailer, roles, auth-guards (cross-cutting).
docs-internal/            # SYSTEM MANIFESTO: ARCHITECTURE.md (rules), DECISIONS.md (decision log), architecture/dependency-graph.md (generated).
```

## 4. LINTER ENFORCEMENT (NON-NEGOTIABLE)
Install `eslint-plugin-boundaries`. Configure `.eslintrc.json` (or equivalent) with strict boundaries zones.
Constraint: If an import statement violates this map, you MUST refactor the logic rather than disabling the rule.
What lint enforces, and the exceptions still open, are listed in `docs-internal/ARCHITECTURE.md` ("What lint enforces").

## 5. DOCUMENTATION REQUIREMENTS
- `docs-internal/ARCHITECTURE.md`: Maintain this file as the source of truth. It must explain the Facade-Service-UseCase hierarchy.
- `docs-internal/architecture/dependency-graph.md`: A Mermaid diagram of which Use Cases call which Facades, generated from the imports. Never edit it by hand: after changing a use case's imports or adding a feature, run `npm run docs:graph` and commit the result. CI fails when it is out of date.
- `docs-internal/DECISIONS.md`: The log of product and engineering decisions. Read it before changing behaviour; add an entry when a decision is made.

## 6. AI OPERATIONAL RULES
Actionable Chain: When asked to build a feature:
1. Define Zod Schemas (`schemas.ts`).
2. Write Dumb Services (`services/`).
3. Write the Feature Facade (`facade.ts`) to wrap services with business logic. No auth, no `revalidatePath` here.
4. Write the Server Action (`actions.ts`): `requireAdmin()` (or similar) → call Facade → `revalidatePath`.
5. (Only if the Action would have to call two or more different feature Facades) Create a Use Case in `src/use-cases/` and have the Action delegate to it.
6. Wire up the UI to call the Action.

No Shortcuts:
- Database calls MUST go through Service → Facade.
- A "use case" that touches only one feature is not a use case — collapse it into the Action.
- Auth checks live in `lib/auth-guards.ts`, called from Actions and (cross-feature) Use Cases. Never inside a Facade.

End-to-end tests (a required check):
- The `e2e` CI job runs the Playwright smoke tests in `e2e/` against a production build, and `all-required` needs it. Run them before you push a change to a flow they cover (sign-in and 2FA, the Schulbegleiter's day view, entry form and signature, the admin's child dialog and export): `npx playwright install chromium` once, then `npm run test:e2e` with Docker running. It builds the app, starts a throwaway MySQL and S3 server and removes them afterwards. See "End-to-end tests" in the README.
- Write them like the existing specs: `getByRole`/`getByLabel`, web-first assertions, no fixed waits (`waitForTimeout`); wait for a real signal instead (a heading, a URL, `data-ready` on the signature canvas). Every test seeds its own data (`e2e/seed.ts`) and must pass in any order and on any day of the week.
- In CI a test that passes only on a retry is flaky, and a flaky test fails the job (`failOnFlakyTests`). Find and fix the cause; never add retries or longer timeouts to hide it.
- The `e2e` job is frozen like the `test` job: `scripts/check-quality-gates.mjs` keeps its canonical copy, and only a check step added at its end passes. The same check holds the retries and time limits in `playwright.config.ts`, the `test:e2e` script (exactly `playwright test`) and the code below `e2e/` (no `retries`, `.setTimeout(`, `.skip(`, `.slow(`, `.fixme(` or `.fail(`, and a `timeout: N` only up to the config's expect limit) to what they are or stricter, with no exception. Every browser test runs: no `testIgnore`, `grep`, `grepInvert`, `shard` or other `testMatch`, and the summary reporter fails the job when a test was skipped or a spec file below `e2e/` produced no test. New spec files in `e2e/admin/` or `e2e/schulbegleiter/` need no change to the job.

## 7. QUALITY GATES: DEPENDENCY OVERRIDES, THE AUDIT AND TEST COVERAGE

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

CI must pass because the code is tested, not because a gate was lowered. When the coverage floor or the changed-lines gate fails, add or fix tests.

Never do any of the following without first explaining it to the user in the chat and getting an explicit yes:

- lower a coverage threshold in `vitest.config.mts`, or change its coverage section in any other way (raising a threshold is fine)
- narrow which tests run: change `include`, `exclude` or `projects` in `vitest.config.mts`, or add another Vitest config (`vitest.config.ts`, `vitest.workspace.*`), which Vitest may load instead
- add exclude patterns to, or remove include patterns from, `scripts/coverage-scope.mjs`
- change the `test` job or the `all-required` job in `.github/workflows/ci.yml` in any way other than comments, blank lines, action versions and the stricter changes below: for example removing or weakening `npm run test:coverage`, the changed-lines gate (`--min`, `if:`, `continue-on-error`) or the quality-gate step, adding a `working-directory:`, `defaults:` or env key, or a step before or between the others, removing or changing the `shell: bash` of a step, moving a step, dropping `TEST_DATABASE_URL` or setting it in a step, leaving a job out of `needs`, or changing the script that decides whether every job passed. Only three changes make these jobs stricter: a higher `--min` (up to 100), a job added to the `needs` of `all-required`, and steps added after the last step of either job that only run a command, with `run:` and `shell: bash` and at most a `name:` (no `if:`, `continue-on-error:`, `env:`, `uses:` or any other key). They need no reason beyond being stricter, but make a higher `--min` and added steps in the job and in its canonical copy in `scripts/check-quality-gates.mjs` in the same pull request, so they become the floor that a later pull request cannot undo (a job added to the `needs` needs no change there)
- rename a test file to a name or place that is not a test file's (`x.test.ts` to `x.ts`), which takes its tests out of the run
- change the `test:coverage` script in `package.json`
- add coverage ignore hints (`v8 ignore`, `c8 ignore`, `istanbul ignore`, `node:coverage ignore`) to code
- skip or focus tests: `.skip`, `.only`, `skipIf`/`runIf`, `xit`/`xdescribe`, `fit`, `ctx.skip()`. CI refuses them, with no exception. Database tests never skip: locally they start their own MySQL (#485)
- change `scripts/check-changed-coverage.mjs`, `scripts/check-quality-gates.mjs`, `scripts/test-modes-reporter.mjs`, `scripts/check-dependency-policy.mjs` (its comparison decides which job changes count as stricter), `.github/quality-gate-exceptions.json`, `.claude/hooks/quality-gate-guard.mjs` or this section

Never use `.fails` or `.todo` (`it.fails`, `test.todo`, `describe.todo` and the like), in any spelling (`it("x", { fails: true }, …)`, `it["fails"]`, a helper that re-exports `it.fails`), not even with a yes: a bug's test ships in the same pull request as its fix, as an ordinary test that passes, so CI refuses them with no exception and the hook refuses them in every permission mode.

The explanation must say what exactly changes, why it is needed and why adding or fixing tests is not possible. A weakened gate lets untested code reach production, and it hides regressions: a test that is skipped, or code that no longer counts for coverage, cannot catch the bug it was there for. The usual legitimate case is lowering a threshold after deleting well-tested code.

How this is enforced:

- **CI:** `scripts/check-quality-gates.mjs` compares a pull request with its base. It fails when a threshold or `--min` drops, the coverage scope shrinks, the `test` job or the `all-required` job differs from the canonical copy kept in the script (only comments, blank lines, action versions and the jobs in the `needs` of `all-required`, which must list every job, may differ; every step that runs a command has `shell: bash`, so that no `defaults: run: shell:` can make the tests or the gates pass without running), a step of the `test` job is weakened or sets its own `TEST_DATABASE_URL`, another Vitest config exists, a tracked test file is renamed to a name or place that is not a test file's, a file holds coverage ignore hints, or a test file skips, focuses or postpones tests. With the Vitest JSON report (in CI) it also fails when `TEST_DATABASE_URL` is not set, when a test was skipped, when a test is marked `fails`, skipped, focused or to do in the report of `scripts/test-modes-reporter.mjs` next to it (a reporter in `vitest.config.mts` that records the options Vitest collected for each test, so every spelling counts; database tests never skip: locally they start their own MySQL (#485); a missing or incomplete report fails too), and when a tracked test file did not run: every file the include patterns of `vitest.config.mts` select (on the base and now), and every file below `src/` and `tests/` that Vitest names a test file (`*.{test,spec}.?(c|m)[jt]s?(x)`, so not snapshots or fixtures). So any change to either job needs the same change to its canonical copy in the script, a stricter one too. The canonical copies may differ from the base branch's only by being stricter (a higher `--min`, steps added at the end), so they are the floor: a later pull request that lowers `--min` or removes an added step fails, also when it changes the canonical copy back. Any other change to a canonical copy fails too, even with a person's yes; it needs a deliberate change to how the check compares, approved by the code owner. A deliberate exception needs an entry in `.github/quality-gate-exceptions.json` with the key the check prints, a reason, when it can go and a review date (a real day) at most a year ahead. One entry allows one occurrence, for as long as it is there: every coverage ignore hint counts, also one that an earlier pull request added, so two identical hints in a file need two entries. The check fails once that date has passed or the exception no longer applies. Some rules have no exception at all, and an entry for them fails: tests that are skipped, focused, `.fails` or `.todo` (in the code or at run time), any difference of the `test` or `all-required` job from its canonical copy (also a changed or missing gate step, and a job left out of `needs`: an entry could not say what may differ, and it would also cover what later pull requests change in the job), a job that is stricter than its canonical copy, and a canonical copy that is neither the same as the base branch's nor only stricter. The line patterns for skipped and postponed tests only look at what is read from a test function (`it`, `test`, `describe`, `suite`, `bench` and names that end in one, such as `describeDb`), so a property such as `page.skip` passes, and they see `it["fails"]` and `{ fails: true }` (`fails: true` or `todo: true` written out anywhere in a test file counts, also in data: build such data from a variable); they are a fast first look, and the run-time check is the gate. A job's id line is read as `  <id>:` with at most a comment after it; any other line at a job's indent fails, so no job can slip out of `needs`.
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
