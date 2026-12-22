import { defineConfig } from "prisma/config";
import { connectionSettings } from "./src/lib/database-url";

// Configuration of the Prisma CLI (prisma generate, prisma migrate ...). The
// app connects through the driver adapter in src/lib/prisma.ts instead.
//
// The CLI does not read .env files: pass DATABASE_URL in the environment, as
// the npm scripts do (`dotenv -e .env -- prisma ...`), CI and the Docker image
// too. The URL is read directly, not with Prisma's env() helper, which throws
// when the variable is missing: `prisma generate` needs no database and runs
// without one (CI, the Docker build).
const url = process.env.DATABASE_URL;

// The app's own check of the URL. The CLI still reads Prisma 6's parameters
// (connection_limit, ...), which the app refuses: without this, the Docker
// image's start command (`prisma migrate deploy && node server.js`) would
// apply the migrations and start a server whose every request fails. With
// it, the migrations stop with the app's message, before the server starts.
if (url) {
  connectionSettings(url);
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url,
  },
});
