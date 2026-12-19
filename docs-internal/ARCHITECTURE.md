# Next.js Application Architecture

We are building a Next.js application using a Strict Vertical Slice Architecture with a Hierarchical Layering system. The goal is total decoupling of business logic from the UI and infrastructure, ensuring the app remains maintainable and type-safe as it scales.

## The Architectural Layers & Interaction Law

You must strictly adhere to these four layers. Imports may only flow downward.

### 1. The Presentation Layer (`src/app` & `src/features/*/components`)
- **Components**: Responsible for UI only.
- **Server Actions**: Entry point for mutations.
- **Law**: Can ONLY call Global Use Cases or Feature Facades. Never call a Service or Database directly.

### 2. The Orchestration Layer (`src/use-cases/`)
- **Role**: Coordinates workflows that involve multiple features.
- **Example**: `processCheckout.ts` might call `CartFacade`, `PaymentFacade`, and `EmailFacade`.
- **Law**: Can call multiple Feature Facades. Cannot call Services or DB directly.

### 3. The Domain Boundary Layer (`src/features/*/facade.ts`)
- **Role**: The "Brain" of the feature. Handles Zod validation, internal permission checks, and domain-specific business rules.
- **Law**: Acts as the Gatekeeper. It coordinates the feature's internal Services. It cannot call other Features or Global Use Cases.

### 4. The Data Access Layer (`src/features/*/services/`)
- **Role**: Infrastructure-specific code (Drizzle/Prisma queries, external API fetches).
- **Law**: "Dumb" and reusable. Does not know about the user session or complex business workflows.

## Folder Structure Definition

```text
src/
├── app/                  # ROUTING: Pages, Layouts, and API Route handlers.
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
├── components/           # ATOMIC UI: Shared, stateless shadcn components.
├── lib/                  # INFRA: DB clients, Auth config, Shared utils.
└── docs/                 # ARCHITECTURE: The system manifesto.
```

## Manifesto Rules
- **Deep-linking into a feature's `/services` folder is a build-breaking offense.**
- **Every Feature MUST expose its logic through a single `facade.ts`.**

## Server Action guards (CI, `scripts/check-action-guards.mjs`)

A browser can call every exported Server Action with a plain POST request, whatever page normally calls it. So every action starts with a sign-in or role check from `src/lib/auth-guards.ts`, and CI checks which one.

