import { EXPORT_FORMAT_VERSION, SIGNATURE_FOLDER } from "./assemble";

// LIESMICH.txt: what is in the ZIP, how data.json is built, and which data of
// other people is in it or left out (Art. 15(4) DSGVO). Plain text with CRLF
// line ends and a byte order mark, so it opens correctly in any editor.

const FORMATS = `Formate
-------
- Datumsangaben ("datum", "einfuehrungstag", "teilgenommenAm"): JJJJ-MM-TT.
- Zeitpunkte (Felder auf "...Am", "zeitpunkt", "gesperrtBis", "gueltigBis"):
  ISO 8601 in UTC, z. B. 2026-11-02T07:30:00.000Z (Ortszeit im Winter:
  +1 Stunde, im Sommer: +2 Stunden).
- Uhrzeiten ("beginn", "ende"): HH:MM, wie erfasst.
- Felder auf "...Bezeichnung" erklären den Code im Feld davor
  (z. B. art "WORK" = "Arbeitszeit").
- "id", "objektId", "ersetztEintrag" und IDs in "details" sind interne
  Kennungen der Anwendung. Kennungen anderer Personen sind nicht enthalten:
  In "details" steht an ihrer Stelle die Rolle ("Schulbegleiter" bzw.
  "Kind").
- Leere Werte stehen als null.`;

const PROTOCOL = `protokoll
  Einträge aus dem Änderungsprotokoll (Audit-Log): wer wann welchen
  Datensatz angelegt, geändert, gelöscht, bestätigt oder exportiert hat,
  und Anmeldungen. "aktion" ist der Code des Vorgangs (z. B. ENTRY_UPDATED =
  Eintrag geändert, SIGN_IN_SUCCEEDED = Anmeldung). "handelndePerson" gibt
  die Rolle der handelnden Person an, als Code ("rolle", z. B. OWNER) und
  mit Bezeichnung ("rolleBezeichnung", z. B. "Hauptadmin"); ist keine Rolle
  gespeichert, sind beide null. "details" enthält je Vorgang ausgewählte
  strukturierte Angaben (z. B. Datum, Uhrzeiten, Art, Zeitraum); Freitexte
  wie Notizen sind im Protokoll nie gespeichert. Die Rolle eines
  Benutzerkontos steht dort ebenfalls mit Code und Bezeichnung (z. B.
  "role" und "roleBezeichnung"). Kommt in diesen Angaben eine andere Person
  vor, steht dort ihre Rolle ("Schulbegleiter" bzw. "Kind"), nicht ihre
  Kennung.`;

const NOT_INCLUDED = `- Daten, die bereits gelöscht wurden und nicht mehr gespeichert sind.
- Technische Server-Protokolle und Datensicherungen.
- Die Informationen nach Art. 15 Abs. 1 DSGVO (Zwecke, Empfänger,
  Speicherdauer, Rechte usw.) erhalten Sie gesondert vom Verantwortlichen.`;

function notIncluded(...specific: string[]): string {
  return `Nicht enthalten
---------------
${[...specific, NOT_INCLUDED].join("\n")}`;
}

function header(subject: string, generatedAt: Date): string {
  return `DATENAUSKUNFT (Art. 15 und Art. 20 DSGVO)
=========================================

Betroffene Person: ${subject}
Erstellt am:       ${generatedAt.toISOString()} (UTC)
Formatversion:     ${EXPORT_FORMAT_VERSION}

Diese ZIP-Datei enthält eine maschinenlesbare Kopie der Daten, die in der
Anwendung zur Einsatzdokumentation der Schulbegleitung über die betroffene
Person gespeichert sind.`;
}

