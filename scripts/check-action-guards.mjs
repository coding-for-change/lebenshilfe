// Fails when a Server Action does not start with the sign-in or role check
// that scripts/action-guards.json lists for it, and when the table lets more
// people call an action than before without a person's recorded approval.
//
//   node scripts/check-action-guards.mjs [--base <git ref>]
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
// A weaker entry needs more than that line: a person's approval, recorded
// next to the entry (AGENTS.md, section 8). From the weakest to the strictest,
// an entry is public, requireAuth, requireAdmin or requireOwner (LEVELS). With
// --base, the check compares the table with its copy at the merge base of
// that ref and HEAD (`git merge-base`; on a pull request the base branch, on a
// push to main the commit main pointed at before), and an entry "loosens" when
//
//   - it is weaker than the same action's entry there, or
//   - it is public and the action was not listed there (a new public action).
//
// A new action may also be a removed one under a new name. So when the change
// removes actions, a new action weaker than the strictest of them loosens
// too, from that entry: its record also names the removed action as
// "renamedFrom". A new action at that level or stricter needs nothing.
//
// Each loosening needs an approval record whose "from" is the entry there
// ("new" for a new public action, the removed entry for a possible rename):
//
//   "fooAction": {
//     "guard": "requireAuth",
//     "approval": {
//       "from": "requireAdmin",
//       "reason": "…why the weaker guard is right, in at least a sentence…",
//       "approvedBy": "@<GitHub login of the person who approved it>",
//       "approvedOn": "YYYY-MM-DD"
//     }
//   }
//
// (`{ "public": "<why>", "approval": { … } }` for a public action, and
// `"renamedFrom": "<removed action>"` after "from" for a possible rename).
// The record stays next to the entry for as long as the entry stays that
// weak: it is part of why the action may be called that way. So a record
// that comes without its loosening, a changed "from" or "renamedFrom", and a
// record dropped while the entry stays as weak fail too. A stricter entry,
// and a new action with a guard that is no possible rename, need no record.
// Removing an action's entry while the action still exists fails anyway:
// every action must be in the table.
//
// In CI (CI=true) --base is required, so that the comparison cannot be
// skipped by leaving it out.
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
import { execFileSync } from "node:child_process";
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

// What a table entry can be, from the weakest to the strictest: the order the
// loosening comparison uses. The table does not record role or ownership
// checks inside an action (e.g. "own data only"), so they cannot count here.
export const PUBLIC = "public";
export const LEVELS = [PUBLIC, ...GUARDS];
const WHO_CAN_CALL = { [PUBLIC]: "anyone, without a login", ...WHO_PASSES };
// The "from" of an approval for an action the base table did not list.
export const NEW = "new";
export const APPROVAL_FIELDS = ["from", "reason", "approvedBy", "approvedOn"];
// A GitHub login, written as a mention.
const GITHUB_LOGIN = /^@[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
// Approvals are dated in German time, like everything else in the app.
const TIME_ZONE = "Europe/Berlin";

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

/**
 * The value of one table entry, or undefined: { guard } for "<guard>",
 * { public: reason } for { "public": "<why>" }, and either with `approval`
 * (the record, as parsed JSON; checkApprovals() checks it) for
 * { "guard": "<guard>", "approval": { … } } and
 * { "public": "<why>", "approval": { … } }. A guard without an approval is
 * written as the plain string, so every entry has one spelling.
 */
function readTableValue(node, json) {
  if (ts.isStringLiteral(node) && GUARDS.includes(node.text)) {
    return { guard: node.text };
  }
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const fields = new Map(
    node.properties.map((property) => [
      property.name?.text,
      property.initializer,
    ]),
  );
  if (
    fields.size !== node.properties.length ||
    ![...fields.keys()].every((key) =>
      ["guard", PUBLIC, "approval"].includes(key),
    )
  ) {
    return undefined;
  }
  const approval = fields.has("approval")
    ? { approval: JSON.parse(fields.get("approval").getText(json)) }
    : {};
  const guard = fields.get("guard");
  const reason = fields.get(PUBLIC);
  if (
    guard &&
    !reason &&
    fields.has("approval") &&
    ts.isStringLiteral(guard) &&
    GUARDS.includes(guard.text)
  ) {
    return { guard: guard.text, ...approval };
  }
  if (
    reason &&
    !guard &&
    ts.isStringLiteral(reason) &&
    reason.text.trim() !== ""
  ) {
    return { public: reason.text, ...approval };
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
      const value = readTableValue(item.initializer, json);
      if (!value) {
        problems.push(
          `${at(item)}  "${action}" under "${file}" is \`${item.initializer.getText(json)}\`. ` +
            `Use one of ${GUARDS.map((g) => `"${g}"`).join(", ")}, or { "public": "<why it needs no login>" }. ` +
            'An entry weaker than before also needs its approval record: { "guard": "<guard>", "approval": { … } } ' +
            'or { "public": "<why>", "approval": { … } } (AGENTS.md, section 8).',
        );
      }
      entries.set(key, { file, action, line: at(item), ...value });
    }
  }
  return { usable: true, entries, problems };
}

