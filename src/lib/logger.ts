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
  // A Prisma error's details from the database. Prisma 7 puts MySQL's own
  // message into meta.driverAdapterError.cause.originalMessage, and it quotes
  // the refused value: "Duplicate entry 'sam@example.test' for key ...". Its
  // code and name (err.code, err.type) stay.
  "meta",
  "*.meta",
  "*.*.meta",
  "driverAdapterError",
  "*.driverAdapterError",
  "*.*.driverAdapterError",
  "originalMessage",
  "*.originalMessage",
  "*.*.originalMessage",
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

// A class name or an error code, nothing that could be data.
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * What a log line says about an error: its name and code, e.g.
 * PrismaClientKnownRequestError and P2025, never the error itself. Its message
 * can hold personal data: a PrismaClientValidationError prints the arguments
 * of the call, and other libraries quote the data they failed on. The code is
 * Prisma's `code` (P2…), the `errorCode` of a Prisma initialization error
 * (P1001: database not reachable), or a Node code such as ECONNREFUSED.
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
