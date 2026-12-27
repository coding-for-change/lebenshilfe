import { requireAdmin } from "@/lib/auth-guards";
import { setting } from "@/lib/settings";
import { notFound } from "next/navigation";

export default async function BeispielPage() {
  await requireAdmin();

  if (!setting("feature.beispiel")) notFound();

  return (
    <main>
      <h1>Beispiel-Features</h1>
    </main>
  );
}
