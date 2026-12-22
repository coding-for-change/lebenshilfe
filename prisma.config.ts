import { defineConfig } from "prisma/config";

// Configuration of the Prisma CLI (prisma generate, prisma migrate ...). The
// app connects through the driver adapter in src/lib/prisma.ts instead.
//
// The CLI does not read .env files: pass DATABASE_URL in the environment, as
// the npm scripts do (`dotenv -e .env -- prisma ...`), CI and the Docker image
// too. It is read with process.env rather than Prisma's env() helper, which
// throws when the variable is missing: `prisma generate` needs no database
// and runs without one (CI, the Docker build).
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env.DATABASE_URL,
  },
});
