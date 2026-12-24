"use client";

import { Button } from "@/components/ui/button";
import { signOutOfApp } from "@/lib/sign-out";
import { useRouter } from "next/navigation";

export function LogoutButton() {
  const router = useRouter();

  return (
    <Button
      variant="outline"
      className="text-muted-foreground"
      onClick={() => signOutOfApp(router)}
    >
      Abmelden
    </Button>
  );
}
