import { redirect } from "next/navigation";
import { describe, expect, it, vi } from "vitest";
import { z, ZodError } from "zod";
import { UserError } from "./action-result";
import { logger } from "./logger";
import { GENERIC_ACTION_ERROR, runAction } from "./run-action";
import { serverAction, VALUE_TOO_LONG_ERROR } from "./server-action";
import { valueTooLongError } from "../../tests/prisma-errors";

// The two ends of every Server Action call: serverAction() on the server
// turns expected failures into { ok: false } with a message for the user, and
// runAction() in the browser turns that back into an Error to show.

/** What a rejected promise rejected with. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the promise to reject");
}

describe("serverAction", () => {
  it("returns the action's data, with the arguments passed through", async () => {
    const action = serverAction(async (a: number, b: string) => `${b}${a}`);

    await expect(action(7, "Kind ")).resolves.toEqual({
      ok: true,
      data: "Kind 7",
    });
  });

  it("returns a UserError's message for the user", async () => {
    const action = serverAction(async () => {
      throw new UserError("Der Monat ist bereits abgegeben.");
    });

    await expect(action()).resolves.toEqual({
      ok: false,
      error: "Der Monat ist bereits abgegeben.",
    });
  });

  it("returns the first validation message of a ZodError, in German", async () => {
    const Input = z.object({
      name: z.string().min(1, "Name fehlt."),
      count: z.number(),
    });
    const action = serverAction(async (input: unknown) => Input.parse(input));

    await expect(action({ name: "", count: 1 })).resolves.toEqual({
      ok: false,
      error: "Name fehlt.",
    });
    // Zod's own messages come in German too.
    await expect(action({ name: "Mia", count: "x" })).resolves.toEqual({
      ok: false,
      error: "Ungültige Eingabe: erwartet Zahl, erhalten string",
    });
  });

  it("falls back to a general message for a ZodError without issues", async () => {
    const action = serverAction(async () => {
      throw new ZodError([]);
    });

    await expect(action()).resolves.toEqual({
      ok: false,
      error: "Die Eingaben sind ungültig.",
    });
  });

  it("rethrows a redirect, so that Next.js performs it", async () => {
    const action = serverAction(async () => redirect("/login"));

    const error = await rejection(action());

    expect(error).toMatchObject({
      digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/login;/),
    });
  });

  // A safety net for a limit missing from a schema (#401): the database
  // refuses a value longer than its column (Prisma's code P2000). The user
  // gets a message instead of the generic error; the log names the model and
  // the column, nothing else of the error, so never a value.
  it("returns a message for a value too long for its database column, and logs the column", async () => {
    const logged = vi.spyOn(logger, "error").mockImplementation(() => {});
    // The error as MySQL gives it (tests/db/prisma-errors.test.ts), with a
    // value added that a future driver might report.
    const tooLong = Object.assign(
      valueTooLongError({ modelName: "Event", column: "note" }),
      { value: "Mia ".repeat(60) },
    );
    const action = serverAction(async () => {
      throw tooLong;
    });

    await expect(action()).resolves.toEqual({
      ok: false,
      error: VALUE_TOO_LONG_ERROR,
    });
    expect(VALUE_TOO_LONG_ERROR).toBe("Eine Eingabe ist zu lang.");
    expect(logged).toHaveBeenCalledWith(
      { modelName: "Event", column: "note" },
      "[serverAction] a value was too long for its database column",
    );
    expect(JSON.stringify(logged.mock.calls)).not.toContain("Mia");
    logged.mockRestore();
  });

  it("logs null for a model or column that the error does not name as text", async () => {
    const logged = vi.spyOn(logger, "error").mockImplementation(() => {});
    for (const tooLong of [
      { code: "P2000" },
      {
        code: "P2000",
        meta: {
          modelName: { name: "Mia" },
          driverAdapterError: { cause: { column: ["Mia"] } },
        },
      },
    ]) {
      const action = serverAction(async () => {
        throw tooLong;
      });

      await expect(action()).resolves.toEqual({
        ok: false,
        error: VALUE_TOO_LONG_ERROR,
      });
    }
    expect(logged.mock.calls.map(([fields]) => fields)).toEqual([
      { modelName: null, column: null },
      { modelName: null, column: null },
    ]);
    logged.mockRestore();
  });

  it("rethrows another database error unchanged", async () => {
    const other = Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
    });
    const action = serverAction(async () => {
      throw other;
    });

    expect(await rejection(action())).toBe(other);
  });

  it("rethrows a thrown value that is no object unchanged", async () => {
    const action = serverAction(async () => {
      throw "P2000";
    });

    expect(await rejection(action())).toBe("P2000");
  });

  it("rethrows any other error unchanged, so its details stay on the server", async () => {
    const failure = new Error("Connection lost: db.internal:3306");
    const action = serverAction(async () => {
      throw failure;
    });

    expect(await rejection(action())).toBe(failure);
  });
});

describe("runAction", () => {
  it("returns the data of a successful result", async () => {
    await expect(
      runAction(Promise.resolve({ ok: true, data: { id: "child-1" } })),
    ).resolves.toEqual({ id: "child-1" });
  });

  it("throws the refusal's message, to be shown as is", async () => {
    const error = await rejection(
      runAction(Promise.resolve({ ok: false, error: "Nicht erlaubt." })),
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Nicht erlaubt.");
  });

  it("replaces an unexplained failure with the general message, keeping it as the cause", async () => {
    const failure = new Error("fetch failed");

    const error = await rejection(runAction(Promise.reject(failure)));

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(GENERIC_ACTION_ERROR);
    expect((error as Error).cause).toBe(failure);
  });

  it("lets a stale-deployment error through unchanged, for the reload notice", async () => {
    const stale = new Error(
      'Server Action "7f3a" was not found on the server.',
    );

    expect(await rejection(runAction(Promise.reject(stale)))).toBe(stale);
  });

  it("lets a redirect through, so that Next.js performs it", async () => {
    let thrown: unknown;
    try {
      redirect("/login");
    } catch (error) {
      thrown = error;
    }

    expect(await rejection(runAction(Promise.reject(thrown)))).toBe(thrown);
  });
});