// ---------------------------------------------------------------------------
// Approvals of weaker entries.

/** An entry's level (LEVELS), or undefined for an entry with a wrong value. */
export function levelOf(entry) {
  if (entry?.public !== undefined) return PUBLIC;
  return entry?.guard;
}

/** Whether level `a` lets more people call an action than level `b`. */
const weaker = (a, b) => LEVELS.indexOf(a) < LEVELS.indexOf(b);

/** Today in German time, as YYYY-MM-DD. */
export function germanDay(now = new Date()) {
  // en-CA writes dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(now);
}

/** Whether a text is a real day written as YYYY-MM-DD. */
function isDay(text) {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return false;
  }
  // new Date() rolls 2027-02-30 over to 2027-03-02 instead of failing.
  const date = new Date(text);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text
  );
}

const APPROVAL_TEMPLATE = (from, renamedFrom) =>
  `"approval": { "from": "${from}", ${renamedFrom === undefined ? "" : `"renamedFrom": "${renamedFrom}", `}"reason": "<why, in at least a sentence>", "approvedBy": "@<GitHub login>", "approvedOn": "YYYY-MM-DD" }`;

/**
 * Problems with the approval records of `entries` (parseTable()), on the
 * German day `today` (YYYY-MM-DD). A record must have all of
 * APPROVAL_FIELDS: "from" a stricter level than the entry ("new" only for a
 * public entry), a reason of at least a sentence, the approver's GitHub login
 * and a real day that is not in the future. Returns the problems and the
 * keys of the entries whose record has one, so that the comparison with the
 * base does not report them twice.
 */
export function checkApprovals(entries, today) {
  const problems = [];
  const invalid = new Set();
  for (const [key, entry] of entries) {
    if (entry.approval === undefined) continue;
    const level = levelOf(entry);
    const record = entry.approval;
    const where = `${entry.line}  the approval of "${entry.action}" under "${entry.file}"`;
    const found = [];
    if (
      record === null ||
      typeof record !== "object" ||
      Array.isArray(record)
    ) {
      found.push(
        `${where} must be an object with ${APPROVAL_FIELDS.map((f) => `"${f}"`).join(", ")}.`,
      );
    } else {
      const { from, reason, approvedBy, approvedOn } = record;
      if (from === NEW ? level !== PUBLIC : !weaker(level, from)) {
        const allowed = LEVELS.filter((l) => weaker(level, l));
        if (level === PUBLIC) allowed.push(NEW);
        found.push(
          allowed.length === 0
            ? `${where}: ${level} is the strictest entry, so it needs no approval; remove it.`
            : `${where}: "from" must be what the entry was before it was loosened: ${allowed.map((l) => `"${l}"`).join(", ")}${level === PUBLIC ? ` ("${NEW}" for a new action)` : ""}. An entry that is not weaker than before needs no approval; remove it.`,
        );
      }
      if (typeof reason !== "string" || reason.trim().length < 20) {
        found.push(
          `${where}: "reason" must explain it in at least a sentence.`,
        );
      }
      if (typeof approvedBy !== "string" || !GITHUB_LOGIN.test(approvedBy)) {
        found.push(
          `${where}: "approvedBy" must be the GitHub login of the person who approved it, as "@login".`,
        );
      }
      if (record.renamedFrom !== undefined) {
        if (
          typeof record.renamedFrom !== "string" ||
          !/^[A-Za-z_$][\w$]*$/.test(record.renamedFrom)
        ) {
          found.push(
            `${where}: "renamedFrom" must be the name of the removed action it may replace, e.g. "deleteChildAction".`,
          );
        } else if (from === NEW) {
          found.push(
            `${where}: a renamed action's "from" is the entry of the removed action, not "${NEW}".`,
          );
        }
      }
      if (!isDay(approvedOn)) {
        found.push(
          `${where}: "approvedOn" must be the day of the approval (YYYY-MM-DD).`,
        );
      } else if (approvedOn > today) {
        found.push(
          `${where}: "approvedOn" is ${approvedOn}, after today (${today}).`,
        );
      }
    }
    if (found.length > 0) invalid.add(key);
    problems.push(...found);
  }
  return { problems, invalid };
}

