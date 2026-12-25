import type { ReactNode } from "react";
import { requireAdmin } from "@/lib/auth-guards";
import { BrowserPrefsProvider } from "@/lib/browser-prefs";
import { AdminShell } from "./_components/admin-shell";

export default async function AdminLayout({
  children,
}: {
  children: ReactNode;
}) {
  const adminUser = await requireAdmin();

  return (
    <BrowserPrefsProvider userId={adminUser.id}>
      <AdminShell
        currentUser={{
          id: adminUser.id,
          name: adminUser.name,
          email: adminUser.email,
        }}
      >
        {children}
      </AdminShell>
    </BrowserPrefsProvider>
  );
}
