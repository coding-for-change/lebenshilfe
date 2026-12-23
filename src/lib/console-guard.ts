import {
  errorText,
  isErrorLike,
  safeMessageOf,
  serializeError,
  withSafeErrors,
  withSafeErrorsAsJson,
} from "./safe-errors";

// The console methods that print what they are given. Next.js prints an
// unhandled request error with console.error ("⨯" and the error),
// better-call one inside /api/auth with console.error ("# SERVER_ERROR: " and
// the error), and libraries warn and log through the others. console.trace
// and console.dirxml format their arguments themselves, so they are wrapped
// too. console.group, groupCollapsed and timeLog print through console.log.
const PRINTING = [
  "error",
  "warn",
  "log",
  "info",
  "debug",
  "trace",
  "dirxml",
] as const;

const GUARDED = Symbol.for("lebenshilfe.console-guard");

// An error's message is withheld from text printed next to it only when it
// is at least this long: a one-letter message would blank out every "a".
const MIN_MESSAGE_LENGTH = 4;

/** What text printed next to an error says instead of its message. */
export const MESSAGE_WITHHELD = "[message withheld]";

/**
 * Wraps the console's methods so that errors are printed the way the server
 * logger writes them (src/lib/safe-errors.ts): name, code, a few numbers and
 * the stack's frames, never the message or the other fields.
 * src/instrumentation.ts calls it on the production server only; there,
 * Next.js and better-call print unhandled errors with the console, past the
 * logger. Wrapping twice changes nothing.
 */
export function guardConsole(target: Console): void {
  const marked = target as Console & { [GUARDED]?: true };
  if (marked[GUARDED]) return;
  for (const method of PRINTING) {
    wrap(target, method, (args) => safeConsoleArgs(args));
  }
  // console.dir and console.table show one value (their second argument is
  // options), console.assert prints only when its first argument is false.
  wrap(target, "dir", ([value, ...rest]) => [safeValue(value), ...rest]);
  wrap(target, "table", ([value, ...rest]) => [safeValue(value), ...rest]);
  wrap(target, "assert", ([condition, ...args]) =>
    condition ? [condition] : [condition, ...safeConsoleArgs(args)],
  );
  marked[GUARDED] = true;
}

function wrap(
  target: Console,
  method: keyof Console,
  safeArgs: (args: unknown[]) => unknown[],
) {
  const original = target[method];
  if (typeof original !== "function") return;
  (target as unknown as Record<string, unknown>)[method] = function (
    this: unknown,
    ...args: unknown[]
  ) {
    return (original as (...args: unknown[]) => unknown).apply(
      this,
      safeArgs(args),
    );
  };
}

// A value to show as it is: an error in the logger's safe form.
function safeValue(value: unknown): unknown {
  return isErrorLike(value) ? serializeError(value) : withSafeErrors(value);
}

/**
 * A console call's arguments, made safe:
 * - an error becomes its text (errorText): one line with name, code and
 *   numbers, its frames, and its causes;
 * - in an object, array, Map, Set or class instance, every error is
 *   replaced in the logger's safe form (withSafeErrors);
 * - a value that the format string prints with %j, which uses
 *   JSON.stringify, is made safe the way JSON writes it
 *   (withSafeErrorsAsJson), as in the log;
 * - text is printed as it is, but where it repeats the message of an error
 *   (or of one of its causes) passed in the same call, the message becomes
 *   MESSAGE_WITHHELD, unless it is a SafeMessageError's fixed text. Text
 *   printed without an error next to it is not changed: the guard cannot
 *   tell data from words there.
 */
export function safeConsoleArgs(args: unknown[]): unknown[] {
  const messages = args
    .filter(isErrorLike)
    .flatMap((error) => errorMessages(error as object));
  const json = jsonArgs(args, messages);
  return args.map((arg, index) => {
    if (typeof arg === "string") return withheld(arg, messages);
    if (json.has(index)) return withSafeErrorsAsJson(arg);
    if (isErrorLike(arg)) return errorText(arg);
    return withSafeErrors(arg);
  });
}

// The arguments that util.format writes with JSON.stringify: those that a %j
// in the format string (the first argument, when it is text) takes. As in
// util.format, every %s, %d, %i, %f, %j, %o, %O and %c takes the next
// argument while there is one, and %% takes none.
function jsonArgs(args: unknown[], messages: string[]): Set<number> {
  const taken = new Set<number>();
  if (typeof args[0] !== "string") return taken;
  const format = withheld(args[0], messages);
  let arg = 0;
  for (let index = 0; index < format.length - 1; index++) {
    if (format[index] !== "%") continue;
    index += 1;
    if (arg + 1 < args.length && "sdifjoOc".includes(format[index])) {
      arg += 1;
      if (format[index] === "j") taken.add(arg);
    }
  }
  return taken;
}

// The messages of an error and its causes, longest first, so that a message
// that contains another is withheld as a whole.
function errorMessages(error: object): string[] {
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4; depth++) {
    if (typeof current !== "object" || current === null) break;
    try {
      const { message, cause } = current as {
        message?: unknown;
        cause?: unknown;
      };
      if (
        typeof message === "string" &&
        message.length >= MIN_MESSAGE_LENGTH &&
        safeMessageOf(current) === undefined
      ) {
        messages.push(message);
      }
      current = cause;
    } catch {
      break;
    }
  }
  return messages.sort((a, b) => b.length - a.length);
}

function withheld(text: string, messages: string[]): string {
  return messages.reduce(
    (result, message) => result.split(message).join(MESSAGE_WITHHELD),
    text,
  );
}
