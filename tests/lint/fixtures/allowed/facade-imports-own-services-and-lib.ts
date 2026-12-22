// lint-as: src/features/schools/facade.ts
// A facade calls its own services and helpers, src/lib (but not session
// context or the database client) and, until it moves into a feature service,
// src/lib/child-matching.ts.
import "server-only";
import * as services from "@/features/schools/services";
import * as schemas from "@/features/schools/schemas";
import * as serialize from "@/features/schools/serialize";
import * as utils from "@/lib/utils";
import * as actionResult from "@/lib/action-result";
import * as storage from "@/lib/storage";
import * as childMatching from "@/lib/child-matching";
import type { Prisma } from "@/generated/prisma/client";

export type { Prisma };
export {
  services,
  schemas,
  serialize,
  utils,
  actionResult,
  storage,
  childMatching,
};
