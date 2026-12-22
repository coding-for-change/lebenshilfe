"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

// Better Auth's error codes for the second step, in words for the person at
// the login. A lockout must not read as "wrong code": the code may well be
// right, and the person needs to know to wait or to ask an admin.
function verifyErrorMessage(
  error: { code?: string; status?: number },
  mode: "totp" | "backup",
): string {
  if (error.code === "ACCOUNT_TEMPORARILY_LOCKED") {
    return "Nach zu vielen falschen Codes ist die Anmeldung für 15 Minuten gesperrt. Ein Admin kann die Sperre in der Benutzerverwaltung vorzeitig aufheben.";
  }
  if (
    error.code === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE" ||
    error.code === "INVALID_TWO_FACTOR_COOKIE"
  ) {
    return "Zu viele Versuche oder die Anmeldung ist abgelaufen. Bitte melden Sie sich erneut mit E-Mail und Passwort an.";
  }
  if (error.status === 429) {
    return "Zu viele Versuche in kurzer Zeit. Bitte warten Sie einen Moment und versuchen Sie es dann erneut.";
  }
  return mode === "backup"
    ? "Dieser Wiederherstellungscode ist ungültig oder wurde bereits verwendet."
    : "Der Code ist ungültig oder abgelaufen. Bitte versuchen Sie es erneut.";
}

export function TwoFactorVerify() {
  const router = useRouter();
  const [mode, setMode] = useState<"totp" | "backup">("totp");
  const [code, setCode] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStatus("loading");
    setErrorMsg("");

    const result =
      mode === "totp"
        ? await authClient.twoFactor.verifyTotp({ code })
        : await authClient.twoFactor.verifyBackupCode({ code });

    if (result.error) {
      setErrorMsg(verifyErrorMessage(result.error, mode));
      setStatus("error");
      return;
    }

    // Full session is now established — let the home route send admins to /admin.
    router.push("/");
    router.refresh();
  }

  function switchMode(next: "totp" | "backup") {
    setMode(next);
    setCode("");
    setStatus("idle");
    setErrorMsg("");
  }

  return (
    <Card className="border-border/60 shadow-xl">
      <CardHeader className="gap-2 text-center">
        <CardTitle className="text-2xl font-semibold tracking-tight">
          Bestätigung in zwei Schritten
        </CardTitle>
        <CardDescription className="text-sm">
          {mode === "totp"
            ? "Geben Sie den 6-stelligen Code aus Ihrer Authenticator-App ein."
            : "Geben Sie einen Ihrer Wiederherstellungscodes ein."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit}>
          <FieldGroup className="gap-6">
            <Field>
              <FieldLabel htmlFor="code">
                {mode === "totp" ? "Code" : "Wiederherstellungscode"}
              </FieldLabel>
              <Input
                id="code"
                inputMode={mode === "totp" ? "numeric" : "text"}
                autoComplete="one-time-code"
                autoFocus
                required
                value={code}
                onChange={(e) => setCode(e.target.value.trim())}
                disabled={status === "loading"}
                className="h-11 text-center tracking-widest"
                placeholder={mode === "totp" ? "123456" : "XXXXXXXXXX"}
                maxLength={mode === "totp" ? 6 : 20}
              />
            </Field>
            {status === "error" && (
              <p className="-mt-2 text-center text-sm text-destructive">
                {errorMsg}
              </p>
            )}
            <Field>
              <Button
                type="submit"
                className="h-11 w-full text-base font-medium"
                disabled={status === "loading"}
              >
                {status === "loading" ? "Wird geprüft…" : "Bestätigen"}
              </Button>
            </Field>
          </FieldGroup>
        </form>
        <button
          type="button"
          onClick={() => switchMode(mode === "totp" ? "backup" : "totp")}
          className="mt-4 w-full text-center text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          {mode === "totp"
            ? "Authenticator nicht zur Hand? Wiederherstellungscode verwenden"
            : "Zurück zum Authenticator-Code"}
        </button>
      </CardContent>
    </Card>
  );
}
