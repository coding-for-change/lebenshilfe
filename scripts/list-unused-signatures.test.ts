import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listObjects } from "@/lib/storage";

// scripts/list-unused-signatures.ts runs when it is started from the command
// line, and only then. No test here reaches a database: storage is the mock of
// tests/setup.ts and lists nothing, so no key is looked up.
// tests/db/list-unused-signatures.test.ts tests what it finds and prints.

const { disconnect } = vi.hoisted(() => ({
  disconnect: vi.fn(async () => undefined),
}));
vi.mock("../src/lib/prisma", () => ({
  prisma: { $disconnect: disconnect },
}));

const argv = process.argv;

beforeEach(() => {
  vi.resetModules();
  disconnect.mockClear();
  process.exitCode = undefined;
});

afterEach(() => {
  process.argv = argv;
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

it("started from the command line, prints what it found and closes the database connection", async () => {
  process.argv = [argv[0], "/repo/scripts/list-unused-signatures.ts"];
  const log = vi.spyOn(console, "log").mockImplementation(() => {});

  await import("./list-unused-signatures");

  await vi.waitFor(() => expect(disconnect).toHaveBeenCalledTimes(1));
  expect(log).toHaveBeenCalledWith("Unused in total: 0");
  expect(process.exitCode).toBeUndefined();
});

it("when storage can't be listed, says so, exits with 1 and still closes the connection", async () => {
  process.argv = [argv[0], "/repo/scripts/list-unused-signatures.ts"];
  const failure = new Error("AccessDenied");
  vi.mocked(listObjects).mockRejectedValueOnce(failure);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const log = vi.spyOn(console, "log").mockImplementation(() => {});

  await import("./list-unused-signatures");

  await vi.waitFor(() => expect(disconnect).toHaveBeenCalledTimes(1));
  expect(error).toHaveBeenCalledWith(
    "Could not list the unused signature images:",
    failure,
  );
  expect(log).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

it("imported by a test, runs nothing", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});

  const script = await import("./list-unused-signatures");

  expect(script.SIGNATURE_FOLDERS).toHaveLength(4);
  expect(listObjects).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  expect(disconnect).not.toHaveBeenCalled();
});
