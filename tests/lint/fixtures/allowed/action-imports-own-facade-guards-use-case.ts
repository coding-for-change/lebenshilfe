// lint-as: src/features/schools/actions.ts
"use server";

import * as facade from "@/features/schools/facade";
import * as schemas from "@/features/schools/schemas";
import * as authGuards from "@/lib/auth-guards";
import * as serverAction from "@/lib/server-action";
import * as useCase from "@/use-cases/create-school-assistant";

export { facade, schemas, authGuards, serverAction, useCase };
