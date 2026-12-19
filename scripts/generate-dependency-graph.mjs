// Generates docs-internal/architecture/dependency-graph.md: which use cases
// call which feature facades, which other feature files and src/lib database
// modules they import, and which other use cases they call.
//
//   npm run docs:graph                                   (writes the file)
//   node scripts/generate-dependency-graph.mjs --check   (fails when stale)
//   ... --root <dir>                       (another checkout; for the tests)
//
// It reads every file in src/use-cases/ with the TypeScript parser. A use case
// uses a feature when it imports `@/features/<name>` (the feature's index.ts)
// or `@/features/<name>/facade`, and calls another use case when it imports a
// file in src/use-cases/. Imports of other feature files (such as schemas) and
// of the src/lib modules that query the database are listed separately.
// Relative imports count the same. Type-only imports do not count: they call
// nothing. The files come from git (tracked, or new and not ignored), so a
// local run sees what a fresh CI checkout sees. The output is sorted, so the
// same code always gives the same file. CI runs `--check`, which exits 1 when
// the committed file differs from the generated one.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const USE_CASES_DIR = "src/use-cases";
export const FEATURES_DIR = "src/features";
export const OUTPUT_FILE = "docs-internal/architecture/dependency-graph.md";
// src/lib modules that query the database themselves. A use case that imports
// one reaches the database without going through a facade.
export const DATABASE_MODULES = [
  "src/lib/prisma.ts",
  "src/lib/child-matching.ts",
];

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CODE_EXTENSION = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
// Tests and type declarations are not use cases.
const NOT_SOURCE = /\.(test|spec)\.|\.d\.(ts|mts|cts)$/;
const TEST_DIRECTORY = /(^|\/)__tests__\//;

/** A problem with the repository that the graph cannot represent. */
export class GraphError extends Error {}

/** Sorts by UTF-16 code units, the same everywhere (no locale). */
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (values) => [...new Set(values)].sort(byCodeUnit);

// ---------------------------------------------------------------------------
// Parsing.

const isStringLike = (node) =>
  node !== undefined &&
  (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));

/** Named imports or exports that are all marked `type`, as in `{ type A }`. */
const allTypeOnly = (named) =>
  named.elements.length > 0 &&
  named.elements.every((element) => element.isTypeOnly);

function isTypeOnlyImport(declaration) {
  const clause = declaration.importClause;
  if (!clause) return false; // import "x": a side effect, so a dependency.
  if (clause.isTypeOnly) return true;
  return (
    clause.name === undefined &&
    clause.namedBindings !== undefined &&
    ts.isNamedImports(clause.namedBindings) &&
    allTypeOnly(clause.namedBindings)
  );
}

function isTypeOnlyExport(declaration) {
  if (declaration.isTypeOnly) return true;
  const clause = declaration.exportClause;
  return (
    clause !== undefined && ts.isNamedExports(clause) && allTypeOnly(clause)
  );
}

/**
 * The module specifiers a source file depends on at runtime, sorted and
 * without duplicates: static imports (also side-effect imports), re-exports,
 * `import x = require()`, dynamic `import()` and `require()` with a literal
 * path. Type-only imports and exports are left out.
 */
