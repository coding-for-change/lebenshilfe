// Generates docs-internal/architecture/dependency-graph.md: which use cases
// call which feature facades, and which other use cases they call.
//
//   npm run docs:graph                                   (writes the file)
//   node scripts/generate-dependency-graph.mjs --check   (fails when stale)
//
// It reads every file in src/use-cases/ with the TypeScript parser. A use case
// uses a feature when it imports `@/features/<name>` (the feature's index.ts)
// or `@/features/<name>/facade`, and calls another use case when it imports a
// file in src/use-cases/. Relative imports count the same. Type-only imports
// do not count: they call nothing. The output is sorted, so the same code
// always gives the same file. CI runs `--check`, which exits 1 when the
// committed file differs from the generated one.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const USE_CASES_DIR = "src/use-cases";
export const FEATURES_DIR = "src/features";
export const OUTPUT_FILE = "docs-internal/architecture/dependency-graph.md";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CODE_EXTENSION = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const NOT_SOURCE = /\.test\.|\.d\.(ts|mts|cts)$/;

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

/**
 * What an import in `fromFile` (a repository path such as
 * "src/use-cases/a.ts") points at: { kind: "feature", name } for a feature's
 * index or facade, { kind: "use-case", name } for a file in src/use-cases/,
 * or null for anything else (other feature files, src/lib, packages).
 */
export function classifyImport(specifier, fromFile) {
  let target;
  if (specifier.startsWith("@/")) target = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith("./") || specifier.startsWith("../")) {
    target = posix.join(posix.dirname(fromFile), specifier);
  } else return null;
  target = target.replace(CODE_EXTENSION, "");

  const feature = /^src\/features\/([^/]+)(?:\/(?:index|facade))?$/.exec(
    target,
  );
  if (feature) return { kind: "feature", name: feature[1] };
  if (target.startsWith(`${USE_CASES_DIR}/`)) {
    return { kind: "use-case", name: toUseCaseName(target) };
  }
  return null;
}

// ---------------------------------------------------------------------------
// The graph.

const toRepoPath = (root, file) => relative(root, file).split(sep).join("/");

/** Source files below `dir`, as sorted repository paths. Tests are left out. */
function sourceFiles(root, dir) {
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        CODE_EXTENSION.test(entry.name) &&
        !NOT_SOURCE.test(entry.name),
    )
    .map((entry) => toRepoPath(root, join(entry.parentPath, entry.name)))
    .sort(byCodeUnit);
}

/**
 * Sorts a graph and removes duplicates, so that equal graphs render the same.
 * - useCases: [{ name, features: [names], useCases: [names] }]
 * - features: every feature name, also those no use case uses
 */
export function normalizeGraph({ useCases, features }) {
  const merged = new Map();
  for (const useCase of useCases) {
    const entry = merged.get(useCase.name) ?? { features: [], useCases: [] };
    entry.features.push(...useCase.features);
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
      useCases: sorted(entry.useCases),
    }));
  return {
    useCases: normalized,
    features: sorted([
      ...features,
      ...normalized.flatMap((useCase) => useCase.features),
    ]),
  };
}

/** Reads src/use-cases/ and src/features/ under `root`. */
export function collectGraph(root) {
  if (!existsSync(join(root, USE_CASES_DIR))) {
    throw new Error(`No ${USE_CASES_DIR}/ directory in ${root}.`);
  }
  const useCases = sourceFiles(root, USE_CASES_DIR).map((file) => {
    const name = toUseCaseName(file);
    const features = [];
    const calls = [];
    for (const specifier of parseImports(
      readFileSync(join(root, file), "utf8"),
      file,
    )) {
      const target = classifyImport(specifier, file);
      if (target?.kind === "feature") features.push(target.name);
      if (target?.kind === "use-case") calls.push(target.name);
    }
    return { name, features, useCases: calls };
  });
  const featuresDir = join(root, FEATURES_DIR);
  const features = existsSync(featuresDir)
    ? readdirSync(featuresDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : [];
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

/** The Mermaid flowchart, without the code fence. */
export function renderMermaid(graph) {
  const usedFeatures = sorted(graph.useCases.flatMap((u) => u.features));
  const useCaseIds = mermaidIds(
    "uc",
    sorted([
      ...graph.useCases.map((u) => u.name),
      ...graph.useCases.flatMap((u) => u.useCases),
    ]),
  );
  const featureIds = mermaidIds("f", usedFeatures);
  const lines = ["flowchart LR"];
  lines.push(`  subgraph use_cases[${mermaidLabel("Use cases")}]`);
  for (const [name, id] of useCaseIds) {
    lines.push(`    ${id}[${mermaidLabel(name)}]`);
  }
  lines.push("  end");
  lines.push(`  subgraph features[${mermaidLabel("Features")}]`);
  for (const [name, id] of featureIds) {
    lines.push(`    ${id}[${mermaidLabel(name)}]`);
  }
  lines.push("  end");
  for (const useCase of graph.useCases) {
    const from = useCaseIds.get(useCase.name);
    for (const feature of useCase.features) {
      lines.push(`  ${from} --> ${featureIds.get(feature)}`);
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
    ["Use case", "Features", "Calls use cases"],
    ...graph.useCases.map((useCase) => [
      code(useCase.name),
      list(useCase.features),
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
    "`@/features/<name>/facade`. Type-only imports do not count. Solid arrows",
    "lead from a use case to the features it uses, dashed arrows to the other",
    "use cases it calls.",
    "",
    "```mermaid",
    renderMermaid(graph),
    "```",
    "",
    "## Use case → features",
    "",
    renderTable(graph),
    "",
    `Features that no use case uses: ${list(unused)}.`,
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// CLI.

export class UsageError extends Error {}

export function parseArgs(argv) {
  const options = { check: false };
  for (const arg of argv) {
    if (arg === "--check") options.check = true;
    else throw new UsageError(`Unknown argument: ${arg}`);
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
    error("Usage: node scripts/generate-dependency-graph.mjs [--check]");
    return 2;
  }

  const graph = collectGraph(root);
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

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main(process.argv.slice(2));
}
