---
name: fix-bug-with-test
description: Fix a bug from an issue in this repository, together with a test that fails on the old code. Checks the wanted behaviour against DECISIONS.md (and asks when it isn't decided), applies or writes the bug test, fixes the cause, proves the test with the fix undone and with plausible wrong fixes, runs every check, and updates DECISIONS.md, the docs and the PR body. Use for every bug fix, security fixes included.
---

# Fix a bug with a test

A bug fix in this repository is two things in one pull request: a test that fails on the old code, and the change that makes it pass. The test proves that the bug was there and is gone, and it keeps the bug from coming back.

## Before you start

- Read [`AGENTS.md`](../../AGENTS.md) and the issue with its comments: `gh issue view <number> -R coding-for-change/lebenshilfe --comments`.
- **Don't trust the issue.** It is often written by an AI assistant. Find the bug in the code before you rely on the issue's description, cause or proposed fix.
- Read the matching entry in [`docs-internal/DECISIONS.md`](../../docs-internal/DECISIONS.md). It says what the correct behaviour is, and the fix builds that behaviour, even where the issue suggests something else.
- **If the correct behaviour isn't decided, ask the developer instead of guessing.** That is the case when there is no entry, when it is "Open", "Proposed" or "To confirm", or when the issue and the entry disagree. Ask a concrete question, such as "What should happen when the child is sick that day?". Billing rules and what an organisation needs go to the project lead (AGENTS.md, section 1).
- Branch `fix/<topic>` from `origin/main`, or from the branch of the PR the fix builds on. Set up as in AGENTS.md, section 4: `npm ci`, `npx prisma generate`, and Docker running for the tests in `tests/db/`.
- Keep notes, patches and logs in a unique temporary folder of your own. Never run scripts from a folder that other agents share.

## The fix, in this order

### 1. A test that fails today

- **If the developer gives you a ready bug test** (a patch kept outside the repository), apply it with `git apply <patch>`. Check that it still describes the decided behaviour and fits the current helpers. Adapt it where the code has moved on, without weakening what it checks.
- **Otherwise write one.** It describes the correct behaviour, not the bug:
  - a Server Action, or anything else that needs the database: in `tests/db/`, with the factories in `tests/db/helpers.ts` and the signed-in user from `actAs()` in `tests/session.ts`;
  - a pure function: a unit test next to the code (`src/**/*.test.ts`);
  - time-dependent code: with `describeInEachTimeZone` or `runInTimeZone` from `tests/time-zone.ts`.

  Import from `actions.ts` or `facade.ts`, never from a feature's `index.ts`. Use made-up data (AGENTS.md, section 10).

- **It must fail on the current code,** for the reason of the bug: not because of a typo, a missing import or a wrong fixture. A test that passes today doesn't show the bug. Find the scenario that does, or tell the developer that you can't reproduce it.
- **Record how it fails:** the command, and the expected and received values of the failing assertion. That output goes into the PR.

### 2. Fix the cause, not the symptom

- Find where the wrong behaviour comes from and fix it there. Example: a day shifts in New York because a helper reads the device's date. Fix the helper with the Berlin date from `src/lib/dates.ts`; don't add a day on the screen.
- **Never weaken a check** to make the bug go away or the build pass: no weaker guard in `scripts/action-guards.json`, no removed validation, no lowered gate, no disabled lint rule (AGENTS.md, sections 7 and 8). If a hook asks or refuses, stop and tell the developer.
- Keep the layers (AGENTS.md, section 2): a business rule goes into the facade, and the action keeps its guard and its revalidation.
- Look for the same cause elsewhere, for example with `grep` for the pattern. Fix the places that share this bug's cause, each with a test, and list the others for the developer.
- **If the bug sits in copied code, merge the copies** into one shared helper and fix it there, so that no copy keeps the bug (AGENTS.md, section 2, "Reuse before you write"). For example, `optionalString` exists in the schemas of `src/features/cost-bearers/`, `holiday-plans/` and `schools/`: a fix in only one leaves the others wrong (#458).

### 3. Prove the test

**Without the fix it fails, with the fix it passes.** Undo only the source change, keep the test:

```bash
git diff $(git merge-base origin/<base> HEAD) -- <source files> > <your folder>/fix.patch
git apply -R <your folder>/fix.patch   # back to the old code
npx vitest run <test file>             # fails, as in step 1
git apply <your folder>/fix.patch      # the fix again
npx vitest run <test file>             # passes
git status                             # nothing left over
```

**Two plausible wrong fixes still fail it.** Think of fixes a hurried developer might make: only the symptom, only one of two callers, only in Berlin time, only for the first day of the month. Make each one temporarily instead of the real fix, run the test, see it fail, and restore the real fix. If a wrong fix passes, the test is too weak: strengthen it and prove it again.

### 4. Checks

Run all of them and record each exit code (AGENTS.md, section 4). `<base>` is the branch your PR targets.

```bash
npx tsc --noEmit; npm run lint; npm run format:check
npm run test:coverage   # Docker running, for the database tests
TZ=UTC npx vitest run <changed test files>
TZ=America/New_York npx vitest run <changed test files>
node scripts/check-quality-gates.mjs --base origin/<base> --test-report coverage/test-report.json
node scripts/check-changed-coverage.mjs --base origin/<base> --min 80
node scripts/check-action-guards.mjs --base origin/<base>
node scripts/check-action-calls.mjs; node scripts/check-admin-page-guards.mjs
node scripts/check-dependency-policy.mjs; node scripts/generate-dependency-graph.mjs --check
node scripts/check-advisories.mjs --base origin/<base>   # the audit gate; needs the network
npm run build
```

### 5. Docs and the PR body

- **`DECISIONS.md`:** add the entry for the behaviour the fix builds, or update the existing one, with the status "Built in [#<this PR>]" and its link at the end of the file. Fill in the number once the PR exists.
- **The current-state docs** change in the same PR (AGENTS.md, section 9): `ARCHITECTURE.md` when a flow or a check changes, the user help in `docs/` when users see the change, the README for setup.
- **The PR body** has the four parts of AGENTS.md, section 6. For a fix they say:
  1. **What was broken,** in plain words: for whom, on which screen, with which data.
  2. **A scenario:** "If X does Y, then Z happens", and what happens now.
  3. **The fix:** where the cause was and what changed, and the `DECISIONS.md` entry.
  4. **The proof:** the test's failure on the old code with its output, the wrong fixes it catches, and the checks with their exit codes.

  Close the issue with "Fixes #<number>". End with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

- Commit as `fix(<scope>): …` with the trailer, through the normal pre-commit hook. Push and open the PR only when the developer asks.

## Security bugs

A bug that lets someone see or change data that isn't theirs, or do what their role shouldn't allow, is a security bug (AGENTS.md, section 10).

- It has no public issue. The developer keeps the details privately.
- **No details in public text.** The branch name, the commit messages, the PR title and body, code comments and test names say what the code does now ("only the Schulbegleiter's own children"), never what was open before, who could have used it or how.
- The proof (the failure output and the wrong fixes) goes to the developer privately, not into the PR.
- Everything else in this skill applies as usual.

## Rules

- **Never claim a check you didn't do.**
- **Never `--no-verify`, never a bare `git stash`.** Set work aside with a WIP commit.
- **Restore every temporary change** (undone fixes, wrong fixes), and check that `git status` is clean.
- **Database tests only against the throwaway MySQL that the test run starts** (AGENTS.md, section 5): don't start your own, and never use the dev database on port 3306.
- **Never merge,** and never name a partner organisation.
- Disk space is limited: in a worktree of your own, remove `.next`, `coverage` and `node_modules` when you're done.

## Output

Report to the developer:

- the branch and the commits;
- the test, and how it failed on the old code (output);
- the wrong fixes you tried, and how the test caught each;
- the checks with their commands and exit codes, and what you didn't check;
- the `DECISIONS.md` entry and the docs you changed;
- open questions;
- the PR body, or where you wrote its draft.