export function parseImports(source, fileName = "file.ts") {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    /\.[jt]sx$/.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const specifiers = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      if (!isTypeOnlyImport(node)) specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node)) {
      if (isStringLike(node.moduleSpecifier) && !isTypeOnlyExport(node)) {
        specifiers.push(node.moduleSpecifier.text);
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      const reference = node.moduleReference;
      if (
        !node.isTypeOnly &&
        ts.isExternalModuleReference(reference) &&
        isStringLike(reference.expression)
      ) {
        specifiers.push(reference.expression.text);
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === "require";
      const [first] = node.arguments;
      if ((isDynamicImport || isRequire) && isStringLike(first)) {
        specifiers.push(first.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return sorted(specifiers);
}

/** "src/use-cases/a/b.ts" -> "a/b"; "src/use-cases/a/index.ts" -> "a". */
export function toUseCaseName(repoPath) {
  return posix
    .relative(USE_CASES_DIR, repoPath)
    .replace(CODE_EXTENSION, "")
    .replace(/\/index$/, "");
}

const withoutExtension = (path) => path.replace(CODE_EXTENSION, "");

/**
 * What an import in `fromFile` (a repository path such as
 * "src/use-cases/a.ts") points at:
 * - { kind: "feature", name } for a feature's index or facade,
 * - { kind: "feature-file", name, file } for any other file of a feature,
 *   such as its schemas ("users/schemas"),
 * - { kind: "use-case", name } for a file in src/use-cases/,
 * - { kind: "use-case-barrel" } for src/use-cases itself or its index,
 * - { kind: "database", name } for a module in DATABASE_MODULES,
 * - or null for anything else (the rest of src/lib, packages).
 */
export function classifyImport(specifier, fromFile) {
  const relativeImport =
    specifier === "." ||
    specifier === ".." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../");
  let target;
  if (specifier.startsWith("@/")) target = `src/${specifier.slice(2)}`;
  else if (relativeImport) {
    target = posix.join(posix.dirname(fromFile), specifier);
  } else return null;
  // "@/features/users/" is "@/features/users".
  target = withoutExtension(posix.normalize(target).replace(/\/+$/, ""));

  const feature = /^src\/features\/([^/]+)(?:\/(.+))?$/.exec(target);
  if (feature) {
    const [, name, file] = feature;
    if (file === undefined || file === "index" || file === "facade") {
      return { kind: "feature", name };
    }
    return { kind: "feature-file", name, file: `${name}/${file}` };
  }
  if (target === USE_CASES_DIR || target === `${USE_CASES_DIR}/index`) {
    return { kind: "use-case-barrel" };
  }
  if (target.startsWith(`${USE_CASES_DIR}/`)) {
    return { kind: "use-case", name: toUseCaseName(target) };
  }
  const database = DATABASE_MODULES.find(
    (file) => withoutExtension(file) === target,
  );
  if (database) return { kind: "database", name: database };
  return null;
}

// ---------------------------------------------------------------------------
// The graph.

/**
 * The files below `dirs` that git knows: tracked, or new and not ignored. An
 * empty or ignored folder lists nothing, the same as in a fresh checkout.
 * Repository paths with "/", sorted.
 */
export function gitFiles(root, dirs) {
  const result = spawnSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...dirs,
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (result.error || result.status !== 0) {
    throw new GraphError(
      `git ls-files failed in ${root}: ${(result.stderr || result.error?.message || "").trim()}`,
    );
  }
  return result.stdout
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)))
    .sort(byCodeUnit);
}

/** Whether a repository path is a use case: not a test, helper or barrel. */
export function isUseCaseFile(file) {
  return (
    file.startsWith(`${USE_CASES_DIR}/`) &&
    CODE_EXTENSION.test(file) &&
    !NOT_SOURCE.test(posix.basename(file)) &&
    !TEST_DIRECTORY.test(file) &&
    withoutExtension(file) !== `${USE_CASES_DIR}/index`
  );
}

/**
 * Sorts a graph and removes duplicates, so that equal graphs render the same.
 * - useCases: [{ name, features, featureFiles, database, useCases }]: the
 *   features whose index or facade it imports, other feature files
 *   ("users/schemas"), DATABASE_MODULES and the use cases it calls.
 *   featureFiles and database may be left out.
 * - features: every feature name, also those no use case uses
 */
export function normalizeGraph({ useCases, features }) {
  const merged = new Map();
  for (const useCase of useCases) {
    const entry = merged.get(useCase.name) ?? {
      features: [],
      featureFiles: [],
      database: [],
      useCases: [],
    };
    entry.features.push(...useCase.features);
    entry.featureFiles.push(...(useCase.featureFiles ?? []));
    entry.database.push(...(useCase.database ?? []));
    entry.useCases.push(
      ...useCase.useCases.filter((name) => name !== useCase.name),
    );
    merged.set(useCase.name, entry);
  }
  const normalized = [...merged]
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([name, entry]) => ({
      name,
      features: sorted(entry.features),
      featureFiles: sorted(entry.featureFiles),
      database: sorted(entry.database),
      useCases: sorted(entry.useCases),
    }));
  return {
    useCases: normalized,
    features: sorted([
      ...features,
      ...normalized.flatMap((useCase) => useCase.features),
      ...normalized.flatMap((useCase) =>
        useCase.featureFiles.map((file) => file.split("/")[0]),
      ),
    ]),
  };
}

