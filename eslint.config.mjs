import path from "node:path";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import eslintConfigPrettier from "eslint-config-prettier";
import boundariesPlugin from "eslint-plugin-boundaries";

const rootDir = import.meta.dirname;

// ---------------------------------------------------------------------------
// Architecture boundaries (AGENTS.md §2, issue #98)
//
// eslint-plugin-boundaries v7: element descriptors only match folders, so
// single-file layers (facade.ts, actions.ts, schemas.ts, index.ts) are
// classified with file descriptors. Every file under src/ gets exactly one
// layer category (files-single-match: first matching descriptor wins, so the
// order below matters). Feature files capture their feature name so that
// "own feature" and "other feature" can be told apart.
//
// Policies use `default: "allow"` and only disallow. The rules for
// @/lib/prisma, src/lib/child-matching.ts and test files name who MAY import
// them and deny every other category, so a category added later starts
// closed for them. Every other rule names the layers it restricts. The tests in
// tests/lint/boundaries.test.ts prove each rule bites; run them after any
// change here. docs-internal/ARCHITECTURE.md lists the rules in prose.
// ---------------------------------------------------------------------------
const layerFiles = [
  // Tests and their helpers come first: a test is a test wherever it lives.
  // Tests may import any layer, and shipped code may not import a test.
  { category: "test", pattern: "**/*.test.*" },
  { category: "test", pattern: "tests/**" },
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
  // Any other file inside a feature is a helper: serialize.ts, format.ts,
  // render/*. Helpers get the strictest rules of all feature files, so a layer
  // file with an unexpected name or shape (facade/index.ts, facade.tsx,
  // actions/create.ts, services.ts) lands here and may do less, not more.
  {
    category: "feature-lib",
    pattern: "src/features/*/**",
    capture: ["feature"],
  },
  // Orchestration.
  { category: "use-case", pattern: "src/use-cases/**" },
  // Cross-cutting infrastructure. The modules that rules single out get their
  // own categories.
  { category: "prisma", pattern: "src/lib/prisma.ts" },
  { category: "auth-guards", pattern: "src/lib/auth-guards.ts" },
  { category: "auth", pattern: "src/lib/auth.ts" },
  { category: "child-matching", pattern: "src/lib/child-matching.ts" },
  // Mail and object storage: server credentials, `import "server-only"`.
  { category: "server-lib", pattern: "src/lib/mail.ts" },
  { category: "server-lib", pattern: "src/lib/storage.ts" },
  { category: "server-lib", pattern: "src/lib/email/**" },
  { category: "lib", pattern: "src/lib/**" },
  // Shared presentation.
  { category: "ui", pattern: "src/components/ui/**" },
  { category: "shared-component", pattern: "src/components/**" },
  { category: "hook", pattern: "src/hooks/**" },
  // Generated Prisma client (types and enums).
  { category: "generated", pattern: "src/generated/**" },
];

const CATEGORIES = [...new Set(layerFiles.map(({ category }) => category))];
/** Every category except the given ones, including categories added later. */
const except = (...categories) =>
  CATEGORIES.filter((category) => !categories.includes(category));

const PRESENTATION = [
  "app",
  "feature-component",
  "shared-component",
  "ui",
  "hook",
];
const DATA_ACCESS = ["service", "prisma"];
const LIB = [
  "lib",
  "prisma",
  "auth-guards",
  "auth",
  "child-matching",
  "server-lib",
];
const FEATURE_FILES = [
  "action",
  "feature-component",
  "facade",
  "service",
  "schema",
  "feature-index",
  "feature-lib",
];
// Session context. AGENTS.md keeps it out of facades and services.
const SESSION = ["auth", "auth-guards"];
// Request context from Next.js: headers and cookies (next/headers),
// revalidatePath (next/cache). Needs `checkAllOrigins` below.
const REQUEST_CONTEXT = {
  to: { module: { source: "next", internalPath: ["headers", "cache"] } },
};
// The layers above facades, services and helpers. Imports flow downward.
const UPWARD = [
  "app",
  "action",
  "feature-component",
  "feature-index",
  "use-case",
];
// `!` negates the picomatch pattern: any feature except the importer's own.
const OTHER_FEATURE = { feature: "!{{ from.file.captured.feature }}" };
// Where a file has to live to get a layer's rules.
const LAYER_FILE_NAMES =
  "A feature's facade, server actions and services must be named facade.ts, actions.ts and services/**; any other file in a feature is a helper.";