export function personReadme(generatedAt: Date): string {
  return toText(`${header("Mitarbeiterin / Mitarbeiter (Benutzerkonto bzw. Schulbegleiter-Profil)", generatedAt)}

Inhalt der ZIP-Datei
--------------------
LIESMICH.txt   Diese Beschreibung.
data.json      Alle Daten, maschinenlesbar (JSON, UTF-8).
${SIGNATURE_FOLDER}/     Die Unterschriften, die die Person selbst gezeichnet hat
               (PNG). Die Einträge und Anträge in data.json verweisen mit
               "unterschriftDatei" bzw. "entfernteUnterschriftDatei" auf
               diese Bilder.

${FORMATS}

Aufbau von data.json
--------------------
datenauskunft
  Angaben zu dieser Auskunft: Format, Version, Erstellungszeitpunkt.
uebersicht
  Anzahl der Datensätze je Bereich. "fehlendeUnterschriftDateien" zählt
  Unterschriften, die gespeichert sein sollten, aber nicht geladen werden
  konnten; bei diesen ist "unterschriftDatei" bzw.
  "entfernteUnterschriftDatei" null.
konto
  Benutzerkonto: Name, E-Mail, Rolle, ob die E-Mail bestätigt und die
  Zwei-Faktor-Anmeldung eingeschaltet ist, Sperre, angelegt und geändert am.
  "anmeldeverfahren": wie sich die Person anmeldet (credential = E-Mail und
  Passwort), seit wann. "zweiFaktorEinrichtung": Stand der
  Zwei-Faktor-Einrichtung (bestätigt, Zahl der Fehlversuche, gesperrt bis).
  Passwörter, Passwort-Hashes, Zwei-Faktor-Schlüssel und Sicherungscodes
  sind nicht enthalten. null, wenn es kein Benutzerkonto gibt.
aktiveSitzungen
  Derzeit gültige Anmeldungen: angelegt am, zuletzt aktualisiert, läuft ab
  am, IP-Adresse, Browser. Die Sitzungsschlüssel (Tokens) sind nicht
  enthalten.
abgelaufeneSitzungen
  Frühere Anmeldungen, die abgelaufen, aber noch gespeichert sind, mit
  denselben Angaben.
einladungen
  Einladungen, die an die E-Mail-Adresse der Person verschickt wurden:
  Name (bei offenen Einladungen als Admin oder Hauptadmin der Name, den die
  Verwaltung eingetragen hat; angenommene, ersetzte und widerrufene
  Einladungen speichern ihn nicht mehr, dann null), Rolle, verschickt am
  ("angelegtAm"), gültig bis, ob sie angenommen wurde. Der Schlüssel aus dem
  Einladungslink ist nicht enthalten.
schulbegleiterProfil
  Profil als Schulbegleiterin / Schulbegleiter: Status, Stunden pro Woche,
  Leos One, Outlook, ZV neu nach Bescheid mit Notiz, Einführungstag, Pool.
  null, wenn es kein Profil gibt.
einwilligungen
  Jede erteilte (erteilt: true) oder widerrufene (erteilt: false)
  Einwilligung mit Zeitpunkt, z. B. GOOGLE_MAPS (Laden der Karte).
eintraege
  Alle Einträge: Arbeitszeit (WORK), Indirekte Leistung (INDIRECT) und
  eigene Krankmeldungen (SICK), mit Kind bzw. Pool, Uhrzeiten und Notiz.
  Gelöschte Einträge sind enthalten und mit "geloescht": true markiert.
  Wurde ein Eintrag von der Verwaltung korrigiert, verweist der neue
  Eintrag mit "ersetztEintrag" auf den ursprünglichen.
  Hat die Verwaltung einen gelöschten, unterschriebenen Eintrag
  wiederhergestellt, ist er wieder nicht unterschrieben; die damals
  entfernte Unterschrift bleibt als Nachweis gespeichert
  ("unterschriftEntfernt": true). Hat die Person sie gezeichnet, steht das
  Bild unter "entfernteUnterschriftDatei", sonst ist dort null.
monatsberichte
  An die Lehrkraft übergebene Monate, mit Zeitpunkt der Übergabe und dem
  Namen der gegenzeichnenden Lehrkraft ("gegengezeichnetVon").
antraege
  Vertretungen und Indirekte Leistungen, die über den Namen des Kindes
  eingereicht wurden: der eingegebene Name ("kindEingabe"), das Kind, dem
  der Antrag zugeordnet wurde, Status und Unterschrift.
zuweisungen
  Zuweisungen zu Kindern, je Fassung: der Wochentag, ab wann sie gilt
  ("gueltigAb") und die Zeiten ("zeiten"). Eine Fassung gilt bis zur
  nächsten Fassung für dasselbe Kind und denselben Wochentag. Eine Fassung
  ohne Zeiten bedeutet: ab diesem Datum an diesem Wochentag nicht mehr
  zugewiesen. Eine Zeit ohne Beginn und Ende (null) bedeutet: der ganze
  Stundenplan des Kindes.
zuweisungTageweise
  Tage, an denen die Zuweisung für ein Kind nur an diesem Tag anders war,
  mit den Zeiten dieses Tages. Ohne Zeiten: an diesem Tag nicht
  eingeplant.
vertretungen
  Geplante Vertretungseinsätze für Kinder mit Datum und Uhrzeit, und wen
  die Person vertreten hat ("vertritt"). Ohne Uhrzeit (null): die ganze
  Zeit der vertretenen Person an diesem Tag. Selbst gemeldete
  Vertretungen stehen als Einträge unter "eintraege".
vertretenWorden
  Tage, an denen eine andere Schulbegleitung die Person bei einem Kind
  vertreten hat, mit Uhrzeit und Name der vertretenden Person
  ("vertretenDurch").
workshopTeilnahmen
  Besuchte Workshops mit Datum.
entfernteUnterschriftenUebertragenerEintraege
  Unterschriften der Person, die die Verwaltung beim Wiederherstellen von
  einem Eintrag entfernt hat, der danach einer anderen Person übertragen
  wurde: die Kennung des Eintrags ("eintragId") und das Bild. Der Eintrag
  selbst gehört nicht mehr zu den Daten der Person; im Protokoll stehen
  das Wiederherstellen (ENTRY_RESTORED) und die Übertragung
  (ENTRY_UPDATED).
${PROTOCOL}
  "bezug" gibt an, ob die Person selbst gehandelt hat (selbstHandelnd), ob
  der Vorgang ihre Daten betrifft (selbstBetroffen) oder ob ihre Einträge
  in einem Einsatznachweis für einen Kostenträger enthalten waren
  (inExportEnthalten; dann mit Zeitraum und Format).

Daten anderer Personen (Art. 15 Abs. 4 DSGVO)
---------------------------------------------
- Monatsberichte: Der Name der gegenzeichnenden Lehrkraft ist enthalten,
  ihre Unterschrift nicht. Die Unterschrift ist die Unterschrift der
  Lehrkraft, nicht die der betroffenen Person.
- Unterschriften: Enthalten sind nur Unterschriften, die die Person selbst
  gezeichnet hat (Einträge, Bestätigungen, Anträge). Dazu gehören die
  Unterschriften, die die Verwaltung beim Wiederherstellen eines Eintrags
  entfernt hat, solange der Eintrag der Person gehörte, auch wenn er
  danach einer anderen Person übertragen wurde. Wer eine solche
  Unterschrift gezeichnet hat, ergibt sich aus dem Protokoll des
  Wiederherstellens. Wurde ein Eintrag erst nach dem Wiederherstellen der
  Person übertragen, ist das Bild der früheren Unterschrift nicht
  enthalten ("entfernteUnterschriftDatei": null): Es ist die Unterschrift
  der Person, der der Eintrag damals gehörte.
- Kinder: Von den Kindern ist der Name enthalten, aber keine Kennung und
  nichts aus ihrem Datensatz. Vollständig enthalten sind die Notizen zu den
  Einträgen und Anträgen der Person und die Namen, die sie bei Anträgen
  eingegeben hat ("kindEingabe"). Sie können Angaben über Kinder
  enthalten.
- Vertretungen: Von anderen Schulbegleitungen ist nur der Name enthalten:
  wen die Person vertreten hat ("vertritt") und wer sie vertreten hat
  ("vertretenDurch").
- Notizen: Nicht jede Notiz stammt von der Person selbst. Die Verwaltung
  kann Notizen zu Einträgen eintragen oder ändern. Hat die Verwaltung der
  Person einen Eintrag einer anderen Schulbegleitung übertragen, steht
  dort deren Notiz.
- Protokoll: Hat eine andere Person gehandelt, ist nur deren Rolle
  angegeben, nicht ihr Name oder ihre Kennung. Kommt eine andere Person in
  den Angaben eines Vorgangs vor (z. B. die Schulbegleitung, der ein
  Eintrag übertragen wurde, oder das Kind), steht dort ebenfalls nur ihre
  Rolle. Hat die Person selbst Daten anderer Personen bearbeitet, sind nur
  Zeitpunkt, Vorgang und Art des Datensatzes angegeben, nicht dessen
  Inhalt.
- Anmeldungen: Bei Anmeldeversuchen und Anfragen zum Zurücksetzen des
  Passworts für dieses Konto sind IP-Adresse und Browser enthalten, auch
  bei fehlgeschlagenen Versuchen. Solche Versuche können auch von einer
  anderen Person stammen, die die E-Mail-Adresse eingegeben hat.

${notIncluded(
  `- Krankmeldungen für Kinder, die die Person eingetragen hat (Datum und
  Notiz). Sie stehen in der Auskunft über das Kind.`,
  `- Sitzungsschlüssel, Passwort-Hashes, Zwei-Faktor-Schlüssel,
  Sicherungscodes und Einmal-Codes, z. B. zum Zurücksetzen des Passworts.`,
  `- Unterschriftsbilder, auf die kein Eintrag und kein Antrag mehr
  verweist, z. B. die Unterschrift eines Antrags, den die Person
  zurückgezogen hat. Sie liegen noch im Dateispeicher und werden mit dem
  Schulbegleiter-Profil gelöscht.`,
  `- Bilder von beim Wiederherstellen entfernten Unterschriften, für die
  das Protokoll keinen Vorgang des Wiederherstellens enthält: Ohne ihn
  lässt sich nicht sicher sagen, wer sie gezeichnet hat. Bei Einträgen,
  die mit der Anwendung wiederhergestellt wurden, gibt es diesen Vorgang
  immer.`,
)}
`);
}

