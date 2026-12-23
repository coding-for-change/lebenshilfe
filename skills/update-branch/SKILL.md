---
name: update-branch
description: Bring a pull request in this repository up to date with main, or a stacked PR with the PR below it, by merging, not rebasing. Resolves conflicts keeping both sides' intent, adapts the branch to main's rules, looks for the conflicts git doesn't show, runs every check, pushes only as a fast-forward and lists every resolution in the PR body. Use when a PR is behind its base, has conflicts, or its base PR was merged.
---

# Bring a branch up to date

While a PR waits, main moves on. Bringing the PR up to date means merging main into its branch, so that it is tested against the code it will land on. The goal: both sides still do what they were meant to do, and nothing gets lost quietly.

## Before you start

- Read [`AGENTS.md`](../../AGENTS.md).
- **Know the PR's base:** `gh pr view <number> -R coding-for-change/lebenshilfe --json baseRefName,headRefName`. A stacked PR's base is the PR below it (AGENTS.md, section 6). Update a stack from the bottom up: each PR merges its updated base. When the base PR has been merged, the PR targets main; ask the developer before you change a PR's base on GitHub.
- **Read what the base changed** since the branch split off: `git log --oneline origin/<branch>..origin/<base>`, and the entries of [`docs-internal/DECISIONS.md`](../../docs-internal/DECISIONS.md) that changed there. A behaviour the base decided wins over the branch's older assumptions.
- Work in a worktree of your own: `git fetch origin`, then `git switch -c <branch>-up origin/<branch>`. Set up as in AGENTS.md, section 4, with Docker running for the database tests.
- Keep notes and logs in a unique temporary folder of your own. Never run scripts from a folder that other agents share.

## The update, in this order

### 1. Merge, don't rebase

```bash
git merge origin/<base>   # origin/main, or the branch of the PR below
```

The result is an ordinary merge commit, for example `Merge origin/main into <branch>`, with the trailer, through the normal pre-commit hook. Never rebase, squash or force-push: that rewrites commits a reviewer has already seen. Never merge with `-X ours` or `-X theirs`, which silently drops one side.

### 2. Resolve conflicts, keeping both sides' intent

- **For each conflict, find out what each side meant** (`git log origin/<base> -- <file>`, the PR's diff), and write a result that does both. Taking one side whole (`git checkout --ours` or `--theirs`) is right only when the other side's change is contained in it.
- **Adapt the branch to the base's rules**, which may be newer than the branch:
  - lint: the layer rules and the local-time rule (AGENTS.md, sections 2 and 3);
  - `import "server-only"` in facades, services and the server-side modules of `src/lib`;
  - Berlin time and the date helpers in `src/lib/dates.ts`, and date formatters that throw on a date that doesn't exist;
  - a Server Action the branch adds needs its line in `scripts/action-guards.json`.
- **Never delete a test or an assertion to make it green,** and never weaken a fixture or a helper.
- **`package-lock.json`:** don't merge it by hand. Take the base's version and run `npm install`, so that it adds only the branch's own dependency changes. Then run `npm ci`, `node scripts/check-dependency-policy.mjs` and `node scripts/check-advisories.mjs --base origin/<base>`.
- **Migrations:** keep both sides' migrations unchanged, each in its own folder. Merge `prisma/schema.prisma` so that it holds both changes, run `npx prisma generate`, and apply all migrations to an empty test database.
- **`DECISIONS.md` and the other docs:** keep both sides' entries, and the link references at the end of `DECISIONS.md` from both.
- **Guarded files** (AGENTS.md, sections 7 and 8): if a hook asks or refuses during the resolution, stop and tell the developer.

### 3. Conflicts git doesn't show

A merge without conflicts can still be broken. Look for:

- **imports** of a module that moved, and **functions** that were renamed or need a new argument (for example a factory that now needs a role): `npx tsc --noEmit` finds most;
- **new rules:** code on the branch that the base's lint rules now refuse;
- **generated files:** run `npm run docs:graph` and commit the result, and `npx prisma generate` after a schema change;
- **pinned lists in tests:** a test that compares a list of all actions, tables, routes or files with a fixed list needs the entries of both sides;
- **behaviour:** a test on the branch that still describes behaviour the base has changed (step 4);
- **two versions of the same helper:** both sides added code for the same job, often under different names, so git shows no conflict. Examples: the date checks `isValidIsoDate` and `isIsoDate`, or the test helpers `tests/time-zone.ts` and `tests/time-zones.ts`. Keep one, move the other's callers to it, check that each caller still gets the behaviour it needs, and list it in the PR body (AGENTS.md, section 2, "Reuse before you write").

### 4. Run every check

```bash
npx tsc --noEmit; npm run lint; npm run format:check
npm run test:coverage   # Docker running, for the database tests
TZ=UTC npx vitest run <the PR's test files>
TZ=America/New_York npx vitest run <the PR's test files>
node scripts/check-quality-gates.mjs --base origin/<base> --test-report coverage/test-report.json
node scripts/check-changed-coverage.mjs --base origin/<base> --min 80
node scripts/check-action-guards.mjs --base origin/<base>
node scripts/check-action-calls.mjs; node scripts/check-admin-page-guards.mjs
node scripts/check-dependency-policy.mjs; node scripts/generate-dependency-graph.mjs --check
node scripts/check-advisories.mjs --base origin/<base>   # the audit gate; needs the network
npm run build   # if the PR or the merge changed app code
```

All exit 0. **When a test fails, find out why before you change it:**

- **The base changed the behaviour on purpose:** adapt the test to the base. If the change is a decided one, the test describes the decided behaviour, as its `DECISIONS.md` entry says. A test that pinned a bug the base has since fixed becomes an ordinary test of the fixed behaviour.
- **The branch's code is wrong against the base:** fix the branch.
- **The base has a bug:** don't adapt the test to the bug. Tell the developer.

### 5. Push only as a fast-forward

Push only when the developer has asked for it, and only if the branch on GitHub is contained in yours:

```bash
git fetch origin
git merge-base --is-ancestor origin/<branch> HEAD && git push origin HEAD:refs/heads/<branch>
```

If the check fails, someone pushed to the branch in the meantime. Merge `origin/<branch>` as well, run the checks again and repeat. Never `--force`.

### 6. The PR body

Add a section on the update that lists **what was resolved, file by file:** the conflict, how you resolved it and why. Then the conflicts git didn't show and how you fixed them, and the tests you adapted to the base, with the reason or the `DECISIONS.md` entry. Correct any claim in the rest of the body that the update made false. Change the body on GitHub (`gh pr edit`) only when the developer asks; otherwise write a draft. End it with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

## Rules

- **Never claim a check you didn't do.**
- **Never rebase, force-push, `--no-verify` or use a bare `git stash`.** Set work aside with a WIP commit.
- **Database tests only against the throwaway MySQL that the test run starts** (AGENTS.md, section 5): don't start your own, and never use the dev database on port 3306.
- **Never merge the PR,** and never name a partner organisation.
- Disk space is limited: remove `.next`, `coverage` and `node_modules` from your worktree when you're done.

## Output

Report to the developer:

- the merge commit and any further commits;
- the conflicts, file by file, with how you resolved each;
- the conflicts git didn't show, and the tests you adapted, with the reason;
- the checks with their commands and exit codes;
- whether you pushed (the new head) or the push command to run;
- open questions, such as a test that now fails because of a bug on the base.
