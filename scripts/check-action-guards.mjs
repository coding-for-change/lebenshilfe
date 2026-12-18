// Fails when a Server Action does not start with a permission check.
//
//   node scripts/check-action-guards.mjs
//
// A browser can call every exported function of a "use server" module with a
// plain POST request, whatever page or button normally calls it. So each
// Server Action must check who is calling before it does anything else. This
// script finds every "use server" module under src/ and checks that the first
// statement of every exported action awaits a guard from src/lib/auth-guards.ts:
//
//   await requireAdmin();
//   const user = await requireAuth();
//   const actor = auditActor(await requireOwner());
//
// getSession() is not a guard: it only reads the session and never refuses.
// A guard further down, inside an `if`, in a comment or in a string does not
// count, and neither does a guard that is not awaited.
//
// It reads these shapes of action:
//
//   export async function fooAction(...) { ... }
//   export const fooAction = async (...) => { ... }
//   export const fooAction = serverAction(async (...) => { ... })
//   export { fooAction }      (a function or const of the same file)
//   export default ...        (any of the above)
//
// Anything else a "use server" module exports fails the check instead of
// being skipped: a re-export from another module, or a value the check cannot
// follow. So does an inline "use server" function anywhere under src/; those
// must move into an actions module.
//
// Actions that must work without a login are listed, each with a reason, in
// scripts/action-guard-exceptions.json:
//
//   [{ "file": "src/features/x/actions.ts", "action": "fooAction", "reason": "…" }]
//
// An entry that does not name an unguarded action fails the check, so the
// list cannot go stale.
//
// Uses the TypeScript compiler API, not regular expressions, so comments and
// strings are never mistaken for code.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const SOURCE_DIR = "src";
export const GUARDS_FILE = "src/lib/auth-guards.ts";
export const EXCEPTIONS_FILE = "scripts/action-guard-exceptions.json";

// The functions of src/lib/auth-guards.ts that refuse a caller (they redirect
// to the login page). getSession() and hasPendingTwoFactor() only read, so
// they are not guards. When a guard is added there, add it here too.
export const GUARDS = ["requireAuth", "requireAdmin", "requireOwner"];

const GUARDS_MODULE = GUARDS_FILE.replace(/\.ts$/, "");
const SERVER_ACTION_MODULE = "src/lib/server-action";
const CODE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

export const HOW_TO_FIX =
  "Start the action with `await requireAdmin()` or another guard from " +
  `\`@/lib/auth-guards\` (${GUARDS.join(", ")}). If it must be public, add it ` +
  `to ${EXCEPTIONS_FILE} with a reason.`;

// ---------------------------------------------------------------------------
// Reading one file.

/** Repository paths (with /) of the code files under `dir`. */
export function listSourceFiles(root, dir = SOURCE_DIR) {
  const absolute = join(root, dir);
  return readdirSync(absolute)
    .sort()
    .flatMap((name) => {
      const path = posix.join(dir, name);
      if (statSync(join(absolute, name)).isDirectory()) {
        // The generated Prisma client, nothing else.
        return path === `${SOURCE_DIR}/generated`
          ? []
          : listSourceFiles(root, path);
      }
      return CODE_FILE.test(name) && !/\.d\.[cm]?ts$/.test(name) ? [path] : [];
    });
}

/** The string directives ("use server", …) at the top of a body or file. */
function directives(statements) {
  const found = [];
  for (const statement of statements) {
    if (
      !ts.isExpressionStatement(statement) ||
      !ts.isStringLiteral(statement.expression)
    )
      break;
    found.push(statement.expression.text);
  }
  return found;
}

/** The repository path (without extension) an import specifier points at. */
function resolveModule(file, specifier) {
  let path;
  if (specifier.startsWith("@/")) path = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith(".")) {
    path = posix.normalize(posix.join(posix.dirname(file), specifier));
  } else return specifier;
  return path.replace(CODE_FILE, "");
}

function unwrap(expression) {
  let node = expression;
  while (
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isTypeAssertionExpression(node))
  )
    node = node.expression;
  return node;
}

function hasModifier(node, kind) {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some((m) => m.kind === kind)
  );
}

/** The first line of a statement's code, for messages. */
function snippet(node, sourceFile) {
  const line = node.getText(sourceFile).split("\n")[0].trim();
  return line.length > 70 ? `${line.slice(0, 67)}...` : line;
}

/**
 * Finds the Server Actions of one file and what each starts with.
 *
 * Returns `actions` ({ file, action, line, guard } when the action starts
 * with an awaited guard, else { file, action, line, problem }) and `problems`
 * ({ file, line, message }) for what the check cannot read. Files without
 * "use server" at the top only have their inline "use server" functions
 * reported.
 */
