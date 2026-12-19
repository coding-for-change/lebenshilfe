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
│       ├── index.ts      # PUBLIC API: Export ONLY the Facade and Components.
│       └── schemas.ts    # Contracts: Zod schemas and TS types.
├── components/ui/        # ATOMIC UI: Shared, stateless shadcn components.
├── lib/                  # INFRA: DB client, mailer, roles, auth-guards (cross-cutting).
└── docs/architecture/    # SYSTEM MANIFESTO: Architecture diagrams and rules.
```

## 4. LINTER ENFORCEMENT (NON-NEGOTIABLE)
Install `eslint-plugin-boundaries`. Configure `.eslintrc.json` (or equivalent) with strict boundaries zones.
Constraint: If an import statement violates this map, you MUST refactor the logic rather than disabling the rule.

## 5. DOCUMENTATION REQUIREMENTS
- `docs/ARCHITECTURE.md`: Maintain this file as the source of truth. It must explain the Facade-Service-UseCase hierarchy.
- `docs/architecture/dependency-graph.md`: Every time a new feature is added, update a Mermaid diagram showing which Use Cases call which Facades.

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
- **Claude Code:** the PreToolUse hook `.claude/hooks/action-guards-guard.mjs` asks the user before an edit that loosens an entry (a possible rename included, also when the old action went in an earlier edit since the last commit) or adds or changes an approval record, and before a change to the check, the hook, `.claude/settings.json`, the CI step that runs the check or this section; it blocks them in permission modes where no one would be asked. A shell command that may write these files is asked about too. It is a speed bump, not the gate. If it cannot run, Claude Code blocks every Edit, Write and Bash call (`onFailure: "block"`); fix it by hand in a terminal.
