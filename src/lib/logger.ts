import pino from "pino";

const isBrowser = typeof window !== "undefined";

// Defense-in-depth: strip these PII/secret field names from server logs (shipped
// to Alloy) even if a future call site passes them. Targeted names, not a blanket
// "name", so useful non-PII keys like err.name survive.
const REDACT_PATHS = [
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

export const logger = pino({
  level: process.env.NEXT_PUBLIC_LOG_LEVEL || "info",
  formatters: {
    level: (label) => {
      return { level: label };
    },
  },
  ...(isBrowser
    ? {
        browser: {
          asObject: true,
        },
      }
    : {
        redact: { paths: REDACT_PATHS, remove: true },
        // An error logged under `err` or `error` is written as its name and
        // code only (serializeError below). Pino's own serializer would write
        // its message, stack, cause and every other field, and they can hold
        // personal data: an SMTP refusal names the recipient ("550 5.1.1
        // <name@example.org>", and its `rejected` list), a
        // PrismaClientValidationError prints the call's arguments, an S3
        // error the object key.
        serializers: { err: serializeError, error: serializeError },
        hooks: { logMethod: messageOfItsOwn },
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

/**
 * An error as the server log writes it: `{ type, code }`, the field names of
 * pino's own serializer, so a query on `err.type` or `err.code` still works.
 * The values come from errorFields: a name and a code, nothing that could be
 * data.
 */
function serializeError(error: unknown): {
  type: string;
  code: string | null;
} {
  const { errorName, errorCode } = errorFields(error);
  return { type: errorName, code: errorCode };
}

/** The message of a line that logs an error without a message of its own. */
export const ERROR_WITHOUT_MESSAGE = "error logged without a message";

/**
 * Gives a line that logs an error a message of its own, when the call has
 * none: `logger.error(error)` or `logger.error({ err })`. Pino would take the
 * error's message instead, past the serializer.
 */
function messageOfItsOwn(
  this: pino.Logger,
  args: Parameters<pino.LogFn>,
  method: pino.LogFn,
) {
  const [first, message] = args as unknown[];
  if (message === undefined && carriesError(first)) {
    return method.apply(this, [
      first,
      ERROR_WITHOUT_MESSAGE,
    ] as unknown as Parameters<pino.LogFn>);
  }
  return method.apply(this, args);
}

// The cases in which pino takes the line's message from the error.
function carriesError(value: unknown): boolean {
  if (value instanceof Error) return true;
  if (typeof value !== "object" || value === null) return false;
  const { err, msg } = value as { err?: unknown; msg?: unknown };
  return Boolean(err) && msg === undefined;
}

// A class name or an error code, nothing that could be data.
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * What a log line says about an error: its name and code, e.g.
 * PrismaClientKnownRequestError and P2025, never the error itself. Its message
 * can hold personal data: a PrismaClientValidationError prints the arguments
 * of the call, and other libraries quote the data they failed on. The code is
 * Prisma's `code` (P2…), the `errorCode` of a Prisma initialization error
 * (P1001: database not reachable), a Node code such as ECONNREFUSED, or a mail
 * provider's code (nodemailer's EENVELOPE, Resend's validation_error). The
 * server logger writes every error under `err` or `error` this way.
 *
 * A name or code that does not look like an identifier is logged as
 * "unexpected", so no library can put data into these fields. It never
 * throws: it runs in catch blocks whose callers must go on (a sign-in whose
 * record failed), so an error whose fields cannot be read gives "unreadable".
 */
export function errorFields(error: unknown): {
  errorName: string;
  errorCode: string | null;
} {
  if (typeof error !== "object" || error === null) {
    return { errorName: typeof error, errorCode: null };
  }
  try {
    const { name, code, errorCode } = error as Record<string, unknown>;
    const found = [code, errorCode].find(
      (value) => typeof value === "string" || typeof value === "number",
    );
    return {
      errorName: typeof name === "string" ? identifier(name) : "unknown",
      errorCode: found === undefined ? null : identifier(String(found)),
    };
  } catch {
    // A getter or Proxy that throws on read.
    return { errorName: "unreadable", errorCode: null };
  }
}

function identifier(value: string): string {
  return IDENTIFIER.test(value) ? value : "unexpected";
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
