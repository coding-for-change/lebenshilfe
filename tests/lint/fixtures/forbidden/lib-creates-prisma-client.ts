// lint-as: src/lib/zz-lint-fixture.ts
// expect: no-restricted-imports
// message: Only src/lib/prisma.ts may use PrismaClient
// The only check against a second database client in src/lib, which a page
// could import. A relative path is caught too.
// @ts-expect-error -- resolves only at the lint-as path.
import { PrismaClient } from "../generated/prisma/client";

export const db = new PrismaClient();
