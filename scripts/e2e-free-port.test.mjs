import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  PORT_RANGE,
  findFreePort,
  isPortFree,
  main,
} from "./e2e-free-port.mjs";

const SCRIPT = fileURLToPath(new URL("./e2e-free-port.mjs", import.meta.url));

// The lowest port any OS hands out on its own: Linux's ephemeral range starts
// at 32768, macOS's and Windows's at 49152.
const LOWEST_EPHEMERAL_PORT = 32768;

/**
 * A random() that returns the fractions that pick these ports, in order. Each
 * points at the middle of its port's slot, so rounding cannot land on the
 * port below (8041 / 12768 * 12768 is 8040.999…).
 */
function picking(...ports) {
  const size = PORT_RANGE.last - PORT_RANGE.first + 1;
  const fractions = ports.map((port) => (port - PORT_RANGE.first + 0.5) / size);
  return () => fractions.shift();
}

let servers = [];

afterEach(async () => {
  await Promise.all(
    servers.map((server) => new Promise((resolve) => server.close(resolve))),
  );
  servers = [];
});

/** Listens on a port of 127.0.0.1 until the test ends. */
async function occupy(port) {
  const server = createServer();
  servers.push(server);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server.address().port;
}

describe("the command line (what e2e/env.ts runs)", () => {
  it("prints a port below every OS's ephemeral range, so no outgoing connection takes it", () => {
    const port = Number(
      execFileSync(process.execPath, [SCRIPT], { encoding: "utf8" }),
    );

    expect(port).toBeGreaterThanOrEqual(PORT_RANGE.first);
    expect(port).toBeLessThanOrEqual(PORT_RANGE.last);
    expect(port).toBeLessThan(LOWEST_EPHEMERAL_PORT);
  });

  it("skips the ports given as arguments", async () => {
    const [first, second] = [PORT_RANGE.first, PORT_RANGE.first + 1];
    const free = await findFreePort({ exclude: [first, second] });
    const written = [];

    await main([String(first), String(second)], {
      write: (text) => written.push(text),
      random: picking(first, second, free),
    });

    expect(written).toEqual([String(free)]);
  });
});

describe("findFreePort", () => {
  it("skips a port that something listens on", async () => {
    const taken = await occupy(await findFreePort());
    const other = await findFreePort({ exclude: [taken] });

    const found = await findFreePort({ random: picking(taken, other) });

    expect(found).toBe(other);
  });

  it("takes the next random port when the first is in use or excluded", async () => {
    const used = PORT_RANGE.first + 1;
    const excluded = PORT_RANGE.first + 2;
    const free = PORT_RANGE.first + 3;

    const found = await findFreePort({
      exclude: [excluded],
      random: picking(used, excluded, free),
      isFree: async (port) => port !== used,
    });

    expect(found).toBe(free);
  });

  it("gives up after the attempts with a message that names the range", async () => {
    await expect(
      findFreePort({ isFree: async () => false, attempts: 3 }),
    ).rejects.toThrow("No free port found in 20000–32767 after 3 attempts.");
  });
});

describe("isPortFree", () => {
  it("is false while something listens on the port, and true once it stops", async () => {
    const port = await occupy(0);

    expect(await isPortFree(port)).toBe(false);

    await new Promise((resolve) => servers.pop().close(resolve));
    expect(await isPortFree(port)).toBe(true);
  });
});
