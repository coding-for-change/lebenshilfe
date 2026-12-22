---
name: write-tests-for-area
description: Cover one area of this app (a feature, its Server Actions, facade and screens) with tests that pass on today's code and describe behaviour to keep. Every Server Action gets the mandatory permission cases, tests assert outcomes, time-dependent code runs in several time zones, and targeted mutations prove the tests' strength. Bugs found on the way become draft issues and ready tests kept outside the PR. Use for a test-only pull request.
---

# Write tests for an area

A test-only pull request makes an area safer to change: afterwards, a change that breaks the area's behaviour fails a test. It doesn't change app code. It commits only tests that pass today and describe behaviour the developer wants to keep. A bug you find goes to the developer, and its test ships later with its fix ([`fix-bug-with-test`](../fix-bug-with-test/SKILL.md)).

## Before you start

- Read [`AGENTS.md`](../../AGENTS.md), especially section 5.
- **Read the area's code:** `actions.ts`, `facade.ts`, the services, the components, and the use cases and pages that call them. Note each Server Action, its guard in `scripts/action-guards.json`, and whose data it may touch.
- **Read the test helpers, and use them:**
  - `tests/db/helpers.ts`: `describeDb`, the factories (`createUser`, `createChild`, `assign`, `createEntry`, …), `databaseSnapshot`, `auditRecords`, `ok` and `asText`;
  - `tests/session.ts`: `actAs()` picks the signed-in user for the mocked guards (`tests/setup.ts`);
  - `tests/time-zone.ts`: `describeInEachTimeZone`, `runInTimeZone` and `NON_BERLIN_TIME_ZONES`;
  - for exports, `tests/files.ts` and `tests/xlsx.ts`, which read the files back.
- **Don't copy a test helper into a test file,** such as a factory, a session helper or a time-zone helper. If one almost fits, extend it in its shared file, without weakening it (AGENTS.md, section 2, "Reuse before you write").
- **Read the area's entries in [`docs-internal/DECISIONS.md`](../../docs-internal/DECISIONS.md).** A test of a decided rule tests the decided behaviour.
- **Read the area's existing tests,** so you add to them and don't duplicate them. Look for open PRs that change the area (`gh pr list -R coding-for-change/lebenshilfe`): don't pin behaviour they change, and don't duplicate their tests. Test around them, and list what you left out.
- Branch `test/<area>` from `origin/main`. Set up as in AGENTS.md, section 4, with Docker running for the database tests. Run `npm run test:coverage` once and note the coverage of the area's files (`coverage/coverage-summary.json`): that is "before".
- Keep notes, patches and drafts in a unique temporary folder of your own. Never run scripts from a folder that other agents share.

## The tests, in this order

### 1. Every Server Action gets the mandatory cases

- **Each allowed role, with its outcome:** what is saved, what is returned, and what the audit log records.
- **No session** (`actAs(null)`): refused, and nothing changes.
- **A wrong role,** such as a Schulbegleiter calling an admin action: refused, and nothing changes.
- **Someone else's data,** such as another Schulbegleiter's entry or a child who isn't theirs: refused, and nothing changes.

"Nothing changes" is a check, not an assumption: take `databaseSnapshot()` before and after the call and compare them. Tests that need the database go into `tests/db/`, inside `describeDb`. Import from `actions.ts` or `facade.ts`, never from a feature's `index.ts`.

Then the area's rules: the edge cases from `DECISIONS.md`, and the usual ones (holidays, month boundaries and handed-over months, summer time, deleted users, two people on the same child).

### 2. Assert outcomes

- **Rows, values and files, not just "no error".** Read the saved row back and compare its fields; unwrap a result with `ok()` and compare the data; read an export back with `tests/files.ts` or `tests/xlsx.ts` and compare its cells. `expect(result.ok).toBe(true)` alone proves little.
- **What must not be there:** no personal data in a log, an error message, an audit record or an export the purpose doesn't need. Check with `asText()`.
- **Time-dependent tests run in other time zones too:** `describeInEachTimeZone`, or `runInTimeZone` with `NON_BERLIN_TIME_ZONES`. Set "now" with `vi.setSystemTime` near midnight in Berlin and around the summer time changes. Also run the area's test files with `TZ=UTC` and `TZ=America/New_York`.
- **Test data is made up** (AGENTS.md, section 10).

### 3. Only tests that pass today and describe behaviour to keep

