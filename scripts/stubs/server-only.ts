// Stand-in for the `server-only` package in the tsx scripts (seed.ts and
// friends). tsconfig.scripts.json maps `server-only` here.
//
// Server code in src/lib and src/features starts with `import "server-only"`,
// so that `next build` fails when browser code imports it. The package throws
// on import unless the `react-server` export condition is set, and plain Node
// never sets it. Setting the condition for the scripts instead would load
// React's server build, where react-dom/server (email rendering) refuses to
// run. This empty module lets the scripts import server code; the Next.js build
// never reads tsconfig.scripts.json, so the guard there is unchanged.
export {};
