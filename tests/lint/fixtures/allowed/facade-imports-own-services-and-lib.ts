// lint-as: src/features/schools/facade.ts
import * as services from "@/features/schools/services";
import * as schemas from "@/features/schools/schemas";
import * as serialize from "@/features/schools/serialize";
import * as utils from "@/lib/utils";
import * as actionResult from "@/lib/action-result";
import type { Prisma } from "@/generated/prisma";

export type { Prisma };
export { services, schemas, serialize, utils, actionResult };
