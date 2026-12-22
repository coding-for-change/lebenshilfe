import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@/generated/prisma";
import { UserError } from "./action-result";
import { logger } from "./logger";
import { writeSignedOrDeleteSignature } from "./signature-cleanup";
import { deleteObjects } from "./storage";

// @/lib/storage is mocked for every test (tests/setup.ts).

const KEY = "signatures/events/user-1/batch-1.png";

/** What Prisma throws when a transaction outlives its time limit. */
function transactionTimeout() {
  return new Prisma.PrismaClientKnownRequestError(
    "Transaction API error: Transaction already closed: A commit cannot be executed on an expired transaction.",
    { code: "P2028", clientVersion: "6" },
  );
}

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.mocked(deleteObjects).mockClear();
  logged = vi.spyOn(logger, "error").mockImplementation(() => {});
});

afterEach(() => {
  logged.mockRestore();
});

describe("writeSignedOrDeleteSignature", () => {
  it("returns what the write returns and keeps the image", async () => {
    await expect(
      writeSignedOrDeleteSignature(KEY, "Event", async () => ({ count: 2 })),
    ).resolves.toEqual({ count: 2 });

    expect(deleteObjects).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
  });

  it("deletes the image when we refused the write, and passes the refusal on", async () => {
    const refusal = new UserError(
      "Für diese Zeit gibt es schon einen Eintrag.",
    );

    await expect(
      writeSignedOrDeleteSignature(KEY, "Event", async () => {
        throw refusal;
      }),
    ).rejects.toBe(refusal);

    expect(vi.mocked(deleteObjects).mock.calls).toEqual([[[KEY]]]);
    expect(logged).not.toHaveBeenCalled();
  });

  it.each([
    ["a transaction that timed out (P2028)", transactionTimeout()],
    [
      "a connection lost during the commit",
      Object.assign(
        new Error("Connection lost: The server closed the connection."),
        {
          code: "PROTOCOL_CONNECTION_LOST",
        },
      ),
    ],
    ["any other error", new TypeError("Cannot read properties of undefined")],
    ["a thrown value that is no error", "boom"],
  ])(
    "keeps the image after %s, logs that without the key, and passes the error on",
    async (_, error) => {
      await expect(
        writeSignedOrDeleteSignature(KEY, "MonthlyReport", async () => {
          throw error;
        }),
      ).rejects.toBe(error);

      expect(deleteObjects).not.toHaveBeenCalled();
      expect(logged).toHaveBeenCalledTimes(1);
      const [fields, message] = logged.mock.calls[0] as [
        Record<string, unknown>,
        string,
      ];
      expect(message).toBe(
        "[signature] a signed write failed; its image is kept, since the row may have been saved",
      );
      expect(Object.keys(fields).sort()).toEqual([
        "errorCode",
        "errorName",
        "objectType",
      ]);
      expect(fields.objectType).toBe("MonthlyReport");
      expect(JSON.stringify(logged.mock.calls)).not.toContain("user-1");
    },
  );

  it("names the error by its name and code", async () => {
    await expect(
      writeSignedOrDeleteSignature(KEY, "Event", async () => {
        throw transactionTimeout();
      }),
    ).rejects.toThrow("expired transaction");

    expect(logged.mock.calls[0][0]).toEqual({
      objectType: "Event",
      errorName: "PrismaClientKnownRequestError",
      errorCode: "P2028",
    });
  });

  it("logs a failed deletion without the key, and still passes the refusal on", async () => {
    const refusal = new UserError("Monat bereits freigegeben.");
    vi.mocked(deleteObjects).mockResolvedValueOnce({
      deleted: 0,
      failed: [KEY],
      firstError: Object.assign(new Error(`AccessDenied: ${KEY}`), {
        name: "AccessDenied",
      }),
    });

    await expect(
      writeSignedOrDeleteSignature(
        KEY,
        "PendingVertretungRequest",
        async () => {
          throw refusal;
        },
      ),
    ).rejects.toBe(refusal);

    expect(logged.mock.calls).toEqual([
      [
        {
          objectType: "PendingVertretungRequest",
          errorName: "AccessDenied",
          errorCode: null,
        },
        "could not delete the signature image of a write that failed",
      ],
    ]);
  });
});
