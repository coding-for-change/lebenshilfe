// lint-as: src/features/schools/actions/create.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: must be named facade.ts, actions.ts and services/**
"use server";

import { prisma } from "@/lib/prisma";

export { prisma };