const fromLayer = (categories) => ({ file: { categories } });
const toLayer = (categories, captured) => ({
  to: { file: captured ? { categories, captured } : { categories } },
});
// Type-only imports are erased at build time, so some rules allow them.
const valueOnly = (selector) => ({
  ...selector,
  dependency: { kind: "value" },
});

// All policies disallow. With `default: "allow"` the last matching policy
// decides and supplies the message: the general rules come first, and the
// layer rules below them name the fix more precisely (the tests check some
// messages, so a layer that drops out of its rule is noticed). An `allow` policy added
// below one of these can silently re-open it.
const layerPolicies = [
  // Database: only feature services, plus two src/lib modules. src/lib/auth.ts
  // needs the client for the better-auth adapter. src/lib/child-matching.ts
  // queries children directly; whether it moves into a feature service is an
  // open decision.
  {
    from: fromLayer(except("service", "auth", "child-matching", "test")),
    disallow: toLayer(["prisma"]),
    message:
      "Only feature services may import @/lib/prisma (and src/lib/auth.ts and src/lib/child-matching.ts). Go through the feature's facade.",
  },
  {
    from: fromLayer(except("facade", "use-case", "test")),
    disallow: toLayer(["child-matching"]),
    message:
      "src/lib/child-matching.ts reads the database. Until it moves into a feature service (open decision), only facades and use cases may import it.",
  },
  {
    from: fromLayer(except("test")),
    disallow: toLayer(["test"]),
    message:
      "Tests and test helpers are not part of the app: shipped code must not import them.",
  },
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
    disallow: toLayer([...UPWARD, ...SESSION, "prisma"]),
    message:
      "Facades stay free of session context and import only downward: no @/lib/auth, @/lib/auth-guards, use cases, actions, components, pages or index.ts, and no @/lib/prisma (use the feature's services). Auth belongs in the action or use case; cross-feature work belongs in a use case.",
  },
  {
    from: fromLayer("service"),
    disallow: toLayer([...UPWARD, ...SESSION, "facade", "child-matching"]),
    message:
      "Services are dumb data access: no @/lib/auth or @/lib/auth-guards, and nothing above them (their facade, use cases, actions, components, pages, index.ts).",
  },
  {
    from: fromLayer(["feature-lib", "schema"]),
    disallow: toLayer([
      ...UPWARD,
      ...SESSION,
      "facade",
      "prisma",
      "child-matching",
    ]),
    message: `Feature helpers and schemas.ts are plain code: no facade, actions, use cases, components, index.ts, session context or database. ${LAYER_FILE_NAMES}`,
  },
  {
    from: fromLayer([
      "facade",
      "service",
      "schema",
      "feature-index",
      "feature-lib",
    ]),
    disallow: REQUEST_CONTEXT,
    message: `Facades, services and feature helpers stay free of request context so cron jobs and scripts can reuse them: read headers and revalidate in the server action. ${LAYER_FILE_NAMES}`,
  },
  {
    from: fromLayer(["feature-lib", "schema", "feature-index"]),
    disallow: valueOnly(toLayer(["service"])),
    message: `Only the facade may call the feature's services; helpers, schemas.ts and index.ts may import their types with \`import type\`. ${LAYER_FILE_NAMES}`,
  },
  {
    from: fromLayer([
      "facade",
      "service",
      "schema",
      "feature-index",
      "feature-lib",
    ]),
    disallow: toLayer(FEATURE_FILES, OTHER_FEATURE),
    message:
      "Facades, services, helpers, schemas.ts and index.ts must not import anything from another feature ({{ to.file.captured.feature }}). Coordinate features in a use case.",
  },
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
  // Client components import other features through their index.ts, so the
  // index must stay browser-safe: no server code in it, not even re-exported.
  // Facades, services and the server-side src/lib modules start with
  // `import "server-only"`, so `next build` catches what this misses; this
  // rule names the fix in the editor.
  {
    from: fromLayer("feature-index"),
    disallow: toLayer(["app", "use-case", ...SESSION, "prisma", "server-lib"]),
    message:
      "A feature index.ts is also loaded in the browser, so it must not export pages, use cases or server code from src/lib (@/lib/auth, @/lib/auth-guards, @/lib/prisma, @/lib/mail, @/lib/storage, @/lib/email).",
  },
  // Type-only imports and exports are erased, so a facade's types are fine.
  {
    from: fromLayer("feature-index"),
    disallow: valueOnly(toLayer(["facade"])),
    message:
      "A feature index.ts is also loaded in the browser, so it must not import or re-export the facade. Import server code from @/features/{{ from.file.captured.feature }}/facade instead.",
  },
];

