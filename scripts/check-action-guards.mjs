// Fails when a Server Action does not start with the sign-in or role check
// that scripts/action-guards.json lists for it.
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
// The guards differ a lot in who they let through:
//
//   requireAuth    any signed-in user, including every Schulbegleiter
//   requireAdmin   admins and the Hauptadmin, once they have set up 2FA
//   requireOwner   only the Hauptadmin, once they have set up 2FA
//
// So scripts/action-guards.json lists every action with the one guard it must
// start with, by module:
//
//   { "src/features/x/actions.ts": { "fooAction": "requireAdmin" } }
//
// An action that must work without a login is listed with its reason:
//
//   { "src/features/x/actions.ts": { "fooAction": { "public": "…why…" } } }
//
// The check fails when an action starts with another guard than the table
// says, when an action is missing from the table, and when the table lists an
// action that does not exist. So a new action, a stricter or a weaker guard is
// always a visible line in the table's diff, which the code owner reviews
// (.github/CODEOWNERS).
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
// being skipped: a re-export from another module, a value the check cannot
// follow, a `let` or `var` that could be swapped for another function later,
// or CommonJS `exports`. So does an inline "use server" function anywhere under
// src/; those must move into an actions module.
//
// It also fails what would make `await requireAdmin()` run something else or
// run too late: a guard imported under another name, a variable or parameter
// named like an imported guard, a default value in an action's parameters
// (it runs before the body), and an assignment to a function of the file.
//
// Uses the TypeScript compiler API, not regular expressions, so comments and
// strings are never mistaken for code.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const SOURCE_DIR = "src";
export const GUARDS_FILE = "src/lib/auth-guards.ts";
export const TABLE_FILE = "scripts/action-guards.json";

// The functions of src/lib/auth-guards.ts that refuse a caller (they redirect
// to the login page), from the weakest to the strictest, with who passes each.
// getSession() and hasPendingTwoFactor() only read, so they are not guards.
// When a guard is added there, add it here too.
export const WHO_PASSES = {
  requireAuth: "any signed-in user, including every Schulbegleiter",
  requireAdmin: "admins and the Hauptadmin, once they have set up 2FA",
  requireOwner: "only the Hauptadmin, once they have set up 2FA",
};
export const GUARDS = Object.keys(WHO_PASSES);

const GUARDS_MODULE = GUARDS_FILE.replace(/\.ts$/, "");
const SERVER_ACTION_MODULE = "src/lib/server-action";
const CODE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

export const HOW_TO_FIX =
  "Start each action with the guard from `@/lib/auth-guards` that it needs: " +
  GUARDS.map((guard) => `${guard} (${WHO_PASSES[guard]})`).join(", ") +
  `. For example \`await requireAdmin()\`. List the action with that guard in ${TABLE_FILE}. ` +
  'If it must work without a login, list it there as `{ "public": "<why>" }` instead.';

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

/** "const", "let" or "var" for a variable declaration list. */
function declarationKind(list) {
  const scope = list.flags & ts.NodeFlags.BlockScoped;
  if (scope === ts.NodeFlags.Const) return "const";
  if (scope === ts.NodeFlags.Let) return "let";
  return scope === 0 ? "var" : "using";
}

/** The name a node binds in its scope (a variable, parameter, function, …). */
function declaredName(node) {
  if (
    (ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isBindingElement(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isModuleDeclaration(node) ||
      ts.isImportEqualsDeclaration(node)) &&
    node.name &&
    ts.isIdentifier(node.name)
  )
    return node.name;
  return undefined;
}

/** Whether an identifier is written to: `x = …`, `x += …`, `x++`, `[x] = …`. */
function isAssignedTo(identifier) {
  let node = identifier;
  for (;;) {
    const parent = node.parent;
    if (
      ts.isBinaryExpression(parent) &&
      parent.left === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      return true;
    if (
      (ts.isPrefixUnaryExpression(parent) ||
        ts.isPostfixUnaryExpression(parent)) &&
      (parent.operator === ts.SyntaxKind.PlusPlusToken ||
        parent.operator === ts.SyntaxKind.MinusMinusToken)
    )
      return true;
    if (
      (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) &&
      parent.initializer === node
    )
      return true;
    // Inside a destructuring target: `[x] = …`, `({ x } = …)`, `({ a: x } = …)`.
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent) ||
      (ts.isShorthandPropertyAssignment(parent) && parent.name === node) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === node)
    ) {
      node = parent;
      continue;
    }
    return false;
  }
}

