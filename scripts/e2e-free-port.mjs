// Picks a free TCP port on 127.0.0.1 for the end-to-end run: e2e/env.ts runs
// this file once for the app, and locally once each for MySQL and S3, and
// reads the port it prints. Arguments are ports the run already uses, which
// it skips.
//
// Why not port 0 (let the OS choose): the OS then picks from its ephemeral
// range (49152–65535 on macOS and Windows, 32768–60999 on Linux), the same
// range it hands out to every outgoing connection on the machine. The run
// picks its ports when Playwright loads its config, but the app, MySQL and
// S3 bind them only after the build, half a minute later. Any connection
// opened in between, by any program, can get that port, and the run fails
// with "address already in use" (it did, in 1 of 4 local runs). No OS hands
// out ports from PORT_RANGE on its own, so only a program that binds that
// very port can take it.

import { createServer } from "node:net";
import { pathToFileURL } from "node:url";

/** Below every OS's ephemeral range (see above), and above the usual services. */
export const PORT_RANGE = { first: 20000, last: 32767 };

/** Whether nothing listens on `port` of 127.0.0.1: tries to bind it. */
export function isPortFree(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}

/**
 * A free port in PORT_RANGE, picked at random so that runs side by side
 * rarely try the same one, and not one of `exclude`.
 */
export async function findFreePort({
  exclude = [],
  random = Math.random,
  isFree = isPortFree,
  attempts = 100,
} = {}) {
  const size = PORT_RANGE.last - PORT_RANGE.first + 1;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const port = PORT_RANGE.first + Math.floor(random() * size);
    if (!exclude.includes(port) && (await isFree(port))) return port;
  }
  throw new Error(
    `No free port found in ${PORT_RANGE.first}–${PORT_RANGE.last} after ${attempts} attempts.`,
  );
}

/**
 * The command line: prints a free port, skipping the ports given. The tests
 * pass their own output and random numbers.
 */
export async function main(
  args,
  { write = (text) => process.stdout.write(text), random = Math.random } = {},
) {
  const exclude = args.map(Number);
  write(String(await findFreePort({ exclude, random })));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main(process.argv.slice(2));
}