export function childReadme(generatedAt: Date): string {
  return toText(`${header("Kind", generatedAt)}

Inhalt der ZIP-Datei
--------------------
LIESMICH.txt   Diese Beschreibung.
data.json      Alle Daten, maschinenlesbar (JSON, UTF-8).

${FORMATS}

Aufbau von data.json
--------------------
datenauskunft
  Angaben zu dieser Auskunft: Format, Version, Erstellungszeitpunkt.
uebersicht
  Anzahl der Datensätze je Bereich.
kind
  Stammdaten und alle Felder des Datensatzes: Name, Schule, Kostenträger,
  Pool, Leos One, Bescheid, SB/IB, genehmigte direkte und indirekte
  Stunden pro Monat, Vor- und Nachviertelstunde, Ausflug/Schullandheim,
  Schweigepflichtsentbindung, Bemerkung, angelegt und geändert am.
stundenplan
  Stundenplan je Fassung: der Wochentag, ab wann sie gilt ("gueltigAb")
  und die Zeiten ("zeiten"). Eine Fassung gilt bis zur nächsten Fassung
  für denselben Wochentag; ohne Zeiten ist an diesem Wochentag kein
  Unterricht.
stundenplanTageweise
  Tage mit einem eigenen Stundenplan, mit den Zeiten dieses Tages. Ohne
  Zeiten: an diesem Tag kein Unterricht.
abwesenheiten
  Abwesenheits- und Krankmeldungen des Kindes mit Datum, Notiz und dem
  Namen der Person, die sie erfasst hat ("gemeldetVon").
zuweisungen
  Zugewiesene Schulbegleiterinnen und Schulbegleiter je Fassung: der
  Wochentag, ab wann sie gilt ("gueltigAb") und die Zeiten ("zeiten").
  Eine Fassung gilt bis zur nächsten Fassung derselben Person für
  denselben Wochentag; ohne Zeiten ist die Person ab diesem Datum an
  diesem Wochentag nicht mehr zugewiesen. Eine Zeit ohne Beginn und
  Ende (null) bedeutet: der ganze Stundenplan.
zuweisungTageweise
  Tage, an denen die Zuweisung einer Schulbegleitung nur an diesem Tag
  anders war, mit den Zeiten dieses Tages. Ohne Zeiten: an diesem Tag
  nicht eingeplant.
vertretungen
  Geplante Vertretungen mit Datum, Uhrzeit, Name der vertretenden Person
  und wen sie vertreten hat ("vertritt"). Ohne Uhrzeit (null): die ganze
  Zeit der vertretenen Person an diesem Tag.
eintraege
  Alle für das Kind erfassten Einträge: Datum, Uhrzeiten, Art (Arbeitszeit
  WORK oder Indirekte Leistung INDIRECT), Notiz und der Name der Person,
  die die Leistung erbracht hat ("erbrachtVon"). Gelöschte Einträge sind
  enthalten und mit "geloescht": true markiert. "unterschrieben" gibt an,
  ob die Schulbegleitung den Eintrag unterschrieben hat.
antraege
  Vertretungen und Indirekte Leistungen, die über den Namen des Kindes
  eingereicht und diesem Kind zugeordnet wurden, mit dem eingegebenen
  Namen ("kindEingabe"), Status und dem Namen der einreichenden Person.
${PROTOCOL}

Daten anderer Personen (Art. 15 Abs. 4 DSGVO)
---------------------------------------------
- Die Namen der Mitarbeitenden, die Leistungen erbracht, vertreten,
  Abwesenheiten erfasst oder Anträge eingereicht haben, sind enthalten,
  weil sie Teil des Leistungsnachweises sind.
- Ihre Unterschriften sind nicht enthalten: Eine Unterschrift ist die
  Unterschrift der Mitarbeiterin oder des Mitarbeiters, nicht die des
  Kindes.
- Protokoll: Wer gehandelt hat, ist nur mit der Rolle angegeben, nicht mit
  Name oder Kennung. Auch in den Angaben eines Vorgangs stehen andere
  Personen nur mit ihrer Rolle: "Schulbegleiter" statt ihrer Kennung,
  "Kind" für ein anderes Kind.
- Anträge, deren eingegebener Name keinem Kind zugeordnet wurde, sind nicht
  enthalten, weil sie nicht sicher diesem Kind zugeordnet werden können.

${notIncluded()}
`);
}

function toText(text: string): string {
  return `﻿${text.replace(/\r?\n/g, "\r\n")}`;
}
