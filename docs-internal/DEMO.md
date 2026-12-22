# Demo-Instanz (Lebenshilfe Demo-Anwendung)

Eine eigene Instanz der App: gleiche Codebasis wie die Produktion, anderes
Branding, eigene Datenbank. Sie läuft **ohne Seed und ohne Beispieldaten**: was
in ihr steht, haben Menschen über die App eingegeben. Die Adresse steht in
infra-v2 (Rolle `lebenshilfe_demo`), nicht hier.

## Warum kein eigenes Repo

Ein Fork würde ab dem ersten Tag auseinanderlaufen — jeder Bugfix müsste zweimal
gepflegt werden. Stattdessen trägt eine Codebasis mehrere Mandanten:

| Was            | Wo                                             |
| -------------- | ---------------------------------------------- |
| Branding       | `src/lib/branding.ts` — ein Preset pro Instanz |
| Welches Preset | Build-Argument `NEXT_PUBLIC_ORG`               |
| Deployment     | `.github/workflows/deploy-demo.yml`            |

Eine weitere Lebenshilfe kostet damit: ein Preset, ein Logo in `public/`, ein
Workflow. Keine Codeänderung an der App selbst.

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

Bei jedem Containerstart, also bei jedem Deploy und jedem Neustart, laufen die
Migrationen (`prisma migrate deploy`), dann der Platzhalter
`scripts/seed-demo.ts` (er schreibt nichts, siehe unten), dann startet der
Server. Kein Schritt legt Daten an, ändert sie oder löscht sie: Konten, Kinder,
Einträge, alles bleibt genau so, wie es ist. Nur Migrationen ändern das Schema,
wie in der Produktion.

Es gibt kein Zurücksetzen: weder einen Schalter in der App noch einen Schritt im
Start, der die Datenbank leert oder neu füllt. Konten entstehen nur über die Einladung
eines Admins der Instanz (*Benutzerverwaltung → Einladen*). Admin- und
Leitungskonten brauchen 2FA (`src/lib/auth-guards.ts`).

Der Beispieldatensatz der früheren Demo liegt nur noch auf anderen Branches
(`demo-seed-pools`, `demo-infra-v2`), nicht auf dem Demo-Branch.

## Der Platzhalter `scripts/seed-demo.ts`

Der Startbefehl der Demo in infra-v2 ruft noch einen Seed-Schritt auf:

```sh
npx prisma migrate deploy && ALLOW_DEMO_SEED=true RATE_LIMIT_ENABLED=false npx -y tsx scripts/seed-demo.ts && exec node server.js
```

Damit dieser Befehl weiter funktioniert, gibt es `scripts/seed-demo.ts` noch,
aber nur als Platzhalter: Er öffnet keine Verbindung zur Datenbank, schreibt
nichts, schreibt die eine Zeile
`No demo seed on this instance; the start continues.` ins Log und endet mit
Code 0, damit der Server startet. Das gilt für jede Datenbank, auch eine leere.
`tests/db/seed.test.ts` prüft das.

**Für das Infra-Team:** Den Seed-Schritt aus dem Startbefehl der Rolle
`lebenshilfe_demo` entfernen, sodass er lautet:

```sh
npx prisma migrate deploy && exec node server.js
```

Die Variablen `ALLOW_DEMO_SEED` und `RATE_LIMIT_ENABLED=false` gelten nur für
diesen Schritt und fallen mit ihm weg; der Server bleibt unverändert. Ein
`DEMO_ACCOUNT_PASSWORD` in der Umgebung oder im Vault der Demo wird nicht mehr
gelesen und kann weg. Danach in diesem Repo `scripts/seed-demo.ts`, seinen Test in
`tests/db/seed.test.ts` und diesen Abschnitt löschen.

## Was hier nicht hingehört

- **Produktions-Secrets und Passwörter.** Siehe oben.
- **Echte Daten,** solange nicht ausdrücklich anders entschieden: Bisher galt,
  dass in der Demo keine echten Kinder, Familien oder Beschäftigten stehen.
  Dass sie jetzt als echte Instanz dient, ändert diese Regel nicht von selbst
  (Gesundheitsdaten von Minderjährigen, Art. 9 DSGVO).

Die Demo ist öffentlich erreichbar. Deshalb `robots.txt: Disallow` und
`noindex` (siehe `src/app/robots.ts`).
