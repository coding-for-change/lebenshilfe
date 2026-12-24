import { redirect } from "next/navigation";
import Image from "next/image";

import { ownTwoFactorSetup } from "@/lib/two-factor-setup";
import { TwoFactorSetup } from "./two-factor-setup";
import { TwoFactorSetupIncomplete } from "./two-factor-setup-incomplete";
import { branding } from "@/lib/branding";

// The backup codes are read for each request and never cached.
export const dynamic = "force-dynamic";

export default async function TwoFactorSetupPage() {
  // The set-up is finished once the user confirmed that they saved the
  // backup codes (decided 2026-12-23). Until then this page shows the same
  // codes again, whenever it loads: a reload, a new sign-in, or AutoRefresh
  // while it is open. requireAdmin() and requireOwner() send admins here
  // until then. A set-up whose codes can't be read says how an admin resets
  // it.
  const setup = await ownTwoFactorSetup();
  if (setup.step === "done") redirect("/");

  return (
    <div className="relative flex min-h-svh flex-col items-center justify-center p-6 md:p-10">
      <div
        aria-hidden
        className="absolute inset-0 -z-10 bg-cover bg-center"
        style={{ backgroundImage: "url('/login.webp')" }}
      />
      <div
        aria-hidden
        className="absolute inset-0 -z-10 bg-black/30"
      />

      <div className="flex w-full max-w-md flex-col gap-8">
        <div className="flex justify-center">
          <Image
            src={branding.logo.src}
            alt={branding.name}
            width={branding.logo.width}
            height={branding.logo.height}
            priority
            className="h-14 w-auto drop-shadow-lg"
          />
        </div>
        {setup.step === "incomplete" ? (
          <TwoFactorSetupIncomplete ownerAccount={setup.ownerAccount} />
        ) : (
          <TwoFactorSetup
            backupCodes={
              setup.step === "confirm" ? setup.backupCodes : undefined
            }
          />
        )}
      </div>
    </div>
  );
}
