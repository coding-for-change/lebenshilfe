import {
  EMPTY_CHILD_FORM,
  BasicInfoStepSchema,
  AdministrationStepSchema,
  CreateChildSchema,
  approvedHoursError,
  parseApprovedHours,
  type ChildWizardErrors,
  type ChildWizardFormState,
  type CreateChildInput,
} from "../schemas";

type ZodIssueLike = { path: ReadonlyArray<PropertyKey>; message: string };

export function pickFirstError(
  issues: ReadonlyArray<ZodIssueLike>,
): ChildWizardErrors {
  const e: ChildWizardErrors = {};
  for (const issue of issues) {
    const root = issue.path[0];
    if (typeof root === "string" && root in EMPTY_CHILD_FORM) {
      (e as Record<string, string>)[root] = issue.message;
    }
  }
  return e;
}

export function validateWizardStep(
  current: number,
  form: ChildWizardFormState,
): ChildWizardErrors | null {
  if (current === 0) {
    const result = BasicInfoStepSchema.safeParse({
      firstName: form.firstName,
      lastName: form.lastName,
    });
    if (!result.success) return pickFirstError(result.error.issues);
  }
  if (current === 1) {
    // Hours the form can't read are refused under their field (#577), and
    // never read as "no hours".
    const hoursErrors: ChildWizardErrors = {};
    for (const field of [
      "approvedDirectHours",
      "approvedIndirectHours",
    ] as const) {
      const error = approvedHoursError(field, form[field]);
      if (error !== undefined) hoursErrors[field] = error;
    }
    if (Object.keys(hoursErrors).length > 0) return hoursErrors;
    const result = AdministrationStepSchema.safeParse({
      leosOne: form.leosOne,
      bescheid: form.bescheid || null,
      sbIb: form.sbIb || null,
      approvedDirectHours: parseApprovedHours(form.approvedDirectHours),
      approvedIndirectHours: parseApprovedHours(form.approvedIndirectHours),
      vorviertelstunde: form.vorviertelstunde,
      nachviertelstunde: form.nachviertelstunde,
      ausflugSchullandheim: form.ausflugSchullandheim,
      schweigepflichtsentbindung: form.schweigepflichtsentbindung,
      bemerkung: form.bemerkung || null,
      kostentraegerId: form.kostentraegerId,
    });
    if (!result.success) return pickFirstError(result.error.issues);
  }
  return null;
}

/**
 * The new child as the wizard sends it, or the first step with an error and
 * its errors. Every step is checked again before the save, so approved hours
 * the form can't read are never sent as "no hours" (#577).
 */
export function wizardInput(
  form: ChildWizardFormState,
): { input: CreateChildInput } | { step: number; errors: ChildWizardErrors } {
  for (const step of [0, 1]) {
    const errors = validateWizardStep(step, form);
    if (errors) return { step, errors };
  }
  const input: CreateChildInput = {
    firstName: form.firstName.trim(),
    lastName: form.lastName.trim(),
    leosOne: form.leosOne,
    bescheid: form.bescheid.trim() || null,
    sbIb: form.sbIb.trim() || null,
    approvedDirectHours: parseApprovedHours(form.approvedDirectHours) ?? null,
    approvedIndirectHours:
      parseApprovedHours(form.approvedIndirectHours) ?? null,
    vorviertelstunde: form.vorviertelstunde,
    nachviertelstunde: form.nachviertelstunde,
    ausflugSchullandheim: form.ausflugSchullandheim,
    schweigepflichtsentbindung: form.schweigepflichtsentbindung,
    bemerkung: form.bemerkung.trim() || null,
    kostentraegerId: form.kostentraegerId,
    schoolId: form.schoolId,
  };
  const parse = CreateChildSchema.safeParse(input);
  if (!parse.success) {
    const root = parse.error.issues[0]?.path[0];
    return {
      step: STEP_0_FIELDS.includes(root) ? 0 : 1,
      errors: pickFirstError(parse.error.issues),
    };
  }
  return { input };
}

/** The fields of the first step, Stammdaten: the names and the school. */
const STEP_0_FIELDS: ReadonlyArray<PropertyKey | undefined> = [
  "firstName",
  "lastName",
  "schoolId",
];
