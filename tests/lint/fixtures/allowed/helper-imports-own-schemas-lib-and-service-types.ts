// lint-as: src/features/schools/zz-lint-fixture.ts
// A helper (serialize.ts, format.ts, render/*) uses its own feature's
// schemas, other helpers, src/lib and enums, and the TYPES of its services:
// type-only imports are erased at build time.
import type { SchoolWithRelations } from "@/features/schools/services";
import * as schemas from "@/features/schools/schemas";
import * as serialize from "@/features/schools/serialize";
import * as utils from "@/lib/utils";
import * as dates from "@/lib/dates";
import { Role } from "@/generated/prisma/browser";

export type { SchoolWithRelations };
export { schemas, serialize, utils, dates, Role };