export function analyseSource(file, text) {
  const sourceFile = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const lineOf = (node) =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line +
    1;
  const isServerModule = directives(sourceFile.statements).includes(
    "use server",
  );
  const actions = [];
  const problems = [];
  const problem = (node, message) =>
    problems.push({ file, line: lineOf(node), message });

  (function findInline(node) {
    if (
      ts.isFunctionLike(node) &&
      node.body &&
      ts.isBlock(node.body) &&
      directives(node.body.statements).includes("use server")
    ) {
      problem(
        node,
        'has an inline "use server" function, which this check cannot read. ' +
          'Move it into an actions module that starts with "use server", and ' +
          "start it with a guard.",
      );
    }
    ts.forEachChild(node, findInline);
  })(sourceFile);

  if (!isServerModule) return { isServerModule, actions, problems };

  // What each local name refers to.
  const imports = new Map(); // local name -> { module, name }
  const namespaces = new Map(); // local name -> module
  const locals = new Map(); // name -> function declaration or initializer
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      const from = resolveModule(file, statement.moduleSpecifier.text);
      const clause = statement.importClause;
      if (!clause) continue;
      if (clause.name) {
        imports.set(clause.name.text, { module: from, name: "default" });
      }
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        namespaces.set(bindings.name.text, from);
      } else if (bindings) {
        for (const element of bindings.elements) {
          imports.set(element.name.text, {
            module: from,
            name: (element.propertyName ?? element.name).text,
          });
        }
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      locals.set(statement.name.text, statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          locals.set(declaration.name.text, declaration.initializer);
        }
      }
    }
  }

  /** The name a callee was imported under from `module`, if it was. */
  function importedFrom(module, callee) {
    const node = unwrap(callee);
    if (ts.isIdentifier(node)) {
      const binding = imports.get(node.text);
      return binding?.module === module ? binding.name : undefined;
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namespaces.get(node.expression.text) === module
    )
      return node.name.text;
    return undefined;
  }

  /**
   * The function from auth-guards that `expression` calls before anything
   * else, and whether it is awaited:
   *   await requireAdmin()            -> requireAdmin, awaited
   *   auditActor(await requireAuth()) -> requireAuth, awaited (the argument
   *                                      runs before auditActor)
   *   requireAdmin()                  -> requireAdmin, not awaited
   */
  function leadingAuthCall(expression, awaited = false) {
    const node = unwrap(expression);
    if (!node) return undefined;
    if (ts.isAwaitExpression(node))
      return leadingAuthCall(node.expression, true);
    if (!ts.isCallExpression(node)) return undefined;
    const name = importedFrom(GUARDS_MODULE, node.expression);
    if (name) return { name, awaited };
    if (ts.isIdentifier(node.expression) && node.arguments.length > 0)
      return leadingAuthCall(node.arguments[0]);
    return undefined;
  }

  function checkFunction(action, fn, anchor) {
    const result = { file, action, line: lineOf(anchor) };
    const body = fn.body;
    if (!body || !ts.isBlock(body)) {
      actions.push({
        ...result,
        problem:
          "has no block body, so it cannot start with a guard. Write it as " +
          "`async (...) => { await requireAdmin(); ... }`.",
      });
      return;
    }
    const first = body.statements[0];
    if (!first) {
      actions.push({ ...result, problem: "is empty." });
      return;
    }
    const expression = ts.isExpressionStatement(first)
      ? first.expression
      : ts.isVariableStatement(first)
        ? first.declarationList.declarations[0]?.initializer
        : undefined;
    const call = leadingAuthCall(expression);
    if (call && GUARDS.includes(call.name) && call.awaited) {
      actions.push({ ...result, guard: call.name });
    } else if (call && GUARDS.includes(call.name)) {
      actions.push({
        ...result,
        problem: `calls ${call.name}() without \`await\`, so a refusal is lost.`,
      });
    } else if (call) {
      actions.push({
        ...result,
        problem: `starts with ${call.name}(), which only reads and never refuses a caller.`,
      });
    } else {
      actions.push({
        ...result,
        problem: `starts with \`${snippet(first, sourceFile)}\` instead of a guard.`,
      });
    }
  }

  function cannotRead(action, anchor, what) {
    problem(
      anchor,
      `exports ${action}, but ${what}. Write the action in this file as ` +
        "`export const fooAction = serverAction(async (...) => { await requireAdmin(); ... })` " +
        "or `export async function fooAction(...) { await requireAdmin(); ... }`.",
    );
  }

  function checkValue(action, value, anchor, seen = new Set()) {
    const node = unwrap(value);
    if (!node) {
      cannotRead(action, anchor, "it has no value");
    } else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      checkFunction(action, node, anchor);
    } else if (
      ts.isCallExpression(node) &&
      importedFrom(SERVER_ACTION_MODULE, node.expression) === "serverAction" &&
      node.arguments.length === 1
    ) {
      checkValue(action, node.arguments[0], anchor, seen);
    } else if (ts.isIdentifier(node)) {
      checkLocal(action, node.text, anchor, seen);
    } else {
      cannotRead(
        action,
        anchor,
        `the check cannot read \`${snippet(node, sourceFile)}\` as a function`,
      );
    }
  }

  /** An action exported under a name defined elsewhere in the file. */
  function checkLocal(action, name, anchor, seen = new Set()) {
    if (imports.has(name) || namespaces.has(name)) {
      const from = imports.get(name)?.module ?? namespaces.get(name);
      cannotRead(
        action,
        anchor,
        `${name} is imported from "${from}", so it is a re-export the check cannot follow`,
      );
    } else if (!locals.has(name) || seen.has(name)) {
      cannotRead(
        action,
        anchor,
        `the check cannot find a function ${name} in this file`,
      );
    } else {
      seen.add(name);
      const local = locals.get(name);
      if (local && ts.isFunctionDeclaration(local)) {
        checkFunction(action, local, anchor);
      } else {
        checkValue(action, local, anchor, seen);
      }
    }
  }

  for (const statement of sourceFile.statements) {
    if (
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement)
    )
      continue; // Types are erased: nothing a browser can call.

    if (ts.isExportDeclaration(statement)) {
      const elements =
        statement.exportClause && ts.isNamedExports(statement.exportClause)
          ? statement.exportClause.elements
          : undefined;
      if (statement.isTypeOnly || elements?.every((e) => e.isTypeOnly))
        continue;
      if (statement.moduleSpecifier) {
        problem(
          statement,
          `re-exports from "${statement.moduleSpecifier.text}", which this check cannot follow. ` +
            'Import the action from the module that defines it instead; that module needs "use server" itself.',
        );
        continue;
      }
      for (const element of elements) {
        if (element.isTypeOnly) continue;
        checkLocal(
          element.name.text,
          (element.propertyName ?? element.name).text,
          element,
        );
      }
      continue;
    }

    if (ts.isExportAssignment(statement)) {
      checkValue("default", statement.expression, statement);
      continue;
    }

    if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) continue;

    if (ts.isFunctionDeclaration(statement)) {
      const name = hasModifier(statement, ts.SyntaxKind.DefaultKeyword)
        ? "default"
        : (statement.name?.text ?? "default");
      checkFunction(name, statement, statement.name ?? statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          checkValue(
            declaration.name.text,
            declaration.initializer,
            declaration.name,
          );
        } else {
          problem(
            declaration,
            "exports a destructured value, which this check cannot read.",
          );
        }
      }
    } else {
      problem(
        statement,
        `exports \`${snippet(statement, sourceFile)}\`, which is not a function this check can read.`,
      );
    }
  }

  return { isServerModule, actions, problems };
}