/** "requireAdmin (admins and the Hauptadmin, …)", "public (anyone, …)". */
const describeLevel = (level) => `${level} (${WHO_CAN_CALL[level]})`;

/**
 * The loosenings of `head` against `base` (both parseTable() entries) and
 * what is wrong with their approvals. An entry loosens when it is weaker than
 * the same action's entry in `base`; when it is new and weaker than the
 * strictest entry that `head` no longer lists (a possible rename: its
 * approval needs that entry as "from" and the removed action's name as
 * "renamedFrom"); or when it is new and public. Returns `approved`
 * ({ file, action, from, to, renamedFrom? }) and `problems`.
 * Entries with a wrong value, and records in `invalid` (checkApprovals()),
 * are already reported and skipped here.
 */
export function checkLoosening(base, head, invalid = new Set()) {
  const approved = [];
  const problems = [];
  // A new action may be a removed one under a new name. So a new action
  // that is weaker than the strictest entry this change removes counts as
  // loosened from that entry ("renamedFrom" names the removed action).
  const removed = [...base]
    .filter(([key, entry]) => !head.has(key) && levelOf(entry) !== undefined)
    .map(([, entry]) => entry);
  const strictest = removed
    .map(levelOf)
    .reduce((a, b) => (a === undefined || weaker(a, b) ? b : a), undefined);
  const renamable = removed
    .filter((entry) => levelOf(entry) === strictest)
    .map((entry) => entry.action);
  const removedList = renamable.map((action) => `"${action}"`).join(", ");

  for (const [key, entry] of head) {
    const to = levelOf(entry);
    if (to === undefined || invalid.has(key)) continue;
    const before = base.get(key);
    const rename = !before && strictest !== undefined && weaker(to, strictest);
    const from = before ? levelOf(before) : rename ? strictest : NEW;
    if (from === undefined) continue;
    const where = `${entry.line}  "${entry.action}" under "${entry.file}"`;
    const record = entry.approval;
    const loosens = from === NEW ? to === PUBLIC : weaker(to, from);
    const renamedFrom = renamable.length === 1 ? renamable[0] : "<one of them>";

    if (loosens && record === undefined && rename) {
      problems.push(
        `${where} is new and ${describeLevel(to)}, while this change removes ${removedList} (${strictest}). ` +
          `It may be ${renamable.length === 1 ? "that action" : "one of them"} under a new name, which lets more people call it, so it needs a person's approval. ` +
          `Give it "${strictest}" (and the same guard in the code), or, if a person approved the weaker entry, record it next to the entry: ${APPROVAL_TEMPLATE(from, renamedFrom)} (AGENTS.md, section 8).`,
      );
    } else if (loosens && record === undefined) {
      problems.push(
        `${where} is ${describeLevel(to)}, but ${from === NEW ? "the base does not list it: it is a new public action" : `it is ${describeLevel(from)} on the base`}. ` +
          `That lets more people call it, so it needs a person's approval. ` +
          (from === NEW
            ? "Start the action with a guard and list that one, or, "
            : `Restore "${from}" (and the action's guard), or, `) +
          `if a person approved the weaker entry, record it next to the entry: ${APPROVAL_TEMPLATE(from)} (AGENTS.md, section 8).`,
      );
    } else if (loosens && record.from !== from) {
      problems.push(
        rename
          ? `${where}: its approval says it was loosened from "${record.from}", but this change removes ${removedList} (${strictest}), and a new action weaker than that counts as renamed from it. ` +
              `Ask the person again for this one and record "from": "${strictest}" and "renamedFrom".`
          : `${where}: its approval says it was loosened from "${record.from}", but it is "${from}" on the base. ` +
              `An approval is for one change; ask the person again for this one and record "from": "${from}".`,
      );
    } else if (loosens && rename && !renamable.includes(record.renamedFrom)) {
      problems.push(
        `${where}: its approval must name the removed action it may replace: "renamedFrom": ${renamable.length === 1 ? removedList : `one of ${removedList}`}.`,
      );
    } else if (loosens && !rename && record.renamedFrom !== undefined) {
      problems.push(
        `${where}: its approval says it was renamed from "${record.renamedFrom}", but ${before ? "the base lists this action" : "this change removes no stricter action"}. Remove "renamedFrom".`,
      );
    } else if (loosens) {
      approved.push({
        file: entry.file,
        action: entry.action,
        from,
        to,
        ...(rename ? { renamedFrom: record.renamedFrom } : {}),
      });
    } else if (record !== undefined) {
      // The record of an earlier loosening stays, also when the entry gets
      // stricter but is still weaker than "from" (checkApprovals()).
      const kept =
        before?.approval?.from === record.from &&
        before.approval.renamedFrom === record.renamedFrom;
      if (!kept) {
        problems.push(
          `${where} has an approval record ("from": "${record.from}"), but this change does not loosen it: it is ${from === NEW ? "new" : `"${from}" on the base`} and "${to}" now. ` +
            'A record comes only with the loosening it approves, and its "from" and "renamedFrom" never change later; remove it, or restore the record of the base.',
        );
      }
    } else if (before?.approval !== undefined && levelOf(before) === to) {
      problems.push(
        `${where} drops the approval record of its earlier loosening ("from": "${before.approval.from}") while it stays "${to}". ` +
          "Keep the record next to the entry: it says who approved that more people may call the action, and why.",
      );
    }
  }
  return { approved, problems };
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
 * Checks analysed files against the guards and the table, and the table
 * against its copy on the base.
 *
 * `sources` is a list of { file, text }; `guardsText` and `tableText` are the
 * contents of GUARDS_FILE and TABLE_FILE (undefined when missing). `base` is
 * { label, tableText } for the copy on the base (`tableText` undefined when
 * the base has no table yet), or undefined to skip the comparison. `today` is
 * the German day (germanDay()) that approvals may not be dated after.
 * Returns every action found, the public ones, the approved loosenings
 * (`loosened`, undefined without a base) and four lists of messages:
 * `unguarded` (actions that do not start with a guard), `mismatches` (actions
 * whose guard differs from the table, or that it lacks or lists wrongly),
 * `unapproved` (entries weaker than on the base without a matching approval)
 * and `problems` (everything else).
 */
export function evaluate({
  sources,
  guardsText,
  tableText,
  base,
  today = germanDay(),
}) {
  const problems = checkGuardsExist(guardsText);
  const table = parseTable(tableText);
  problems.push(...table.problems);
  const approvals = checkApprovals(table.entries, today);
  problems.push(...approvals.problems);

  const unapproved = [];
  let loosened;
  if (base !== undefined) {
    const baseTable =
      base.tableText === undefined
        ? { usable: true, entries: new Map() }
        : parseTable(base.tableText);
    if (!baseTable.usable) {
      problems.push(
        `The copy of ${TABLE_FILE} on the base (${base.label}) cannot be read, so the check cannot tell which entries are weaker: ${baseTable.problems.join(" ")}`,
      );
    } else if (table.usable) {
      const comparison = checkLoosening(
        baseTable.entries,
        table.entries,
        approvals.invalid,
      );
      loosened = comparison.approved;
      unapproved.push(...comparison.problems);
    }
  }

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

  return {
    modules,
    actions,
    allowed,
    loosened,
    base: base?.label,
    unguarded,
    mismatches,
    unapproved,
    problems,
  };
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
    `These entries of ${TABLE_FILE} let more people call a Server Action than on the base (${result.base}), without a matching approval:`,
    result.unapproved ?? [],
  );
  section(
    "The Server Action guard check found these problems:",
    result.problems,
  );
  if (lines.length > 0) return lines.join("\n");
  return (
    `All ${result.actions.length} Server Actions in ${result.modules} "use server" modules ` +
    `start with the sign-in or role check that ${TABLE_FILE} lists (${countByGuard(result)}).` +
    comparisonSummary(result)
  );
}