/** Reads src/use-cases/ and src/features/ under `root` (a git checkout). */
export function collectGraph(root) {
  if (!existsSync(join(root, USE_CASES_DIR))) {
    throw new GraphError(`No ${USE_CASES_DIR}/ directory in ${root}.`);
  }
  const files = gitFiles(root, [USE_CASES_DIR, FEATURES_DIR]);
  const useCases = files.filter(isUseCaseFile).map((file) => {
    const useCase = {
      name: toUseCaseName(file),
      features: [],
      featureFiles: [],
      database: [],
      useCases: [],
    };
    for (const specifier of parseImports(
      readFileSync(join(root, file), "utf8"),
      file,
    )) {
      const target = classifyImport(specifier, file);
      if (target?.kind === "feature") useCase.features.push(target.name);
      if (target?.kind === "feature-file") {
        useCase.featureFiles.push(target.file);
      }
      if (target?.kind === "database") useCase.database.push(target.name);
      if (target?.kind === "use-case") useCase.useCases.push(target.name);
      if (target?.kind === "use-case-barrel") {
        throw new GraphError(
          `${file} imports "${specifier}", a barrel of all use cases. Import the use case's own file, so the graph can show which one it calls.`,
        );
      }
    }
    return useCase;
  });
  // A feature is a folder in src/features/ with at least one file git knows.
  const features = files
    .map((file) => file.split("/"))
    .filter(
      (parts) => parts.length > 3 && `${parts[0]}/${parts[1]}` === FEATURES_DIR,
    )
    .map((parts) => parts[2]);
  return normalizeGraph({ useCases, features });
}

// ---------------------------------------------------------------------------
// Output.

/**
 * Mermaid node ids: "uc_" or "f_" plus the name with every character other
 * than a letter or digit replaced by "_". A name that would collide with an
 * earlier one gets a numeric suffix.
 */
export function mermaidIds(prefix, names) {
  const ids = new Map();
  const taken = new Set();
  for (const name of names) {
    const base = `${prefix}_${name.replace(/[^A-Za-z0-9]/g, "_")}`;
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
    taken.add(id);
    ids.set(name, id);
  }
  return ids;
}

const mermaidLabel = (text) => `"${text.replaceAll('"', "#quot;")}"`;

/** "users/schemas" -> ["users", "schemas"]. */
const splitFeatureFile = (file) => {
  const slash = file.indexOf("/");
  return [file.slice(0, slash), file.slice(slash + 1)];
};

/** The Mermaid flowchart, without the code fence. */
export function renderMermaid(graph) {
  const featureFiles = (u) => u.featureFiles ?? [];
  const database = (u) => u.database ?? [];
  const usedFeatures = sorted([
    ...graph.useCases.flatMap((u) => u.features),
    ...graph.useCases.flatMap((u) =>
      featureFiles(u).map((file) => splitFeatureFile(file)[0]),
    ),
  ]);
  const useCaseIds = mermaidIds(
    "uc",
    sorted([
      ...graph.useCases.map((u) => u.name),
      ...graph.useCases.flatMap((u) => u.useCases),
    ]),
  );
  const featureIds = mermaidIds("f", usedFeatures);
  const databaseIds = mermaidIds(
    "db",
    sorted(graph.useCases.flatMap(database)),
  );
  const lines = ["flowchart LR"];
  const subgraph = (id, label, ids) => {
    lines.push(`  subgraph ${id}[${mermaidLabel(label)}]`);
    for (const [name, nodeId] of ids) {
      lines.push(`    ${nodeId}[${mermaidLabel(name)}]`);
    }
    lines.push("  end");
  };
  subgraph("use_cases", "Use cases", useCaseIds);
  subgraph("features", "Features", featureIds);
  if (databaseIds.size > 0) {
    subgraph("database", "Database access in src/lib", databaseIds);
  }
  for (const useCase of graph.useCases) {
    const from = useCaseIds.get(useCase.name);
    for (const feature of useCase.features) {
      lines.push(`  ${from} --> ${featureIds.get(feature)}`);
    }
    for (const file of featureFiles(useCase)) {
      const [feature, path] = splitFeatureFile(file);
      lines.push(
        `  ${from} -->|${mermaidLabel(path)}| ${featureIds.get(feature)}`,
      );
    }
    for (const file of database(useCase)) {
      lines.push(`  ${from} --> ${databaseIds.get(file)}`);
    }
    for (const callee of useCase.useCases) {
      lines.push(`  ${from} -.-> ${useCaseIds.get(callee)}`);
    }
  }
  return lines.join("\n");
}

const code = (name) => `\`${name.replaceAll("|", "\\|")}\``;
const list = (names) => (names.length ? names.map(code).join(", ") : "—");