// Second, independent net for the security-critical rules from #98, based on
// the import string alone (does not depend on module resolution). It does not
// see dynamic import() or require(); boundaries does.
const SERVICES_IMPORT = {
  regex: "(^|/)services(/|$)",
  message: "Import the feature facade instead of its services.",
};
const SERVICES_VALUE_IMPORT = {
  ...SERVICES_IMPORT,
  allowTypeImports: true,
  message:
    "Only the facade may call the feature's services; import their types with `import type`.",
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
const SESSION_IMPORT = {
  regex: "(^@/|/)lib/auth(-guards)?$",
  message:
    "Facades, services and feature helpers stay free of session context: call auth guards from the action or use case.",
};
// Request context from Next.js: headers and cookies, revalidatePath.
const REQUEST_CONTEXT_PATHS = ["next/headers", "next/cache"].map((name) => ({
  name,
  message:
    "Facades, services and feature helpers stay free of request context so cron jobs and scripts can reuse them: read headers and revalidate in the server action.",
}));
// Tests are not part of the running app: a test reaches into the layer it
// tests (a services test imports the service) and uses helpers in tests/.
// The layer rules apply to the code that ships, not to its tests; the
// boundaries rules still classify tests and forbid shipped code to import
// them.
const TEST_FILES = ["**/*.test.*"];

// These blocks must match disjoint files: when two blocks configure
// no-restricted-imports for the same file, the later one replaces the earlier.
const restrictImports = ({ files, ignores = [], patterns, paths = [] }) => ({
  files,
  ignores: [...ignores, ...TEST_FILES],
  rules: { "no-restricted-imports": ["error", { paths, patterns }] },
});
const secondNet = [
  restrictImports({
    files: [
      // Presentation (includes src/app/**/actions.ts) and the root entry
      // files.
      "src/*",
      "src/app/**",
      "src/features/*/components/**",
      "src/components/**",
      "src/hooks/**",
      // Server actions and use cases.
      "src/features/*/actions.ts",
      "src/use-cases/**",
    ],
    patterns: [SERVICES_IMPORT, PRISMA_IMPORT, PRISMA_CLIENT_IMPORT],
  }),
  restrictImports({
    files: ["src/features/*/facade.ts"],
    patterns: [PRISMA_IMPORT, PRISMA_CLIENT_IMPORT, SESSION_IMPORT],
    paths: REQUEST_CONTEXT_PATHS,
  }),
  restrictImports({
    files: ["src/features/*/services/**"],
    patterns: [PRISMA_CLIENT_IMPORT, SESSION_IMPORT],
    paths: REQUEST_CONTEXT_PATHS,
  }),
  // Helpers, schemas.ts and index.ts: every other file in a feature.
  restrictImports({
    files: ["src/features/*/**"],
    ignores: [
      "src/features/*/facade.ts",
      "src/features/*/actions.ts",
      "src/features/*/components/**",
      "src/features/*/services/**",
    ],
    patterns: [
      SERVICES_VALUE_IMPORT,
      PRISMA_IMPORT,
      PRISMA_CLIENT_IMPORT,
      SESSION_IMPORT,
    ],
    paths: REQUEST_CONTEXT_PATHS,
  }),
  restrictImports({
    files: ["src/lib/**"],
    ignores: [
      "src/lib/prisma.ts",
      "src/lib/auth.ts",
      "src/lib/child-matching.ts",
    ],
    patterns: [PRISMA_IMPORT, PRISMA_CLIENT_IMPORT],
  }),
];

// Dates must not depend on the device's time zone: the app is used in Germany,
// but a device may be set to any zone, and the server runs in UTC. Calendar
// dates are UTC midnight, read and formatted in UTC; "now" and points in time
// are read by the Berlin clock. Each message names the helper to use instead.
const CALENDAR_DATE_HINT =
  "A calendar date is UTC midnight: use the UTC methods (getUTCDate, setUTCDate …) or parseIsoDate, weekdayIndex, isWeekend, addDays from src/lib/dates.ts.";
const NOW_HINT =
  "For now or a point in time use todayBerlinUtcMidnight, todayIsoBerlin, isoDateInBerlin, currentMonthInBerlin or hourInBerlin from src/lib/dates.ts.";
const FORMAT_HINT =
  'Pass timeZone: "UTC" for a calendar date or BERLIN_TIME_ZONE (src/lib/dates.ts) for a point in time, or use formatDate (calendar date) or formatDateInBerlin (point in time) from src/lib/utils.ts. For numbers use Intl.NumberFormat.';
// The call passes an object literal that sets timeZone. (esquery cannot chain
// child selectors inside :has, so this does not insist that the object is
// itself an argument.)
const WITH_TIME_ZONE = ":has(ObjectExpression > Property[key.name='timeZone'])";
const localTimeRules = [
  {
    selector:
      "MemberExpression[property.name=/^(get|set)(FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds)$|^getTimezoneOffset$/]",
    message: `This reads or sets the date in the device's time zone. ${CALENDAR_DATE_HINT} ${NOW_HINT}`,
  },
  {
    selector: "MemberExpression[property.name=/^to(Date|Time)String$/]",
    message: `This shows the date in the device's time zone. ${FORMAT_HINT}`,
  },
  {
    selector: "NewExpression[callee.name='Date'][arguments.length>1]",
    message: `new Date(year, month, …) is local time on the device. Use new Date(Date.UTC(year, month, …)) or parseIsoDate from src/lib/dates.ts.`,
  },
  {
    selector:
      "NewExpression[callee.name='Date'] > TemplateLiteral > TemplateElement[tail=true][value.raw=/T\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?$/]",
    message: `A date-time without a zone is read in the device's time zone. Use parseIsoDate from src/lib/dates.ts for a calendar date, or end the time with Z.`,
  },
  {
    selector:
      "NewExpression[callee.name='Date'] > Literal[value=/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?$/]",
    message: `A date-time without a zone is read in the device's time zone. Use parseIsoDate from src/lib/dates.ts for a calendar date, or end the time with Z.`,
  },
  {
    selector: `:matches(NewExpression, CallExpression)[callee.object.name='Intl'][callee.property.name='DateTimeFormat']:not(${WITH_TIME_ZONE})`,
    message: `Intl.DateTimeFormat without a timeZone formats in the device's time zone. ${FORMAT_HINT}`,
  },
  {
    selector: `CallExpression[callee.property.name=/^toLocale(Date|Time)?String$/]:not(${WITH_TIME_ZONE})`,
    message: `toLocale…String without a timeZone formats in the device's time zone. ${FORMAT_HINT}`,
  },
  {
    selector: "ImportDeclaration[source.value=/^date-fns/]",
    message: `date-fns computes in the device's time zone. Use the helpers in src/lib/dates.ts.`,
  },
];

// The app asks its questions in its own dialog, never in the browser's box
// (decided 2026-12-24, docs-internal/DECISIONS.md). The browser's alert(),
// confirm() and prompt() speak the browser's language, look different on
// every device and show the host name. Forbidden as globals and on window,
// globalThis, self and the other names of a window (top, parent, frames); a
// local variable of the same name is fine.
// tests/lint/native-dialogs.test.ts proves the rule bites.
const NATIVE_DIALOG_MESSAGE =
  "Ask in the app's own dialog, ConfirmDialog from src/components/confirm-dialog.tsx, never in the browser's box: it speaks the browser's language, looks different on every device and shows the host name.";
const NATIVE_DIALOGS = ["alert", "confirm", "prompt"];
const nativeDialogRules = {
  "no-restricted-globals": [
    "error",
    ...NATIVE_DIALOGS.map((name) => ({ name, message: NATIVE_DIALOG_MESSAGE })),
  ],
  "no-restricted-properties": [
    "error",
    ...["window", "globalThis", "self", "top", "parent", "frames"].flatMap(
      (object) =>
        NATIVE_DIALOGS.map((property) => ({
          object,
          property,
          message: NATIVE_DIALOG_MESSAGE,
        })),
    ),
  ],
};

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
    // Lint fixtures: tests/lint/*.test.ts lints them as if they were in src/
    // (deliberately broken imports, device-local time).
    "tests/lint/fixtures/**",
    // Playwright output (npm run test:e2e).
    "test-results/**",
    "playwright-report/**",
  ]),
  eslintConfigPrettier,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": "error",
    },
  },
  {
    files: ["src/**"],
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
        {
          default: "allow",
          // Also match packages, for REQUEST_CONTEXT. No other policy selects
          // a package, so every other package import stays allowed.
          checkAllOrigins: true,
          policies: layerPolicies,
        },
      ],
      // A file outside the layer model is an error until it is classified.
      "boundaries/no-unknown-files": "error",
      // An import of an unclassified or unresolvable local file is an error.
      "boundaries/no-unknown-dependencies": "error",
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: { "no-restricted-syntax": ["error", ...localTimeRules] },
  },
  {
    files: ["src/**"],
    rules: nativeDialogRules,
  },
  ...secondNet,
]);

export default eslintConfig;