- **No `it.fails`, `.todo`, `.skip` or `.only`,** and no `skipIf`, `runIf`, `xit`, `xdescribe`, `fit` or `ctx.skip()`, also not in `tests/db/`. Database tests never skip.
- **A bug found on the way** doesn't go into the PR, and neither does a test that pins it:
  - Write the test for the correct behaviour (the decided one, if `DECISIONS.md` has it), and confirm that it fails on today's code.
  - Keep it outside the PR as a ready-to-apply patch (`git diff` of a new test file or a separate `describe` block, applying cleanly onto your branch), with a draft issue next to it: the problem in plain words, a concrete scenario, where in the code, and what "fixed" means.
  - Give both to the developer. Don't open the issue yourself, and don't fix app code in this PR.
- **A security bug** (access to data that isn't the caller's, a missing permission check) is reported privately to the developer: name its files `SECURITY-<id>`, and write nothing about it into committed code, test names, commit messages or the PR (AGENTS.md, section 10).
- **Behaviour that isn't decided,** or that the developer decided is wrong, isn't pinned either: ask, or leave it out and list it.

### 4. Browser tests for the area's core flows

A core user flow needs a browser test (AGENTS.md, section 5, "Browser tests (Playwright)"): recording and signing work, the hand-over, corrections, exports, user management and sign-in. If the area has one that no spec in `e2e/` covers, add one; if a spec covers it, extend it rather than write a second. Make it stable by design:

- web-first assertions and Playwright's auto-waiting, with no fixed sleeps (`waitForTimeout`);
- `getByRole` and `getByLabel` selectors;
- the test sets up its own data (`e2e/seed.ts`), so it passes in any order;
- "today" comes from the server's Berlin date;
- nothing depends on the day of the week or the time of day.

Put the spec in `e2e/admin/` (desktop) or `e2e/schulbegleiter/` (phone). Run the suite at least three times, each with a fresh build, the way the README's "End-to-end tests" shows. A test that passes only on a retry is flaky, and it fails CI: find and fix the cause; never add retries, longer timeouts or a skip.

### 5. Prove the tests' strength with targeted mutations

For the important behaviour, break the code on purpose, run the tests, see one fail, and restore the code:

```bash
# edit, for example: remove the guard call, drop the own-data filter from a query,
# flip a condition, or read the device's date instead of the Berlin date
npx vitest run <test file>   # must fail
git checkout -- <source file>
git status                   # clean
```

Make at least five such mutations across the area, with guards, own-data checks, billed numbers and dates first. If a mutation survives, a test is too weak: strengthen it and try again.

### 6. Checks

Run all of them and record each exit code (AGENTS.md, section 4). `<base>` is the branch your PR targets.

```bash
npx tsc --noEmit; npm run lint; npm run format:check
npm run test:coverage   # Docker running, for the database tests: "after"
npm run test:e2e        # if you added or changed a browser test: three runs, step 4
TZ=UTC npx vitest run <the new test files>
TZ=America/New_York npx vitest run <the new test files>
node scripts/check-quality-gates.mjs --base origin/<base> --test-report coverage/test-report.json
node scripts/check-changed-coverage.mjs --base origin/<base> --min 80
node scripts/check-action-guards.mjs --base origin/<base>
node scripts/check-action-calls.mjs; node scripts/check-admin-page-guards.mjs
node scripts/check-dependency-policy.mjs; node scripts/generate-dependency-graph.mjs --check
node scripts/check-advisories.mjs --base origin/<base>   # the audit gate; needs the network
```

Commit as `test(<area>): …` with the trailer, through the normal pre-commit hook. Push and open the PR only when the developer asks.

## Rules

- **Never claim a check you didn't do.**
- **Don't change app code** in a test-only PR, and never loosen a helper, a check or a gate to make a test pass.
- **Restore every mutation,** and check that `git status` is clean.
- **Never `--no-verify`, never a bare `git stash`.** Set work aside with a WIP commit.
- **Database tests only against the throwaway MySQL that the test run starts** (AGENTS.md, section 5): don't start your own, and never use the dev database on port 3306.
- **Never name a partner organisation,** not even in a local report.
- Disk space is limited: in a worktree of your own, remove `.next`, `coverage` and `node_modules` when you're done.

## Output

Report to the developer:

- the branch, the commits and the number of tests;
- the coverage of the area's files before and after;
- the bugs found: for each, the paths of its draft issue and patch, and how its test fails today. Security bugs marked, and reported only privately;
- what you left out, and why (an open PR changes it, the behaviour isn't decided, the code isn't testable yet);
- the mutations, each with how a test failed;
- the checks with their commands and exit codes;
- a PR body draft: title `test(<area>): …`, what is covered, what is left out, ending with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`. No security bugs in it.
