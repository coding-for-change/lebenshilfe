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

## Domain note: Stundenplan (weekly plan versions + single days)

- `SchedulePlan` is a version of a child's weekly Stundenplan, valid from `validFrom`
  until the next version starts; its blocks are `Schedule` rows (weekday + times).
  Saving a weekly plan "gültig ab X" replaces the versions starting on or after X, so
  past weeks keep their plan.
- `ScheduleDay` (+ `ScheduleDayBlock`) is the Stundenplan of one date, set in the child
  calendar. It replaces the whole day; no blocks = no school that day.
- **Every reader resolves a date through `src/lib/schedule.ts`** (`resolveDay`,
  `resolveRange`): the date's own Stundenplan, else the version in effect. This covers
  the admin calendar, the Schulbegleiter app (`ChildrenFacade.getDatedSchedule`),
  Handlungsbedarf, and Vertretungen, which copy the blocks of their date and are re-synced
  when the plan or the day changes (`syncVertretungen` in `ChildrenFacade`; a date that
  now has no blocks keeps its Vertretung rows untouched).
- Resolution is business logic: it runs in **facades** (or pure models) via
  `src/lib/schedule.ts`. Services only load raw `SchedulePlan` / `ScheduleDay` rows.
- A date "has a Stundenplan" (`hasStundenplan`) when it has its own day or a version is in
  effect. Readers that fall back to Zuweisung/Vertretung times (the admin's SB calendar)
  do so only for dates without any Stundenplan, never for a date with 0 blocks.
