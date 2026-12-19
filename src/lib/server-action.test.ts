import { redirect } from "next/navigation";
import { describe, expect, it } from "vitest";
import { z, ZodError } from "zod";
import { UserError } from "./action-result";
import { GENERIC_ACTION_ERROR, runAction } from "./run-action";
import { serverAction } from "./server-action";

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
