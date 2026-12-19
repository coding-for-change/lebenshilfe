// lint-as: src/features/schools/facade.ts
// expect: boundaries/dependencies
// message: stay free of request context
// no-restricted-imports does not see a dynamic import(); boundaries does.
export async function revalidateSchools() {
  const { revalidatePath } = await import("next/cache");
  revalidatePath("/admin/schools");
}
