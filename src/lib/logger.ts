import pino from "pino";
import {
  errorFields,
  isErrorLike,
  safeLogObject,
  serializeError,
} from "./safe-errors";

export { errorFields };

const isBrowser = typeof window !== "undefined";

// Defense-in-depth: strip these PII/secret field names from server logs (sent
// to the log collector) even if a future call site passes them. Targeted
// names, not a blanket "name", so useful non-PII keys like err.name survive.
// Exported for the tests, which compare the server logger with plain pino.
export const REDACT_PATHS = [
  "email",
  "firstName",
  "lastName",
  "name",
  "childName",
  "childNameText",
  "supervisorName",
  "schulbegleiterName",
  "subjectName",
  "note",
  "bemerkung",
  "bemerkungen",
  "bescheid",
  "zvNeuNote",
  "address",
  "password",
  "token",
  "signaturePngBase64",
  // Storage keys of signature images: they name the person (user ID) and, for
  // monthly reports, the month.
  "signatureKey",
  "supervisorSignatureKey",
  "failedObjectKeys",
  "*.email",
  "*.firstName",
  "*.lastName",
  "*.childName",
  "*.childNameText",
  "*.note",
  "*.bemerkung",
  "*.bescheid",
  "*.address",
  "*.password",
  "*.token",
  "*.signaturePngBase64",
  "*.signatureKey",
  "*.supervisorSignatureKey",
  "*.failedObjectKeys",
  "err.meta",
  "error.meta",
];

const formatLevel = (label: string) => ({ level: label });

export const logger = pino({
  level: process.env.NEXT_PUBLIC_LOG_LEVEL || "info",
  formatters: { level: formatLevel },
  ...(isBrowser
    ? {
        browser: {
          asObject: true,
        },
      }
    : {
        redact: { paths: REDACT_PATHS, remove: true },
        // Every error in a line, under any key and up to 12 levels deep,
        // and the values under `err` and `error` whatever they are, are
        // written as serializeError's safe form (src/lib/safe-errors.ts):
        // name, code, a few numbers and the stack's frames, never the
        // message or the other fields. Pino's own serializer would write
        // them all, and they can hold personal data. The log formatter makes
        // the line safe (a child's bindings: see logger.child below); the
        // serializers keep what it made safe.
        formatters: { level: formatLevel, log: safeLogObject },
        serializers: { err: serializeError, error: serializeError },
        hooks: { logMethod: safeLogCall },
        transport:
          process.env.LOG_PRETTY === "true"
            ? {
                target: "pino-pretty",
                options: {
                  colorize: true,
                },
              }
            : undefined,
      }),
});

// A child logger's bindings are written into each of its lines, past the log
// formatter (pino gives a child no bindings formatter of the root's). So the
// server logger makes them safe when a child is made, also for a child's
// children, which inherit this method.
if (!isBrowser) {
  const pinoChild = logger.child;
  logger.child = function (this: pino.Logger, bindings, options) {
    const safe =
      typeof bindings === "object" && bindings !== null
        ? safeLogObject(bindings)
        : bindings;
    return pinoChild.call(this, safe, options);
  } as typeof logger.child;
}

/** The message of a line that logs an error without a message of its own. */
export const ERROR_WITHOUT_MESSAGE = "error logged without a message";

/**
 * What a logger call passes on to pino, made safe:
 * - A line that logs an error without a message of its own
 *   (`logger.error(error)` or `logger.error({ err })`) gets
 *   ERROR_WITHOUT_MESSAGE. Pino would take the error's message instead, past
 *   the serializers.
 * - Values for a message's placeholders (`logger.error("failed: %s", x)`)
 *   are dropped, so the message stays as written: pino would put them into
 *   the message text, where no formatter reaches. Data goes into fields.
 */
function safeLogCall(
  this: pino.Logger,
  args: Parameters<pino.LogFn>,
  method: pino.LogFn,
) {
  const [first, message] = args as unknown[];
  // An object, or none (`logger.error(null, "msg")`), comes with its message.
  const call =
    typeof first === "object" || first === undefined
      ? [
          first,
          message === undefined && carriesError(first)
            ? ERROR_WITHOUT_MESSAGE
            : message,
        ]
      : [first];
  return method.apply(
    this,
    call.filter(
      (arg, index) => index === 0 || arg !== undefined,
    ) as Parameters<pino.LogFn>,
  );
}

