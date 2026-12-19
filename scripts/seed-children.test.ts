import { afterEach, beforeEach, expect, it, vi } from "vitest";

// scripts/seed-children.ts runs as soon as it is loaded, so each test loads it
// afresh. No test reaches a database: the profile lookup never settles.
const { findUnique } = vi.hoisted(() => ({
  findUnique: vi.fn(() => new Promise<never>(() => {})),
}));
vi.mock("../src/lib/prisma", () => ({
  prisma: { schoolAssistantProfile: { findUnique }, $disconnect: vi.fn() },
}));

const argv = process.argv;

beforeEach(() => {
  vi.resetModules();
  findUnique.mockClear();
});

afterEach(() => {
  process.argv = argv;
  vi.restoreAllMocks();
});

it("without an email, prints how to start it with the scripts tsconfig and exits with 1", async () => {
  process.argv = [argv[0], "scripts/seed-children.ts"];
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  // The real process.exit would end the test run.
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as never);

  await import("./seed-children");

  expect(error).toHaveBeenCalledWith(
    "Usage: npx tsx --tsconfig tsconfig.scripts.json scripts/seed-children.ts <schulbegleiter-email> [--schedules]",
  );
  expect(exit).toHaveBeenCalledWith(1);
});

it("with an email, looks that Schulbegleiter up instead of printing the usage", async () => {
  process.argv = [argv[0], "scripts/seed-children.ts", "sb@example.org"];
  const error = vi.spyOn(console, "error").mockImplementation(() => {});

  await import("./seed-children");

  expect(findUnique).toHaveBeenCalledWith({
    where: { email: "sb@example.org" },
  });
  expect(error).not.toHaveBeenCalled();
});
