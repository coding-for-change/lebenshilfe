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

## Audit log (cross-cutting, `src/lib/audit.ts`)

Who signed in, and who created, changed, deleted, confirmed or exported which record, is written to the append-only `audit_log` table (issue #81).

- **Actor down the layers.** The Server Action gets the session user from `requireAuth()` / `requireAdmin()` and turns it into `auditActor(user)` = `{ userId, role }`. It passes the actor through the Use Case and the Facade to the Service. Facades never read the session themselves.
- **Same transaction.** The Service writes the change and its record together: `prisma.$transaction(async (tx) => { …change…; await recordAudit(tx, …) })`. When a Facade needs several Service writes to commit as one, the Service accepts the caller's transaction client (`withTransaction(db, …)` in `src/lib/prisma.ts`).
- **No content of free text.** Structured fields (date, times, child, person, type) are stored old → new. Notes, absence reasons, support needs and typed child names are recorded as changed or present, never with their content (`auditChanges`, `entrySnapshot`).
- **Append-only, as far as the app can enforce it.** No code updates or deletes audit records, and the table has no foreign keys, so records survive the deletion of the actor or the record. `tests/unit/append-only.test.ts` checks `src/` and `scripts/` for Prisma calls that change or delete records and for any raw SQL naming `audit_log`, and the migrations for statements that delete, change or drop them. `tests/db/append-only.test.ts` checks the migrated database for foreign keys and triggers on the table, and that deleting a Schulbegleiter and an admin leaves every earlier record unchanged. SQL built from a table name at run time, and anyone with direct database access, are out of the app's reach: the database user can still UPDATE and DELETE until it is limited to INSERT and SELECT on `audit_log` (#96).
- **Sign-in events** come from Better Auth: the `auditLogPlugin` (after `twoFactor`), the session delete hook (sign-out), `onPasswordReset`, and the user create hook (invitation accepted), all in `src/lib/auth.ts` / `src/lib/auth-audit.ts`.
- **Entries are soft-deleted.** A single entry is never hard-deleted any more (`Event.deleted`), so the log keeps pointing at it. Deleting a Schulbegleiter is the exception (below): their entries go, their records stay.
- **A restored billed entry comes back unsigned.** An admin's restore of a work or indirect entry removes its signature (`restoreWorkEventAsAdmin`), so it is billed only after the Schulbegleiter confirms it again, like an admin's correction. Otherwise an entry the Schulbegleiter withdrew and entered again would be billed twice. The signature image is kept as evidence that the entry was once signed: its key moves to `Event.previousSignatureKey` (only the latest one), and `ENTRY_RESTORED` records `signatureRemoved: true, signatureImageKept: true`, without the key. The image goes with the Schulbegleiter (below). Entry types the exports never bill (sick days) are restored with their signature; the billed types are listed in `src/features/children/billed-entries.ts`, and a DB test restores one entry of every type and checks that the export bills none of them.
- **Taking back a correction keeps the signature.** While the Schulbegleiter has not confirmed an admin's correction, the admin can take it back ("Korrektur zurücknehmen", `takeBackCorrectionAsAdmin`): in one transaction the correction is soft-deleted and its predecessor comes back with its signature unchanged (only `deleted` changes on both rows), recorded as `ENTRY_DELETED` and `ENTRY_RESTORED` with `reason: "correction-taken-back"`. It is allowed only if the correction is live and unsigned, has `replacesEventId`, its predecessor is deleted and signed, and no other version of the entry (rows linked through `replacesEventId`, both ways) is live; so exactly one signed version is live afterwards, the one the Schulbegleiter signed. One call takes back one correction; in a chain correct → confirm → correct, the confirmed correction counts again. The history asks the server which rows qualify (`canTakeBackCorrection`) and which signed originals a take-back would bring back (`hasCorrectionToTakeBack`, also when the correction sits in another month, with that correction's month in `correctionToTakeBackMonth`, nothing else about it). Such an original offers no restore: it would bring the entry back unsigned, and the Schulbegleiter would have to confirm it again for nothing. When its correction is in another month, it says so ("Korrektur im Oktober 2026 – dort zurücknehmen") and opens that month. Every other case keeps the unsigned restore.
- **Deleting a Schulbegleiter** still deletes their data on purpose (data minimisation). `SchoolAssistantsFacade.delete` locks the profile and its account, reads the deletion summary, checks the typed confirmation against it and deletes, all in one transaction, so the `SCHOOL_ASSISTANT_DELETED` record holds exactly the counts that went. `tests/db/deletion-lock.test.ts` checks that a new entry or assignment for them waits for that lock. The signature files are removed from storage after the commit; their result is a second record, `SIGNATURE_FILES_DELETED`, with counts only. The files are the ones the person's rows point at (`listSignatureKeysForUser`, which includes `previousSignatureKey`, except an image a row of someone else still points at) plus everything in the person's own storage folders.
