import path from "node:path";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import eslintConfigPrettier from "eslint-config-prettier";
import boundariesPlugin from "eslint-plugin-boundaries";

const rootDir = import.meta.dirname;

// ---------------------------------------------------------------------------
// Architecture boundaries (AGENTS.md §2–3, issue #98)
//
// eslint-plugin-boundaries v7: element descriptors only match folders, so
// single-file layers (facade.ts, actions.ts, schemas.ts, index.ts) are
// classified with file descriptors. Every file under src/ gets exactly one
// layer category (files-single-match: first matching descriptor wins, so the
// order below matters). Feature files capture their feature name so that
// "own feature" and "other feature" can be told apart.
//
// Policies use `default: "allow"` and only disallow the core rules. The tests
// in tests/lint/boundaries.test.ts prove each rule bites; run them after any
// change here.
// ---------------------------------------------------------------------------
const layerFiles = [
  // Boundary layer: server actions.
  { category: "action", pattern: "src/app/**/actions.ts" },
  {
    category: "action",
    pattern: "src/features/*/actions.ts",
    capture: ["feature"],
  },
  // Presentation: routes (pages, layouts, route handlers) and the Next.js
  // root entry files (instrumentation.ts, proxy.ts).
  { category: "app", pattern: "src/app/**" },
  { category: "app", pattern: "src/*" },
  {
    category: "feature-component",
    pattern: "src/features/*/components/**",
    capture: ["feature"],
  },
  // Domain boundary, data access, contracts and public API of a feature.
  {
    category: "facade",
    pattern: "src/features/*/facade.ts",
    capture: ["feature"],
  },
  {
    category: "service",
    pattern: "src/features/*/services/**",
    capture: ["feature"],
  },
  {
    category: "schema",
    pattern: "src/features/*/schemas.ts",
    capture: ["feature"],
  },
  {
    category: "feature-index",
    pattern: "src/features/*/index.ts",
    capture: ["feature"],
  },
  // Any other file inside a feature: pure helpers such as serialize.ts,
  // format.ts or render/*.
  {
    category: "feature-lib",
    pattern: "src/features/*/**",
    capture: ["feature"],
  },
  // Orchestration.
  { category: "use-case", pattern: "src/use-cases/**" },
  // Cross-cutting infrastructure. prisma.ts and auth-guards.ts get their own
  // categories so that rules can single them out.
  { category: "prisma", pattern: "src/lib/prisma.ts" },
  { category: "auth-guards", pattern: "src/lib/auth-guards.ts" },
  { category: "lib", pattern: "src/lib/**" },
  // Shared presentation.
  { category: "ui", pattern: "src/components/ui/**" },
  { category: "shared-component", pattern: "src/components/**" },
  { category: "hook", pattern: "src/hooks/**" },
  // Generated Prisma client (types and enums).
  { category: "generated", pattern: "src/generated/**" },
];

const PRESENTATION = [
  "app",
  "feature-component",
  "shared-component",
  "ui",
  "hook",
];
const DATA_ACCESS = ["service", "prisma"];
const LIB = ["lib", "prisma", "auth-guards"];
const FEATURE_FILES = [
  "action",
  "feature-component",
  "facade",
  "service",
  "schema",
  "feature-index",
  "feature-lib",
];
// `!` negates the picomatch pattern: any feature except the importer's own.
const OTHER_FEATURE = { feature: "!{{ from.file.captured.feature }}" };

const fromLayer = (categories) => ({ file: { categories } });
const toLayer = (categories, captured) => ({
  to: { file: captured ? { categories, captured } : { categories } },
});

