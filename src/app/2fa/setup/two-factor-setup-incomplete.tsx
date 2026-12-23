import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

type Props = {
  /** A Hauptadmin's account: only another Hauptadmin can reset its 2FA. */
  ownerAccount: boolean;
};

/**
 * The set-up of an account whose 2FA is on, but whose stored set-up is gone
 * or can't be read (ownTwoFactorSetup: `incomplete`). There are no codes to
 * show, and only a reset in the Benutzerverwaltung clears it.
 */
export function TwoFactorSetupIncomplete({ ownerAccount }: Props) {
  const resetBy = ownerAccount ? "einen anderen Hauptadmin" : "einen Admin";
  return (
    <Card className="border-border/60 shadow-xl">
      <CardHeader className="gap-2 text-center">
        <CardTitle className="text-2xl font-semibold tracking-tight">
          Zwei-Faktor-Authentifizierung einrichten
        </CardTitle>
        <CardDescription className="text-sm">
          Ihre Zwei-Faktor-Einrichtung ist unvollständig. Bitten Sie {resetBy},
          in der Benutzerverwaltung bei Ihrem Konto „2FA zurücksetzen“ zu
          wählen. Danach laden Sie diese Seite neu und richten die
          Zwei-Faktor-Authentifizierung neu ein.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}
