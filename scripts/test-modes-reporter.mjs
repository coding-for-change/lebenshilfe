// A Vitest reporter (see vitest.config.mts) that writes the mode of every
// test to coverage/test-modes.json, next to the JSON report: whether it is
// marked `fails` and whether it was skipped, focused or to do. In CI
// scripts/check-quality-gates.mjs reads it and fails the build for any such
// test (TEST_MODE_RULE there).
//
// Vitest's JSON report cannot show `fails`: a test marked `fails` that fails
// is reported as passed. A line pattern cannot see every spelling either
// (it.fails, { fails: true }, it["fails"], a line break after the dot, a
// helper that re-exports it.fails). The reporter reads the options Vitest
// collected for each test, where every spelling ends up the same.
//
// It runs in Vitest's main process, after the tests, so the tests cannot
// change what it reports. No dependencies, like check-quality-gates.mjs.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const OUTPUT_FILE = "./coverage/test-modes.json";

/**
 * The modes of the tests in Vitest's test modules (onTestRunEnd()):
 * { tests: [{ file, name, mode, fails }] }, one per test, with the file's
 * absolute path, the test's full name, its mode ("run", "skip", "only" or
 * "todo") and whether it is marked `fails`.
 */
export function testModesOf(testModules) {
  const tests = [];
  for (const testModule of testModules) {
    for (const test of testModule.children.allTests()) {
      tests.push({
        file: testModule.moduleId,
        name: test.fullName,
        mode: test.options.mode,
        fails: test.options.fails === true,
      });
    }
  }
  return { tests };
}

export default class TestModesReporter {
  /** `outputFile`: where to write, relative to the working directory. */
  constructor({ outputFile = OUTPUT_FILE } = {}) {
    this.outputFile = outputFile;
  }

  onTestRunEnd(testModules) {
    mkdirSync(dirname(this.outputFile), { recursive: true });
    writeFileSync(
      this.outputFile,
      `${JSON.stringify(testModesOf(testModules), null, 2)}\n`,
    );
  }
}