// The cases in which pino takes the line's message from the error.
function carriesError(value: unknown): boolean {
  if (value instanceof Error) return true;
  if (typeof value !== "object" || value === null) return false;
  const { err, msg } = value as { err?: unknown; msg?: unknown };
  return Boolean(err) && msg === undefined;
}

/** The levels Better Auth logs at (its `logger.log` option). */
export type BetterAuthLogLevel = "debug" | "info" | "warn" | "error";

/** What a Better Auth line says instead of a message that is not words only. */
export const BETTER_AUTH_MESSAGE_WITHHELD = "message withheld";

// A message of Better Auth's that is words only: letters, digits, spaces and
// a few punctuation marks, such as "Failed to create user" or "[better-auth]
// Warning: your BETTER_AUTH_SECRET should be at least 32 characters long …".
// Some of its messages carry an email address, a URL or an error's text
// ("Sign-up attempt for existing email: …"); they have "@", "/", "%" or
// quotes, and are withheld. Single quotes are refused because MySQL quotes
// the refused value in them.
const WORDS_ONLY = /^[A-Za-z0-9 ,.:;()[\]_-]{1,300}$/;
// Digits are allowed, IP addresses are not: four numbers with dots, or hex
// digits between two colons.
const IP_LIKE =
  /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|[0-9a-f]{0,4}:[0-9a-f]{0,4}:[0-9a-f]{0,4}/i;
const BETTER_AUTH_PREFIX = /^\[better-auth\] /i;
// A command in backticks, such as `npx auth secret`: left out, so the text
// around it can pass. Backticks are never written.
const IN_BACKTICKS = /`[^`]*`/g;

/**
 * Writes a log line of Better Auth's: src/lib/auth.ts passes it as Better
 * Auth's `logger.log`. Better Auth's own logger prints to the console with
 * every argument, which can be the user's input or an error whose message
 * quotes it ("Failed to create user" with a Prisma error). Here a line has
 * Better Auth's level, its message only when it is words only (after its
 * line breaks and runs of spaces become one space, and commands in backticks
 * become "…"), and the first error among the arguments as `err` (like every
 * error). An error passed as the message (`logger.error(e)`) is that error.
 * The other arguments are never written.
 */
export function logBetterAuth(
  level: BetterAuthLogLevel,
  message: string,
  ...args: unknown[]
) {
  const error = isErrorLike(message) ? message : args.find(isErrorLike);
  const text = typeof message === "string" ? wordsOnly(message) : undefined;
  logger[pinoLevel(level)](
    error === undefined ? {} : { err: error },
    `[better-auth] ${text ?? BETTER_AUTH_MESSAGE_WITHHELD}`,
  );
}

// The message as one line, without Better Auth's own prefix, when it is words
// only; undefined otherwise.
function wordsOnly(message: string): string | undefined {
  const text = message
    .replace(BETTER_AUTH_PREFIX, "")
    .replace(IN_BACKTICKS, "…")
    .replace(/\s+/g, " ")
    .trim();
  const words = text.replaceAll("…", "");
  return WORDS_ONLY.test(words) && !IP_LIKE.test(words) ? text : undefined;
}

function pinoLevel(level: string): BetterAuthLogLevel {
  return level === "error" || level === "warn" || level === "debug"
    ? level
    : "info";
}

export type BusinessEvent =
  | "TIMESHEET_CREATED"
  | "MONTHLY_REPORT_SUBMITTED"
  | "CHILD_CREATED"
  | "CHILD_ASSIGNED"
  | "SCHOOL_ASSISTANT_CREATED"
  | "SCHOOL_ASSISTANT_DELETED"
  | "COST_BEARER_CREATED"
  | "WORKSHOP_CREATED"
  | "USER_INVITED";

/**
 * Writes that something happened in the app, for counting and tracing: the
 * event and IDs, counts and kinds that say nothing about a person (a role,
 * a year and month). Never a name, an email, a note, or a kind that tells
 * health or absence: a timesheet entry's type is left out, because "SICK"
 * says that the person was ill.
 */
export function logBusinessEvent(
  event: BusinessEvent,
  data: Record<string, unknown> = {},
) {
  logger.info(
    {
      isBusinessEvent: true,
      event,
      ...data,
    },
    `Business Event: ${event}`,
  );
}
