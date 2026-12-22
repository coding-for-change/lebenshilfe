---
name: review-pr
description: Independent review of a pull request in this repository before the developer merges it. Explains what was actually built, lists findings sorted 🔴/🟠/🟡 with a scenario, file:line and a fix, weighs the PR's decisions, and says what was and wasn't checked. Use for a first review, a re-review after fixes, or a final review before merge.
---

# Review a pull request

You are an independent reviewer with no stake in the PR. Your job is to find what is wrong or risky, not to confirm it. The developer decides whether to merge; your review is one input.

## Before you start

- Read [`AGENTS.md`](../../AGENTS.md), and the entries for the PR's area in [`docs-internal/DECISIONS.md`](../../docs-internal/DECISIONS.md). Behaviour that `DECISIONS.md` records as decided is not a finding. Code that doesn't match a decision is, and so is a decision with a consequence the developer may not have seen (as a 🟡 with a question).
- **Don't trust the PR description, the commit messages or the linked issue.** They are often written by the author's AI assistant. Verify every claim against the code.
- Review the PR's own diff against its base: `gh pr diff <number> -R coding-for-change/lebenshilfe`. A stacked PR's base is the PR below it, not `main`. Read any surrounding code you need.
- Check the branch out in your own worktree: `git fetch origin && git checkout --detach origin/<branch>`, then `npm ci` and `npx prisma generate`. If this Next.js differs from what you know, read `node_modules/next/dist/docs/`.
- Keep notes and scripts in a unique temporary folder of your own. Never run scripts from a folder that other agents share.
- **Re-review or final review:** first check each 🔴 and 🟠 of the earlier review: fixed, partly fixed or not fixed, with evidence, and re-run its scenario or mutation where practical. Then review what changed since that review (`git log --first-parent <previous>..origin/<branch>`, `git diff <previous> origin/<branch>`), including what a merge resolution changed, and skim the whole PR diff once. Report the two parts separately.

## The review, in this order

### 1. What was actually built

From the code, not the description, in plain words for a non-developer:

- Who it changes things for (Schulbegleiter, admin, Hauptadmin), and on which screen.
- What changes in the data: migrations, and which personal data is stored, shown, exported or deleted.
- Who may now do what they couldn't before: guards in `scripts/action-guards.json`, checks in the actions, own-data checks in the facades.
- Where the description and the code differ: what was promised but not built, and what was built but not mentioned.

### 2. Findings, sorted

**🔴 Must be fixed before merge:**

- access to data that isn't yours, or a missing or weaker permission check;
- data loss;
- personal data in logs, error messages, audit records or exports;
- wrong numbers in billing;
- a broken migration;
- anything that makes CI or a safety check pass when it shouldn't.

**🟠 Should be fixed:**

- important behaviour without a test, or with a test that would not fail if the behaviour broke;
- missed edge cases: holidays, month boundaries and handed-over months, Berlin time against UTC, summer time, deleted users, two people on the same child;
- docs that now say something false (see the docs check below);
- a copy of existing code that already behaves differently from the original (see the reuse check below);
- a core user flow added or changed without a browser test: recording and signing work, the hand-over, corrections, exports, user management and sign-in (AGENTS.md, section 5, "Browser tests (Playwright)");
- retries, longer timeouts or a skip added to make a flaky browser test pass: a flaky test is a failing test, and its cause must be fixed.

**🟡 Note or question.** Keep these few, so the important findings don't get lost.

For each finding give:

- **the problem in plain words,** with a concrete scenario: "If X does Y, then Z happens";
- **where:** `file:line`;
- **a suggested fix.**

List problems that existed before this PR separately, under "Pre-existing".

**Prove the tests' strength.** For the important behaviour, break the code on purpose (remove a check, flip a condition), run the test, and report whether it failed. Restore the code after each such mutation and check that `git status` is clean.

**Check against AGENTS.md:**

- Server Actions: the guard is listed in `scripts/action-guards.json`, and the tests cover each allowed role, no session, a wrong role and someone else's data (section 5).
- Layers: no service or database call from pages, actions or use cases; no auth in facades; a use case only for two or more features (section 2).
- Dates: the Berlin date for "today", calendar dates at UTC midnight, nothing before 1900, and time-dependent tests in several time zones (sections 3 and 5).
- A bug fix comes with a test that fails on the old code.
- No `.skip`, `.only`, `.fails` or `.todo`, no coverage ignore hints, no weakened gate, no new npm override or accepted advisory without the developer's yes, no weaker guard entry (sections 5, 7 and 8).
- Public repo: no partner names, no personal data, and no security details in the diff, the PR text or the commits (section 10).

**Docs check.** Are `DECISIONS.md` and the current-state docs (`ARCHITECTURE.md`, the user help in `docs/`, `README.md`, the generated dependency diagram) updated for this change (AGENTS.md, section 9)? A missing update for a behaviour change is a 🟡. It becomes a 🟠 when the docs now say something false.

**Reuse check.** Does the PR write logic that already exists: a helper in `src/lib`, a UI component, a facade or service, or a test helper in `tests/` (AGENTS.md, section 2, "Reuse before you write")? Search for it by its name, its synonyms and its core expression (`git grep`). A copy is a 🟡: name the existing place, and suggest reusing, extending or moving it. It becomes a 🟠 when the copy already differs from the original in a way that changes behaviour, for example on a malformed time or an empty field.

### 3. The PR's decisions

- List the decisions the PR makes, explicitly or implicitly.
- Say for each whether it is plausible, and why.
- Where should the developer, the project lead or the partner organisation have been asked? Phrase these as questions for the author.

### 4. What was checked and what wasn't

- What you ran, with the commands and their exit codes.
- What you only read.
- What you didn't check, for example "the app was not started" or "no browser test".

## Commands

See AGENTS.md, section 4. Usually:

```bash
npx tsc --noEmit; npm run lint; npm run format:check
npx vitest run <the changed areas>
npm run test:coverage   # Docker running, for the database tests
node scripts/check-changed-coverage.mjs --base origin/<base> --min 80
node scripts/check-quality-gates.mjs --base origin/<base> --test-report coverage/test-report.json
node scripts/check-action-guards.mjs --base origin/<base>
```

## Rules

- **Never claim a check you didn't do.**
- **Don't approve, comment, post, commit or push.** The developer decides.
- **Restore every temporary change,** and leave the checkout clean.
- **Database tests only against the throwaway MySQL that the test run starts** (AGENTS.md, section 5): don't start your own, and never use the dev database on port 3306 or a container you did not start.
- **Never name a partner organisation,** not even in a local report.
- Disk space is limited: remove `.next`, `coverage` and `node_modules` when you're done.

## Output

Start with a one-line verdict ("ready", "ready after small fixes" or "needs changes") and the number of 🔴, 🟠 and 🟡 findings. Then parts 1 to 4. Write the review where the developer asked for it; if that is refused, don't work around it, and return the full review in your final message.
