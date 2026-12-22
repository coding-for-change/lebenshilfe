# Demo-Instanz (Lebenshilfe Demo-Anwendung)

Öffentliche Schau-Umgebung. Gleiche Codebasis wie die Produktion, anderes
Branding, erfundene Beispieldaten. Die Adresse steht in infra-v2 (Rolle
`lebenshilfe_demo`), nicht hier.

## Warum kein eigenes Repo

Ein Fork würde ab dem ersten Tag auseinanderlaufen — jeder Bugfix müsste zweimal
gepflegt werden. Stattdessen trägt eine Codebasis mehrere Mandanten:

| Was               | Wo                                              |
| ----------------- | ----------------------------------------------- |
| Branding          | `src/lib/branding.ts` — ein Preset pro Instanz   |
| Welches Preset    | Build-Argument `NEXT_PUBLIC_ORG`                 |
| Daten             | `scripts/seed/dataset-*.ts`                      |
| Einfügelogik      | `scripts/seed/engine.ts` (für alle dieselbe)     |
| Demo-Seed         | `scripts/seed-demo.ts`, `scripts/seed/demo.ts`   |
| Deployment        | `.github/workflows/deploy-demo.yml`              |

Eine weitere Lebenshilfe kostet damit: ein Preset, ein Logo in `public/`,
optional ein Datensatz, ein Workflow. Keine Codeänderung an der App selbst.

> `NEXT_PUBLIC_ORG` muss beim **Build** gesetzt sein. `NEXT_PUBLIC_*`-Werte
> werden in das Client-Bundle einkompiliert; nur zur Laufzeit gesetzt, bliebe
> die Oberfläche beim Branding desjenigen, der das Image gebaut hat.

## Betrieb

Die Demo läuft auf infra-v2 (Rolle `lebenshilfe_demo` im Repo `infra-v2`), getrennt von
der Produktion in allem:

- eigene MySQL-Datenbank `lebenshilfe_demo` auf dem Datenbank-Host
- eigener S3-Container (RustFS) für die Unterschriften, erreichbar nur über das
  Docker-Netz der Demo. Die Produktion schreibt in einen R2-Bucket.
- eigene Secrets (Auth, Server-Actions-Schlüssel) im Vault von infra-v2
- Blue/Green hinter Caddy wie die anderen Apps

Die Compose-Datei ist ein Template in infra-v2, nicht mehr hier im Repo. Ein
hier erzeugtes Session-Cookie oder TOTP-Secret ist gegen die echte App nicht
gültig, weil die Demo eigene Schlüssel hat.

## Deployen

Jeder Push auf den Demo-Branch (`claude/lebenshilfe-hamburg-demo-8f5538`)
deployt die Demo (`.github/workflows/deploy-demo.yml`): Image
`lebenshilfe-demo` bauen, in die Registry von infra-v2 pushen, dann den Deploy in
infra-v2 starten (`deploy-dispatch.yml`, App `lebenshilfe_demo`). Die Demo lebt
nur auf diesem Branch — `main` deployt die Produktion, und GitHub bietet *Run
workflow* nur für Workflows an, die auf dem Default-Branch liegen. Fixes aus
`main` kommen so in die Demo: `main` in den Demo-Branch mergen, pushen.

Build-Argumente kommen aus `.config/secrets.yml` (Repo-Secret
`ANSIBLE_VAULT_PASSWORD`): `DEMO_SERVER_ACTIONS_ENCRYPTION_KEY` (muss gleich dem
Wert im Vault von infra-v2 sein) und `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`. Alle
Laufzeit-Secrets liegen in infra-v2.

## Daten bleiben erhalten

Der Startbefehl in infra-v2 führt bei jedem Containerstart, also bei jedem Deploy
und jedem Neustart, erst `prisma migrate deploy` aus, dann
`ALLOW_DEMO_SEED=true … npx -y tsx scripts/seed-demo.ts`, dann den Server.

