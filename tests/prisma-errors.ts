import { Prisma } from "@/generated/prisma/client";

// Prisma 7's errors for a refusal by MySQL, as the MariaDB driver adapter
// gives them, for unit tests that stub the client.
// tests/db/prisma-errors.test.ts checks them against the errors of a real
// database. Prisma 6's shapes (meta.target, meta.column_name) no longer occur.
//
// MySQL's details are in meta.driverAdapterError: an Error named
// DriverAdapterError whose cause holds MySQL's code, its own message (which
// can quote the refused value, e.g. an email address) and what it refused.

/** The driver adapter's error that Prisma 7 puts into meta. */
function driverAdapterError(cause: Record<string, unknown>): Error {
  return Object.assign(new Error(String(cause.kind)), {
    name: "DriverAdapterError",
    cause,
  });
}

/** P2002: a second row with `value` on the unique index `index`. */
export function duplicateKeyError({
  modelName,
  table,
  index,
  value,
}: {
  modelName: string;
  table: string;
  index: string;
  value: string;
}): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    `Unique constraint failed on the constraint: \`${index}\``,
    {
      code: "P2002",
      clientVersion: Prisma.prismaVersion.client,
      meta: {
        driverAdapterError: driverAdapterError({
          originalCode: "1062",
          originalMessage: `Duplicate entry '${value}' for key '${table}.${index}'`,
          kind: "UniqueConstraintViolation",
          constraint: { index },
          table,
        }),
        modelName,
      },
    },
  );
}

/** P2000: a value longer than the column `column` takes. */
export function valueTooLongError({
  modelName,
  column,
}: {
  modelName: string;
  column: string;
}): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    `The provided value for the column is too long for the column's type. Column: ${column}`,
    {
      code: "P2000",
      clientVersion: Prisma.prismaVersion.client,
      meta: {
        modelName,
        driverAdapterError: driverAdapterError({
          originalCode: "1406",
          originalMessage: `Data too long for column '${column}' at row 1`,
          kind: "LengthMismatch",
          column,
        }),
      },
    },
  );
}

/** What an error holds as data (no stack, no class), to compare two errors. */
export function errorData(error: unknown): unknown {
  return JSON.parse(JSON.stringify(error));
}
