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
│       ├── index.ts      # PUBLIC API: Export ONLY the Facade and Components.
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
- **Sign-in events** come from Better Auth: the `auditLogPlugin` (after `twoFactor`), the session delete hook (sign-out), `onPasswordReset`, and the user create hook (invitation accepted), all in `src/lib/auth.ts` / `src/lib/auth-audit.ts`.
- **Entries are soft-deleted.** A single entry is never hard-deleted any more (`Event.deleted`), so the log keeps pointing at it. Deleting a Schulbegleiter is the exception (below): their entries go, their records stay.
- **A restored billed entry comes back unsigned.** An admin's restore of a work or indirect entry removes its signature (`restoreWorkEventAsAdmin`), so it is billed only after the Schulbegleiter confirms it again, like an admin's correction. Otherwise an entry the Schulbegleiter withdrew and entered again would be billed twice. The signature image goes from storage once no entry or request points at it any more. Entry types the exports never bill (sick days) are restored with their signature; the billed types are listed in `src/features/children/billed-entries.ts`, and a DB test restores one entry of every type and checks that the export bills none of them.
- **Deleting a Schulbegleiter** still deletes their data on purpose (data minimisation). `SchoolAssistantsFacade.delete` locks the profile and its account, reads the deletion summary, checks the typed confirmation against it and deletes, all in one transaction, so the `SCHOOL_ASSISTANT_DELETED` record holds exactly the counts that went. `tests/db/deletion-lock.test.ts` checks that a new entry or assignment for them waits for that lock. The signature files are removed from storage after the commit; their result is a second record, `SIGNATURE_FILES_DELETED`, with counts only.

## Data-subject export (Art. 15/20 DSGVO, `src/features/data-subject-export`)

The Hauptadmin can download a machine-readable copy of everything the app holds about one person or one child (issue #74, access part; erasure is a separate step).

- **Layers.** `actions.ts` checks `requireOwner()` and calls a use case: `src/use-cases/export-person-data.ts` (Schulbegleiter by profile, admin by account) or `export-child-data.ts`. The use case reads each feature through its facade (`UserFacade`, `ConsentFacade`, `TimesheetFacade`, `VertretungRequestsFacade`, `SchoolAssistantsFacade`, `ChildrenFacade`) and hands the result to `DataSubjectExportFacade`, which reads the audit records, packs the ZIP and records the export.
- **Fields by name, twice.** The `…ForDataExport` services select each column by name, so password hashes, 2FA secrets, backup codes and session tokens are never read. `assemble.ts` then copies fields by name into `data.json`, so an extra field passed in never reaches the file (unit-tested).
- **Audit details by rule.** Of an audit record's `details`, `assemble.ts` copies only the fields listed for its action (`DETAIL_RULES`). Fields holding a person's ID keep the subject's own ID and replace anyone else's with their role ("Schulbegleitung", "Kind"). A field added to the audit log later stays out of exports until it is listed there.
- **Known gap.** A deleted Schulbegleiter or child cannot be exported ("Person nicht gefunden."), although their audit records remain.
- **ZIP.** `LIESMICH.txt` (format and the Art. 15(4) choices), `data.json` (German keys) and, for a person, `signaturen/` with the signature images they drew themselves (entries, confirmations, requests). The supervisor's signature on a monthly report is never fetched: it is the supervisor's data. Built with `fflate`.
- **Audit.** Every export writes `DATA_SUBJECT_EXPORT_GENERATED` with the subject, the counts per section and the SHA-256 and size of the ZIP, before the file is returned. No content.
- **Download.** Like the Kostenträger export: base64 in the action result, saved in the browser with `downloadFile` (`src/lib/download-file.ts`).
