// Stand-in for the `server-only` package in tests (vitest.config.mts aliases
// it here).
//
// Facades, feature services and src/lib/prisma.ts start with
// `import "server-only"`, so that `next build` fails when browser code imports
// them. The package's default export condition throws on import by design;
// only its `react-server` condition is empty, and plain Node does not set that
// condition. This empty module lets tests import server code as before.
export {};