/** Whether `exports` or `module` is used the CommonJS way. */
function isCommonJsUse(identifier) {
  const parent = identifier.parent;
  return (
    ((ts.isPropertyAccessExpression(parent) ||
      ts.isElementAccessExpression(parent)) &&
      parent.expression === identifier) ||
    (ts.isBinaryExpression(parent) && parent.left === identifier) ||
    (ts.isCallExpression(parent) && parent.arguments.includes(identifier))
  );
}

/** The first code in a parameter list, which runs before the body does. */
function codeInParameters(parameters) {
  let found;
  const visit = (node) => {
    if (found || ts.isTypeNode(node)) return; // Types are erased.
    if ((ts.isParameter(node) || ts.isBindingElement(node)) && node.initializer)
      found = node.initializer;
    else if (ts.isComputedPropertyName(node)) found = node;
    else ts.forEachChild(node, visit);
  };
  parameters.forEach(visit);
  return found;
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
  const locals = new Map(); // name -> { kind: "function" | "const" | "let" | "var", node }
  const guardNames = new Map(); // local name -> the import that binds it
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      const from = resolveModule(file, statement.moduleSpecifier.text);
      const clause = statement.importClause;
      if (!clause) continue;
      if (clause.name) {
        imports.set(clause.name.text, { module: from, name: "default" });
        if (from === GUARDS_MODULE) guardNames.set(clause.name.text, clause);
      }
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        namespaces.set(bindings.name.text, from);
        if (from === GUARDS_MODULE) {
          guardNames.set(bindings.name.text, bindings);
        }
      } else if (bindings) {
        for (const element of bindings.elements) {
          const name = (element.propertyName ?? element.name).text;
          imports.set(element.name.text, { module: from, name });
          if (from !== GUARDS_MODULE) continue;
          guardNames.set(element.name.text, element);
          // `import { requireAuth as requireAdmin }` reads like the stricter
          // check, so every guard keeps its own name.
          if (name !== element.name.text) {
            problem(
              element,
              `imports ${name} as ${element.name.text} from "@/lib/auth-guards". ` +
                "Import it under its own name, so the code shows which check runs.",
            );
          }
        }
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      locals.set(statement.name.text, { kind: "function", node: statement });
    } else if (ts.isVariableStatement(statement)) {
      const kind = declarationKind(statement.declarationList);
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          locals.set(declaration.name.text, {
            kind,
            node: declaration.initializer,
          });
        }
      }
    }
  }

  const functionNames = new Set(
    [...locals]
      .filter(([, local]) => local.kind === "function")
      .map(([name]) => name),
  );
  (function findTricks(node) {
    // A parameter or variable named like an imported guard hides it, so
    // `await requireAdmin()` would call that instead.
    const declared = declaredName(node);
    if (
      declared &&
      guardNames.has(declared.text) &&
      guardNames.get(declared.text) !== node
    ) {
      problem(
        declared,
        `declares ${declared.text}, which hides the ${declared.text} imported from "@/lib/auth-guards", ` +
          "so a guard call through that name may run something else. Use another name.",
      );
    }
    // A function of this file that is replaced later is not the one the
    // check read.
    if (
      ts.isIdentifier(node) &&
      functionNames.has(node.text) &&
      isAssignedTo(node)
    ) {
      problem(
        node,
        `assigns to ${node.text}, a function declared in this file. The check reads the declaration, ` +
          "so a Server Action, or a function it is built from, must never be replaced. Use a new name.",
      );
    }
    // CommonJS exports are invisible to the check.
    if (
      ts.isIdentifier(node) &&
      (node.text === "exports" || node.text === "module") &&
      isCommonJsUse(node)
    ) {
      problem(
        node,
        `uses CommonJS \`${node.text}\`, which this check cannot read. Export each action with \`export\` instead.`,
      );
    }
    ts.forEachChild(node, findTricks);
  })(sourceFile);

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
    // Default values in the parameters run before the first statement.
    const early = codeInParameters(fn.parameters);
    if (early) {
      actions.push({
        ...result,
        problem:
          `runs \`${snippet(early, sourceFile)}\` in its parameters, before the guard. ` +
          "Remove the default value and handle a missing argument after the guard.",
      });
      return;
    }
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

  const mutable = (name, kind) =>
    kind === "using"
      ? `${name} is declared with using, which this check does not follow. Declare it with const`
      : `${name} is declared with ${kind}, so another function can replace it after the check has read it. Declare it with const`;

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
      if (local.kind === "function") {
        checkFunction(action, local.node, anchor);
      } else if (local.kind !== "const") {
        cannotRead(action, anchor, mutable(name, local.kind));
      } else {
        checkValue(action, local.node, anchor, seen);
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
      const kind = declarationKind(statement.declarationList);
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && kind !== "const") {
          cannotRead(
            declaration.name.text,
            declaration.name,
            mutable(declaration.name.text, kind),
          );
        } else if (ts.isIdentifier(declaration.name)) {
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
// The guards and the table.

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

const keyOf = (file, action) => `${file}#${action}`;

/** The value of one table entry: { guard }, { public: reason } or undefined. */
function readTableValue(node) {
  if (ts.isStringLiteral(node) && GUARDS.includes(node.text)) {
    return { guard: node.text };
  }
  if (
    ts.isObjectLiteralExpression(node) &&
    node.properties.length === 1 &&
    node.properties[0].name.text === "public" &&
    ts.isStringLiteral(node.properties[0].initializer) &&
    node.properties[0].initializer.text.trim() !== ""
  ) {
    return { public: node.properties[0].initializer.text };
  }
  return undefined;
}

/**
 * The table (TABLE_FILE) as entries by "file#action", and what is wrong with
 * it. Reads the JSON with the TypeScript parser so that it can name lines and
 * find a key that is listed twice (JSON.parse would keep only the last one).
 * `usable` is false when the file is missing or not an object at all; then
 * the actions are not compared with it.
 */
export function parseTable(text) {
  const entries = new Map();
  const problems = [];
  if (text === undefined) {
    problems.push(
      `${TABLE_FILE} is missing. It lists every Server Action with the guard it must start with; restore it.`,
    );
    return { usable: false, entries, problems };
  }
  try {
    JSON.parse(text);
  } catch (e) {
    problems.push(`${TABLE_FILE} is not valid JSON: ${e.message}`);
    return { usable: false, entries, problems };
  }
  const json = ts.parseJsonText(TABLE_FILE, text);
  const at = (node) =>
    `${TABLE_FILE}:${json.getLineAndCharacterOfPosition(node.getStart(json)).line + 1}`;
  const root = json.statements[0]?.expression;
  if (!root || !ts.isObjectLiteralExpression(root)) {
    problems.push(
      `${TABLE_FILE} must be an object: { "<module>": { "<action>": "<guard>" } }.`,
    );
    return { usable: false, entries, problems };
  }

  const modules = new Set();
  let previousModule;
  for (const property of root.properties) {
    const file = property.name.text;
    if (modules.has(file)) {
      problems.push(
        `${at(property)}  lists "${file}" a second time. Move its actions into the first "${file}" and remove this one.`,
      );
      continue;
    }
    modules.add(file);
    if (previousModule !== undefined && file < previousModule) {
      problems.push(
        `${at(property)}  "${file}" must come before "${previousModule}": keep the modules in alphabetical order.`,
      );
    }
    previousModule = file;
    const list = property.initializer;
    if (!ts.isObjectLiteralExpression(list)) {
      problems.push(
        `${at(property)}  "${file}" must map each action to its guard: { "<action>": "<guard>" }.`,
      );
      continue;
    }
    if (list.properties.length === 0) {
      problems.push(`${at(property)}  "${file}" lists no actions. Remove it.`);
      continue;
    }
    const names = new Set();
    let previousAction;
    for (const item of list.properties) {
      const action = item.name.text;
      const key = keyOf(file, action);
      if (names.has(action)) {
        problems.push(
          `${at(item)}  lists "${action}" under "${file}" a second time. Keep one entry.`,
        );
        continue;
      }
      names.add(action);
      if (previousAction !== undefined && action < previousAction) {
        problems.push(
          `${at(item)}  "${action}" must come before "${previousAction}" under "${file}": keep the actions in alphabetical order.`,
        );
      }
      previousAction = action;
      const value = readTableValue(item.initializer);
      if (!value) {
        problems.push(
          `${at(item)}  "${action}" under "${file}" is \`${item.initializer.getText(json)}\`. ` +
            `Use one of ${GUARDS.map((g) => `"${g}"`).join(", ")}, or { "public": "<why it needs no login>" }.`,
        );
      }
      entries.set(key, { file, action, line: at(item), ...value });
    }
  }
  return { usable: true, entries, problems };
}

// ---------------------------------------------------------------------------
// The whole check.

/** How a guard found in the code differs from the one the table lists. */
function mismatch(action, entry) {
  const where = `${action.file}:${action.line}  ${action.action}`;
  const found = action.guard;
  if (!entry) {
    const add = `${where} starts with ${found}() but is not in ${TABLE_FILE}. Add "${action.action}": "${found}" under "${action.file}"`;
    return found === GUARDS.at(-1)
      ? `${add}.`
      : `${add} if ${WHO_PASSES[found]}, may call it; otherwise start it with a stricter guard and list that one.`;
  }
  if (entry.public !== undefined) {
    return `${where} starts with ${found}(), but ${TABLE_FILE} lists it as public. Change its entry to "${found}".`;
  }
  if (GUARDS.indexOf(found) < GUARDS.indexOf(entry.guard)) {
    return (
      `${where} starts with ${found}(), but ${TABLE_FILE} says ${entry.guard}. ` +
      `With ${found}, ${WHO_PASSES[found]}, can call it. Start it with \`await ${entry.guard}()\` again. ` +
      `Only if that is intended, change its entry to "${found}"; that change needs the code owner's approval.`
    );
  }
  return (
    `${where} starts with ${found}(), but ${TABLE_FILE} says ${entry.guard}. ` +
    `Change its entry to "${found}".`
  );
}

/**
 * Checks analysed files against the guards and the table.
 *
 * `sources` is a list of { file, text }; `guardsText` and `tableText` are the
 * contents of GUARDS_FILE and TABLE_FILE (undefined when missing). Returns
 * every action found, the public ones, and three lists of messages:
 * `unguarded` (actions that do not start with a guard), `mismatches` (actions
 * whose guard differs from the table, or that it lacks or lists wrongly) and
 * `problems` (everything else).
 */
export function evaluate({ sources, guardsText, tableText }) {
  const problems = checkGuardsExist(guardsText);
  const table = parseTable(tableText);
  problems.push(...table.problems);

  const actions = [];
  let modules = 0;
  for (const { file, text } of sources) {
    const analysis = analyseSource(file, text);
    if (analysis.isServerModule) modules += 1;
    actions.push(...analysis.actions);
    problems.push(
      ...analysis.problems.map((p) => `${p.file}:${p.line}  ${p.message}`),
    );
  }

  const unguarded = [];
  const mismatches = [];
  const allowed = [];
  const found = new Set();
  for (const action of actions) {
    const key = keyOf(action.file, action.action);
    found.add(key);
    const entry = table.entries.get(key);
    if (action.problem) {
      if (entry?.public !== undefined) {
        allowed.push(entry);
        continue;
      }
      const required = entry?.guard
        ? ` ${TABLE_FILE} says it must start with \`await ${entry.guard}()\`.`
        : table.usable && !entry
          ? ` It is not in ${TABLE_FILE} either.`
          : "";
      unguarded.push(
        `${action.file}:${action.line}  ${action.action} ${action.problem}${required}`,
      );
    } else if (table.usable) {
      // An entry with a wrong value is already reported as a problem.
      const invalid =
        entry && entry.guard === undefined && entry.public === undefined;
      if (!invalid && entry?.guard !== action.guard) {
        mismatches.push(mismatch(action, entry));
      }
    }
  }
  for (const [key, entry] of table.entries) {
    if (!found.has(key)) {
      mismatches.push(
        `${entry.line}  lists "${entry.action}" under "${entry.file}", but there is no such Server Action. Remove the entry, or correct its module or name.`,
      );
    }
  }

  return { modules, actions, allowed, unguarded, mismatches, problems };
}

/** "15 requireAuth, 60 requireAdmin, 3 requireOwner, none public". */
function countByGuard(result) {
  const counts = GUARDS.map(
    (guard) =>
      `${result.actions.filter((a) => a.guard === guard).length} ${guard}`,
  );
  counts.push(
    result.allowed.length === 0
      ? "none public"
      : `${result.allowed.length} public`,
  );
  return counts.join(", ");
}

export function formatReport(result) {
  const lines = [];
  const section = (heading, messages) => {
    if (messages.length === 0) return;
    if (lines.length > 0) lines.push("");
    lines.push(heading, ...messages.map((m) => `  - ${m}`));
  };
  section(
    "These Server Actions do not start with a sign-in or role check:",
    result.unguarded,
  );
  if (result.unguarded.length > 0) lines.push("", HOW_TO_FIX);
  section(
    `These Server Actions do not match ${TABLE_FILE}:`,
    result.mismatches,
  );
  section(
    "The Server Action guard check found these problems:",
    result.problems,
  );
  if (lines.length > 0) return lines.join("\n");
  return (
    `All ${result.actions.length} Server Actions in ${result.modules} "use server" modules ` +
    `start with the sign-in or role check that ${TABLE_FILE} lists (${countByGuard(result)}).`
  );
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
    tableText: readIfExists(join(cwd, TABLE_FILE)),
  });
  const report = formatReport(result);
  if (
    result.unguarded.length > 0 ||
    result.mismatches.length > 0 ||
    result.problems.length > 0
  ) {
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