- **The guards.** `requireAuth()`: any signed-in user, including every Schulbegleiter. `requireAdmin()`: admins and the Hauptadmin, once they have set up 2FA. `requireOwner()`: only the Hauptadmin, once they have set up 2FA. The action's first statement awaits one of them, e.g. `const actor = auditActor(await requireAdmin());`.
- **The table.** `scripts/action-guards.json` lists every action by module with the guard it must start with, sorted by module and action. An action that must work without a login is listed as `{ "public": "<why>" }`; there is none today.
- **The check fails** when an action starts with another guard than its entry, when an action is missing from the table, when the table lists an action that no longer exists, and on code it cannot read (re-exports, `let`/`var` actions, CommonJS, inline `"use server"`, guards imported under another name, names that hide a guard, default values in an action's parameters). Each message says what to change.
- **Review.** A new action, a stricter or a weaker guard is always a one-line diff in the table. `.github/CODEOWNERS` names the code owner for the table, the check, its Claude Code hook and `auth-guards.ts`.
- **A weaker entry needs a recorded approval.** With `--base` (always in CI), the check compares the table with its copy at the merge base. An entry weaker than there (public < `requireAuth` < `requireAdmin` < `requireOwner`), a new public action, or a new action weaker than the strictest entry the same change removes (a possible rename), needs an `"approval"` record next to it: `"from"` (the entry on the base, `"new"`, or the strictest removed entry), `"renamedFrom"` for a possible rename, `"reason"`, `"approvedBy"` (a GitHub login) and `"approvedOn"`. The record stays while the entry stays that weak. The hook `.claude/hooks/action-guards-guard.mjs` asks the user before an agent loosens an entry or writes a record. See AGENTS.md, section 8.
- **What it does not check.** The table says who may *call* an action, not whose data it may touch: an action open to every Schulbegleiter must still limit itself to the caller's own data in its facade. Route handlers (`src/app/**/route.ts`) are not covered yet.

## Audit log (cross-cutting, `src/lib/audit.ts`)

Who signed in, and who created, changed, deleted, confirmed or exported which record, is written to the append-only `audit_log` table (issue #81).

- **Actor down the layers.** The Server Action gets the session user from `requireAuth()` / `requireAdmin()` and turns it into `auditActor(user)` = `{ userId, role }`. It passes the actor through the Use Case and the Facade to the Service. Facades never read the session themselves.
- **Same transaction.** The Service writes the change and its record together: `prisma.$transaction(async (tx) => { …change…; await recordAudit(tx, …) })`. When a Facade needs several Service writes to commit as one, the Service accepts the caller's transaction client (`withTransaction(db, …)` in `src/lib/prisma.ts`).
- **No content of free text.** Structured fields (date, times, child, person, type) are stored old → new. Notes, absence reasons, support needs and typed child names are recorded as changed or present, never with their content (`auditChanges`, `entrySnapshot`).
- **Append-only, as far as the app can enforce it.** No code updates or deletes audit records, and the table has no foreign keys, so records survive the deletion of the actor or the record. `tests/unit/append-only.test.ts` checks `src/` and `scripts/` for Prisma calls that change or delete records and for any raw SQL naming `audit_log`, and the migrations for statements that delete, change or drop them. `tests/db/append-only.test.ts` checks the migrated database for foreign keys and triggers on the table, and that deleting a Schulbegleiter and an admin leaves every earlier record unchanged. SQL built from a table name at run time, and anyone with direct database access, are out of the app's reach: the database user can still UPDATE and DELETE until it is limited to INSERT and SELECT on `audit_log` (#96).
- **Sign-in events** come from Better Auth: the `auditLogPlugin` (after `twoFactor`), the session delete hook (sign-out), `onPasswordReset`, and the user create hook (invitation accepted), all in `src/lib/auth.ts` / `src/lib/auth-audit.ts`. `auth.ts` passes its database client into `auth-audit.ts`, which may not import `@/lib/prisma` itself (see "What lint enforces").
- **Entries are soft-deleted.** A single entry is never hard-deleted any more (`Event.deleted`), so the log keeps pointing at it. Deleting a Schulbegleiter is the exception (below): their entries go, their records stay.
- **A restored billed entry comes back unsigned.** An admin's restore of a work or indirect entry removes its signature (`restoreWorkEventAsAdmin`), so it is billed only after the Schulbegleiter confirms it again, like an admin's correction. Otherwise an entry the Schulbegleiter withdrew and entered again would be billed twice. The signature image is kept as evidence that the entry was once signed: its key moves to `Event.previousSignatureKey`, and `ENTRY_RESTORED` records `signatureRemoved: true, signatureImageKept: true`, without the key. The image goes with the Schulbegleiter (below). A row keeps only the latest such key: when a second restore replaces one (sign → restore → confirm → delete → restore), `ChildrenFacade.restoreWorkEventAsAdmin` deletes the older image once no row points at it any more (as an entry's or request's signature, a `previousSignatureKey` or a monthly report's), after the commit, with a `SIGNATURE_FILES_DELETED` record of its own (`reason: "replaced-on-restore"`, counts only). So no image a restore replaced is left without a row pointing at it, unless storage fails (then the image stays, and the record counts it as `failed`). Not every image in storage has a row, though: the image of a Vertretung or indirect-service request the Schulbegleiter withdraws stays in their storage folder on purpose (the request row is deleted), and goes with their folders when they are deleted (`signatureFolderPrefixes`). Entry types the exports never bill (sick days) are restored with their signature; the billed types are listed in `src/features/children/billed-entries.ts`, and a DB test restores one entry of every type and checks that the export bills none of them.
- **Taking back a correction keeps the signature.** While the Schulbegleiter has not confirmed an admin's correction, the admin can take it back ("Korrektur zurücknehmen", `takeBackCorrectionAsAdmin`): in one transaction the correction is soft-deleted and its predecessor comes back with its signature unchanged (only `deleted` changes on both rows), recorded as `ENTRY_DELETED` and `ENTRY_RESTORED` with `reason: "correction-taken-back"`. The rules are in `ChildrenFacade` (`checkCorrectionTakeBack`); the services only read and write. It is allowed only if the correction is live and unsigned and belongs to a child, has `replacesEventId`, its predecessor is deleted and signed, no other version of the entry (rows linked through `replacesEventId`, both ways) is live, and no other live work or indirect entry of the same Schulbegleiter for the same child overlaps the predecessor's time on its date (the rule of #412; an entry without times counts as the whole day). The last rule matters because the take-back brings a signed entry back without a new signature: an entry the Schulbegleiter entered again (after deleting the correction, or after the correction moved the entry to another day) is not linked through `replacesEventId`, and without the rule the same hours would be billed twice. So the take-back never brings back an entry next to one of that person for that child that already covers that time. It cannot stop an entry made after it (the Schulbegleiter records the time again from a view that still shows it empty, or a request for that time is resolved later): that needs the check at entry of #412, on every way an entry is made. It does not stop entries of two different people at the same time, which #412 leaves open. A correction the Schulbegleiter deleted can be restored by an admin and then taken back, and a take-back is allowed in a month the Schulbegleiter handed over (the month lock is for their own changes). One call takes back one correction; in a chain correct → confirm → correct, the confirmed correction counts again. The history asks the server which rows qualify (`canTakeBackCorrection`) and which signed originals a take-back would bring back (`hasCorrectionToTakeBack`, also when the correction sits in another month, with that correction's month in `correctionToTakeBackMonth`, nothing else about it). Such an original offers no restore: it would bring the entry back unsigned, and the Schulbegleiter would have to confirm it again for nothing. When its correction is in another month, it says so ("Korrektur im Oktober 2026 – dort zurücknehmen") and opens that month. Every other case keeps the unsigned restore. The restore itself has no overlap check yet (#412): it can bring back an entry next to one that covers the same time, but unsigned, so it is billed only once the Schulbegleiter confirms it.
- **Admin changes to two versions of an entry lock the child first.** An admin's edit, restore and take-back run in `runInEntryTransaction`, whose first statement locks the child's row (`lockChildEntries`, `SELECT … FOR UPDATE`); the child is read before the transaction, so its snapshot starts after the lock. Two of them never lock the same two entries in opposite order (a restore of an original and a take-back of its correction would otherwise deadlock); they run one after the other per child. A new entry for the child waits for the lock (its foreign-key check reads the row), so a take-back's overlap check sees an entry the Schulbegleiter was saving at that moment. The take-back also claims the correction only while it is still unsigned (`signatureKey: null`), so a confirmation that arrives at the same moment is never undone. An admin's edit claims the entry the same way (`updateWorkEventAsAdmin`): only while it is live and signed or unsigned as it was read. An edit saved from a dialog opened before the Schulbegleiter withdrew or confirmed the entry is refused ("Der Eintrag wurde inzwischen zurückgezogen oder geändert. Bitte die Ansicht neu laden."). Otherwise it would turn a withdrawn, signed entry into a "correction", and taking that back would bill the withdrawn hours with the old signature; or it would change in place an entry the Schulbegleiter had just signed. `tests/db/take-back-correction.test.ts` holds each lock open and checks that the other side waits.
- **Deleting a Schulbegleiter** still deletes their data on purpose (data minimisation). `SchoolAssistantsFacade.delete` locks the profile and its account, reads the deletion summary, checks the typed confirmation against it and deletes, all in one transaction, so the `SCHOOL_ASSISTANT_DELETED` record holds exactly the counts that went. `tests/db/deletion-lock.test.ts` checks that a new entry or assignment for them waits for that lock. The signature files are removed from storage after the commit; their result is a second record, `SIGNATURE_FILES_DELETED`, with counts only. The files are the ones the person's rows point at (`listSignatureKeysForUser`, which includes `previousSignatureKey`, except an image a row of someone else still points at) plus everything in the person's own storage folders.

## Data-subject export (Art. 15/20 DSGVO, `src/features/data-subject-export`)

The Hauptadmin can download a machine-readable copy of everything the app holds about one person or one child (issue #74, access part; erasure is a separate step).

- **Layers.** `actions.ts` checks `requireOwner()` and calls a use case: `src/use-cases/export-person-data.ts` (Schulbegleiter by profile, admin by account) or `export-child-data.ts`. The use case reads each feature through its facade (`UserFacade`, `ConsentFacade`, `TimesheetFacade`, `VertretungRequestsFacade`, `SchoolAssistantsFacade`, `ChildrenFacade`) and hands the result to `DataSubjectExportFacade`, which reads the audit records, packs the ZIP and records the export.
- **Fields by name, twice.** The `…ForDataExport` services select each column by name, so password hashes, 2FA secrets, backup codes and session tokens are never read. `assemble.ts` then copies fields by name into `data.json`, so an extra field passed in never reaches the file (unit-tested).
- **Audit details by rule.** Of an audit record's `details`, `assemble.ts` copies only the fields listed for its action (`DETAIL_RULES`). Fields holding a person's ID keep the subject's own ID and replace anyone else's with their role ("Schulbegleitung", "Kind"). Every action in `AUDIT_ACTIONS` has a rule, also those whose records carry no details (a unit test checks it, and the table's type does too); a field added to an action later stays out of exports until it is listed there.
- **Known gap.** A deleted Schulbegleiter or child cannot be exported ("Person nicht gefunden."), although their audit records remain.
- **ZIP.** `LIESMICH.txt` (format and the Art. 15(4) choices), `data.json` (German keys) and, for a person, `signaturen/` with the signature images they drew themselves (entries, confirmations, requests, and the one a restore took off an entry, `Event.previousSignatureKey`). The supervisor's signature on a monthly report is never fetched: it is the supervisor's data. Built with `fflate`.
- **Signature images are found through rows.** The export reads the keys from the person's entries and requests, not their storage folders. So an image no row points at any more (the image of a request the person withdrew; see the restore bullet above) is not in the export; LIESMICH lists it under "Nicht enthalten", and it goes with the person's folders when they are deleted. Whose a `previousSignatureKey` image is comes from the audit log, not from the key: request signatures filed before #378 have no user folder (`signatures/vertretung-requests/<uuid>.png`). Only a restore writes the column, and it records `ENTRY_RESTORED` with `signatureRemoved: true` and the entry's owner at that moment as the subject. That owner drew the signature, since a signed entry is never moved in place. So the image is in the export of the person the latest such record names (`entriesWithOwnRemovedSignature` in `assemble.ts`). That holds also after an admin moved the entry to someone else, and then the image is listed under `entfernteUnterschriftenUebertragenerEintraege`. It is never in the export of the person the entry was moved to. The use case asks `DataSubjectExportFacade` for those entries and `TimesheetFacade` for their keys. An image without such a record is in nobody's export, and LIESMICH says so.
- **Audit.** Every export writes `DATA_SUBJECT_EXPORT_GENERATED` with the subject, the counts per section and the SHA-256 and size of the ZIP, before the file is returned. No content.
- **Download.** Like the Kostenträger export: base64 in the action result, saved in the browser with `downloadFile` (`src/lib/download-file.ts`).

## What lint enforces

`npm run lint` checks the layers with `eslint-plugin-boundaries` (`eslint.config.mjs`), plus a second check on the import text (`no-restricted-imports`). `tests/lint/boundaries.test.ts` proves each rule with a fixture. In plain words:

- **Database.** Only files in `src/features/*/services/` import `@/lib/prisma`. Two files in `src/lib` are exceptions: `auth.ts` (better-auth's database adapter) and `child-matching.ts`. Only facades and use cases may import `child-matching.ts`.
- **Services.** Only the feature's own facade, and other files in its `services/`, import a service. Pages, components, hooks, actions, use cases and `src/lib` never do. Helpers, `schemas.ts` and `index.ts` may import a service's types with `import type`, nothing else. A service imports no session or request context (`@/lib/auth`, `@/lib/auth-guards`, `next/headers`, `next/cache`), nothing above it (its facade, actions, use cases, components, pages, `index.ts`) and nothing from another feature.
- **Facades.** A facade imports its own services, schemas and helpers, and `src/lib`. It imports no session or request context, not `@/lib/prisma` (it goes through its services), nothing above it, and nothing from another feature, not even that feature's `index.ts`.
- **Helpers.** Every other file in a feature (`serialize.ts`, `format.ts`, `render/*`) is a helper and gets the strictest rules: no database, no session or request context, no facade, nothing above it, nothing from another feature. So a facade, server action or service must be called `facade.ts`, `actions.ts` or live in `services/`. Under another name (`facade/index.ts`, `facade.tsx`, `actions/create.ts`) it counts as a helper and fails lint as soon as it does a facade's, action's or service's work.
- **Feature `index.ts`.** Client components import other features through it, so it is loaded in the browser too. It must not export the facade, services, use cases, pages or server code from `src/lib` (`auth`, `auth-guards`, `prisma`, `mail`, `storage`, `email/`). Types of its own facade and services are fine (`export type`). Server code imports a facade from `@/features/<x>/facade`.
- **Components and pages.** A feature component reaches another feature only through that feature's `index.ts` or `actions.ts`. It must not use another feature's facade, not even through that feature's `index.ts`. Lint blocks the direct import (`@/features/<x>/facade`), and an `index.ts` may not export its facade. Pages may import any feature's facade directly. Components are held to more than the presentation rule above because client components run in the browser, and a facade is server code.
- **`src/lib`** imports no feature and no use case.
- **Tests.** `*.test.*` files and the helpers in `tests/` may import any layer. App code may not import them.
- **`server-only` (checked by `next build`, not by lint).** Facades, services and the server-side `src/lib` modules start with `import "server-only"`, so `next build` fails when browser code imports them, directly or through another module.
- **Unknown files.** A file under `src/` outside every layer, or an `@/` import that does not resolve, fails lint.

Open exceptions, allowed for now:

- `src/lib/child-matching.ts` queries the database from `src/lib`. Whether it moves into a feature service is undecided.
- Six use cases touch only one feature, against the rule above that such use cases should not exist.

## Dependency graph

[`architecture/dependency-graph.md`](architecture/dependency-graph.md) shows which use cases call which feature facades, which other feature files (such as `schemas.ts`) and database modules in `src/lib` they import, and which use cases call each other. It is generated from the imports in `src/use-cases/`: after changing a use case's imports or adding a feature, run `npm run docs:graph` and commit the result. CI runs `node scripts/generate-dependency-graph.mjs --check` and fails when the file is out of date.
