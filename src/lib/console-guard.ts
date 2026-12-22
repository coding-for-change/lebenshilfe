import { errorText, isErrorLike, withSafeErrors } from "./safe-errors";

// The console methods the guard wraps. Next.js prints an unhandled request
// error with console.error ("⨯" and the error), better-call one inside
// /api/auth with console.error ("# SERVER_ERROR: " and the error), and
// libraries warn and log through the others.
const METHODS = ["error", "warn", "log", "info", "debug"] as const;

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
  for (const method of METHODS) {
    const original = target[method];
    target[method] = function (this: unknown, ...args: unknown[]) {
      return original.apply(this, safeConsoleArgs(args));
    };
  }
  marked[GUARDED] = true;
}

/**
 * A console call's arguments, made safe:
 * - an error becomes its text (errorText): one line with name, code and
 *   numbers, its frames, and its causes;
 * - in an object or array, every error is replaced the same way, in the
 *   logger's safe form (withSafeErrors);
 * - text is printed as it is, but where it repeats the message of an error
 *   (or of one of its causes) passed in the same call, the message becomes
 *   MESSAGE_WITHHELD. Text printed without an error next to it is not
 *   changed: the guard cannot tell data from words there.
 */
export function safeConsoleArgs(args: unknown[]): unknown[] {
  const messages = args
    .filter(isErrorLike)
    .flatMap((error) => errorMessages(error as object));
  return args.map((arg) => {
    if (typeof arg === "string") return withheld(arg, messages);
    if (isErrorLike(arg)) return errorText(arg);
    return withSafeErrors(arg);
  });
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
      if (typeof message === "string" && message.length >= MIN_MESSAGE_LENGTH) {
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