/** " Compared with the base (…): no entry is weaker." and the like. */
function comparisonSummary({ base, loosened }) {
  if (loosened === undefined) return "";
  if (loosened.length === 0) {
    return ` Compared with the base (${base}), no entry is weaker.`;
  }
  const list = loosened
    .map(
      ({ file, action, from, to, renamedFrom }) =>
        `${file} ${action}: ${from} -> ${to}${renamedFrom === undefined ? "" : ` (renamed from ${renamedFrom})`}`,
    )
    .join("; ");
  return ` Compared with the base (${base}), ${loosened.length === 1 ? "1 entry is weaker" : `${loosened.length} entries are weaker`}, each with a person's approval: ${list}.`;
}

function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

export const USAGE =
  "Usage: node scripts/check-action-guards.mjs [--base <git ref>]";

export class UsageError extends Error {}

/** Whether the environment says this runs in CI (GitHub sets CI=true). */
const inCi = (env) => ["true", "1"].includes(String(env.CI).toLowerCase());

/** The options of the command line: { base }. Throws UsageError. */
export function parseArgs(argv, env = {}) {
  const options = { base: undefined };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (flag !== "--base") throw new UsageError(`Unknown argument: ${argv[i]}`);
    if (options.base !== undefined) throw new UsageError("--base given twice");
    const value = inline ?? argv[++i];
    if (!value) throw new UsageError("--base needs a git ref");
    if (value.startsWith("-")) {
      throw new UsageError(`--base must be a git ref, got "${value}"`);
    }
    options.base = value;
  }
  if (options.base === undefined && inCi(env)) {
    throw new UsageError(
      "In CI, --base is required: without it the check cannot tell whether an entry of the table is weaker than on the base.",
    );
  }
  return options;
}

