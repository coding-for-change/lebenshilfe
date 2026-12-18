// lint-as: src/use-cases/zz-lint-fixture.ts
// Use cases call facades (directly or through an index), other use cases,
// auth guards and feature schemas.
import * as usersFacade from "@/features/users/facade";
import * as invitationsFacade from "@/features/invitations/facade";
import * as vertretung from "@/features/vertretung-requests";
import * as timesheetSchemas from "@/features/timesheet/schemas";
import * as otherUseCase from "@/use-cases/create-timesheet-event";
import * as authGuards from "@/lib/auth-guards";
import { Role } from "@/generated/prisma";

export {
  usersFacade,
  invitationsFacade,
  vertretung,
  timesheetSchemas,
  otherUseCase,
  authGuards,
  Role,
};