/** The table "use case → features", columns padded for plain-text readers. */
export function renderTable(graph) {
  const rows = [
    [
      "Use case",
      "Features (facade)",
      "Other feature files",
      "Database (src/lib)",
      "Calls use cases",
    ],
    ...graph.useCases.map((useCase) => [
      code(useCase.name),
      list(useCase.features),
      list(useCase.featureFiles ?? []),
      list(useCase.database ?? []),
      list(useCase.useCases),
    ]),
  ];
  const widths = rows[0].map((_, column) =>
    Math.max(3, ...rows.map((row) => row[column].length)),
  );
  const format = (cells) =>
    `| ${cells.map((cell, i) => cell.padEnd(widths[i])).join(" | ")} |`;
  return [
    format(rows[0]),
    format(widths.map((width) => "-".repeat(width))),
    ...rows.slice(1).map(format),
  ].join("\n");
}

export function renderMarkdown(graph) {
  const used = new Set(graph.useCases.flatMap((u) => u.features));
  const unused = graph.features.filter((feature) => !used.has(feature));
  return [
    "<!-- Generated by scripts/generate-dependency-graph.mjs. Do not edit by hand: run `npm run docs:graph`. -->",
    "",
    "# Dependency graph: use cases and features",
    "",
    "Generated from the imports in `src/use-cases/` by",
    "`scripts/generate-dependency-graph.mjs`. Do not edit this file by hand.",
    "After changing a use case or adding a feature, regenerate it with",
    "`npm run docs:graph` and commit the result. CI runs",
    "`node scripts/generate-dependency-graph.mjs --check` and fails when this",
    "file is out of date.",
    "",
    "A use case uses a feature when it imports `@/features/<name>` or",
    "`@/features/<name>/facade`. An arrow with a label (such as `schemas`)",
    "means it imports another file of that feature. Imports of",
    `${DATABASE_MODULES.map(code).join(" and ")}, which query the database`,
    "themselves, are listed too: they bypass the facades. Type-only imports",
    "do not count. Dashed arrows lead to the other use cases a use case calls.",
    "",
    "```mermaid",
    renderMermaid(graph),
    "```",
    "",
    "## Use case → features",
    "",
    renderTable(graph),
    "",
    `Features whose facade no use case calls (server actions may still call them): ${list(unused)}.`,
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// CLI.

export class UsageError extends Error {}

export function parseArgs(argv) {
  const options = { check: false, root: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") options.check = true;
    else if (arg === "--root") {
      options.root = argv[++i];
      if (!options.root) throw new UsageError("--root needs a directory");
    } else throw new UsageError(`Unknown argument: ${arg}`);
  }
  return options;
}

/** The first line where two texts differ, 1-based, or null when equal. */
export function firstDifference(expected, actual) {
  const a = expected.split("\n");
  const b = actual.split("\n");
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      return { line: i + 1, expected: a[i] ?? "", actual: b[i] ?? "" };
    }
  }
  return null;
}

export function main(
  argv,
  { root = REPO_ROOT, log = console.log, error = console.error } = {},
) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    error(`${e.message}\n`);
    error(
      "Usage: node scripts/generate-dependency-graph.mjs [--check] [--root <dir>]",
    );
    return 2;
  }
  if (options.root !== undefined) root = resolve(options.root);

  let graph;
  try {
    graph = collectGraph(root);
  } catch (e) {
    if (!(e instanceof GraphError)) throw e;
    error(e.message);
    return 1;
  }
  const markdown = renderMarkdown(graph);
  const outputPath = join(root, OUTPUT_FILE);

  if (options.check) {
    if (!existsSync(outputPath)) {
      error(`${OUTPUT_FILE} does not exist.`);
      error("Run `npm run docs:graph` and commit the result.");
      return 1;
    }
    // Compare without line-ending differences (a Windows checkout).
    const committed = readFileSync(outputPath, "utf8").replace(/\r\n/g, "\n");
    const difference = firstDifference(markdown, committed);
    if (difference === null) {
      log(`${OUTPUT_FILE} is up to date.`);
      return 0;
    }
    error(
      `${OUTPUT_FILE} is out of date: it does not match the imports in ${USE_CASES_DIR}/.`,
    );
    error(`First difference at line ${difference.line}:`);
    error(`  generated: ${difference.expected}`);
    error(`  committed: ${difference.actual}`);
    error("Run `npm run docs:graph` and commit the result.");
    return 1;
  }

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, markdown);
  log(
    `Wrote ${OUTPUT_FILE}: ${graph.useCases.length} use cases, ${graph.features.length} features.`,
  );
  return 0;
}

/**
 * Whether `scriptPath` (process.argv[1]) is this module. Both sides are
 * resolved to their real paths: started through a symlink, the script must
 * still run, or CI's `--check` would pass without checking anything.
 */
export function isEntryPoint(scriptPath, moduleUrl = import.meta.url) {
  if (!scriptPath) return false;
  try {
    return realpathSync(scriptPath) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

if (isEntryPoint(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