function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * The table at the merge base of `ref` and HEAD, as { label, tableText }:
 * on a pull request (HEAD is GitHub's merge commit) that is the tip of the
 * base branch, on a push the commit given, and on a branch that is behind
 * its base the commit it branched off. `tableText` is undefined when the
 * table did not exist there yet. Throws when git cannot find the merge base,
 * e.g. when the ref is not fetched.
 */
export function readBase(ref, cwd) {
  const commit = git(["merge-base", ref, "HEAD"], cwd).trim();
  const label = `${ref} at ${commit.slice(0, 7)}`;
  const listed = git(
    ["ls-tree", "--full-tree", "--name-only", commit, "--", TABLE_FILE],
    cwd,
  ).trim();
  if (listed === "")
    return { label: `${label}, without a table yet`, tableText: undefined };
  return { label, tableText: git(["show", `${commit}:${TABLE_FILE}`], cwd) };
}

export function main(
  argv,
  {
    cwd = process.cwd(),
    log = console.log,
    error = console.error,
    env = process.env,
    now = new Date(),
  } = {},
) {
  let options;
  try {
    options = parseArgs(argv, env);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    error(`${e.message}\n\n${USAGE}`);
    return 2;
  }
  let base;
  if (options.base !== undefined) {
    try {
      base = readBase(options.base, cwd);
    } catch (e) {
      error(
        `Could not read ${TABLE_FILE} at the merge base of ${options.base} and HEAD. Is the base fetched, with enough history for a merge base?\n${e.stderr ?? e.message}`,
      );
      return 2;
    }
  }
  const result = evaluate({
    sources: listSourceFiles(cwd).map((file) => ({
      file,
      text: readFileSync(join(cwd, file), "utf8"),
    })),
    guardsText: readIfExists(join(cwd, GUARDS_FILE)),
    tableText: readIfExists(join(cwd, TABLE_FILE)),
    base,
    today: germanDay(now),
  });
  const report = formatReport(result);
  if (
    result.unguarded.length > 0 ||
    result.mismatches.length > 0 ||
    result.unapproved.length > 0 ||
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