// ---------------------------------------------------------------------------
// The guards and the exceptions file.

/** Problems when src/lib/auth-guards.ts no longer exports a guard. */
export function checkGuardsExist(text) {
  if (text === undefined) {
    return [
      `${GUARDS_FILE} is missing. Update GUARDS_FILE in scripts/check-action-guards.mjs.`,
    ];
  }
  const sourceFile = ts.createSourceFile(
    GUARDS_FILE,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const exported = new Set(
    sourceFile.statements
      .filter(
        (statement) =>
          ts.isFunctionDeclaration(statement) &&
          statement.name &&
          hasModifier(statement, ts.SyntaxKind.ExportKeyword),
      )
      .map((statement) => statement.name.text),
  );
  return GUARDS.filter((guard) => !exported.has(guard)).map(
    (guard) =>
      `${GUARDS_FILE} no longer exports the function ${guard}(). Update GUARDS in scripts/check-action-guards.mjs.`,
  );
}

/** The exceptions file as entries, and what is wrong with it. */
export function parseExceptions(text) {
  if (text === undefined) return { entries: [], problems: [] };
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return {
      entries: [],
      problems: [`${EXCEPTIONS_FILE} is not valid JSON: ${e.message}`],
    };
  }
  if (!Array.isArray(data)) {
    return {
      entries: [],
      problems: [
        `${EXCEPTIONS_FILE} must be a list of { "file", "action", "reason" }.`,
      ],
    };
  }
  const entries = [];
  const problems = [];
  const keys = new Set();
  data.forEach((entry, index) => {
    const valid =
      entry &&
      typeof entry === "object" &&
      ["file", "action", "reason"].every(
        (key) => typeof entry[key] === "string" && entry[key].trim() !== "",
      );
    if (!valid) {
      problems.push(
        `${EXCEPTIONS_FILE}, entry ${index + 1}: needs "file", "action" and a "reason" that says why the action must be public.`,
      );
      return;
    }
    const key = `${entry.file}#${entry.action}`;
    if (keys.has(key)) {
      problems.push(
        `${EXCEPTIONS_FILE}, entry ${index + 1}: ${entry.action} in ${entry.file} is listed twice.`,
      );
      return;
    }
    keys.add(key);
    entries.push(entry);
  });
  return { entries, problems };
}