// All policies disallow. With `default: "allow"` their order does not matter,
// but the last matching policy wins: an `allow` policy added below one of
// these can silently re-open it.
const layerPolicies = [
  {
    from: fromLayer(PRESENTATION),
    disallow: toLayer(DATA_ACCESS),
    message:
      "Presentation must not import feature services or @/lib/prisma. Call a server action, use case or facade instead.",
  },
  {
    from: fromLayer(["action", "use-case"]),
    disallow: toLayer(DATA_ACCESS),
    message:
      "Server actions and use cases must not import feature services or @/lib/prisma. Go through the feature facade.",
  },
  {
    from: fromLayer("facade"),
    disallow: toLayer(["auth-guards", "use-case"]),
    message:
      "Facades must not import @/lib/auth-guards or use cases. Auth belongs in the action or use case; cross-feature work belongs in a use case.",
  },
  {
    from: fromLayer("facade"),
    disallow: toLayer(FEATURE_FILES, OTHER_FEATURE),
    message:
      "Facades must not import anything from another feature ({{ to.file.captured.feature }}). Coordinate features in a use case.",
  },
  // lib -> prisma stays allowed: src/lib/auth.ts needs it for the better-auth
  // adapter. src/lib/child-matching.ts also queries the database directly;
  // whether that moves into a feature service is an open decision.
  {
    from: fromLayer(LIB),
    disallow: toLayer([...FEATURE_FILES, "use-case"]),
    message: "src/lib must not import features or use cases.",
  },
  {
    from: fromLayer("feature-component"),
    disallow: toLayer(
      ["feature-component", "facade", "service", "schema", "feature-lib"],
      OTHER_FEATURE,
    ),
    message:
      "Components may only import another feature ({{ to.file.captured.feature }}) through its index.ts or actions.ts.",
  },
];

// Second, independent net for the security-critical rules from #98, based on
// the import string alone (does not depend on module resolution).
const SERVICES_IMPORT = {
  regex: "(^|/)services(/|$)",
  message: "Import the feature facade instead of its services.",
};
const PRISMA_IMPORT = {
  regex: "(^@/|/)lib/prisma$",
  message: "Database access goes through a feature's services and facade.",
};
const PRISMA_CLIENT_IMPORT = {
  regex: "(^@/|/)generated/prisma(/|$)",
  importNames: ["PrismaClient"],
  message:
    "Only src/lib/prisma.ts may use PrismaClient. Types and enums are fine.",
};
const AUTH_GUARDS_IMPORT = {
  regex: "(^@/|/)lib/auth-guards$",
  message:
    "Facades stay free of session context: call auth guards from the action or use case.",
};
// Tests are not part of the running app: a test reaches into the layer it
// tests (a services test imports the service) and uses helpers in tests/.
// The layer rules apply to the code that ships, not to its tests.
const TEST_FILES = ["**/*.test.*"];

const restrictImports = (...patterns) => ({
  "no-restricted-imports": ["error", { patterns }],
});

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "src/generated/**",
    "Design-Reference/**",
    // Coverage report (npm run test:coverage).
    "coverage/**",
    // Deliberately broken imports; linted by tests/lint/boundaries.test.ts.
    "tests/lint/fixtures/**",
  ]),
  eslintConfigPrettier,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": "error",
    },
  },
  {
    files: ["src/**"],
    ignores: TEST_FILES,
    plugins: {
      boundaries: boundariesPlugin,
    },
    settings: {
      // Resolve `@/` through tsconfig paths. Set here explicitly rather than
      // relying on eslint-config-next: without it the alias does not resolve
      // and boundaries would treat every `@/` import as an external package.
      "import/resolver": {
        typescript: {
          project: path.join(rootDir, "tsconfig.json"),
          alwaysTryTypes: true,
        },
        node: true,
      },
      "boundaries/root-path": rootDir,
      "boundaries/files": layerFiles,
      "boundaries/files-single-match": true,
      // An `@/` import that does not resolve stays a local, unknown
      // dependency (reported by no-unknown-dependencies) instead of being
      // waved through as an external package.
      "boundaries/flag-as-external": { unresolvableAlias: false },
    },
    rules: {
      "boundaries/dependencies": [
        "error",
        { default: "allow", policies: layerPolicies },
      ],
      // A file outside the layer model is an error until it is classified.
      "boundaries/no-unknown-files": "error",
      // An import of an unclassified or unresolvable local file is an error.
      "boundaries/no-unknown-dependencies": "error",
    },
  },
  {
    files: [
      // Presentation (includes src/app/**/actions.ts).
      "src/app/**",
      "src/features/*/components/**",
      "src/components/**",
      "src/hooks/**",
      // Server actions and use cases.
      "src/features/*/actions.ts",
      "src/use-cases/**",
    ],
    ignores: TEST_FILES,
    rules: restrictImports(
      SERVICES_IMPORT,
      PRISMA_IMPORT,
      PRISMA_CLIENT_IMPORT,
    ),
  },
  {
    files: ["src/features/*/facade.ts"],
    ignores: TEST_FILES,
    rules: restrictImports(AUTH_GUARDS_IMPORT),
  },
]);

export default eslintConfig;