Der Seed schreibt **nur in eine vollständig leere Datenbank**. Sobald irgendeine
Tabelle der App eine Zeile hat (alle Tabellen außer `_prisma_migrations`; die
Liste kommt aus der Datenbank selbst), ändert er nichts, schreibt
`Demo database already has data; seed skipped.` ins Log und endet mit Code 0,
damit der Server startet. Deploys und Neustarts lassen die Daten der Demo also
genau so, wie sie sind: Konten, Kinder, Einträge, alles. Nur Migrationen ändern
das Schema.

Es gibt keinen Schalter, der eine Datenbank mit Daten löscht oder zurücksetzt.

## Konten

Die Beispielkonten des Seeds (Leitung, Koordination, Schulbegleitungen) wurden am
2026-12-22 in der laufenden Demo gelöscht; ihre Zugangsdaten gelten nicht mehr.
Wer die Demo zeigen will, wird von einem Admin der Demo eingeladen
(*Benutzerverwaltung → Einladen*). Die Mail geht über Resend von
`info@codingforchange.com` raus.

Ein neuer Seed legt die Beispielkonten wieder an, mit dem Passwort aus dem Secret
`DEMO_ACCOUNT_PASSWORD` (siehe unten). Das Passwort steht nirgends im Repo und
nicht im Log; der Seed schreibt nur die E-Mail-Adressen der Konten ins Log.

**Admin- und Leitungskonten brauchen 2FA** (`src/lib/auth-guards.ts`). Beim
ersten Login führt die App durch die Einrichtung mit einer Authenticator-App.

## Demo neu aufsetzen

Nur bewusst und nur durch die Infrastruktur, nie durch einen Deploy:

1. Die Datenbank `lebenshilfe_demo` vollständig leeren (alle Tabellen der App;
   die Migrationshistorie darf bleiben). Danach gehen alle Daten der Demo
   verloren, auch die eingeladener Personen.
2. `DEMO_ACCOUNT_PASSWORD` in die Umgebung des Demo-Containers setzen (Vault von
   infra-v2), 12 bis 128 Zeichen wie jedes Passwort der App.
3. Deployen oder den Container neu starten. Der Seed füllt die leere Datenbank.

Zwischen Schritt 1 und 3 darf nichts in die Datenbank schreiben. Schon ein
fehlgeschlagener Login auf der noch laufenden Demo (ein Zähler des
Rate-Limits, ein Eintrag im Audit-Log) macht sie wieder „nicht leer“, und der
Seed überspringt sie. Am sichersten die Demo dafür stoppen.

Fehlt das Passwort oder ist es zu kurz oder zu lang, verweigert der Seed eine
leere Datenbank mit einer klaren Meldung, schreibt nichts, und der Container
startet nicht. Bricht der Seed mittendrin ab (etwa weil der Passwort-Check von
Better Auth das Passwort als geleakt ablehnt), ist die Datenbank nicht mehr
leer: Vor dem nächsten Versuch wieder Schritt 1, sonst überspringt der nächste
Start den Seed und die Demo bleibt halb gefüllt.

Ohne `ALLOW_DEMO_SEED=true` verweigert der Seed immer, damit eine leere
Datenbank einer echten Instanz nie die Demo-Konten bekommt.

## Was hier nicht hingehört

- **Echte Daten.** Kein echtes Kind, keine echte Familie, keine echten
  Beschäftigten. Der Datensatz ist vollständig erfunden.
- **Echte Maildomains.** Alle Demo-Konten liegen unter
  `demo.codingforchange.com`, einer Domain, die uns gehört. Die Instanz läuft mit
  einem echten Resend-Key; eine Adresse `@lebenshilfe.de` würde Post an die
  Bundesvereinigung schicken.
- **Produktions-Secrets und Passwörter.** Siehe oben.

Die Demo ist öffentlich erreichbar. Deshalb `robots.txt: Disallow` und
`noindex` (siehe `src/app/robots.ts`), und deshalb nur erfundene Daten.
