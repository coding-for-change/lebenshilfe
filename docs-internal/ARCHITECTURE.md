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
