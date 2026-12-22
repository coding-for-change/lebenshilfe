// Which files count for coverage, in one place. vitest.config.mts reports
// coverage for exactly these files, and scripts/check-changed-coverage.mjs
// checks the changed lines of exactly these files, so the two cannot drift.
//
// Globs are relative to the repository root, in picomatch syntax with
// dotfiles matched (the way Vitest's coverage provider reads them).

// Only code: other files under src/ (CSS, images) have no coverage.
const CODE = "{ts,tsx,mts,cts,js,jsx,mjs,cjs}";

export const coverageInclude = [
  `src/**/*.${CODE}`,
  `scripts/**/*.${CODE}`,
  `.claude/hooks/**/*.${CODE}`,
];

export const coverageExclude = [
  // The generated Prisma client.
  "src/generated/**",
  // Type declarations hold no code that runs.
  "**/*.d.{ts,mts,cts}",
  // Tests.
  "**/*.test.*",
  // Next.js route files. They are thin (they render feature components), and
  // scripts/check-admin-page-guards.mjs checks that admin pages guard
  // themselves.
  "src/app/**/{page,layout,loading,error,not-found,template,default}.tsx",
];
