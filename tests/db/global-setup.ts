import type { TestProject } from "vitest/node";
import { testDatabaseUrl } from "../test-database";
import { startTestDatabase } from "../test-database-container";
import {
  createWorkerDatabases,
  dropDatabase,
  onServer,
  openDatabase,
  speedUpServer,
} from "../test-database-server";

// Global setup of the "db" project in vitest.config.mts. Vitest runs it once,
// before the first database test, and only in a run that has files below
// tests/db/: a run of other test files starts nothing.
//
// - TEST_DATABASE_URL set (CI, or your own test database): nothing starts;
//   that database must already have the migrations. In CI (CI is set) it
//   switches off the server's flushes to disk that only matter after a crash
//   (tests/test-database-server.ts), and goes on without them when the
//   database user may not. Your own server keeps its settings.
// - Not set: it starts a throwaway MySQL in Docker with the migrations
//   applied (tests/test-database-container.ts), sets TEST_DATABASE_URL for the
//   run, and removes the container with its volume when the run ends.
// - Not set and no Docker: the run fails with a message that says to start
//   Docker or set TEST_DATABASE_URL. In CI a missing TEST_DATABASE_URL fails
//   at once (testDatabaseUrl()), without starting anything.
//
// Test files run in parallel, and each Vitest worker uses a database of its
// own on that server (workerDatabaseUrl() in tests/test-database.ts, chosen
// in tests/setup.ts): lebenshilfe_w1_test, lebenshilfe_w2_test, … one for
// each worker Vitest may start. This setup makes them anew as copies of the
// test database (createWorkerDatabases()) before the first test, and drops
// them when the run ends (with the container, when it started one). The
// database user needs to create and drop databases.
//
// The test workers inherit TEST_DATABASE_URL: Vitest builds their
// environment from process.env after the global setups have run.
export default async function setup(project: TestProject) {
  let url = testDatabaseUrl(process.env);
  let stopContainer: (() => Promise<void>) | undefined;
  if (url) {
    if (process.env.CI) {
      await onServer(url, (execute) => speedUpServer(execute, console.log));
    }
  } else {
    const database = await startTestDatabase();
    url = database.url;
    process.env.TEST_DATABASE_URL = url;
    stopContainer = database.stop;
  }

  let workers: string[];
  try {
    workers = await createWorkerDatabases(
      url,
      project.config.maxWorkers,
      openDatabase,
    );
  } catch (error) {
    await stopContainer?.();
    throw error;
  }

  const server = url;
  return async () => {
    if (stopContainer) {
      delete process.env.TEST_DATABASE_URL;
      await stopContainer();
      return;
    }
    await onServer(server, async (execute) => {
      for (const worker of workers) await dropDatabase(worker, execute);
    });
  };
}