// ---------------------------------------------------------------------------
// The whole check.

/**
 * Checks analysed files against the guards and the exceptions.
 *
 * `sources` is a list of { file, text }; `guardsText` and `exceptionsText`
 * are the contents of GUARDS_FILE and EXCEPTIONS_FILE (undefined when
 * missing). Returns every action found, the allowed public ones and the
 * problems as messages.
 */
export function evaluate({ sources, guardsText, exceptionsText }) {
  const problems = checkGuardsExist(guardsText);
  const exceptions = parseExceptions(exceptionsText);
  problems.push(...exceptions.problems);

  const actions = [];
  const unguarded = [];
  let modules = 0;
  for (const { file, text } of sources) {
    const analysis = analyseSource(file, text);
    if (analysis.isServerModule) modules += 1;
    actions.push(...analysis.actions);
    problems.push(
      ...analysis.problems.map((p) => `${p.file}:${p.line}  ${p.message}`),
    );
  }

  const listed = new Map(
    exceptions.entries.map((entry) => [`${entry.file}#${entry.action}`, entry]),
  );
  const found = new Set();
  const allowed = [];
  for (const action of actions) {
    const key = `${action.file}#${action.action}`;
    found.add(key);
    if (action.guard && listed.has(key)) {
      problems.push(
        `${EXCEPTIONS_FILE} lists ${action.action} in ${action.file}, but it starts with ${action.guard}(). Remove the entry.`,
      );
    } else if (action.problem && listed.has(key)) {
      allowed.push(listed.get(key));
    } else if (action.problem) {
      unguarded.push(
        `${action.file}:${action.line}  ${action.action} ${action.problem}`,
      );
    }
  }
  for (const [key, entry] of listed) {
    if (!found.has(key)) {
      problems.push(
        `${EXCEPTIONS_FILE} lists ${entry.action} in ${entry.file}, but there is no such Server Action. Remove the entry or correct it.`,
      );
    }
  }

  return { modules, actions, allowed, unguarded, problems };
}

export function formatReport(result) {
  const lines = [];
  if (result.unguarded.length > 0) {
    lines.push(
      "These Server Actions do not start with a permission check:",
      ...result.unguarded.map((p) => `  - ${p}`),
      "",
      HOW_TO_FIX,
    );
  }
  if (result.problems.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(
      "The Server Action guard check found these problems:",
      ...result.problems.map((p) => `  - ${p}`),
    );
  }
  if (lines.length > 0) return lines.join("\n");
  const publicNote =
    result.allowed.length === 0
      ? "none is public"
      : `${result.allowed.length} public, listed in ${EXCEPTIONS_FILE}`;
  return `All ${result.actions.length} Server Actions in ${result.modules} "use server" modules start with a permission check (${publicNote}).`;
}

function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

export function main(
  argv,
  { cwd = process.cwd(), log = console.log, error = console.error } = {},
) {
  if (argv.length > 0) {
    error("Usage: node scripts/check-action-guards.mjs (takes no arguments)");
    return 2;
  }
  const result = evaluate({
    sources: listSourceFiles(cwd).map((file) => ({
      file,
      text: readFileSync(join(cwd, file), "utf8"),
    })),
    guardsText: readIfExists(join(cwd, GUARDS_FILE)),
    exceptionsText: readIfExists(join(cwd, EXCEPTIONS_FILE)),
  });
  const report = formatReport(result);
  if (result.unguarded.length > 0 || result.problems.length > 0) {
    error(report);
    return 1;
  }
  log(report);
  return 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main(process.argv.slice(2));
}
