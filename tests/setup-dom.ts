import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Runs before every component test (the "dom" project in vitest.config.mts),
// after tests/setup.ts. New here, not from a feature PR.
// - jest-dom adds DOM matchers such as toBeInTheDocument().
// - Testing Library unmounts rendered components only on its own when test
//   globals are on; they are off, so clean up after each test.
afterEach(() => {
  cleanup();
});
