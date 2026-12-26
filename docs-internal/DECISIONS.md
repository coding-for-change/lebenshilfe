# Decision log

The product and engineering decisions for this app, in one place, so that anyone can answer "what did we decide about X?" without reading the code.

Read the entries for the area you are about to change before you change its behaviour. When a decision is made, add an entry.

## 1. How to use this file

- **Finding a topic.** Search for its word, in German where the app uses German ("auffüllen", "Handlungsbedarf", "Vertretung"), or for the issue or pull request number.
- **One entry per decision.** Each entry has a short title and four lines:
  - **Date:** when it was decided, as `YYYY-MM-DD` (`YYYY-MM` where only the month is known).
  - **Decision:** what was decided, in plain words.
  - **Why:** the reason, in one line.
  - **Status:** "Built in #PR", "Planned in #issue", "Kept as is" (today's behaviour stays), "Open" (not decided yet) or "Proposed" (suggested, awaiting the developer's decision), with links.
- **Planned** means the code does not do it yet. Check the linked issue before relying on it.
- **"To confirm"** marks a detail the written sources don't settle. Ask the developer before relying on it.
- **Adding an entry.** Put it in the right section, and link the issue or pull request where the decision was made.
- **Changing a decision.** Update the entry and its date, and say in one line what it replaced ("Changed 2026-12-19: was …").
- **Not in this file.** This repository is public. No security findings or their details, no names of partner organisations, no personal data and no live URL.
- **Rules that already live elsewhere** are linked, not copied: [AGENTS.md] for agents and CI, [ARCHITECTURE.md] for the layers.

## 2. Billing and export

The Kostenträger export ("Einsatznachweis") bills a child's hours to its cost bearer; the pool export bills pool work.

### Only signed entries are billed

- **Date:** 2026-11-23
- **Decision:** The child and pool exports bill only entries the Schulbegleiter has signed. An entry an admin created or corrected stays unsigned until the Schulbegleiter confirms it ("Änderungen bestätigen"). The export dialog lists the unsigned entries of the period first.
- **Why:** An admin's change is billed only once the Schulbegleiter has confirmed it.
- **Status:** Built in [#341].

### "Auffüllen" is off by default

- **Date:** 2026-12-18
- **Decision:** "Auffüllen" tops up a child's indirect hours to the approved hours. In the export dialog it starts switched off; the admin can switch it on.
- **Why:** Topping up bills hours nobody recorded, so it should be the admin's conscious choice.
- **Status:** Built in [#476].

### "Auffüllen" splits shares in hundredths

- **Date:** 2026-12-21 (first decided 2026-12-18)
- **Decision:** In the "Pro Schulbegleiter" export, the top-up is split between the Schulbegleiter in whole hundredths of an hour, by the largest remainder method: each gets the whole hundredths of their exact share, and the hundredths left over go one each to the largest remainders. Equal remainders go by the sheet order (name, then account id). So, but for the rare case below, the shares the sheets print add up exactly to what the combined export prints: 10 h between three is 3,34 + 3,33 + 3,33, and 2 : 3 : 4 is 2,22 + 3,33 + 4,45. The weights stay as they were (logged indirect hours, else direct hours, else equal shares). When the approved hours are no more than what was logged, nothing is topped up and each sheet bills what its Schulbegleiter logged. Nobody bills less than they logged. A rare consequence of this simple rule, which gives the hundredths left over by remainder only: a share can round down below what its Schulbegleiter logged (only when that person's part of the top-up is under a hundredth of an hour). That sheet then prints and bills what was logged instead, so the sheets can bill up to 0,01 h per such person more than the combined export, and with four or more sheets their printed values can add up to 0,01 more (for example 22,58 against 22,57). Changed 2026-12-21: was exact shares with no rounding, which printed 3,33 + 3,33 + 3,33 = 9,99 against 10,00.
- **Why:** The sheets print two decimals, so exact shares did not add up to the combined export on paper. Half hours (before 2026-12-18) made the sheets bill more than the approved hours.
- **Status:** Exact shares built in [#476]; the hundredths in [#513].

### "Auffüllen" also fills months without service

- **Date:** 2026-12-19
- **Decision:** When the admin switches "auffüllen" on, it also tops up months in which nothing was recorded.
- **Why:** Switching it on is the admin's conscious choice.
- **Status:** Kept as is: [#476], which closed [#410], left it unchanged, with its tests.

### Totals are exact, counted in minutes

- **Date:** 2026-12-19 (first decided 2026-12-18)
- **Decision:** The export adds up minutes and converts them to hours once, so three 20-minute blocks bill 1,00 h. A day row is the exact sum of its blocks, and the month total is the exact sum of all minutes. The PDF shows day rows with two decimals and the exact total, with no extra note. The Excel cells hold the exact values, shown with two decimals, so Excel's sum matches the total.
- **Why:** Rounding each block and each day made one hour bill 0,99 h and let a month drift by several minutes.
- **Status:** Built in [#475].

### The quarter hours exist only in the export

- **Date:** 2026-06
- **Decision:** Each child has two switches, "Vorviertelstunde" and "Nachviertelstunde". They add 15 minutes before the earliest start and after the latest end of the day's direct work: once per day, never per block. Only the Kostenträger export adds them. Entries, the history and the monthly hand-over show the raw times.
- **Why:** The quarter hours are a billing convention towards the cost bearer, not time the Schulbegleiter records.
- **Status:** Built in [#47].

### The entry form shows the quarter hours but saves the raw time

- **Date:** 2026-12-22 (first decided 2026-06)
- **Decision:** For a child with quarter hours, the Schulbegleiter's entry form shows the wider billed span as a hint. The saved entry keeps the time from the Stundenplan. On a split day, or on a Vertretung with several planned blocks, only the block with the day's earliest planned start shows the Vorviertelstunde, and only the block with the latest planned end the Nachviertelstunde; blocks that already have an entry count too. A block keeps its quarter hours when its times are edited by hand. The hint follows the plan, and the export decides from what is recorded: when the day goes differently (a block is not recorded, someone else works earlier or later, times are typed by hand), the export can add a quarter hour the hint didn't show, or leave out one it did. Changed 2026-12-22: every block of a planned Vertretung showed both quarter hours ([#465]).
- **Why:** The export stays the only place that adds the quarter hours, so nothing is billed twice.
- **Status:** Built in [#62]; the per-block rule for a planned Vertretung in [#582].

### On a shared day, the quarter hours count once per child

- **Date:** 2026-12-19
- **Decision:** When several Schulbegleiter work with a child on one day, only the one who started first gets the Vorviertelstunde, and only the one who finished last gets the Nachviertelstunde. This holds in the "Pro Schulbegleiter" export too (option A).
- **Why:** The per-Schulbegleiter files must bill exactly as much as the combined file.
- **Status:** Built in [#477].

### Overlapping entries of one Schulbegleiter for one child, or in one pool, are refused

- **Date:** 2026-12-21 (first decided 2026-12-18)
- **Decision:** A second entry of the same Schulbegleiter for the same child at an overlapping time is refused, on every way an entry is made or brought back, with the times of the entry already there ("Für diese Zeit haben Sie bei diesem Kind bereits einen Eintrag (08:00–12:00)."; to an admin, "Für diese Zeit hat die Schulbegleitung bei diesem Kind …"). Pool work follows the same rule within its pool: a second pool entry of the same Schulbegleiter in the same pool at an overlapping time is refused ("Für diese Zeit haben Sie in diesem Pool bereits einen Eintrag (08:00–12:00)."), on the Schulbegleiter's pool entry and on an admin's correction and restore of pool work. Entries that only touch (08:00–10:00 and 10:00–12:00), another Schulbegleiter's entries and withdrawn or deleted entries don't count, nor does pool work in another pool. A pool entry and an entry for a child at the same time are not checked against each other; that is not decided. Overlapping entries already stored are billed once, in the child's and in the pool's export. Changed 2026-12-21: pool work was not checked.
- **Why:** A form sent twice was stored twice and billed twice. The pool export already billed such pool work once, but the data held it twice.
- **Status:** Built in [#478], part of [#412]; pool work built in [#517]. "Korrektur zurücknehmen" already checked it (built in [#380]); it can't be used on pool work.

### One Schulbegleiter with two children at the same time

- **Date:** 2026-12-21 (first decided 2026-12-18)
- **Decision:** The time counts once for the Schulbegleiter, and once for each child. In the Schulbegleiter's own totals (the day's total in the day view, the month's totals in the hand-over), time on the same day at the same time is merged across children: direct work (Vertretungen and pool work included) with direct work, and indirect hours with indirect hours. 08:00–12:00 for two children is 4 h; indirect hours 14:00–15:00 for Lina and 14:00–15:00 for Ben are 1 h. Indirect hours are not merged with direct work: direct work with Ben 08:00–12:00 and indirect hours for Lina 11:00–12:00 are 4 h + 1 h = 5 h. How "Direkt" and "Vertretung" show shared time: see the next entry. Both totals use the export's `billedMinutes` (`src/lib/billed-minutes.ts`); the bill doesn't change.
- **Why:** The Schulbegleiter works that time once, but each child receives the service.
- **Status:** "Once for each child": built in [#478], which allows both entries and bills them per child. "Once for the Schulbegleiter": built for [#483]. Indirect hours at the time of direct work for another child are to show in Handlungsbedarf ([#423], see "What becomes an open item").

### "Direkt" and "Vertretung" each show their full time; the total counts it once

- **Date:** 2026-12-21
- **Decision:** In the hand-over, "Direkt" shows the Schulbegleiter's own direct work (pool work included) and "Vertretung" the Vertretungen, each with its full time; two Vertretungen at the same time count once. A Vertretung at the time of the own direct work counts under both, and once in the total ("Arbeit" at the signature, and the day's total). Example: Lina 08:00–10:00 and a Vertretung for Mia 08:15–12:00 are Direkt 2 h, Vertretung 3 h 45 min and 4 h in total (08:00–12:00). So the parts can add up to more than the total; the hand-over then says by how much: "Direkt und Vertretung überschneiden sich um 1h 45m; diese Zeit zählt in der Summe einmal."
- **Why:** Each part shows the whole time of its kind, and the total counts the Schulbegleiter's time once; the total had added the parts (5 h 45 min in the example).
- **Status:** Built for [#483].

### Entries with impossible times count 0 h in the Schulbegleiter's totals

- **Date:** 2026-12-21
- **Decision:** An entry stored before [#399] that ends before it starts, or at a time that doesn't exist (12:00–08:00, 08:00–25:00), counts 0 h in the Schulbegleiter's day and hand-over totals, as the export bills it. Where the app would show its length (the day view, "Änderungen bestätigen") or lists it (the hand-over), it shows "Zeiten prüfen" instead of a negative length, and the day view gives it no quarter hour.
- **Why:** The app and the bill must not disagree on old data, and "-2h -30m" was wrong as well as confusing.
- **Status:** Built for [#483].

### Two Schulbegleiter with one child at the same time are allowed

- **Date:** 2026-12-19
- **Decision:** Overlapping entries of two different Schulbegleiter for the same child stay allowed. They show in Handlungsbedarf until an admin signs them off ([#423]), also once the "Tandem" checkbox is gone ([#453]).
- **Why:** Depending on the organisation, two people may supervise one child together.
- **Status:** Kept: [#478] still allows them. They show in Handlungsbedarf for the chosen period ("Zwei Schulbegleiter gleichzeitig beim Kind", built in [#541]); signing them off is still planned in [#423]. How such days are billed is an open question for the partner organisation ([#453]).

### No direct work on a public or school holiday

- **Date:** 2026-12-19 (first decided 2026-12-18)
- **Decision:** Direct work on a public holiday or a school holiday of the child's school is refused, for Schulbegleiter and admins, also when a correction moves an entry onto such a day. The message names the holiday. Public and school holidays are the same thing in the data: entries of the school's holiday plan. Pool work is refused the same way on a holiday of the pool's school (decided 2026-12-21, see "What the holiday check leaves alone").
- **Why:** The child has no school that day.
- **Status:** Built in the fix of [#424]: the Schulbegleiter's work entry, a Vertretung for a child the Schulbegleiter sees (a matched name until 2026-12-23; any other name now goes to the admins' queue, see "A typed name looks the same to the Schulbegleiter whether it matches or not") and the admin's assignment of a Vertretung request, the admin's new entry and a correction that moves a work entry to another day. The entry forms show the day as off before anything is signed. Entries already stored on such days are not touched; direct work for a child on such a day shows in Handlungsbedarf as work outside the Stundenplan, "schulfrei (…)" (built in [#541]).

### Indirect hours on a holiday, and direct work on a child's sick day, are allowed but flagged

- **Date:** 2026-12-19
- **Decision:** Indirect hours on a public or school holiday, and direct work recorded on a day the child is reported sick, are accepted. They show in Handlungsbedarf for an admin to check. Indirect hours on a child's sick day are not flagged. Changed 2026-12-19: was any work on a sick day.
- **Why:** Flag rather than block where blocking adds friction (as with indirect hours for any child, section 6): plans and sick reports can be wrong or late, and the admin decides.
- **Status:** Accepting them is built (the fix of [#424] refuses only direct work); the flags are planned in [#423].

### No built-in list of public holidays

- **Date:** 2026-12-19
- **Decision:** The app ships no list of public holidays; admins enter them in the holiday plans. A school without a holiday plan gets a warning, on the school and in Handlungsbedarf.
- **Why:** The holiday plans are the one source of work-free days (see "Public holidays go into the holiday plans").
- **Status:** The warning on the school (schools list and school details) is built in the fix of [#424]; the one in Handlungsbedarf is planned in [#423].

### What the holiday check leaves alone

- **Date:** 2026-12-21 (decided by the developer)
- **Decision:** The holiday check covers the ways new direct work is made or moved to another day. Pool work is checked like direct work for a child, against the holiday plan of the pool's school: the Schulbegleiter's pool entry and a correction that moves pool work to another day are refused with the same message, and the entry form shows the day as off before anything is signed; a pool whose school has no plan refuses nothing (B1). For children and pools alike, the check leaves a restore, taking back or rejecting a correction, and a correction that keeps the entry's day, so an entry stored before the rule can still be corrected; such entries show in Handlungsbedarf ([#423]) (B2). Of nested holidays, the message names the one that starts last, so the 3rd of October in the autumn holidays is named as the public holiday (B3). A Vertretung by a name that is not that of a child the Schulbegleiter sees is checked when the admin assigns it (since 2026-12-23 also when the name matches a child whose school is off). Plan and holiday names are free text and go into the audit log only as present or changed. Changed 2026-12-21: pool work was left unchecked (proposed in the fix of [#424]).
- **Why:** A pool's school has the same days off as its children. A restore or a take-back brings back what was stored before, and an entry on its own day must stay correctable.
- **Status:** Decided. Built in the fix of [#424]; the check of pool work in [#511]. The Handlungsbedarf part is built for direct work for a child (work outside the Stundenplan, built in [#541]) and still planned for pool work ([#423]).

### A signature that can't be loaded gives a warning

- **Date:** 2026-12-19
- **Decision:** If a signature image can't be loaded while an export is made, the export is still produced. The admin sees which entries are affected (Schulbegleiter, date) and can export again once storage is reachable.
- **Why:** The export stays possible, and the admin knows what to redo.
- **Status:** Built in [#506] (the fix of [#413], and the export part of [#94]): after the download, the export dialog lists the missing signatures.

### A shared day shows every Schulbegleiter's signature

- **Date:** 2026-12-21
- **Decision:** In the PDF with signatures, a day with entries from several Schulbegleiter shows each one's signature (that of their first entry of the day) side by side in the day's Unterschrift cell, scaled down where they don't fit. The day keeps one row and one total.
- **Why:** With only the first signature, the other Schulbegleiter's hours looked unsigned to the cost bearer.
- **Status:** Built in [#506] (the fix of [#413]).

### Names and notes print as stored; file names stay ASCII

- **Date:** 2026-12-21
- **Decision:** The PDF embeds a Unicode font (Noto Sans, SIL Open Font License), so names and notes print exactly as stored, including letters such as Ł, ı, ş, ğ, ć and ř; nothing is transliterated. A letter stored as base letter and separate accent is printed as the one letter. A character the font lacks (an emoji, Chinese) prints as an empty box. File names stay ASCII and spell such letters out ("Łucja Yılmaz" gives "Lucja_Yilmaz", as "Müller" gives "Mueller"). When two files of one export would get the same name (two Schulbegleiter with the same name), the second gets "_2", the third "_3", before the extension; namesakes are ordered by their account, so the same person keeps the plain name in every export. The CSV quotes a cell with a carriage return alone too, so every note reads back as stored.
- **Why:** A misspelt name or a broken row can be a reason to return the bill. ASCII file names work in every mail program and ZIP tool (Windows' built-in ZIP refuses letters outside its code page), and the cost bearer reads the name in the file.
- **Status:** Built in [#506] (the fix of [#413]).

### Kept as they are for now

- **Date:** 2026-12-18
- **Decision:** These stay unchanged for now: pool billing (B14), weekend work, free-text notes in the cost bearer's file, and past pool hours that follow a pool's new school or cost bearer (M4, see [#417]).
- **Why:** The developer was unsure and chose not to change them yet.
- **Status:** Kept as is for now, not finally decided.

## 3. Entries and corrections

### Work only for today or earlier; sick reports also ahead

- **Date:** 2026-12-11
- **Decision:** Work (Direkt, Indirekt, Vertretung, pool work) can be recorded for today or an earlier day only. "Neuer Eintrag" keeps a future day the user picked, and saving refuses it with a message. Sick reports, the Schulbegleiter's own and a child's, may be for a future day, with no limit on how far ahead. Admins may create entries for future days. "Today" is the date in Berlin.
- **Why:** Work is recorded after it happened. Sick reports are announcements, and admins plan Vertretungen from them.
- **Status:** Built in [#362] ([#391]).

### Indirect hours by a child's id only for a child the Schulbegleiter sees

- **Date:** 2026-12-24
- **Decision:** The Schulbegleiter's own indirect hours that name the child by its id (`createEventAction`) are saved only for a child they see that day: one they support with a Zuweisung in the week of the day, on any weekday of it, or one with a Vertretung for them that day that they see (one an admin planned, with time left to cover, or one they reported themselves once an admin has checked its match). These are the children the entry form asks about when their name is typed; after "Ja", such an entry by name is saved at once too (see "A typed name looks the same to the Schulbegleiter whether it matches or not"); the server checks both ways in against the same list of the day's children. Any other child, and an id that is no child's, gets the message for a child that isn't theirs ("Ein Kind ist diesem Konto nicht zugewiesen."), before the signature is uploaded, and nothing is saved. Indirect hours for any other child are recorded by the child's name, as the entry form always does, and an admin checks them. Unlike direct work, which needs a Zuweisung on that day, a Zuweisung on any day of the week counts, as it always did for indirect hours by name. Until 2026-12-24, indirect hours by id followed "Indirect hours for any child stay allowed".
- **Why:** Both ways in follow one rule: a child the entry form would send to the admins by name isn't saved without their check by its id.
- **Status:** Built (#645). With the calendar rework, the list is `ChildrenFacade.childrenSeenOnDay`, from the dated Zuweisungen (merge of main into `feat/calendar-feedback`, 2026-12-24).

### Direct work and a child's sick report by a child's id don't count a Vertretung whose typed-name match awaits the admin's check

- **Date:** 2026-12-24 (decided by the developer)
- **Decision:** The Schulbegleiter's direct work by a child's id (`createEventAction`) and their sick report for a child (`reportChildSickAction`) accept a child they cover by a Vertretung that day, except one they reported by a typed name whose match an admin has not checked yet. Such a Vertretung counts once an admin confirms the match ("Bestätigen"). Until then the child gets the message for a child that isn't theirs ("Ein Kind ist diesem Konto nicht zugewiesen."), and nothing is saved. Every other Vertretung counts as before: one an admin planned or assigned, and one the Schulbegleiter's own save wrote at once for a child they see (for example Ben on a Wednesday, when his Zuweisung is on Mondays). With the calendar rework a match plans nothing, so a Vertretung an admin plans for the same child and day counts while the match waits, as the day view shows it; until then the match's blocks and the admin's were one, and neither counted. A Zuweisung on that weekday counts as before. The entry form offers neither for a Vertretung child: it records a Vertretung by the child's name.
- **Why:** The same rule for every way in by id: until an admin has checked a match, the Schulbegleiter doesn't see that Vertretung (see "A typed name looks the same to the Schulbegleiter whether it matches or not"), so it doesn't make the child theirs either.
- **Status:** Built (#645).

### Dates from 1900 on

- **Date:** 2026-12-19 (changed the same day: was 2020)
- **Decision:** Every day date the app accepts lies in 1900 or later, and so does the year of a month (monthly report, history, exports). Days that don't exist ("2026-02-30") and typo years ("0202") are refused with "Ungültiges Datum.". The upper ends stay 9999-12-31 for a day and 3000 for a month's year. Production data needs no check for older dates.
- **Why:** An Einführungstag or a workshop may lie decades back.
- **Status:** Built in [#362].

### Withdrawing a child's sick report

- **Date:** 2026-12-19
- **Decision:** A Schulbegleiter can take back a child's sick report up to and including the day of the absence. A report filed afterwards for a past day can still be taken back on the day it was made. Both days count by the Berlin clock. The Schulbegleiter's own sick report is withdrawn like any entry, until the month is handed over.
- **Why:** A report filed on Monday for Wednesday could not be taken back on Tuesday.
- **Status:** Built in [#362].

### A second sick report for the same child and day is refused

- **Date:** 2026-12-19
- **Decision:** If the child is already reported sick for that day, a second report is refused politely ("Das Kind ist für diesen Tag bereits krankgemeldet."). The first report and its note stay unchanged.
- **Why:** A second report used to overwrite the first report's note.
- **Status:** Built in [#492] ([#416]), for the Schulbegleiter's report and for the admin's sick day in the child's calendar (the day's "+" menu, "Krankheit") alike. The messages say "krank gemeldet", with a second sentence for each role.

### Admins can edit the note of a child's sick day

- **Date:** 2026-12-21 (decided by the developer)
- **Decision:** In the child's calendar, an admin can change or clear the note of a child's sick day: the "Krank" label opens "Notiz bearbeiten", whoever reported the sick day. Schulbegleiter can't. The sick day stays the report of whoever made it, so a Schulbegleiter can still take back their report. The note keeps the limit of a sick report's note (2,000 characters) and is trimmed; saved empty, it is removed. The save applies only to the sick day as the dialog showed it: if the note was changed since, nothing is saved ("Die Notiz wurde inzwischen geändert. Bitte die Ansicht neu laden.") and the calendar loads the sick day again. Each change is written to the audit log in the same transaction: who, when, the sick day, its child and its date, and the note only as changed and as present before and after, never its text. A save that leaves the note as it is (apart from spaces around it) writes nothing and no record. Deleting a sick day in the calendar asks first ("Krankheitstag löschen?"), and its delete button is a separate, larger target, so a tap meant for the note can't delete it.
- **Why:** Since a second report for the same day is refused ([#416]), an admin could change a note only by deleting the sick day and entering it anew, which took it away from the Schulbegleiter who reported it. The note can hold health data about the child, so the audit log keeps no text ("The audit log stores no free text", section 8).
- **Status:** Built in [#519].

### A restored entry comes back unsigned

- **Date:** 2026-12-18
- **Decision:** When an admin restores a deleted work or indirect entry ("Wiederherstellen (ohne Unterschrift)"), it comes back without a signature and is billed only after the Schulbegleiter confirms it. Sick days are restored with their signature.
- **Why:** Otherwise an entry the Schulbegleiter withdrew and entered again was billed twice.
- **Status:** Built in [#380].

### A restore leaves one version of an entry live

- **Date:** 2026-12-19
- **Decision:** When an admin restores a version of an entry ("Wiederherstellen"), it becomes the only live version: every other version is withdrawn, also a confirmed correction (option A of [#396]). Before the admin confirms, the restore question names each version it withdraws. Changed 2026-12-21: when the restored entry's month is already handed over to the teacher, the question also says so („Der November 2026 ist bereits an die Lehrkraft übergeben. Der wiederhergestellte Eintrag ist in der unterschriebenen Monatssumme nicht enthalten."), also when it would not have asked otherwise. A warning only: the restore stays allowed.
- **Why:** A restore could leave two versions live, and the export billed both once both were signed.
- **Status:** Built in [#473].

### Single entries are soft-deleted

- **Date:** 2026-12-19
- **Decision:** Deleting a single entry, by a Schulbegleiter or an admin, marks it as deleted instead of removing it. Admins see such entries struck through in the child's history and can restore them. Deleting a whole Schulbegleiter still removes their data (section 8).
- **Why:** The audit log may not hold notes, so keeping the row is the only way to trace a deleted entry.
- **Status:** Built in [#380].

### "Korrektur zurücknehmen"

- **Date:** 2026-12-19 (first decided 2026-12-18)
- **Decision:** While the Schulbegleiter has not confirmed an admin's correction of a signed entry, the admin can take it back. The correction is withdrawn and the original comes back with its signature, so nobody signs again. The take-back is refused when the same Schulbegleiter already has another entry for that child that overlaps the original's time. Where a take-back is possible, the original offers no "Wiederherstellen". When the correction sits in another month, the original shows a hint that leads there.
- **Why:** An admin can undo a mistaken correction without the Schulbegleiter signing again for nothing, and without billing the same time twice.
- **Status:** Built in [#380].

### The Schulbegleiter rejects an admin's correction ("Ablehnen")

- **Date:** 2026-12-19 (changed the same day: was "the Schulbegleiter may delete it")
- **Decision:** A Schulbegleiter no longer deletes an admin's unconfirmed correction. Next to "Bestätigen" they get "Ablehnen": the correction is withdrawn, and the original comes back live with their own signature. The admin who made the correction gets an email ([#374]) and a Handlungsbedarf item ([#423]). It also works in a handed-over month, and it uses the same overlap check as "Korrektur zurücknehmen". If they disagree with the original too, they handle their own entry under the normal rules. Changed 2026-12-21: when "Ablehnen" is refused, the reasons speak to the Schulbegleiter ("Sie haben die Korrektur bereits bestätigt.", "Die Korrektur wurde bereits zurückgenommen.", true whether the admin took it back or they rejected it already, e.g. by a double tap) and, where they cannot clear it up themselves, end with "Bitte wenden Sie sich an die Verwaltung." The reasons are checked in the order that fits them: an entry that is no correction is never "already confirmed". A refused "Ablehnen" also loads the "Änderungen bestätigen" list and the day view again, so a correction that can no longer be rejected disappears or shows its current state. The admin's "Korrektur zurücknehmen" keeps its wording.
- **Why:** Deleting the correction left the original deleted as well, so the work dropped out of the bill.
- **Status:** Built in [#472]; the email ([#374]) and the Handlungsbedarf item ([#423]) are still planned.

### A confirmation and an admin's edit apply only to the entry as it was shown

- **Date:** 2026-12-21 (decided by the developer); that a confirmation covers the whole waiting list confirmed by the developer 2026-12-23
- **Decision:** "Änderungen bestätigen" sends each entry with the version it showed (its `updatedAt`), and so does an admin's edit dialog. A confirmation is all or nothing, and covers the whole list as it was shown when "Signieren" was pressed, which the signature pad counts ("Mit Ihrer Unterschrift bestätigen Sie 2 Einträge."): if one of its entries changed since, or an entry awaiting confirmation was added that the list didn't show, nothing is signed, no signature image is kept, and the dialog loads the entries again. Confirming only part of the waiting list is refused, so an entry left out can't wait unnoticed until it blocks the month's hand-over. Changed 2026-12-23: an added entry was signed with the others when the page had loaded it while the signature pad was open ("A refresh never costs typed input"). An admin's edit is refused when the entry changed since the dialog opened: the Schulbegleiter withdrew or confirmed it, or someone else edited it ("Bitte die Ansicht neu laden").
- **Why:** A signature must only cover times the Schulbegleiter saw ([#491]), and the admin help already promised that an edit after a withdrawal or confirmation is not saved (finding F1 of the review of [#380]).
- **Status:** Built in [#503].

### An admin's edit keeps the entry's Schulbegleiter

- **Date:** 2026-12-21 (decided by the developer)
- **Decision:** An admin's edit of an entry ("Eintrag bearbeiten" in the child's history) can change its day, times and note, but never its Schulbegleiter. The dialog shows the person without a choice; the server refuses an edit that names another person ("Die Schulbegleitung eines Eintrags kann nicht geändert werden. …") and changes nothing. To fix an entry recorded for the wrong person, the admin deletes it and creates it anew for the right one. Corrections that gave an entry to someone else before this stay as they are, and so does the refusal when that person rejects one ("… hat einen Eintrag einer anderen Person geändert …").
- **Why:** The correction would wait for the confirmation of a person who did not do the work, and they could not reject it.
- **Status:** Built in [#512].

### An admin's new entry names the Schulbegleiter by their profile

- **Date:** 2026-12-21; that the person need not be assigned to the child, and how the list shows an open invitation, decided by the developer on 2026-12-22
- **Decision:** "Eintrag" in the child's Historie lists every Schulbegleiter by their profile, as the Zuweisung and the Vertretung on the same page do. The new entry is saved for the account of the person picked, unsigned, and waits for their confirmation. An admin may add an entry for any Schulbegleiter, assigned to the child or not: neither a Zuweisung nor a Vertretung for the child is checked, as before. A Schulbegleiter whose invitation is open (no account yet, so nobody could confirm the entry) is listed greyed out with „(Einladung offen)“ and can't be picked, by pointer or keyboard; the page tells the dialog only that, as a yes or no per person. Only this list does so: the Zuweisung and the Vertretung keep them selectable. The server still refuses such a person and saves nothing: „Schulbegleitung nicht gefunden oder Einladung noch offen.“, as for an admin's sick day.
- **Why:** The list held profile ids and the entry took account ids, so no new entry could be saved (a database error, found by the browser tests of [#547]). Every admin screen now picks a Schulbegleiter by profile, and the server finds the account.
- **Status:** Built in [#548].

### An admin's new entry starts with the planned Schulbegleiter

- **Date:** 2026-12-22 (asked for by the developer; the rule proposed to them; that a past day follows the current plan (changed 2026-12-23), that a pool child gets no preselection, and that only a click or Enter on a name is a choice, decided by the developer on 2026-12-22)
- **Decision:** "Eintrag" in the child's Historie, the only admin form that creates a work entry for a child, starts with the Schulbegleiter the child's plan names for the entry's day. (1) A Vertretung for the child on that day: its substitute, in place of the Zuweisungen, as the calendar shows it. (2) Otherwise the person of the child's Zuweisungen on that day, taken from the calendar date, not the device's clock. (3) Only when that is exactly one person: with several (a morning and an afternoon with different people, two substitutes) the list starts empty. (4) With no valid date, or nobody planned that day, the child's only Schulbegleiter across all its Zuweisungen, if it has exactly one. (5) When the admin changes the date, the person follows it until the admin chooses one in the list; a person chosen stays when the date changes. A choice is a click on a name, or Enter on the highlighted one, also on the person already shown. Opening the list and closing it without a choice (Escape, a click outside; Tab does not leave the open list) is none, and the person still follows the date. The list is the searchable Schulbegleiter picker of the calendar (`SchoolAssistantCombobox`), set to `required` (a choice of the person shown keeps them instead of clearing the field, and the list opens on them), `disableInvited` and `modal` (it scrolls by mouse wheel and touch inside the dialog). An edit keeps the entry's own person, as before. (6) Only a person the list lets the admin pick: someone whose invitation is open is not preselected, and nobody is in their place. The times are not filled in, as before. The rule reads the Zuweisungen and Vertretungen the children page already loads for the child; nothing new goes to the browser. It does not look at the Schulbegleiter's own sick days, so on a day the assigned person is sick and no Vertretung is planned, the list still starts with them. Since 2026-12-23 Zuweisungen have a history, so an earlier day names the person planned then (for days before that history began, whoever was assigned when it was introduced); and when a Vertretung covers only a part of the person's time, both are there and the list starts empty. Nor does it count a pool's Schulbegleiter, since a pool has several: a pool child's Zuweisungen are not kept on the child, so its list starts empty unless the child has Zuweisungen or Vertretungen of its own.
- **Why:** The list started empty, and the admin had to pick the same person for almost every entry.
- **Status:** Built in [#563].

### Admins enter and correct a Schulbegleiter's own sick day; the Schulbegleiter signs it

- **Date:** 2026-12-21 (decided by the developer, also that the Schulbegleiter's own second report is refused and that the own sick report's form says the admins can see its note)
- **Decision:** On the Schulbegleiter's page ("Krankheitstage"), an admin can enter the Schulbegleiter's own sick day (a day, also ahead, and an optional note of at most 191 characters) and change its day and note. It works like an admin's work entry: the sick day is stored unsigned and waits in the Schulbegleiter's "Änderungen bestätigen" ("Krankheitstag am 3. November 2026 (von der Verwaltung eingetragen)"), and the month can't be handed over until it is signed, so "Krank" counts it only signed. A sick day entered or moved into a month the Schulbegleiter has already handed over is allowed, with a warning, as for a restore ("Der November 2026 ist bereits an die Lehrkraft übergeben. Der Krankheitstag ist in der unterschriebenen Monatssumme nicht enthalten."). A change of a signed sick day is a correction: the signed original is withdrawn, the Schulbegleiter confirms the change by signing or rejects it ("Ablehnen" brings the original back), and the admin can take it back until it is confirmed ("Korrektur zurücknehmen"). The admin's list labels every unconfirmed correction as one; where it can't be taken back (say, the original's day has another sick day since), it can be deleted, and the question says that the original stays withdrawn. An unsigned sick day changes in place and still waits. A person has one live sick day per day: a second one is refused on every admin's way in, a new sick day, a correction and a restore, and on a take-back or rejection. The Schulbegleiter's own second report for a day is refused too ("Sie sind für diesen Tag bereits krank gemeldet. Sie müssen es nicht noch einmal melden."; when the day has an admin's sick day still to sign: "Die Verwaltung hat für diesen Tag bereits einen Krankheitstag eingetragen. Bitte bestätigen Sie ihn unter „Änderungen bestätigen“."); it had no such check before. Admins see the notes Schulbegleiter write on their own sick reports in this list, so the own sick report's form says so under its note field ("Die Verwaltung kann diese Notiz sehen."); the notes of work, indirect hours and a child's sick report have no such line. Every admin create and edit writes its audit record in the same transaction: who, when, the person and the entry, the day (before and after), and the note only as present or changed, never its text. Handlungsbedarf keeps reading a sick day as soon as it is stored, signed or not, since it plans Vertretungen, which shouldn't wait for the signature (to confirm).
- **Why:** Admins need to record and correct sick days too, but a sick day counts only with the Schulbegleiter's signature, as work does; reusing the correction flow keeps one way to confirm, reject and take back.
- **Status:** Built in [#520].

### Old signature images after a restore

- **Date:** 2026-12-19 (first decided 2026-12-18)
- **Decision:** When a restore takes the signature off an entry, the image is kept and the entry points at it (`previousSignatureKey`). An entry keeps only the latest such image. When a second restore replaces it, the older image is deleted once no row points at it any more, with an audit record (Y5).
- **Why:** The kept image shows that the entry was once signed. The signed proof for billing is the exported document the organisation keeps.
- **Status:** Built in [#380]. Whether every such image must be kept for the retention of billing records is open in [#75].

### A failed save keeps the signature image unless we refused it

- **Date:** 2026-12-22 (approved by the developer)
- **Decision:** When a signed save fails after its signature image was uploaded, the image is deleted again only when the app refused the save itself (a `UserError`, so nothing was saved). After any other error, such as a transaction timeout or a connection lost during the commit, the image is kept, and the server log names the kind of row and the error's code, never the key. Every hand-over's image gets a key of its own, so a refused hand-over never deletes the image of one that was saved. Nothing cleans up automatically: `scripts/list-unused-signatures.ts` lists the images no row uses, read-only; deleting them is a separate decision.
- **Why:** After such an error the row may have been saved after all, and the image is its proof for billing. An image kept by mistake costs a few kilobytes; deleting a used one destroys that proof.
- **Status:** Built in [#573].

### An open form keeps its date after midnight

- **Date:** 2026-12-18
- **Decision:** An entry form left open over midnight keeps its date and everything typed. While its date is the day the form was opened on, a hint says that a new day has begun ("Inzwischen ist ein neuer Tag …"). Saving is not blocked.
- **Why:** Nothing typed is lost, and the user notices the date before saving.
- **Status:** Built in [#388].

### A tap outside "Neuer Eintrag" closes it only while nothing is entered

- **Date:** 2026-12-23 (decided by the developer)
- **Decision:** A tap or click outside the Schulbegleiter's "Neuer Eintrag" form, on the dimmed area, closes it only while nothing is entered. Once the user has changed a field (date, times, child, name, note) or picked another kind of entry than "Arbeit" and "Direkt", such a tap does nothing, and the form keeps what was entered. The close button, "Abbrechen" and Escape still close it, and the next opening starts afresh, as before, except that a child ticked on a day with two or more children stays ticked. (The admin wizards ignore such a tap only while they save.)
- **Why:** Each opening of the form starts afresh (but for a ticked child), so a tap that closes it loses what was typed. Since Radix Dialog 1.3, which came with the dependency update in [#619], such a tap closes the form on iPhones too, where it often did nothing before. A Schulbegleiter who taps above the form, for example to hide the keyboard, would lose the entry.
- **Status:** Built in [#619].

### Names and notes hold at most 191 characters

- **Date:** 2026-12-21 (decided by the developer)
- **Decision:** Names, e-mail addresses, a school's address and Place ID, and every note on an entry hold at most 191 characters. A longer value is refused with a message that names the field ("Die Notiz ist zu lang (höchstens 191 Zeichen)."), and the form fields stop at 191. This includes the note on the Schulbegleiter's own sick day, which took 2,000 characters before (C2). A longer note stored before the limit stays: an admin's change that sends it back unchanged is saved, and only a new or changed note must fit (C1). The fields capped at 191 in [#502] stay capped (C3). A child's sick report, a child's Bescheid and Bemerkung, a Schulbegleiter's ZV-Neu note, a cost bearer's address and a workshop's description keep their longer limits (to confirm).
- **Why:** 191 characters is what a text column holds in the database; a longer value passed the form and then failed with the generic error. One limit for every note, so the form can tell the user before they sign.
- **Status:** Built in [#502] ([#401]); the own sick day's note in [#511].

### Open: draw the signature once, or every time

- **Date:** 2026-12-19
- **Decision:** Not decided yet: whether a Schulbegleiter draws their signature once and the app places it (or they confirm with a tap), or draws it for every entry as today.
- **Why:** To discuss.
- **Status:** Open, in [#471].

## 4. Month lock and Vertretungen

A month is locked once the Schulbegleiter hands it over to the teacher ("an die Lehrkraft übergeben"), that is, once a monthly report exists for it.

### The month lock is for the Schulbegleiter's own changes

- **Date:** 2026-12-19
- **Decision:** In a handed-over month, the Schulbegleiter can't add or withdraw their own entries. An admin may still take back a correction there (Y2).
- **Why:** The lock is meant for the Schulbegleiter's own actions.
- **Status:** Built in [#380].

### An own entry saved during the hand-over is in the month or refused

- **Date:** 2026-12-22
- **Decision:** An own entry the Schulbegleiter adds or withdraws at the moment their month is handed over, say from an old tab on another device, is either in the month the teacher signs, or refused with the month lock's message ("Der Monat wurde bereits an die Lehrkraft übergeben und ist gesperrt."). That holds for work, indirect, pool and sick entries, withdrawing one, a Vertretung with a matched name and its undo. Each write locks the entry's child or pool first, as every write of such an entry does, then the Schulbegleiter's profile, then the person's user row (the hand-over's lock), and checks the month there. That is the order across the app: pool, child, profile, user, entries. The hand-over lock comes after the child: an admin's new entry for the same child takes the child's lock first and reaches the person's row afterwards, so the other order would let the two block each other, and one of them would fail. The profile comes before the user row, changed after the review of [#586]: deleting a Schulbegleiter or saving their profile with a name locks the profile, then the user row, and the own write takes them in the same order.
- **Why:** A handed-over month should not change behind the teacher's signature ([#526]). The order keeps the lock from adding a deadlock; a test plays each pair, also with a Schulbegleiter's or a pool's deletion run to its end. Each lock takes its row by primary key, its id read before the transaction: a lock through the `userId` index would hold that index entry while it waits for the row, and deleting the Schulbegleiter needs the entry. Deleting a pool now follows the same order ("Deleting a pool locks in the app's order").
- **Status:** Built in [#586].

### An admin's change of an entry locks the person before the entry

- **Date:** 2026-12-23
- **Decision:** An admin's edit of an entry, a restore and the take-back of a correction (and the Schulbegleiter's rejection of a correction) lock the entry's child or pool, then the person's profile and user row, and only then read or lock an entry: the order of the own writes (pool, child, profile, user, entries). A change of a Zuweisung locks the person's profile for reading before it rewrites their plan. Deleting that Schulbegleiter at the same moment then goes through, and the admin's edit says "Eintrag nicht gefunden." (the entry went with the Schulbegleiter); a change of their Zuweisung says that the Schulbegleiter was not found. (Until Vertretungen stopped copying the Stundenplan, 2026-12-23, a Stundenplan change locked its substitutes the same way.)
- **Why:** Deleting a Schulbegleiter locks the profile and the user row before it deletes their entries, Zuweisungen and Vertretungen. The edit held the entry first and reached the user row afterwards, through its correction's foreign key, and the Stundenplan change held the Vertretung rows before their foreign key reached the substitute's profile: each waited for the deletion in a circle, MySQL cancelled one of the two, and the admin read the generic error, or the deletion failed. The user row is also the lock of the hand-over, so an admin's change and the hand-over of the same person run one after the other. An edit that writes a correction already did, through the correction's foreign key, and so did every change of a sick day, through the sick-day lock; an in-place change of an unsigned entry, a restore, a take-back and a rejection of a child's entry or of pool work only update rows, and now wait too, for the hand-over and for the person's own saves, sick reports and request submissions, which take the same row. These transactions are short.
- **Status:** Built for [#587].

### The teacher signs the month as the hand-over dialog showed it

- **Date:** 2026-12-22; the wording of the refusal decided by the developer 2026-12-23
- **Decision:** The hand-over sends the month's entries the dialog counted, each with its version (its `updatedAt`), as a confirmation does ([#503]). The server hands the month over only while the month's live entries are exactly those, each unchanged: none added, withdrawn, deleted or changed since the dialog showed them when the teacher went on to sign ("Weiter zur Unterschrift"). The dialog keeps those entries and their totals while the signature pad is open, also when the page loads its data again meanwhile. Changed 2026-12-23: the dialog sent the entries the page held when the teacher confirmed, so a reload while the pad was open could hand over entries the teacher had not checked ("A refresh never costs typed input"). It checks before the signature image is uploaded, and again under the hand-over lock, so an entry saved at that moment is caught too, even when the total stays the same (an entry withdrawn and recorded again with the same times). Otherwise nothing is signed, the image is deleted again, and the dialog closes with "Die Einträge dieses Monats haben sich geändert, seit Sie die Freigabe geöffnet haben. Es wurde nichts unterschrieben. Bitte öffnen Sie die Freigabe erneut und prüfen Sie die neue Summe."; the page loads the month again, so the dialog, opened again, shows the new total. The teacher's name stays in the dialog; the signature must be given again. Changed 2026-12-23 (decided by the developer): the refusal said "…, seit die Seite sie geladen hat."; it now names the step the person took, opening the hand-over, rather than the page loading.
- **Consequences, seen and accepted (review of [#586]):**
  - The start page loads entries only from the first day of the month six months back, so the dialog can't show an older month's entries. Such a month is not offered for the hand-over: the button reads "Übergabe hier nicht möglich", with "Dieser Monat liegt mehr als sechs Monate zurück und kann hier nicht übergeben werden. Bitte wenden Sie sich an die Verwaltung." The server's refusal of such a month says the same, not that something changed. Before, the teacher would have signed an empty list while the export billed the month's entries. Whether a Schulbegleiter should be able to hand over a month that old at all, and how, is open: a question for the project lead.
  - The version covers the entries, not the planned Vertretungen. A Vertretung added or removed for a day without an entry changing is not caught, so the Direkt/Vertretung split the teacher saw can differ from the one stored. The hours, and so the total, come from the entries.
  - An admin's deletion takes no lock of the Schulbegleiter. One committed after the hand-over has read the month is not caught: it counts as a change after the hand-over, which admins may make on purpose.
- **Why:** A signature must only cover what the person signing saw ([#491], [#524]). The total alone could stay the same while the entries behind it changed.
- **Status:** Built in [#586].

### Older and later weeks show what was recorded in them

- **Date:** 2026-12-26 (decided by the developer)
- **Decision:** When a Schulbegleiter opens a day or week outside the months the start page loads, the app also loads what they recorded in it: their entries and sick days, their Vertretungen, their open requests and their children's sick days. Until now only the Stundenplan came, so a week in which they had worked looked empty.
- **How:** The start page and `getOwnChildrenInWeekOfAction` read it with one use case (`getOwnRecordedDays`), so both show the same and follow the same rules on what a substitute may see.
- **While it loads:** An empty day says "Noch nicht geladen", also when loading failed, not that nothing is planned or recorded.
- **Kept as is:** The month view and the hand-over still offer only the loaded months.
- **Status:** Built in #TBD.

### Confirming an admin's correction works in a handed-over month

- **Date:** 2026-12-18
- **Decision:** A Schulbegleiter may confirm an admin's correction even in a month already handed over (E7). "Ablehnen" will work there too.
- **Why:** Only signed entries are billed. If confirming were refused, a correction made after the hand-over could never be signed, and that day would drop out of the bill.
- **Status:** Kept as is ([#414]).

### Taking back a Vertretung is refused in a handed-over month

- **Date:** 2026-12-19
- **Decision:** A Schulbegleiter can't undo their Vertretung once the month is handed over. Nothing changes when the Vertretung's day, or any entry the undo would withdraw, lies in a handed-over month of that Schulbegleiter.
- **Why:** It is the same rule as for withdrawing a single entry.
- **Status:** Built in [#387]. That either the Vertretung's own day or the month of one of its entries is enough was agreed on 2026-12-19.

### No Vertretung or indirect hours into a handed-over month

- **Date:** 2026-12-19
- **Decision:** Once a month is handed over, every Vertretung and every submission of indirect hours for a day in that month is refused: one recorded at once, and one whose name goes to the admins' queue to be matched.
- **Why:** It is the same rule as for the Schulbegleiter's own entries: a handed-over month stays as it was handed over (to confirm).
- **Status:** Built in [#480].

### No hand-over while entries await confirmation or requests are open

- **Date:** 2026-12-21 (open requests, and that every entry awaiting confirmation counts: decided by the developer); first decided 2026-12-19
- **Decision:** A Schulbegleiter can't hand over a month while something of it is still open:
  - an entry of the month that awaits their confirmation: an admin's correction, or an entry an admin added or restored for them, as listed in "Änderungen bestätigen" (work, indirect hours, and since 2026-12-21 an own sick day an admin entered or changed);
  - a Vertretung or indirect-service request they sent for a day of the month whose name an admin still has to match to a child. It counts until an admin assigns or declines it, or they withdraw it. Since 2026-12-23 so does a request matched to a child on submission, until an admin has confirmed it, chosen another child or declined it; the admins' "Gleicher Name" notes of 2026-12-23 never counted, and are gone since 2026-12-24 (see "A typed name looks the same to the Schulbegleiter whether it matches or not"). The request's own day decides the month, and it is the month of the Schulbegleiter who sent it.

  The server refuses the hand-over, also when a request is sent at the same moment (the hand-over and the request take the same lock), and the hand-over dialog names both before the teacher signs. As a safety net, an admin can't assign a request whose day lies in a month the Schulbegleiter has already handed over (sent before this rule); it can only be declined ("Der Monat wurde bereits an die Lehrkraft übergeben (November 2026). Der Antrag kann deshalb nicht mehr zugeordnet, nur noch abgelehnt werden.").
- **Why:** The teacher signs the month's total. An entry awaiting confirmation is not signed yet, and a request becomes a signed entry on its day only once an admin assigns it; either would otherwise be billed without being in the total the teacher signed.
- **Status:** Entries awaiting confirmation built in [#481] ([#466]); open requests and the safety net built in [#514]. Changed 2026-12-21: was "corrections they haven't confirmed yet", to confirm; [#481] already waited for every entry awaiting confirmation.

### A Vertretung can be planned for someone who hasn't accepted their invitation

- **Date:** 2026-12-19
- **Decision:** An admin can plan a Vertretung for a Schulbegleiter whose invitation is still open.
- **Why:** It is tied to their profile, so they see it once they accept.
- **Status:** Kept as is (it already works).

### The person field of a new Zuweisung or Vertretung starts empty

- **Date:** 2026-12-22
- **Decision:** In a child's calendar, the Schulbegleiter field of "Neue Zuweisung" and the Vertreter field of "Vertretung eintragen" start empty ("Schulbegleiter wählen…", "Wer vertritt?"). The list's order doesn't change: newest Schulbegleiter first, as `listProfiles()` returns them, so the person preselected before was the most recently added one. "Anlegen" without a choice saves nothing and says "Bitte Schulbegleiter wählen." or "Bitte den Vertreter wählen.". Editing an existing Vertretung still opens with its substitute. Clicking the chosen person in the field deselects them; "Speichern" with the field empty then sends nothing and says "Bitte den Vertreter wählen." too. The server refuses a Vertretung without a substitute, new or changed, with the same words.
- **Why:** The field showed the first name in the list, so an admin who saved without looking planned that person by accident. An emptied field in "Vertretung bearbeiten" was sent as is, and the admin saw the validator's generic message instead of what was missing.
- **Status:** Built in [#566].

### Admins get their own period lock

- **Date:** 2026-12-11
- **Decision:** Admins can lock a period for Schulbegleiter, in addition to the lock through the hand-over to the teacher. Whether an organisation uses that hand-over at all will be switched with per-organisation feature flags.
- **Why:** From partner feedback; and the hand-over to the teacher depends on the organisation.
- **Status:** Planned in [#370].

### A Vertretung a Schulbegleiter reports is only their entry

- **Date:** 2026-12-23
- **Decision:** When a Schulbegleiter reports a Vertretung by the child's name (matched at once, or assigned by an admin), only their signed work entry is created, linked to the request. No Vertretung is planned for it. The entry counts as cover for its own times: the regular Schulbegleiter isn't shown as missing then, and "krank, keine Vertretung" goes away once all of their time is covered. The Schulbegleiter can record more for that child that day. "Löschen" withdraws the entry; a Vertretung an admin planned stays.
- **Why:** The work has already happened, so there is nothing to plan. The planned copy could contradict the entry, for example after a correction.
- **Status:** Built on the calendar rework branch.

### Announcing a Vertretung ahead

- **Date:** 2026-12-11
- **Decision:** A Schulbegleiter should be able to announce a Vertretung ahead of time, so admins see it on the child. The signed work entry is made only once the day has come.
- **Why:** Work is recorded after it happened, but a Vertretung is planned ahead.
- **Status:** Planned in [#361]; its details are still open there.

### A Stundenplan change reaches only upcoming Vertretungen

- **Date:** 2026-12-21, changed 2026-12-23
- **Decision:** A change to a child's Stundenplan reaches the child's Vertretungen from its "Gültig ab" on, which may lie in the past ("A plan change never changes a handed-over month"). Earlier Vertretungen keep their times. Nothing is copied any more: what a Vertretung covers is worked out from the plan of its date when it is read (next entry).
- **Why:** A past Vertretung shows what was planned for a day that has passed. The copies had to be kept in step with every plan change, and could go wrong.
- **Status:** First built for [#432] with copied times; without copies on the calendar rework branch. The date a change applies from is asked for (today by default), which is what [#495] planned.

### A Vertretung covers for one person, for all of their time or a part

- **Date:** 2026-12-23 (plan approved by the developer; the details marked "proposed" follow from it)
- **Decision:** A Vertretung names the child, the date, whom it replaces and who covers. Without times it covers all of the replaced person's time that day, whatever the plan says then; with times only that part, and the replaced person keeps the rest. So Clara can cover Anna 08–10 and Dan 10–12. Who is there when is worked out in one place (`coverDay` in `src/lib/assignments.ts`) for every screen.
  - Creating one is refused when the replaced person isn't assigned that day, has nothing to cover according to the Stundenplan, or already has a Vertretung at that time, and when the times go beyond their time.
  - Proposed: changing only the substitute is always possible, also when the plan has changed since. A Vertretung that a plan change leaves with nothing to cover stays in the child's calendar, struck through in the day head, so an admin can change or delete it, also in a month handed over, since nobody's plan changes (2026-12-26). Changed 2026-12-24: it no longer counts anywhere else; the substitute's app and the map leave it out (was: the substitute kept the day), and so do the child's Stundenplan block, where its time is "ohne Zuweisung", and Handlungsbedarf, which looks at the whole day (was: its own times still counted as covered there). The same substitute can be planned twice at the same time (open: warn or refuse).
  - A change of the Stundenplan or a Zuweisung that would leave a Vertretung with nothing to cover is saved only after the admin confirms it; the question names the Vertretungen. Deleting a Schulbegleiter counts both the Vertretungen they cover and those in which they are replaced, since both go.
  - "Krank, keine Vertretung" stays until all of the sick person's time is covered. "Vertretung eintragen" there covers only the time still open.
  - Vertretungen from before did not say whom they replace. The migration makes them replace whoever is assigned that weekday, one row per person; with nobody assigned, the substitute gets a Zuweisung for that one day. Times equal to the Stundenplan, or 00:00–23:59, become "no times".
- **Why:** Copied times had to follow every plan change, and one Vertretung for everybody could not say who is still there. A Vertretung with nothing to cover sent the substitute to a child who needed nobody.
- **Status:** Built on the calendar rework branch; the emptied Vertretung left out of the app, the map, the block and Handlungsbedarf (`coverDay` gives it no time) in #TBD (calendar feedback).

### "Ganzer Tag" means no times

- **Date:** 2026-12-23
- **Decision:** A Zuweisung or Vertretung for the whole day stores no times instead of 00:00–23:59, and means the child's whole Stundenplan. For a child without any Stundenplan the app then says „Zeit nicht bekannt“ and makes up no time.
- **Why:** 00:00–23:59 looked like a real time, and every screen had to remember that it wasn't one.
- **Status:** Built on the calendar rework branch.

### Stundenplan and Zuweisungen are separate plans, with a history per weekday

- **Date:** 2026-12-23
- **Decision:** The child's Stundenplan and each Schulbegleiter's times with the child are stored separately, and each weekday has its own versions ("gültig ab"). Changing the Monday leaves a change planned for the Tuesday as it is; a version without times means nothing on that weekday from then on.
- **Why:** Two Schulbegleiter can share a morning (one 08–10, one 10–12) without splitting the child's Stundenplan, and a planned change is no longer lost because another weekday was edited.
- **Status:** Built on the calendar rework branch. The old tables stay unchanged until a later clean-up.

### "Ab diesem Datum" on a day changed by itself starts from the weekly times

- **Date:** 2026-12-23 (proposed; follows from the review of the calendar rework)
- **Decision:** When a day was changed on its own and an admin then changes a Zuweisung there "Ab diesem Datum", the person's other weekly times with the child stay; the day's own times are not copied into every week. The form says that the day differs and names what then applies every week.
- **Why:** The form sent the times of the changed day, so an exception for one day silently replaced the weekly Zuweisung.
- **Status:** Built on the calendar rework branch.

### A plan change never changes a handed-over month

- **Date:** 2026-12-23
- **Decision:** A change of a child's Stundenplan, of a Zuweisung or of a Vertretung is refused when it would change what a Schulbegleiter was planned to do with the child in a month they have handed over to the teacher. The message names the person and the month. In return, "Gültig ab" and "Ab diesem Datum" may lie in the past. A change that leaves that person's plan in the month as it was, for example of an hour they are not there, is saved.
- **Why:** The teacher signed the month as it was. Admins still need to enter a Stundenplan late, or correct the last weeks.
- **Status:** Built on the calendar rework branch. Deleting a child or a Schulbegleiter is not covered: both have their own confirmation.

### A Zuweisung needs a Stundenplan at its time

- **Date:** 2026-12-23, changed 2026-12-24
- **Decision:** An admin can assign a Schulbegleiter to a child only where the child has a Stundenplan: a child without one, a day without school ("Ganzer Tag" included) and a time completely outside it are refused. A time that reaches beyond it is saved only together with a longer Stundenplan, after asking (next entry); otherwise it is refused, also by the server (was: saved, and only the part inside counted). A Stundenplan shortened later leaves the Zuweisung as it is, and the calendars draw only its part inside the Stundenplan, with no mark of its own (decided by the developer 2026-12-24, reversing the mark "teilweise außerhalb des Stundenplans" decided earlier that day: it overcomplicated things). Time outside the Stundenplan counts only through what is recorded: an entry outside it is Überstunden (the violet "+"), Stundenplan time without a Zuweisung is "ohne Zuweisung", and Zuweisung time inside it without an entry is Minusstunden (the violet "−"). A break between two blocks is no special case: the Schulbegleiter records one entry per block, and an entry through the break shows the break as Überstunden. A Zuweisung entirely outside stays a chip in the day head of the child's calendar. Older Zuweisungen without a Stundenplan stay („Zeit nicht bekannt“) and can still be removed. Work without a child, such as a meeting, is not planned: the Schulbegleiter submits it as an indirect entry.
- **Why:** The Zuweisung says who is with the child during its lessons; without them the app does not know when that is. Cutting the time silently left the admin believing it was saved as typed.
- **Status:** Built on the calendar rework branch; the refusal of time beyond the Stundenplan in #TBD (calendar feedback), where the mark of a Zuweisung partly outside it was built and removed again.
- **Update 2026-12-24 (decided by the developer): said up front, everywhere a Zuweisung starts.** Before, an admin got stuck: nothing to tap, or "Zeit eingeben" let them type a time the server then refused. Now, in the same words everywhere (constants in `children/schemas.ts`; the server's refusal stays the safety net and uses them too):
  - Child calendar, "+" → Zuweisung on a date without any Stundenplan: no placing; "Für Finn Sommer gibt es noch keinen Stundenplan. Eine Zuweisung braucht einen Stundenplan." with "Stundenplan anlegen", which opens the Wochenstundenplan.
  - Child calendar, placing on a day with a Stundenplan but no block: the banner says "An diesem Tag hat Finn Sommer keinen Stundenplan." with "Stundenplan für diesen Tag anlegen" (a block of that date only) and "Wochenstundenplan"; the placing goes on, so the new block is tapped next. "Zeit eingeben" stays only where a day has blocks but nothing to tap (for example, the child's sick day in the Schulbegleiter calendar).
  - "+" → Vertretung on a day whose Stundenplan has no lessons: "An diesem Tag hat Finn Sommer keinen Stundenplan. Eine Vertretung übernimmt Zeit im Stundenplan." (the server refuses it: nothing to stand in for). Without any Stundenplan a Vertretung still works, for the replaced person's unknown time.
  - Schulbegleiter calendar, "+" → Zuweisung (or Vertretung, as above) with a child without a Stundenplan that day, or none at all: the same words, with "Stundenplan von Finn Sommer", a link to the child's calendar. For a Zuweisung, children without lessons and nothing of the Schulbegleiter's are listed last, under "Ohne Stundenplan", by name only (`withoutStundenplan` of `getPlanningChildren`), so the admin finds them and learns why.
  - "Wöchentliche Zuweisungen": a row of a child without lessons on that weekday says "kein Stundenplan an diesem Wochentag. Eine Zuweisung braucht einen Stundenplan."; a new window there is refused before saving, with no "Stundenplan mit ändern?" (a Stundenplan comes first); removing it is saved. A weekday on which no child has lessons says "Kein Stundenplan an diesem Wochentag: Kein Kind hat dann Unterricht."

### A Zuweisung beyond the Stundenplan changes the Stundenplan too, after asking

- **Date:** 2026-12-24 (decided by the developer, from partner feedback)
- **Decision:** The Stundenplan stays the frame of a day, but it can be changed from a Zuweisung. When an admin gives a Zuweisung a time beyond the child's Stundenplan, the form asks before saving: "Ja, Stundenplan für diesen Tag / ab diesem Datum auch auf 07:00–12:30 ändern" or "Nein, nur innerhalb des Stundenplans zuweisen: 08:00–10:00". The question uses the Zuweisung's own scope ("Nur dieser Tag" or "Ab diesem Datum"), and breaks between two lessons count as beyond. "Ja" saves both in one step, so neither is saved without the other; "Nein" saves only the part inside, which the form names before saving. The same question per child and weekday in the Schulbegleiter's "Wöchentliche Zuweisungen"; its "Stundenplan: …" hints go. "Ab diesem Datum" replaces a Stundenplan change already planned for a later date of that weekday, and both forms name those changes with their dates before saving ("Ersetzt auch die geplante Stundenplan-Änderung ab …"), in "Zuweisung bearbeiten" and per child and weekday in "Wöchentliche Zuweisungen" (decided by the developer 2026-12-24: replace, with the warning; carrying the extension into the later change could produce Stundenplans nobody asked for). "Ab diesem Datum" from a date that has its own Stundenplan with lessons extends that one too, so the date itself gets the time ("An diesem Tag gilt ein eigener Stundenplan; er wird auch auf … geändert."). An answer belongs to the times, the Stundenplan and the "Gültig ab" it was given for; when one of them changes, the form asks again. Every rule of a Stundenplan change applies to the extension: a handed-over month is refused, a Vertretung that would be left with nothing to cover is asked about, and on a child's sick day the day's Stundenplan can't change, so "Nur dieser Tag" offers no "Ja" there and says why: "Kind krank – der Stundenplan ist an diesem Tag nicht änderbar."
- **Why:** Admins plan from the Schulbegleiter's side too, and the Stundenplan they have is often out of date. Cutting the time silently, or making them switch to the Stundenplan first, made planning slow and wrong. The weekly form replaced planned changes without a word, an answer given for one "Gültig ab" was kept for another, the clicked date kept its own, shorter Stundenplan, and on a sick day "Ja" was offered although the server always refuses it (found in review).
- **Status:** Built in #TBD (calendar feedback): `ChildrenFacade.changeAssignment` and `saveSchoolAssistantWeeklyPlan` with `extendSchedule`, inside one `changePlan` transaction.

### Admins plan a Schulbegleiter in the Schulbegleiter's own calendar too

- **Date:** 2026-12-23
- **Decision:** The Schulbegleiter's calendar has a weekly schedule ("Wöchentliche Zuweisungen", with several children, from a date on; called "Wochenplan" until 2026-12-24) and changes of single days. It edits the same Zuweisungen as the child's calendar, by the same rules. The weekly schedule is saved completely or not at all, and only the children and weekdays changed in it, so what another admin changed meanwhile stays. Two children at the same time are allowed with a warning. The child's Stundenplan and Vertretungen are changed in the child's calendar.
- **Why:** Admins plan a person's week, not only a child's. One record behind both calendars means they can't contradict each other. An overlap can be on purpose, for example a hand-over. "Wochenplan" was easily mistaken for the child's Wochenstundenplan.
- **Status:** Built on the calendar rework branch; renamed in #TBD (calendar feedback).

### A tinted day means the person whose calendar it is, is sick

- **Date:** 2026-12-23, changed 2026-12-24
- **Decision:** In the admin's calendar of a Schulbegleiter, the day column is tinted only when the Schulbegleiter is sick: warm grey (stone), with the chip "Schulbegleiter krank"; their planned time is then grey too, and time they recorded all the same is Überstunden, violet with "+" (see "'Geplant' is the time the Schulbegleiter was expected to work"; was: kept its colour). A sick child is only named in the day head: a pink chip "Kind krank" with the child's name. In a child's calendar the day of a sick child is pink, and a sick Schulbegleiter is named once: their section of the Stundenplan block is warm grey with a bed icon, and still opens the Zuweisung. Changed 2026-12-24: was red for both, and a red, struck-through chip in the child's calendar.
- **Why:** A Schulbegleiter can be with several children on one day, so one sick child says nothing about the rest of it. The child's calendar showed a sick Schulbegleiter twice, as a red label and as an ordinary chip. Red for both sick child and sick Schulbegleiter could not tell the two apart (see "Colours and marks").
- **Status:** Built on the calendar rework branch; colours changed in #TBD (calendar feedback).

### "Zuweisung bearbeiten" opens from the block, in both calendars

- **Date:** 2026-12-24 (decided by the developer, from partner feedback)
- **Decision:** A click on a Schulbegleiter's part of a block opens "Zuweisung bearbeiten", in the child's calendar and in the Schulbegleiter's, on a desktop and on a phone: the time or "Ganzer Tag", "Nur dieser Tag" or "Ab diesem Datum", "Entfernen", "Wieder den Wochenplan verwenden" on a day changed by itself, and that day's entries of the person with the child, each with "Löschen". "Löschen" is the admin's existing delete: soft, restorable in the child's Historie, recorded in the audit log, and without the Schulbegleiter's approval. Admins may delete entries; they don't create entries for a Schulbegleiter there. "Zuweisung ändern" is now "Zuweisung bearbeiten" everywhere. Each entry in these lists says whether it carries the Schulbegleiter's signature: "Unterschrieben" or "Unterschrift ausstehend" (was "Bestätigt" and "Bestätigung durch SB ausstehend"; decided by the developer 2026-12-24); the Schulbegleiter's own day view says "Unterschrift ausstehend" too.
- **Why:** A Schulbegleiter can be with two children on one day, so chips at the top could not say which block is whose. The block itself names its person and opens what belongs to it.
- **Status:** Built in #TBD (calendar feedback). In the child's calendar it now sits in the person's card of the block's panel ("One panel per Stundenplan block", below).

### One panel per Stundenplan block, and a handle to move it

- **Date:** 2026-12-24 (decided by the developer, from partner feedback)
- **Decision:** In the child's calendar a click anywhere in a Stundenplan block opens the same panel. On top the block's overview: the Stundenplan (e.g. 08:00–12:30), who is there when, what is missing ("Ohne Eintrag von Jonas Vogel: 10:00–12:00 Uhr", violet with the "−" circle like the calendar, not red), "Stundenplan bearbeiten", "Block an diesem Tag entfernen" and, on a day changed by itself, "Wieder den Wochenstundenplan verwenden". Below one card per person: a Schulbegleiter's with "Zuweisung bearbeiten", "Vertretung eintragen", their entries of the day and "Löschen"; a Vertretung's with "Vertretung bearbeiten"; time without Zuweisung with "Zuweisung anlegen" (and "Wieder hinzufügen" for a ghost). Where the click was only decides which card is open; the others are collapsed. Moving the block has its own handle (⋮⋮) left of the block's time: dragging moves it, a click or Enter opens its times. A missing span that ends now, today, while the planned time goes on reads "10:00–10:59 (bis jetzt)" instead of "… Uhr".
- **Why:** To see a block's details an admin had to hit the thin top edge, and new admins didn't find it; a click elsewhere opened something else, and a click on the top edge could move the block by accident. "10:00–10:59 Uhr" read like a typo for a day still running.
- **Status:** Built in #TBD (calendar feedback).
- **Update 2026-12-26 (decided by the developer):** "Stundenplan bearbeiten", "Wieder den Wochenstundenplan verwenden" and "Block an diesem Tag entfernen" stand at the bottom of the panel, below the cards. On a wide screen the line with the week, "Heute" and "Legende" (with the legend, when open) stays in view while the week scrolls, in both calendars.

### The child's calendar has a details column: the week and what to check

- **Date:** 2026-12-25 (decided by the developer)
- **Decision:** From a window of 1200 px the child's calendar has a column on the right.
  - While no block is open it shows "Diese Woche": the hours of the Stundenplan, recorded and "ohne Eintrag", and "Zu prüfen": someone's time without their entry, time without Zuweisung, a sick Schulbegleiter nobody stands in for, and entries made while sick. The same on several days is one line with its days; a click on a day opens its block. Überstunden are not listed: they are recorded, nothing is open.
  - A click in a block opens the block's panel there instead of on top of the calendar, so the week stays visible; "Diese Woche" or Esc goes back. On a narrower screen the panel still opens at the block, since the days would get too small beside a column; on the phone in its sheet.
  - Everywhere, a person's card first shows what is there (their entries), then "Bearbeiten" opens the form. "Entfernen", "Vertretung löschen" and "Block an diesem Tag entfernen" are quiet red text, no longer solid red buttons.
- **Why:** A click opened an edit form that covered the calendar, where an admin mostly wants to look something up; and what needs attention had to be found block by block.
- **Status:** Built in #TBD (calendar rework). The numbers are the calendar's own display, not the billing's.

### The phone's week strip says how each day stands

- **Date:** 2026-12-25 (decided by the developer)
- **Decision:** On the phone both admin calendars share one week strip (`DayStrip`). Under each date is one rail in the look of the blocks' rails: filled (recorded), outlined (planned), hatched amber (something to check) or solid amber (only Überstunden); days off are tinted. In the child's calendar "something to check" is the same as in "Zu prüfen" of the details column. The "+" sits beside the day's date, a block marks a thing once, with its words, and time without Zuweisung says so instead of only "!".
- **Why:** The coloured dots were the same on nearly every day and explained nowhere, and one missing entry was marked three times in the same block.
- **Status:** Built in #TBD (calendar rework).

### The Schulbegleiter's week is one row per day

- **Date:** 2026-12-25 (decided by the developer)
- **Decision:** The "Woche" tab shows a row per day instead of seven columns with an hour grid: the children's names and times, a rail on the left as in the admin calendars (filled = recorded, outlined = Stundenplan), the ⇆ mark of a Vertretung, holidays, "Krank" and the day's own hours. A tap opens the day. An entry stands in for the same child's Stundenplan at that time, and for the Vertretung it was recorded for. The day view's week strip is the shared `DayStrip` with the same marks, and the month of the "Lehrer Ansicht" draws its days the same way: a rail for recorded time, icons for Vertretung, sick days and holidays, whose names stand under the month. The month leaves out the Stundenplan, which is loaded only for the weeks around today. The day view's boxes share one card (`DayCard`) with the same rail; a sick child, the own sick day and holidays keep the colour and icon they have in the admin calendars.
- **Not shown: missing entries.** The app is given a child's whole Stundenplan on a day the Schulbegleiter is assigned, not the times of their Zuweisung. Someone assigned 08:00–10:00 would see 10:00–13:00 marked as missing. Showing it needs their own times from the server first.
- **Why:** Seven columns on a phone left about 45 px each, so names and times were cut off, and the colours differed from the admin calendars.
- **Status:** Built in #TBD (calendar rework).

### One look for all calendar screens and the entry form

- **Date:** 2026-12-25 (decided by the developer: checked for inconsistencies)
- **Decision:**
  - Amber means only "something to check or to do", in the forms' notices too. What is only information is grey. A chosen kind of entry in "Neuer Eintrag" is black, whichever it is; Vertretung was orange and Krank red, as if something were wrong.
  - The admin's calendar of a Schulbegleiter shows a block's details first and the form after "Bearbeiten", as the child's calendar does. Its week line names what it counts ("Ohne Eintrag 9:00 h", "Überstunden 1:30 h") instead of "−9:00" and "+1:30".
  - The notes in a block are short enough for the narrow days beside the details column: "0:45 fehlt", "vertritt Lea H.", "krank, offen". Tooltip, label and details keep the full words.
- **Status:** Built in #TBD (calendar rework).

### Requests still to be checked show in the Schulbegleiter's week

- **Date:** 2026-12-26 (found in a review; agreed with the developer)
- **Decision:** Work by a typed name that the admins still have to check shows in "Woche" and the week strip too, as recorded, with "wird geprüft", whatever the child filter says. The month of the "Lehrer Ansicht" leaves it out: the teacher signs only what counts already.
- **Status:** Built in #TBD (calendar rework).

### Adding from "+": choose, then tap

- **Date:** 2026-12-24 (decided by the developer)
- **Decision:** The day's "+" offers four entries, each with the legend's colour and mark: "Zuweisung" (blue), "Vertretung" (orange ⇆), "Schulbegleiter krank" (stone, bed) and "Kind krank" (pink, thermometer); the two sick entries replace "Krankheit" and reuse the sick-day dialogs. In the child's calendar "Schulbegleiter krank" asks who (those assigned that day first); in the Schulbegleiter's calendar the person is given and "Kind krank" asks which child (that day's first). For a Zuweisung or a Vertretung the admin first chooses the person (in the Schulbegleiter's calendar: the child), then taps the section it is for: a banner says what to tap ("Zuweisung für Jonas Vogel: Tippen Sie auf den Abschnitt im Stundenplan, für den sie gilt." / "Vertretung durch Mira Albers: Tippen Sie auf den Abschnitt der Person, die ausfällt."), only that day can be used, Esc, "Abbrechen" or another week ends it (inside the detail sheet the first Esc ends the placing and only a second closes the sheet; an Esc in a card or question on top belongs to that). The instruction goes to a live region that each calendar keeps mounted, so screen readers announce it, and it describes every tappable section (`aria-describedby`), so it is read with the section the focus moves to. The tap opens a card with the section's time (editable), "Nur dieser Tag" / "Ab diesem Datum" and "Anlegen". A Zuweisung tapped onto someone else's asks "Lea Hoffmann ersetzen" (preselected; their Zuweisung loses the time in the scope chosen) or "zusätzlich zu Lea Hoffmann" (two at once, shown in Handlungsbedarf). "Ersetzen" from a date inserts the replaced person's shorter Zuweisung: it runs until their next planned version, which stays (decided by the developer 2026-12-24, as for every plan version: a version runs until the next one), and the card says so ("Die geplante Zuweisung von Lea Hoffmann ab 07.12.2026 bleibt; ersetzt wird nur die Zeit bis dahin."). The assigned person's "Ab diesem Datum" still replaces their own later versions, with the existing warning; the full insert rule and a timeline of versions come in a separate branch. "Ersetzen" never changes entries: what the replaced person recorded in that time that day stays, and the card warns first ("Lea Hoffmann hat an diesem Tag schon 08:00–10:00 erfasst. Der Eintrag bleibt und zählt dann als Überstunden."; decided by the developer 2026-12-24). A day without a Stundenplan offers "Zeit eingeben". A Vertretung can only be tapped onto someone assigned; it stands in for them, their Zuweisung stays. "Wer springt ein?" lists the free first, then those planned elsewhere ("hat 08:00–10:00 bei Ida Winter"), then those reported sick that day, disabled. A person's card in a block offers "Vertretung eintragen" with the person set. In the Vertretung form, "Wer fällt aus?" replaces "Wer wird vertreten?" and collapses to one line when only one person is out ("Lea Hoffmann (krank) · 08:00–10:00", without "Für"); "Wer springt ein?" replaces "Vertreter". The server gained what the cards need: one child's date (`getChildDayAction`), who is busy when (`listBusyTimesAction`), who is sick (`listSickSchoolAssistantsAction`), all admin-only and read-only, and "ersetzen" in the Zuweisung change.
- **Why:** Chosen times in a form didn't show where they land; tapping the section does, and "ersetzen" makes a plan change like "Jonas takes over Lea's Monday morning from 01.02." one step instead of two.
- **Status:** Built in #TBD (calendar feedback).

### Questions before deleting use the app's own dialog

- **Date:** 2026-12-24 (decided by the developer)
- **Decision:** In both calendars, deleting asks in the app's own dialog, never the browser's: an entry ("Eintrag 08:00–10:00 von … löschen?", "Er lässt sich in der Historie des Kindes wiederherstellen."), a Vertretung ("Vertretung löschen?", "… vertritt dann nicht mehr für …") and a change that leaves a Vertretung with nothing to cover ("Trotzdem speichern?"). The Vertretung's button says "Vertretung löschen", and the substitute's entries below it are headed "Einträge an diesem Tag", so the two deletes can't be mistaken for each other. `useConfirm` in `src/components/use-confirm.tsx` is the shared hook. Questions elsewhere in the app that still use the browser's `confirm()` are older and unchanged.
- **Why:** The browser's box looks different in every browser, can be switched off for a page, and broke the look of the calendar. A bare "Löschen" next to the entries left open what it deletes.
- **Status:** Built in #TBD (calendar feedback).

### The Stundenplan block is the frame, and shows who is there when

- **Date:** 2026-12-24 (decided by the developer, from partner feedback)
- **Decision:** In the child's calendar there are no name chips in the day head any more. The Stundenplan block is the frame; inside it one section per Zuweisung, with the person's name, divided by a line. A Vertretung's section has an orange edge and the swap icon, a sick Schulbegleiter's is warm grey with a bed icon, and time nobody is assigned to is a section "ohne Zuweisung" with a "!", which opens a new Zuweisung for exactly that time; it shows only its mark, since its words were cut off everywhere (label and tooltip: "ohne Zuweisung, 13:30–15:00"). A click anywhere in the block opens its panel, and a handle moves it (see "One panel per Stundenplan block"). A section under 30 minutes shows initials; a name that doesn't fit is cut short ("Lea Hoff…"); the full name is in the tooltip and the accessible label. In the Schulbegleiter's calendar every Zuweisung is its own block with the child's name; the child's Stundenplan is not drawn there (see "A Schulbegleiter's calendar shows no time 'ohne Zuweisung'"). The day head keeps chips only for what has no place in a block: a Zuweisung outside the Stundenplan or of a child without one, a Vertretung with nothing to cover (struck through), and every Zuweisung and Vertretung on a child's sick day, so an admin can still change them.
- **Why:** One place per question: the block says who is with the child when, the day head says what is special about the day.
- **Status:** Built in #TBD (calendar feedback).

### Where a day leaves out part of the weekly plan, the weekly plan shows as a ghost

- **Date:** 2026-12-24 (decided by the developer, from partner feedback)
- **Decision:** When a day's own Stundenplan or Zuweisung leaves out part of the weekly one, the weekly block shows there faint and dashed with "Wieder hinzufügen". In the child's calendar this is the Wochenstundenplan, in the Schulbegleiter's the weekly Zuweisung (also on a day with nothing else planned). "Wieder hinzufügen" brings back only the ghost's time; the day's other changes stay. Once the day has the weekly time again, its own change goes. A Stundenplan ghost saves on the click, since adding time takes nothing away, and a message says what changed; a Zuweisung ghost opens a panel that names what the day will have ("Mit „Wieder hinzufügen“ kommt nur 10:00–12:00 dazu; an diesem Tag dann: 08:00–09:00, 10:00–12:00") before anything is saved, by the same rules as any change of the day (a time outside its Stundenplan is refused with a message; a Vertretung that would be left with nothing to cover is asked about). Resetting the whole day stays a separate action: "Wieder den Wochenstundenplan verwenden" in the Stundenplan's details ("Setzt den ganzen Tag zurück: Alle Änderungen am Stundenplan dieses Tages gehen verloren.") and "Wieder den Wochenplan verwenden" in "Zuweisung bearbeiten" ("Setzt den ganzen Tag zurück: Alle Änderungen dieses Tages gehen verloren, es gilt wieder die wöchentliche Zuweisung (…)"). "Zurücksetzen" and the chip "Kein Unterricht · nur dieser Tag" go.
- **Why:** What is missing on a day is shown where it would be, and brought back where it is seen. Bringing back the whole weekly plan from one ghost undid the day's other changes without a word (found in review).
- **Update 2026-12-24 (decided by the developer):** A ghost of the weekly Zuweisung in the child's calendar is no narrow column of its own any more. Where its time is now without Zuweisung, that section carries it at full width: a dashed outline, the ↺ mark next to the "!", and the tooltip "Lea Hoffmann ist hier normalerweise eingeteilt (08:00–10:00)"; a click offers "Wieder hinzufügen" and "Zuweisung anlegen". Where someone else covers that time now, only the dashed outline stays behind their section, and their card offers the same "Wieder hinzufügen".
- **Status:** Built in #TBD (calendar feedback).

### Colours and marks, the same in both calendars

- **Date:** 2026-12-24 (decided by the developer, from partner feedback)
- **Decision:** Always on, with no setting: blue is the plan (filled: recorded; striped: open; faint with "!": ohne Zuweisung). Überstunden violet with "+", Minusstunden violet hatched with "−". Kind krank pink, Schulbegleiter krank warm grey (stone), Ferien green, Vertretung orange, each with an icon (palm tree, thermometer, bed, swap). Holiday chips read "Ferien" in both calendars, with the holiday's name and end in the tooltip. One legend for both calendars, without "ohne Zuweisung" in the Schulbegleiter's (2026-12-25). Checked: every text and mark meets WCAG AA (4.5:1; the lowest, "−" on the violet stripes, 4.7:1); the Minusstunden stripes and the sick frame were raised to 3:1 against the grid. Under simulated deuteranopia and protanopia (Machado 2009) violet stays clearly apart from pink and from stone; pink and stone come close under deuteranopia (CIEDE2000 about 7), so the two sick days are told apart by their icon and their words, never by colour alone.
- **Why:** Red meant three things (a sick child, a sick Schulbegleiter, a deviation), and colour alone fails colour-blind admins.
- **Status:** Built in #TBD (calendar feedback). A "colour-blind mode" setting was not needed: the marks are always there.
- **Update 2026-12-25 (decided by the developer): quieter colours.** They replace the colours named in the older calendar entries: slate is the plan (instead of blue), amber is anything to check (Minusstunden, Überstunden, ohne Zuweisung; instead of violet and blue), sky is a Vertretung (instead of orange). Pink, stone and green stay. The colour sits in a rail on the left of each section, filled (recorded), outlined (planned) or hatched (missing), and the marks stand in words where there is room; the legend opens from a button.
- **Update 2026-12-24 (decided by the developer):**
  - Every mark is a solid circle with a white glyph, the same size (16 px) in the blocks and in the legend, so it stands out on stripes: "−"/"+" violet-600, "!" (ohne Zuweisung) and ↺ (normalerweise eingeteilt) sky-700, ⇆ orange-700, the bed stone-600. White on them: 5.9, 5.9, 5.2 and 7.6:1.
  - One mark per meaning: where the violet "−" or "+" already shows, the red "!" is gone, and gaps carry no red "!". Red stays free for something truly urgent.
  - Someone planned whose time is over without an entry of their own, while someone else's entry fills that time (both planned "zusätzlich", or a stand-in nobody entered), is shown like any missing hours (decided by the developer 2026-12-24, option b): the violet "−" on that person's own section, with the tooltip and screen-reader text "kein Eintrag – erfasst von Jonas Vogel", and in the block's panel the violet line "Ohne Eintrag von Lea Hoffmann: 08:00–10:00 Uhr – erfasst von Jonas Vogel". The child's time stays "erfasst" (blue), so billing is unchanged. The red "!" ("Ohne eigenen Eintrag") is gone from the calendar and from the legend; there is no red mark left. No "Als Vertretung eintragen" button: the admin asks the person to record it, or enters them as sick or the Vertretung by hand.
  - The legend is larger (14 px text in the text colour) and shows each item only in the colours the calendar draws it with: Ferien and Kind krank as the day-head chips, erfasst and Minusstunden with the block's frame, Vertretung as the orange edge with its mark. Tests check both directions: the legend draws only the calendar's colours (`plan-boxes.test.tsx`), and the child calendar draws each legend item's mark, chip and fill where it shows that meaning (`week-calendar.test.tsx`).

### The child's calendar says when someone else was there, or a sick person recorded

- **Date:** 2026-12-25 (decided by the developer)
- **Decision:** Three hints in the child's calendar; hours and billing stay as they are.
  - A Vertretung someone reported themselves still counts as cover for its own times, so no hours are missing. The section of the person assigned now says so: "⇆ vertreten von Anna Schmidt", and the block's panel "Vertretung selbst gemeldet: Anna Schmidt, 08:00–13:00 Uhr". Covered for all of their time, the person is struck through as "vertreten". It is information, not a warning: they have nothing to record.
  - An entry of someone reported sick that day gets an amber triangle, "Eintrag trotz Krankmeldung", on their own section, else on the first one at its time. The panel names it: "Anna Schmidt ist krank gemeldet, hat aber einen Eintrag 08:00–12:00 Uhr". One of the two is wrong, so an admin checks it. The entry counts as recorded all the same.
  - Someone without an account is named like everyone else when their time is over without an entry, with "(hat noch kein Konto)". Until then they were left out.
- **Why:** On two days next to each other one named a missing entry and the other said nothing, though in both someone else had recorded the time. A block filled by a reported Vertretung looked as if the person assigned had been there.
- **Status:** Built in #TBD (calendar feedback).

### Work and an own sick report on the same day: the form warns, but saves

- **Date:** 2026-12-25 (decided by the developer)
- **Decision:** In "Neuer Eintrag", work of any kind (Direkt, Vertretung, Indirekt, pool work) on a day the Schulbegleiter is reported sick themselves, by their own report or an admin's, shows an amber warning under the date before they sign. The other way round, an own sick report on a day with recorded work warns too and names the times. Both can still be saved, and the work counts as recorded; the child's calendar marks it "Eintrag trotz Krankmeldung". The form knows the days the page has loaded (six months back) and the week shown; for another date it says nothing.
- **Why:** The Schulbegleiter knows best which of the two is wrong, and can put it right at once. Warn rather than block, as for work on a child's sick day: a sick report can be wrong, or they went to work later that day.
- **Status:** Built in #TBD (calendar feedback).

### A Schulbegleiter's calendar shows no time "ohne Zuweisung"

- **Date:** 2026-12-25 (decided by the developer)
- **Decision:** The admin's calendar of a Schulbegleiter no longer draws the children's Stundenplan faint behind the blocks, and its legend has no item "ohne Zuweisung". Otherwise the legend is the same as in the child's calendar, which keeps showing time "ohne Zuweisung". The server no longer sends the children's lessons for this calendar.
- **Why:** A Schulbegleiter can be assigned to several children at the same time, so time without a Zuweisung says nothing in their calendar. The faint blue looked like the legend's "ohne Zuweisung": a day fully covered by a Vertretung looked as if nobody was there.
- **Status:** Built in #TBD (calendar feedback).

### The week grids show 06:00–17:00, widened to what lies outside

- **Date:** 2026-12-24 (decided by the developer, from partner feedback)
- **Decision:** Both desktop week calendars (child and Schulbegleiter) show 06:00–17:00 by default, instead of 06:00–21:00. A week widens by itself, to the full hour, to anything drawn outside that range: a Stundenplan block, an entry, a ghost of the weekly plan, and while placing a Zuweisung the child's blocks (a Zuweisung or Vertretung is drawn only inside the Stundenplan, so the blocks cover it). Example: an entry until 17:45 shows that week up to 18:00; the next week, without it, ends at 17:00 again. Nothing is ever cut at the edge any more. "Früher (00:00–06:00)" above the hours and "Später (17:00–24:00)" below open the rest of the night and the evening, each with "ausblenden" when open. The browser remembers both for the signed-in admin (localStorage under the user's id, two yes/no values and nothing else, removed on signing out); "Heute" and the week arrows keep them. A block moves and a new block is dragged out only within the hours shown, so moving one into the evening needs "Später" first. The line for "now" shows only inside the hours shown. The phones show the day as a list without a time axis, so nothing changes there.
- **Why:** The hours after 17:00 were almost always empty and pushed the school day into a small part of the screen; cutting a block at the edge hid time silently.
- **Status:** Built in #TBD (calendar feedback).

### Handlungsbedarf arranges a Vertretung with the calendar's card

- **Date:** 2026-12-24 (decided by the developer)
- **Decision:** "Vertretung eintragen" ("Vertretung fehlt") and "Vertretung ändern" ("Vertretung krank") in Handlungsbedarf open the calendar's Vertretung card instead of a plain list: "Wer fällt aus?" preselected as one line with the time still open ("Anna Schmidt (krank) · 08:00–12:30"), "Wer springt ein?" in the calendar's order, and "Die ganze Zeit von …" or Von/Bis. The card loads the child's date first (`getChildDayAction`). "Wer springt ein?" gets a third group, in the calendar too: "Krank gemeldet", last, everyone reported sick that day, disabled, with "an diesem Tag krank gemeldet"; the person who is out is never offered. The server says who is sick (`listSickSchoolAssistantsAction`, admin-only): profile ids only, the same list for every admin, never a reason or a note. "Die ganze Zeit" for someone partly covered already saves one Vertretung for each time still open (the server refuses one over the covered part; this was a bug of the calendar's card too), in one call (`createVertretungAction` with `times`) and one transaction: if one time is refused, none is saved, so nothing is left half done (review 2026-12-24). The wording: "Vertretung für Emil Brandt durch Mira Albers – Mira Albers war an diesem Tag selbst krank gemeldet.", and the badge "Vertretung krank" instead of "Vertreter krank".
- **Why:** The list showed neither who was free nor who was already planned or sick, so an admin could book someone busy or sick without noticing. One card for both screens keeps the rules in one place.
- **Status:** Built in #TBD (calendar feedback).

### "Geplant" is the time the Schulbegleiter was expected to work

- **Date:** 2026-12-24
- **Decision:** The week's "Geplant" in the Schulbegleiter's calendar counts only time they were expected to work: their Zuweisungen and Vertretungen within the child's Stundenplan, without the child's sick days, holidays and their own sick days. A Zuweisung that meets no lesson that day plans nothing, and the calendar sends no day for it. Work they record on their own sick day counts as Überstunden ("+") against "Geplant" 0, in the day (violet with "+", "Überstunden (+)" in the block's details) and in the week's total: Geplant 4:00 and Erfasst 5:30, 1:30 of it on the sick day, shows "+1:30" (decided by the developer 2026-12-24).
- **Why:** "Geplant 8:00 h" on a week in which the Schulbegleiter was sick for two days made Minusstunden out of a sick day. Work on a sick day counted as "Erfasst" with no "+" anywhere, so the totals didn't add up and the admin didn't see it; now they see it and can check or delete the entry.
- **Status:** Built in #TBD (calendar feedback).

### A partly covered sick day names the time still open

- **Date:** 2026-12-24
- **Decision:** In Handlungsbedarf, a sick Schulbegleiter whose time a Vertretung covers only in part is listed as "nur teilweise vertreten", with the time still open ("offen: 10:00–12:00").
- **Why:** The card said "keine Vertretung eingetragen" although a Vertretung was there, so admins looked for a substitute they already had.
- **Status:** Built in #TBD (calendar feedback).

### A Zuweisung or a Stundenplan block ends after it starts

- **Date:** 2026-12-23
- **Decision:** A Zuweisung and a Stundenplan block end after they start, as an entry does ("Ende muss nach Start liegen."): 22:00–02:00 and 08:00–08:00 are refused when a block is created, and when it is moved, resized or edited. Every save sends all blocks of a date or weekday with their times and is checked as a whole. "Ganzer Tag" has no times and is allowed for a Zuweisung.
- **Why:** A change was saved as sent, so a drag could store "25:00" or a block from 13:00 to 12:00.
- **Status:** Built for [#580].

### A saved Zuweisung or Stundenplan block keeps its weekday

- **Date:** 2026-12-23
- **Decision:** The server allows only what the interface does: the weekday of a saved Zuweisung or Stundenplan block stays. No screen changes a saved Zuweisung: the child's calendar only creates and deletes them. A Stundenplan block's drag in the calendar stays in its day, and the phone's edit dialog changes a block of the day shown, so both send the block's own weekday. A change that names another weekday is refused and changes nothing: "Der Wochentag lässt sich nicht ändern. Bitte den Eintrag löschen und am neuen Tag neu anlegen." This is checked before the times, since new times can't make a move possible. To move a block to another day, an admin deletes it and creates it on the other day, as before. A change with the block's own weekday, or without one, saves as before. So a Stundenplan change rewrites the upcoming Vertretungen of one weekday only (see "A Stundenplan change reaches only upcoming Vertretungen").
- **Why:** The server accepted a weekday no screen sends, and a moved Stundenplan block rewrote the upcoming Vertretungen of two weekdays in one save. Another weekday is refused rather than ignored, so a save never looks as if it moved a block that stayed.
- **Status:** Built in [#599]; replaced on 2026-12-23 by the history per weekday ("Stundenplan and Zuweisungen are separate plans, with a history per weekday"): a save names a weekday or a date and replaces its blocks as a whole, so there is no saved block that could move, and no Vertretung is rewritten.

### A Vertretung with several blocks is recorded block by block

- **Date:** 2026-12-21
- **Decision:** A Vertretung whose day has several blocks (08:00–10:00 and 11:00–13:00) is recorded as one entry per block. "Neuer Eintrag" offers each block until the Schulbegleiter has an entry for the child that day whose time overlaps it, and no longer offers the Vertretung once every block has one. An entry that covers only part of a block (08:00–09:30) takes the whole block, as does an entry whose times differ a little from the plan (08:10–09:50): the overlap check refuses the block at that time anyway ([#478]). Work and indirect entries count (indirect hours did not before), since the overlap check refuses a Vertretung at the time of either. Time that is really missing can still be typed in with the child's name. Withdrawn entries don't count.
- **Why:** The form hid the whole Vertretung after the first entry, so the second block had to be typed in by hand.
- **Status:** Built in the entry form in [#515], a follow-up of [#469] (split days in the child's calendar, fixed in [#500]).

### The map and Handlungsbedarf read the plan of the day

- **Date:** 2026-12-22 (that the map shows the substitute instead of the regular Schulbegleiter, confirmed by the developer)
- **Decision:** The admin map ("Karte") shows the plan of the day chosen. A child whose school is off that day (a public or school holiday of the school's holiday plan, both ends included) is not on the map, also with a Vertretung planned for that day, since direct work is refused on such a day. Nor is a child without lessons that day; a Schulbegleiter whose time meets no lessons is left out (2026-12-26). On a day with a Vertretung for the child, the map shows its substitute in place of the Schulbegleiter it replaces entirely, and both when it covers only a part of their time, as the child's calendar and the preselection of an admin's new entry do; a child covered only by a Vertretung that day is on the map too. The school's card names each Schulbegleiter of a child once. Absent children stay hidden, as before. In Handlungsbedarf, "Schulbegleiter krank, keine Vertretung" ("Vertretung fehlt") and "Vertretung krank" (formerly "Vertreter krank": the substitute of a Vertretung is sick that day themselves) leave out a child who needs nobody that day: its school is off (today's school and its plan, as for the Zuweisungen), or the child is reported sick itself, whose absence still shows as "Info". The map does not read the Schulbegleiter's own sick days: a sick Schulbegleiter or substitute stays on it, and Handlungsbedarf shows the open cases.
- **Why:** Admins planned on wrong information: a child shown on its holidays, the substitute missing from the map, and requests for a substitute, or for another one, that nobody needed ([#437], [#439], [#440]).
- **Status:** Built in [#581].

### A request is assigned only as what it is

- **Date:** 2026-12-22
- **Decision:** An admin assigns a Vertretung request only as a Vertretung, and an indirect-service request only as indirect service. The Vertretung's assignment refuses an indirect-service request ("Antrag ist keine Vertretung.") and changes nothing, as the indirect service's assignment already refused a Vertretung request ("Antrag ist keine indirekte Leistung.").
- **Why:** Assigned as a Vertretung, an indirect-service request became direct work as a Vertretung (which gives the Schulbegleiter the child's calendar for that day) and lost its note ([#463]).
- **Status:** Built in [#586].

### A typed name looks the same to the Schulbegleiter whether it matches or not

- **Date:** 2026-12-24 (decided by the developer on 2026-12-18; refined on 2026-12-23: the automatic matching stays; and on 2026-12-24: the Schulbegleiter answers whether they mean their own child, and "Gleicher Name" goes)
- **Decision:** When a Schulbegleiter types a child's name for a Vertretung or for indirect service, what they see never depends on whether a child of that name exists elsewhere:
  - The entry form fills in times, quarter hours and a "schulfrei" hint only for a child the Schulbegleiter sees anyway: one they support with a Zuweisung, one with a Vertretung planned for them that day, or one of a Vertretung they reported that day once an admin has checked it. For any other name it fills in nothing; the form looks up no name.
  - When the typed name is that of one of those children, the form asks before it saves (decided by the developer on 2026-12-24): "Meinen Sie das Kind Max Müller, das Sie begleiten?", or for a planned Vertretung "Meinen Sie das Kind Max Müller, für das Sie an diesem Tag als Vertretung eingetragen sind?", with "Ja" and "Nein, ein anderes Kind". When two of them have the name, it offers each of them with that day's times (the Stundenplan, or the planned Vertretung's times) and "Nein, ein anderes Kind". It asks whether or not another child has the name, so it tells the Schulbegleiter nothing they don't know already. It shows the child's name and times only: the Schulbegleiter's start page shows no school, so the question doesn't either.
  - It asks only about a name typed by hand (decided by the developer on 2026-12-24). A name the form filled in itself, from the Schulbegleiter's own list, is the answer: a planned Vertretung tapped under the times or filled in as the day's only one, and the day's child pre-filled for indirect service. The form sends "Ja" for that child, and the server checks it as any "Ja". A filled-in name the Schulbegleiter changes counts as typed, and the question comes again. A pick counts on its date only: on another date the name is asked about, or sent as typed. A name the Schulbegleiter typed is never replaced by a fill-in, also not when the date changes to a day with one planned Vertretung: that Vertretung is still offered to tap.
  - "Ja", or one of the children picked: the entry is saved at once for that child ("Vertretung gespeichert.", "Indirekte Leistung gespeichert"), and refused on the child's day off or at a time they have for the child already.
  - "Nein, ein anderes Kind" takes the way of a name of none of their children (below): "Erfasst, die Verwaltung prüft.", and the admins' queue as "Offen", without a child. It is never matched on submission, also when exactly one other child has the name: the admin picks the child, with the school, cost bearer, pool and regular Schulbegleitung that tell children of the same name apart.
  - The server decides from the answer, not from what the form showed. A child the answer names must be one of the caller's children under that name on that day, or the save is refused ("Die Auswahl des Kindes passt nicht mehr. Bitte laden Sie die Seite neu und versuchen Sie es erneut.") before anything is stored, with the same message whether or not that child exists. A name of one of their children without an answer (a page from before the question, or one without that day's plan) goes to the queue as "Offen" and is never matched.
  - Until 2026-12-24 such an entry was saved at once without a question; a name that two of their children shared stood for the planned one whose block overlapped the entered time. When another child had the name too, the admins got a note on the entry in Handlungsbedarf ("Gleicher Name", decided 2026-12-23) to confirm. The note is gone: none is written, Handlungsbedarf neither shows nor confirms the old ones, and the hand-over never waited for them. The old notes stay in the database (table `shared_name_check`) until a later migration drops the table. Until 2026-12-23 a name another child had too went to the admins' queue.
  - Every other name gets "Erfasst, die Verwaltung prüft." and shows on the start page as waiting for the admin, with the typed name and times, until an admin has dealt with it. The hand-over waits for it.
  - A name that matches exactly one child is still matched on submission: the request is stored as assigned to the child, with the signed entry, so it is billed as before. The entry is the Vertretung; nothing is planned for it (since the calendar rework, 2026-12-23). Indirect service gets its signed entry, linked to the request. Until an admin has dealt with the match in Handlungsbedarf, the Schulbegleiter sees the request as open and the entry and Vertretung don't show. A name that matches no child, or several, goes to the admins' queue as before.
  - In Handlungsbedarf, the requests of a kind (Vertretungen, indirect service) are one list by date, then time, then in the order they were sent: the open ones ("Offen") and the matched ones that wait for the admin ("Zugeordnet"). For a match the admin has three choices:
    - "Bestätigen" (per row, or "Alle Zuordnungen bestätigen" for every match of the list, recorded in the order of the list): the Schulbegleiter then sees the Vertretung assigned, as after an admin assigns an open request.
    - "Anderes Kind": the match's entry goes, and the chosen child is assigned as an open request is, with the same checks (the school's days off, the Schulbegleiter's entries at that time, the hand-over). The Schulbegleiter sees that child as after an assignment. Refused, it changes nothing.
    - "Ablehnen": the match's entry goes, and the request is declined as an open one; the Schulbegleiter sees it as after a declined request.
  - An admin who deletes the entry of a match elsewhere before dealing with it (in the child's calendar) sends the request back to the list as open, without a child. The Schulbegleiter keeps seeing it as open.
  - Each row shows the day and times, the Schulbegleiter, the typed name, and for a match the child with what tells it apart from a child of the same name: its school, cost bearer, pool (if any) and regular Schulbegleitung (assigned now or from a later date, not one whose Zuweisung has ended). The child picker shows the same for every child. Nothing else of the child is loaded (no notes, no Bescheid).
  - A matched child whose school is off that day, or a time the Schulbegleiter already has an entry for with that child, is not matched: the request goes to the queue, and the admin's decision refuses it. Before, the Schulbegleiter's form refused it.
  - The Schulbegleiter can withdraw a request that waits for the check like an open one; its entry goes with it.
  - Requests matched before 2026-12-23 stay as they are, shown as assigned.
- **Why:** A Schulbegleiter should learn about a child through the admins' planning, not through what the entry form answers to a name. Keeping the automatic match keeps billing and the admins' work as they were; confirming a match is one click, for many at once. One list for every request, matched or not, with what tells children of the same name apart, lets an admin see a wrong match and fix it in the same place (decided by the developer on 2026-12-23). The question for a name of their own child lets the person who knows the child decide, with one click, so a wrong assignment becomes very hard; and Handlungsbedarf loses the "Gleicher Name" notes, which came up for every entry under a name another child had too, nearly always for the right child, and would have grown with the number of entries (decided by the developer on 2026-12-24).
- **Status:** Built (branch `feat/name-entries-admin-check`), the one list included. The question to the Schulbegleiter built in #646, which removed the "Gleicher Name" note. Follow-up: a migration that drops the unused `shared_name_check` table (the audit action `ENTRY_SHARED_NAME_CHECKED` stays, for the records already written). Open: an admin's correction of an unconfirmed entry shows in the Schulbegleiter's "Änderungen bestätigen" before the confirmation; "Anderes Kind" is the way to change the child. An admin who restores an entry that "Anderes Kind", "Ablehnen" or a delete took back gets it back unsigned, as any restored entry, next to whatever became of the request; the history doesn't point that out yet. With the calendar rework (2026-12-23), a match writes no planning rows, a Vertretung an admin planned stays when a match is taken back, "a child of their own" is one with a Zuweisung in the week of the day, and a child matched but not yet checked can't be chosen for further entries until the check.

## 5. Master data

### Deleting a pool with signed hours needs a typed sentence

- **Date:** 2026-12-19 (first decided 2026-12-18)
- **Decision:** Deleting a pool stays possible. If the pool has signed hours, the dialog names their exact number, and the admin must type "Ich bestätige, dass diese Stunden danach nicht mehr abgerechnet werden können." The sentence is matched as leniently as for deleting a Schulbegleiter, with the same shared matcher. Without signed hours the normal confirmation stays.
- **Why:** The hours stay in the database but belong to no pool, so no export can bill them any more.
- **Status:** Built in [#493] ([#397]).

### Deleting a pool locks in the app's order

- **Date:** 2026-12-23
- **Decision:** Deleting a pool locks the pool, then its children, then its Schulbegleiter's profiles, then its entries: the order of the rest of the app (pool, child, profile, user, entries). It locks the children and profiles by primary key, read just before its transaction. If a child or Schulbegleiter joined the pool in between, nothing is deleted, the admin reads "Der Pool wurde gerade geändert. Es wurde nichts gelöscht. Bitte prüfen Sie ihn und versuchen Sie es erneut.", and the page loads the pool again. Changing a pool's members takes the members who leave off one by one, by primary key, after a plain read, not with one update over the pool's range of the `poolId` index.
- **Why:** It locked the pool, then its entries, and wrote the profiles last. So deleting a pool and one of its Schulbegleiter at the same moment could deadlock ([#527]), and so could deleting a pool and an own entry of one of its Schulbegleiter (review of [#586]). One admin then saw a generic error.
  - The refusal is about the locks, not about what the admin saw: a member who joined a minute before the click is taken off the pool like any other. The member list is fixed when it is read, before the transaction, so that the read doesn't fix the transaction's snapshot. A member who joined after that read has no lock in the app's order, and the delete would still write their row, through `ON DELETE SET NULL`. Refusing keeps every row the delete writes locked in that order; the admin's second try reads the list again.
  - A range update over a pool's members locked one entry past the range: the first member of the pool next in the index. Deleting that pool or that member holds the member's row first and needs the index entry later, so a member change of one pool could deadlock with deleting the next pool, or the next pool's first child or Schulbegleiter. The last two are older than [#586]; the same change fixes them.
- **Status:** Built in [#586].

### Deleting a child shows what it affects and needs a typed sentence

- **Date:** 2026-12-21
- **Decision:** Deleting a child stays possible, and what it does to the data stays as it is: the child's Zuweisungen, Stundenplan, sick days and planned Vertretungen are deleted; its entries (signed or not, deleted ones too) and the requests assigned to it stay, without the child. Before the admin confirms, the dialog lists all of that with counts, and the signed and unsigned hours of each month that no Einsatznachweis can bill any more (signed hours as the export bills them, with the quarter hours, without "auffüllen"). If anything besides the child itself is stored, the admin types "Ich bestätige, dass das Kind gelöscht wird und seine Stunden danach nicht mehr abgerechnet werden können.", matched with the shared lenient matcher; the server counts again and checks the sentence in the same transaction. A child with nothing stored keeps the normal confirmation. Erasing the entries is [#74].
- **Why:** Without the child, its signed hours can't be billed any more, and the old dialog named neither the entries nor the Vertretungen.
- **Status:** Built in [#507], fixing [#422].

### Cost bearers and schools in use can't be deleted

- **Date:** 2026-12-19 (first decided 2026-12-18)
- **Decision:** Deleting a school or cost bearer that is still in use is refused. A cost bearer that children still use is refused with the number of children ("Dieser Kostenträger ist noch 3 Kindern zugeordnet."), a school that children still attend the same way, and a school or cost bearer that a pool still uses with a message that names the pool. The schools page says so before the admin confirms. A school or cost bearer that is already gone is refused too ("Schule nicht gefunden.", "Kostenträger nicht gefunden."), and so is a new or changed pool or child whose school or cost bearer was deleted meanwhile (the child since [#589]). Changed 2026-12-19: a school that children attend was only proposed.
- **Why:** The children would silently drop out of that cost bearer's export, or lose their school and its holiday plan, and the pool case failed with a generic error.
- **Status:** Built in the fix of [#417].

### Moving someone out of another pool gives a warning

- **Date:** 2026-12-19 (first decided 2026-12-18)
- **Decision:** Before saving a pool's children or Schulbegleiter, the form names everyone who will leave another pool ("… ist bereits im Pool … und wird dort entfernt."). Saving counts as the confirmation. Unknown IDs are refused. The existing warning for a child from another school stays.
- **Why:** The other pool used to lose the child or Schulbegleiter silently, and its export changed without anyone being told.
- **Status:** Planned in [#425].

### Holiday plans in use can't be deleted, and their changes are audited

- **Date:** 2026-12-21 (first decided 2026-12-19)
- **Decision:** Deleting a holiday plan that schools still use is refused, with the number of schools. Creating, renaming and deleting a plan, and creating, changing and deleting a holiday, are written to the audit log. So is a school's plan being assigned, switched to another plan or removed (from plan A to B, A to none, none to A; also a new school's first plan): who, when, and the plan's ID before and after, never its name. A change that keeps the plan writes no record. Each record is written in the transaction of the change, so a failed record undoes it (B4, decided 2026-12-21).
- **Why:** Holiday plans decide which days can be recorded and billed, and so does which plan a school follows.
- **Status:** Built in the fix of [#424]; the school's plan in [#511].

### Changing a holiday updates only the fields that are sent

- **Date:** 2026-12-19
- **Decision:** Changing a holiday in a holiday plan updates only the fields that are sent; the others keep their value, as for workshops.
- **Why:** The same rule as for workshops, so a change can't clear a field it didn't send (to confirm).
- **Status:** Built in [#494] ([#456]).

### Public holidays go into the holiday plans

- **Date:** 2026-12-11
- **Decision:** Admins enter all work-free days, public holidays included, in the holiday plans. The menu item "Ferien" becomes "Ferien & Feiertage".
- **Why:** The Sollstunden ([#368]) are calculated from these days, and the app has no other source of public holidays.
- **Status:** Planned in [#373].

### The "Tandem" checkbox goes

- **Date:** 2026-12-19
- **Decision:** Remove the "Tandem" checkbox on an assignment, and its database column.
- **Why:** It is only a label: it changes nothing in billing, in overlap checks or anywhere else.
- **Status:** Planned in [#453].

### A workshop someone attended can't be deleted, by the database either

- **Date:** 2026-12-22
- **Decision:** Deleting a workshop that someone attended stays refused ("Workshop kann nicht gelöscht werden, da Teilnahmen existieren."), and the database now refuses it too: the foreign key from an attendance to its workshop is `ON DELETE RESTRICT` instead of `CASCADE`. An attendance saved while the workshop is being deleted stays, and the delete gets the same message. A workshop that another admin already deleted answers "Workshop nicht gefunden." when it is deleted again, and a Schulbegleiter saved with it answers "Ein ausgewählter Workshop wurde nicht gefunden. Bitte die Ansicht neu laden.", with nothing saved (part of [#449]).
- **Why:** The app counted the attendances and deleted in two steps, so the cascade could take an attendance saved in between, silently. The database sees every write, so it also protects any later code path; a lock in the app's own delete would protect only that one.
- **Status:** Built in the fix of [#445].

### "ZV neu nach Bescheid" needs a note on edit too

- **Date:** 2026-12-23 (first decided 2026-12-22)
- **Decision:** Editing a Schulbegleiter refuses "ZV neu nach Bescheid" without a note, as creating one does ("Notiz erforderlich, wenn ZV neu nach Bescheid aktiv ist."): turning ZV on without a note, and emptying the note while ZV stays on. The detail sheet and the server both check it; the server checks against the stored profile under its lock, so two edits at the same moment can't leave ZV on without a note. A profile stored with ZV on and no note before this rule keeps it until ZV or the note changes: its other fields (name, hours, workshops) can still be changed. This follows the rule for notes stored before the 191-character limit (C1, "Names and notes hold at most 191 characters"): an old state stays until that field changes.
- **Why:** The wizard required the note, but the detail sheet let an admin turn ZV on without one; an old profile without a note should not keep an admin from fixing its other fields.
- **Status:** Built in [#578] ([#434]), confirmed by the developer (2026-12-23).

### Weekly hours: a number with at most two decimals

- **Date:** 2026-12-23 (first decided 2026-12-22)
- **Decision:** A Schulbegleiter's weekly hours, in the wizard and the detail sheet, are a number with a decimal comma or point and at most two decimals ("20", "12,5", "7.25"); comma and point both separate the decimals. An empty field means no hours. Anything else is refused, and the stored hours stay: more than two decimals with "Die Stunden pro Woche dürfen höchstens zwei Nachkommastellen haben, z. B. 7,25.", by the form and the server; text that is not a number with "Die Stunden pro Woche müssen eine Zahl sein, z. B. 20 oder 12,5.", by the form. The limit stays 168 hours ("Maximal 168 Stunden pro Woche."), also for a number such as "1000" (decided by the developer, 2026-12-23).
- **Why:** Text that was not a number was saved as the number it started with, or as no hours; and the column keeps two decimals, so a third was rounded without a word ("7,125" saved as 7,13).
- **Status:** Built in [#578] ([#436]).

### A child's approved hours: read as typed, never saved as "no hours"

- **Date:** 2026-12-23
- **Decision:** A child's approved direct and indirect hours (in the wizard and in the "Allgemeines" tab) are read like a Schulbegleiter's weekly hours: a number with a decimal comma or point ("80", "12,5", "12.5"), and an empty field means no hours. Text that is not such a number ("--80", "-", "80 Std.") is refused under the field's name ("Die genehmigte direkte Leistung muss eine Zahl sein, z. B. 80 oder 12,5."), and the stored hours stay. Every save checks it: the tab's "Speichern", the "Speichern" of the dialog that asks before an edited sheet closes, and the wizard's last step. The forms keep the old field's rule of whole or half hours ("… muss in ganzen oder halben Stunden angegeben werden, z. B. 80 oder 12,5."), for a changed field only: hours stored before (6,25) stay, and the child's other fields can still be changed. The server refuses more than two decimals ("Stunden dürfen höchstens zwei Nachkommastellen haben."), as many as the column holds; a negative number stays refused ("Stunden dürfen nicht negativ sein."). The fields are text fields: a number field hands over an empty value for text it can't read. Both features read hours with `src/lib/hours-input.ts`.
- **Why:** The dialog's "Speichern" skipped the browser's check of the number field, which handed over an empty value for "--80": the stored hours were cleared, which "auffüllen" in the Kostenträger export fills up to, and the app said "Änderungen gespeichert.". The dialog also saved quarter hours that the tab refused, and the server rounded a third decimal without a word (6,555 stored as 6,56).
- **Status:** Built for [#577]. Open: whether a Bescheid can approve quarter hours (6,25). If so, the forms allow two decimals like the weekly hours; the server already does.

### "Alle" in a child's history should mean the school year

- **Date:** 2026-12-19
- **Decision:** "Alle" in a child's history should show the current school year (August to July) instead of the calendar year.
- **Why:** The school year is more useful to the people using the history.
- **Status:** Planned in [#452]. The app stores no school year yet; where it comes from (a fixed rule, an organisation setting or the holiday plan) is open.

### The Stundenplan belongs to the child

- **Date:** 2026-12-11
- **Decision:** While a Zuweisung links a child and a Schulbegleiter, admins can edit the child's Stundenplan from the child's view or from the Schulbegleiter's. Removing the Zuweisung removes it from the Schulbegleiter's view; it stays on the child. Admins also record a Schulbegleiter's sick report in the Schulbegleiter's view.
- **Why:** Both views show the same records.
- **Status:** The Stundenplan part is planned in [#363]. The sick report in the Schulbegleiter's view is built in [#520] (2026-12-21, see "Admins enter and correct a Schulbegleiter's own sick day").

### Settings and feature flags

- **Date:** 2026-12-11
- **Decision:** Instance-wide settings get a menu item "Einstellungen" in the "Admin" section of the admin menu, below "Benutzerverwaltung". Mechanisms that differ per organisation, such as the lock through the hand-over to the teacher, are switched with per-organisation feature flags instead.
- **Why:** One home for the settings admins change; per-organisation behaviour is set per deployment.
- **Status:** Planned in [#371] and [#370].

### A child's first and last name hold at most 100 characters

- **Date:** 2026-12-22
- **Decision:** A child's first and last name keep their limit of 100 characters, in the wizard, the "Allgemeines" tab and on the server. A longer name is refused with a German message that names the field and the limit ("Der Vorname ist zu lang (höchstens 100 Zeichen)."), worded like the 191-character limits ("Names and notes hold at most 191 characters"). Whether a child's name should also allow 191 characters, like the other names, is to confirm.
- **Why:** The limit was there already; only its message was Zod's English default.
- **Status:** Built in [#572] ([#442]).

### Changing or deleting something already deleted gives a message

- **Date:** 2026-12-22
- **Decision:** When an admin changes or deletes something that was deleted meanwhile (in another tab or by another admin), nothing changes and the app says so; it never answers with a quiet success or the generic error. The message names what is gone and, in the child's calendar, asks to reload the view: "Vertretung nicht gefunden. Bitte die Ansicht neu laden.", likewise for a sick day ("Krankheitstag …"). A Zuweisung or a Stundenplan is saved as the whole of a date or weekday, so it can't be gone. The same holds for a record that something new is added to or names: a holiday for a deleted plan ("Ferienplan nicht gefunden."); a Zuweisung, Vertretung, Stundenplan entry, sick day or admin's entry for a deleted child ("Kind nicht gefunden."); a Zuweisung or Vertretung for a deleted Schulbegleiter ("Der ausgewählte Schulbegleiter wurde nicht gefunden. Bitte die Ansicht neu laden."); a new or changed child whose school or cost bearer was deleted ("Schule nicht gefunden.", "Kostenträger nicht gefunden."), and a change of a child deleted at that moment ("Kind nicht gefunden."). A Schulbegleiter who withdraws a sick report that an admin deleted meanwhile reads it in their screen's words: "Krankmeldung nicht gefunden oder nicht von Ihnen erstellt." when the report was already gone as the request came in, and "Krankmeldung nicht gefunden. Bitte die Ansicht neu laden." when the admin deletes it at that moment. The check holds until the change is saved, so a deletion at the same moment is caught too. Deleting a child, a holiday plan or a pool that is gone, and changing or deleting a holiday, already answered this way. A change or deletion of a Vertretung waits for a plan change of the same child, which checks the child's Vertretungen.
- **Why:** Nothing is lost, but a generic error doesn't tell the admin that someone else changed the data, and a quiet success would hide it.
- **Status:** Built in [#588] ([#449]); the workshop part of [#449] in #578, schools and cost bearers in #576 ([#417]). A Schulbegleiter's sick report shares the admin's code, so it too says "Kind nicht gefunden." for a child deleted at that moment. Still the generic error: an admin's entry for a Schulbegleiter deleted at that moment (the person is read before the child's lock), and a Schulbegleiter's own new entry for a child deleted at that moment (the timesheet, outside [#449]). A child saved with a school or cost bearer deleted meanwhile, and a change of a child deleted at that moment (which reported a quiet success), are built for [#589].

## 6. Handlungsbedarf and email notifications

### Handlungsbedarf has a period view and a list of open items

- **Date:** 2026-12-21 (first decided 2026-12-19)
- **Decision:** The Krankheitsfälle and Weitere Fälle show a period, by default the last and the next 7 days (see "Handlungsbedarf shows a period of your choice"), for items such as a sick Schulbegleiter without a Vertretung. Items that need a person's look stay in a list of open items, however old, until an admin marks them handled (who, when) or the cause is gone. Changed 2026-12-21: was "next 7 days" (today plus the 6 days after it).
- **Why:** Today's flags are worked out on every page load; looking only forward, older problems dropped out unseen, although work is only booked for today or earlier.
- **Status:** The 7-day window was built in [#388], the period in [#535]; the open items are planned in [#423].

### Handlungsbedarf shows a period of your choice

- **Date:** 2026-12-21
- **Decision:** By default the page shows the last and the next 7 days around today's Berlin date, today included (today−7 to today+7, 15 days), and says so ("Zeitraum: 14.12.2026 – 28.12.2026"). The admin picks another period with presets ("Letzte und nächste 7 Tage", "Letzte 30 Tage", "Nächste 30 Tage", "Letzte 365 Tage", "Nächste 365 Tage", "Gesamter Zeitraum"; "Letzte N Tage" is today−N to today, "Nächste N Tage" today to today+N) or any start and end day in a calendar. The period lives in the URL (`?period=<preset>` or `?from=YYYY-MM-DD&to=YYYY-MM-DD`), so reloading, going back and links keep it; a preset counts from the day the page loads. A URL the page can't read (an unknown preset, a missing or impossible day, a day before 1900) shows the default; a period that ends before it starts is turned around rather than refused, as the calendar does with a second day before the first. "Gesamter Zeitraum" runs from the first to the last day in the data that can become an item (live sick days and work for a child, a child's sick days, Vertretungen) and, when there are Stundenplan blocks, up to 365 days ahead, so it never shows less than "Nächste 365 Tage"; it covers at least the default. Every kind of item follows the period, told in the past tense for past days ("war krank"); each list shows today's and upcoming items first ("Heute und demnächst") and past ones below ("Vergangene Tage", the most recent first), since only the first can still be acted on. A sick Schulbegleiter without a Vertretung also shows for past days; the app keeps no history of Zuweisungen, so it uses today's to know which children they would have supported. A Stundenplan block without a Schulbegleiter is one item per block, not one per week: it names its open dates in the period (up to three by date, more as a count with the first and the last, e.g. "53 Termine im Zeitraum, vom 21.12.2026 bis 20.12.2027"); dates with a Vertretung and school holidays don't count. It is checked from today on only, never for past days (today's Zuweisungen say nothing about them), and at most 365 days ahead; the page says so when the period reaches past either end. Open Vertretungs-Anträge and Indirekte Leistungen, and a missing Schweigepflichtsentbindung, show whatever the period. Changed 2026-12-21 (in review): Stundenplan blocks were listed once per week from the day the block was entered, and past items came first.
- **Why:** Work is booked for today or earlier, so past problems must be visible; a block repeats every week for ever, so without bounds a long period would list it thousands of times (with a year of data, 1900 to 9999 took 17.7 s and listed 2.1 million items before, 46 ms and 462 items after).
- **Status:** Built in [#535].

### Work outside the Stundenplan, and two Schulbegleiter at once

- **Date:** 2026-12-21 (the details marked "to confirm" were chosen in [#541] and still need the developer's OK)
- **Decision:** Two kinds of "Weitere Fälle" replace "more hours booked than the Stundenplan has" (the day's total against the Stundenplan's, 30 minutes tolerated). "Einsatz außerhalb des Stundenplans" is one item per entry of direct work for a child (a Vertretung included; indirect hours and pool work are not checked) with time outside the child's Stundenplan blocks of that weekday. There is no tolerance: one minute counts. Time between two blocks is outside (08:00–15:00 with blocks 08:00–12:00 and 13:00–15:00: 60 minutes). A day without any block, and a public or school holiday of the child's school, is outside in full. The item names the Schulbegleiter, the child, the day with its weekday, the booked time, the minutes outside and the plan of that day: "Anna Schmidt · 07:45–10:00 · 15 Min. außerhalb (aktueller Plan 08:00–12:00)", "(aktuell kein Stundenplan)" or ", schulfrei (Herbstferien)". It compares with the Stundenplan as it is today, also for earlier days, because the Stundenplan keeps no history yet ([#516], [#521] would change that); "aktueller Plan" says so. The child's school, and so its holidays, are today's too. "Zwei Schulbegleiter gleichzeitig beim Kind" is one item per pair of different Schulbegleiter and day whose direct work for the same child overlaps (touching ends don't count), with both names and the time they shared ("Anna Schmidt und Ben Kurz · gleichzeitig 09:00–10:00"); three at once are three pairs. Both follow the chosen period. There is no "Geprüft" button yet ([#423]). To confirm: both read every live entry, each once (a deleted, withdrawn or replaced version is not live), signed or not, so an admin's correction the Schulbegleiter has not confirmed yet counts. To confirm: an entry without a real span (no times, an end not after its start, a time that doesn't exist or lacks its leading zero, such as "8:00", [#399]) lasts no time, as the export bills it, so it is never outside the plan nor at the same time as another. To confirm: the day runs from 00:00 to 24:00, so 23:00–00:00 is such an entry, not a night shift. To confirm: a Vertretung is compared with the Stundenplan only, not with the times planned for the Vertretung (they are copied from the Stundenplan).
- **Why:** The Einsatznachweis shows the raw times, so work at the wrong time of day, or a quarter hour every day, must not hide behind a daily total and its tolerance; unsigned entries are included so a problem shows before the entry is billed (to confirm).
- **Status:** Built in [#541] for [#423], on top of [#535]. No longer shown anywhere: one Schulbegleiter's own overlapping entries for a child stored before [#478] (the export bills them once), and entries without a real span (billed 0 h); the old check could flag both.

### Work on a child's sick day is called "Arbeitszeit"

- **Date:** 2026-12-22
- **Decision:** The Krankheitsfälle item for work booked on a day the child is reported sick calls the entry "Arbeitszeit", as the data-subject export calls a work entry: the badge "Arbeitszeit trotz Krankheit", "… hat Arbeitszeit gebucht." for an entry without times, the button "Arbeitszeit löschen", the question "Arbeitszeit von … wirklich löschen?" and the message "Arbeitszeit gelöscht.". The name of the entry type in the database (WORK) never shows. Each live entry is its own item, so the button deletes exactly that entry; two items with the same name, day and times are two stored entries: either one person's entry stored twice, which only data from before the overlap rule ([#412], built in [#478]) can have, or two people or two children with the same name. The delete question names the Schulbegleiter, the child, the day with its weekday and the times, so an admin sees which of two similar items they delete: "Arbeitszeit von Anna Schmidt bei Mia Beispiel am Mo 14.12.2026, 08:00–12:00 wirklich löschen?" (no times for an entry without both); the items themselves stay as they are, and old duplicate entries are not cleaned up.
- **Why:** The page showed the database's name "WORK" to admins, who read German.
- **Status:** Built in [#564].

### What becomes an open item

- **Date:** 2026-12-21 (first decided 2026-12-19)
- **Decision:** Indirect hours for a child the Schulbegleiter neither supports nor covers by a Vertretung that day; indirect hours at the same time as the Schulbegleiter's direct work for another child (direct work with Ben 08:00–12:00, indirect hours for Lina 11:00–12:00); two Schulbegleiter with the same child at the same time; a correction the Schulbegleiter rejected; indirect hours on a public or school holiday; direct work on a day the child is reported sick (indirect hours that day are not flagged); a school without a holiday plan; Vertretungen a Schulbegleiter entered themselves, in two sections: those whose name isn't matched yet, and those matched but entered by the Schulbegleiter themselves (item 7 in [#423]); work outside the planned times (item 8).
- **Why:** Each of these is allowed, but an admin should check it.
- **Status:** Planned in [#423] (from [#412], [#414], [#424] and [#483]). Of item 7, Vertretungen and indirect hours whose typed name was matched on submission since 2026-12-23 show in the lists of Handlungsbedarf ("Zugeordnet") until an admin confirms them, chooses another child or declines them; those saved on a child of the Schulbegleiter whose name another child has too had a note there ("Gleicher Name") from 2026-12-23 until the Schulbegleiter's answer replaced it on 2026-12-24 (see "A typed name looks the same to the Schulbegleiter whether it matches or not"); those whose name isn't matched were already in the queues. Two Schulbegleiter with the same child at the same time, and work outside the planned times (item 8, also direct work on a holiday), show in the period view (see "Work outside the Stundenplan, and two Schulbegleiter at once"); keeping them as open items until an admin marks them handled is still planned. Open: whether indirect hours for two different children at the same time become an item too; the partner organisation is asked first. Changed 2026-12-21: added indirect hours at the time of direct work for another child.

### Indirect hours for any child stay allowed

- **Date:** 2026-12-18
- **Decision:** A Schulbegleiter may record indirect hours for any child (E5). Hours for a child they neither support nor cover by a Vertretung show in Handlungsbedarf.
- **Why:** Vertretungen often run through the Schulbegleiter themselves, and restricting it would add friction.
- **Status:** Kept as is. Since 2026-12-23 such hours, typed by name, wait in the lists of Handlungsbedarf for the admin (see "A typed name looks the same to the Schulbegleiter whether it matches or not"); the Handlungsbedarf item for the rest is planned in [#423]. Since 2026-12-24 they are recorded by name only: by the child's id, indirect hours are saved only for a child the Schulbegleiter sees that day (see "Indirect hours by a child's id only for a child the Schulbegleiter sees").

### Email notifications go only to the admin involved

- **Date:** 2026-12-19
- **Decision:** A notification email goes only to the admin involved, for example the admin whose correction was rejected: never to all admins, and never to a shared office address. Each admin can switch notification emails off for themselves. Events without one responsible admin show in Handlungsbedarf, not by email.
- **Why:** It avoids notification noise and mass emails (for example on the demo, with many testers) and still reaches the person who has to act; everyone else sees the item in Handlungsbedarf.
- **Status:** Planned in [#374]; the first event is a rejected correction ([#414]). Which other events send email is still open there.

### The demo keeps sending real emails

- **Date:** 2026-12-19
- **Decision:** Emails can't be switched off on the demo.
- **Why:** Testers invite admins and Schulbegleiter by email, and the recipient rule already limits a notification to the tester it concerns.
- **Status:** Kept as is ([#374]).

## 7. Permissions and sign-up

Who may call which Server Action is listed in `scripts/action-guards.json` (section 9 and [AGENTS.md], section 8). The data-subject export is for the Hauptadmin only (section 8).

### The main admin role is called "Hauptadmin"

- **Date:** 2026-12-22
- **Decision:** Users read "Hauptadmin" for the `OWNER` role everywhere: the Benutzerverwaltung's badges, role choice, search, menu, questions and messages, the errors the server shows, the invitation email, the data-subject export and the user help. Before, the Benutzerverwaltung said "Owner" in some places and the login page "Inhaber". The code, the database and the guards keep `OWNER` (`requireOwner`). The role names users read come from `ROLE_LABELS` in `src/lib/roles.ts`; sentences write the word out. The data-subject export, being machine-readable, keeps the code and puts the name beside it wherever it shows a role: the account and the invitations (`rolle`, `rolleBezeichnung`), and in the audit-log part whoever acted (`handelndePerson.rolle`, `rolleBezeichnung`) and the roles in a record's details (`role`, `roleBezeichnung`; also `targetRole` and a role change's `from` and `to`). Before, the audit-log part gave only the code. The export now uses "Schulbegleiter" both as the role's name and as the stand-in for another Schulbegleiter whose ID it hides; before, the stand-in was "Schulbegleitung".
- **Why:** One role had two names on screen ("Owner" and "Hauptadmin"), and the UI is German.
- **Status:** Built in [#565].

### Opening a closed invitation link with an account leads to the login page

- **Date:** 2026-12-18
- **Decision:** Someone who already has an account and opens an invitation link that is no longer open is sent to the login page.
- **Why:** Users got confused otherwise.
- **Status:** Kept as is.

### Sign-up uses the name the admin entered

- **Date:** 2026-12-21 (first decided 2026-12-18)
- **Decision:** When an invited person signs up, the account gets the name the admin entered for them (A2): for an Admin or Hauptadmin the name from the invite dialog, stored with the invitation and kept when it is resent; for a Schulbegleiter the name in their profile, read at sign-up, so a correction made before then counts. The sign-up form shows the name locked, and the server ignores any other name a request sends. An admin invitation sent before the name was stored has none: that person types their name, as before. Once an invitation is used, replaced by a newer one or withdrawn, it keeps no copy of the name.
- **Why:** Not recorded.
- **Status:** Built in [#533].

### An invitation mail names a replaced link only when that link still worked

- **Date:** 2026-12-22 (decided by the developer)
- **Decision:** A new or resent invitation closes every earlier unused link for the same email, as before. Its mail says "Diese Einladung ersetzt frühere Einladungen – ältere Links funktionieren nicht mehr." only when one of those links still worked, and the audit record's `replacesEarlier` says the same. A link that had expired or was withdrawn is closed without that sentence. Changed 2026-12-22: a resend always said it, and a new invitation said it after an expired or withdrawn link too ([#490]).
- **Why:** The mail should not tell the person that a link they could no longer use has stopped working.
- **Status:** Built in [#582].

### A new Schulbegleiter stays saved when the invitation mail fails

- **Date:** 2026-12-22 (decided by the developer)
- **Decision:** Creating a Schulbegleiter saves the profile, then sends the invitation. When the mail can't be sent (mail server down, address refused), the profile stays. The admin reads „<Name> wurde gespeichert, aber die Einladung konnte nicht gesendet werden. Bitte „Einladung erneut senden“ nutzen.“ instead of the generic error, and the list shows the new person. „Einladung erneut senden“ then sends a new link, which replaces the one that never went out. The server log gets the error's name and code, never the address or the provider's message; with Resend, the code is Resend's name for the error, such as `validation_error`. The business log records `USER_INVITED` only for a mail that went out. The audit log keeps its `USER_INVITED` record either way: it is written in one transaction with the invitation row, before the mail, and says that the invitation was created, which is true. Nothing in the audit log shows yet that the mail failed. Creating the same person again still answers „Ein Schulbegleiter mit dieser E-Mail existiert bereits.“: the other option, a second „Erstellen“ that only sends the invitation, was not chosen.
- **Why:** Honest and simpler: it reuses the resend that exists, where the generic error suggested that nothing was saved.
- **Status:** Built in [#583] ([#435]).

### The 2FA set-up ends only once the backup codes are confirmed as saved

- **Date:** 2026-12-23 (decided by the developer)
- **Decision:** Setting up 2FA counts as finished only once the user ticks "Ich habe die Wiederherstellungscodes an einem sicheren Ort gespeichert." and taps "Fertig". The server stores when (`twoFactorBackupCodesConfirmedAt` on the user, set by `confirmTwoFactorBackupCodesAction`, which confirms only the caller's own account and only once 2FA is on; audit record `TWO_FACTOR_BACKUP_CODES_CONFIRMED`, without the codes). Until then `/2fa/setup` shows the same codes again on every visit, read on the server for the signed-in account (a reload, the phone closing the browser in the background, a new sign-in), and `requireAdmin()`/`requireOwner()` send admins there. Once confirmed, the page sends the user on and never shows the codes again. New codes need a new confirmation: the timestamp is cleared when 2FA is set up anew, turned off, given new codes (Better Auth's endpoints, after a request that went through) or reset by an admin. Accounts that had 2FA set up before count as confirmed (the migration sets the timestamp). This replaces the browser-side rule of the first version of [#625], which kept the codes only while the page stayed open. If 2FA is on but its stored set-up is gone or can't be read, so there are no codes to show, the page says to ask an admin for "2FA zurücksetzen" in the Benutzerverwaltung (for a Hauptadmin: another Hauptadmin) instead of failing. It never starts a new set-up over a 2FA that is on: that stays the admin's reset.
- **Trade-off, seen and accepted:** until the codes are confirmed, whoever holds the signed-in session can see them again, without the password; never after. A refused request (a wrong password, a set-up of an account that has 2FA) does not clear the confirmation, so it can't bring old codes back.
- **Why:** On a phone the browser can be closed in the background while the admin saves the codes in their password manager, and the codes were then lost for good. An admin who never confirmed may not have them.
- **Status:** Built in [#625].

## 8. Data protection

### Data-subject export for the Hauptadmin

- **Date:** 2026-12-19
- **Decision:** The Hauptadmin can download a "Datenauskunft" for a Schulbegleiter or a child: a ZIP with a LIESMICH, the data as JSON and, for a person, the signatures they drew themselves. The LIESMICH says which data of other people is in the file. Erasure (Art. 17 DSGVO) is a separate step that waits for the retention periods.
- **Why:** To answer access requests under Art. 15 and 20 DSGVO.
- **Status:** Built in [#381] (part 1 of [#74]). Deleted Schulbegleiter and children can't be exported yet ([#419]).

### Deleting a Schulbegleiter deletes their entries, on purpose

- **Date:** 2026-12-11
- **Decision:** Deleting a Schulbegleiter account also deletes all their entries, monthly reports and requests, and their signature images in storage. Don't replace it with "deactivate instead of delete". The deletion is recorded in the audit log, with counts.
- **Why:** Data is kept only as long as it is needed.
- **Status:** Built in [#378]; the audit record in [#380].

### A typed sentence before a Schulbegleiter's login is deleted

- **Date:** 2026-12-19 (first decided 2026-12-11)
- **Decision:** The delete dialog shows real counts of what goes. When a login goes with the profile, the admin types "Ich bestätige, dass alle Einträge des Schulbegleiters mitgelöscht werden". Case, umlaut spellings (ae for ä), ss for ß, punctuation and extra spaces don't matter, and the server checks it too. Withdrawing an invitation that was never accepted needs only the normal confirmation.
- **Why:** The deletion can't be undone, and the entries go with the login.
- **Status:** Built in [#378] ([#377]). Pools follow the same pattern ([#397]).

### The audit log stores no free text

- **Date:** 2026-12-11
- **Decision:** The audit log records that a note, an absence reason, a support need or a typed child name changed or exists, never its content. A failed sign-in with an unknown email stores no email.
- **Why:** Free text can hold health data about children.
- **Status:** Built in [#380] ([#81]). How long the log keeps its records, and whether it may keep sick-day dates and full IP addresses, is open in [#75].

### Server logs write errors without their messages

- **Date:** 2026-12-22
- **Decision:** The server writes an error as its name, its code and the frames of its stack (for example `PrismaClientKnownRequestError`, `P2002`, `at createUser (…)`), plus its class, status numbers (SMTP, HTTP), Next.js's digest and its causes the same way: never its message or its other fields. The one exception is a `SafeMessageError`, a fixed text the developer wrote for a start-up or configuration error ("S3_BUCKET is not set."), whose message is written.
  - In the logger this holds for every error in a line, under any key, nested in objects, arrays, class instances and the fields set on a `Map` or `Set`, in what an object's `toJSON` returns (the fields it leaves out stay out), and in a child logger's bindings. The line is read exactly the way `JSON.stringify` and pino's redaction write it, and a line without an error is written as pino would write it without the walk; a generated test checks both. The exceptions are listed in `docs-internal/ARCHITECTURE.md` ("Server logs"): the walk stops after 2,000 objects or 12 levels, a `toJSON` or getter that throws makes its object `"[unreadable]"`, and a `toJSON` that gives a different result on each call may be written differently. Only stack lines shaped like a frame are kept, at most 20, without an email address. A line that logs an error without a message of its own gets a fixed one, never the error's, and values for placeholders in a message are dropped.
  - Better Auth's own log lines go through the same logger, with its level, its message only when it is words only, and its error; never its other arguments.
  - On the production server the console is guarded too, because Next.js and better-call print unhandled errors there, past the logger: an error is printed the same way, and where text next to it repeats its message, the message is withheld. A value is read the way the console shows it (symbol keys too), and one printed with `%j` the way JSON writes it.
  - Business events carry IDs, counts and kinds that say nothing about a person: the event for a new timesheet entry no longer records the entry's type, which said "SICK" for a sick day.
- **Why:** An error's text can hold personal data: a mail server's refusal names the recipient, Prisma prints the call's arguments, a storage error the object key. In the logger and the console guard, the rule covers every call, also future ones. The stack frames, codes and status numbers are kept so that a line still says where and why it failed, and the digest so that the error page a user reports can be matched to its line; the message is not, also where the stack repeats it.
- **Open:** text printed to the console without an error next to it is printed as it is, and the console is not guarded in development (see ARCHITECTURE, "Server logs").
- **Status:** Built in [#574].

### The admin "Kinder" page loads only what it shows

- **Date:** 2026-12-19
- **Decision:** The admin "Kinder" page loads the sick days and other child data of the period it shows, not of every child for all time. A sick report's note is loaded only when it is opened.
- **Why:** The browser should get only the data the admin is looking at.
- **Status:** Planned in [#420].

### New records get random ids

- **Date:** 2026-12-23 (decided by the developer)
- **Decision:** Every new record gets a purely random id, a version 4 UUID: every `@default(cuid())` in `prisma/schema.prisma` became `@default(uuid())`. Records made before keep their ids, so a table holds both kinds. The tables of Better Auth keep the random ids Better Auth writes, and the audit log keeps counting its records.
  - Nothing relies on an id's shape or on the order of ids. A list sorts by what it shows (day, time, name), then by when each record was made, and by the id only last, so rows that are equal in everything else still come in a fixed order. Code that takes "the first" of a list takes the first of that order. The orders that matter:
    - The Schulbegleiter's start page: their Vertretung and indirect-service requests by day, and on a day in the order they were sent. A request's send time is the moment the Schulbegleiter sent it: the server takes it when the request arrives, before it does anything else with it, and stores it as the time the request was made. Entries by day, start time, then when they were made (one entry for two children is two rows of the same time); the day's Vertretungen by time; their children by first name, then last name. "Löschen" on a Vertretung that two of their requests of the day stand for withdraws the one sent first. "Alle bestätigen" for entries an admin made records the signatures in the order of the list.
    - Handlungsbedarf: the requests of a kind by day, time, then in the order they were sent, and "Alle Zuordnungen bestätigen" records them in that order (above). Items of the same day and child name stay together per child (two children of the same name in a fixed order), and a child's items of a day go by the name of the sick Schulbegleiter or substitute, or by the time of the work or of the block; children without a Schweigepflichtsentbindung by name, then in the order they were made.
    - The admin's child calendar: a day's Vertretung blocks by time, and the chip names the substitute of the first.
    - Children (the child picker, the "Kinder" page, pools) by last name, first name, then in the order they were made; schools, pools, Kostenträger and Ferienpläne by name, then in the order they were made; holidays by first and last day; Stundenplan blocks and Zuweisungen by weekday and time; the Kostenträger export by day, time, then when each entry was made; the data exports by day (or weekday and time), then when each record was made.
- **Why:** An id should carry no information about when or in which order records were made. With random ids, rows that a list sorted only by day or name would otherwise come in any order.
- **Status:** Built (branch `feat/name-entries-admin-check`). No migration: Prisma makes the id, not the database. `tests/unit/record-ids.test.ts` checks the schema, `tests/db/record-ids.test.ts` the ids new records get. `tests/db/list-order.test.ts` and the tests of Handlungsbedarf and of the requests check the orders above, with ids in the opposite order; `tests/db/request-sent-time.test.ts` checks a request's send time.

### Retention periods come from the Löschkonzept

- **Date:** 2026-12-19
- **Decision:** How long data is kept is set in the Löschkonzept with the data protection officer. Until then, erasure is not built, and withdrawn entries (with their notes) and audit records are kept with no end date.
- **Why:** Statutory retention duties for billing records have to be weighed against deleting data that is no longer needed.
- **Status:** Open in [#75].

### Legal documents are templates kept outside this repository

- **Date:** 2026-12-11
- **Decision:** The legal documents (AVV, DSFA, VVT and the like) are templates with placeholders for many organisations, based on official sources. They are kept outside this repository.
- **Why:** The software serves several organisations, and this repository is public.
- **Status:** Built, outside this repository.

### Google Maps stays

- **Date:** 2026-12-19
- **Decision:** The admin map keeps using Google Maps. An OpenStreetMap-based alternative is only a potential option, not planned.
- **Why:** Not recorded yet.
- **Status:** Kept as is; the alternative is described in [#460].

### A Google Maps consent and its withdrawal at the same moment count as "not granted"

- **Date:** 2026-12-22 (decided by the developer)
- **Decision:** The newest Google Maps decision counts. When two decisions share the newest millisecond (a double click, two open tabs) and one of them is a withdrawal, the answer is "not granted", whichever of the two was recorded first. Two grants at the same moment count as granted, and a decision one millisecond later counts as usual. No new column or migration: on a tie, the query sorts a withdrawal first.
- **Why:** A withdrawal must work as easily as the consent was given (Art. 7(3) DSGVO), so it is never ignored. A grant lost to a tie needs one more click.
- **Status:** Built in [#583] ([#444]).

## 9. Development rules

[AGENTS.md] spells out the rules and how CI enforces them. These entries record what was decided, and why.

### The app addresses users as "Sie"

- **Date:** 2026-12-21 (decided by the developer)
- **Decision:** Every text addresses users with "Sie", Schulbegleiter and admins alike: messages, dialogs, hints, emails and help. Impersonal admin messages ("Bitte die Ansicht neu laden.") stay impersonal.
- **Why:** One form throughout. The help, the emails and the legal texts already used "Sie"; about 50 app texts still used "du".
- **Status:** Built in [#509].

### Questions before deleting or rejecting use the app's own dialog, never the browser's box

- **Date:** 2026-12-24 (decided by the developer)
- **Decision:** Every question the app asks before a change, such as deleting, rejecting, restoring or taking back, opens the app's own dialog (`ConfirmDialog` in `src/components/confirm-dialog.tsx`): a short title, the question below it, "Abbrechen" and a button that names the action ("Löschen", "Ablehnen", "Wiederherstellen", "Zurücknehmen"), red for deleting, rejecting and taking back. The browser's `alert()`, `confirm()` and `prompt()` are not used. The eight questions that still used the browser's box kept their German text: in a child's Historie (delete, restore, take back a correction), "Arbeitszeit löschen" in Handlungsbedarf, a Schulbegleiter's sick days (delete, take back) and the Schulbegleiter's "Ablehnen" (day view and "Änderungen bestätigen"). Apart from "signiert" becoming "unterschrieben" (see "A signature status is "Unterschrieben" or "Unterschrift ausstehend"" below), only the Historie's "Eintrag wirklich löschen?" changed: like "Arbeitszeit löschen" in Handlungsbedarf, it names whose entry it is, the day with its weekday and the time ("Eintrag von Sam Beispiel am Mo 14.12.2026, 08:00–12:00 löschen? Er lässt sich hier wiederherstellen."), so the admin sees which of two similar rows goes; both use `formatEntryDayAndTime` in `src/lib/utils.ts`. The second sentence says what a restore brings back: a signed entry "lässt sich hier wiederherstellen, kommt dann aber ohne Unterschrift zurück und muss erneut unterschrieben werden". An open correction asks "Korrektur löschen?" and says that the original stays withdrawn and that restoring it brings it back without a signature, and, where "Korrektur zurücknehmen" is offered, that taking the correction back instead brings the original back signed (as the admin's list of a Schulbegleiter's sick days warns). The question stays short; the help adds the way back after the delete (restore the correction, then take it back). Deleting asks first, also in the Schulbegleiter app: in the day view, "Löschen" on an own entry, a sick day, a request by a typed name and an own Vertretung asks "Eintrag löschen?", "Indirekte Leistung löschen?", "Krankheitstag löschen?" or "Vertretung löschen?" and names the child (a typed name in quotes), the day and the time, for example "Eintrag bei Mia Beispiel am Mo 14.12.2026, 08:00–12:00 löschen?"; before, these buttons deleted without asking. "Zurücknehmen" on a child's sick report the Schulbegleiter made asks too: "Krankmeldung zurücknehmen?", with the child and the day ("Mia Beispiel, Mi 16.12.2026"), a red "Zurücknehmen" and "Abbrechen"; it deletes the report with its note. A refused change shows its message as before; the question stays open, except after a refused "Ablehnen", which loads the page again and closes the question, as the correction may be gone. Lint refuses the browser's boxes in `src/` (`eslint.config.mjs`, proved by `tests/lint/native-dialogs.test.ts`).
- **Why:** The browser's box speaks the browser's language (often "OK"/"Cancel" in English), looks different on every device and shows the app's host name; most questions already used the app's own dialog.
- **Status:** Built (#644).

### A signature status is "Unterschrieben" or "Unterschrift ausstehend"

- **Date:** 2026-12-24 (decided by the developer)
- **Decision:** An entry or a sick day with the Schulbegleiter's signature is "Unterschrieben"; one still waiting for it is "Unterschrift ausstehend" (an admin's correction: "Korrektur · Unterschrift ausstehend"). Texts that describe that state say "unterschrieben" too ("Ihr ursprünglicher, unterschriebener Eintrag gilt wieder", "die von Sam Beispiel bereits unterschriebene Korrektur"). "Signiert", "bestätigt" and "Bestätigung ausstehend" no longer name the status, in the app or the help. Actions keep their names ("Änderungen bestätigen", "Signieren", "Speichern & signieren"), as do sentences about what someone does ("sobald die Schulbegleitung ihn bestätigt hat"). The two labels are in `src/lib/signature-status.ts`. In a child's Historie, an unsigned row said only "Admin", standing in for the status: it now shows "Unterschrift ausstehend" (on live rows; a deleted version waits for nothing) next to "Von der Verwaltung", which keeps saying who made that version (an admin's new entry, correction or restore: a Schulbegleiter signs on saving).
- **Why:** Say what the status really means: a signature is there or not. The same state had three names: "Signiert" in the Schulbegleiter's day view, "Unterschrieben" in the admin's views, and "Bestätigung ausstehend" for the open state.
- **Status:** Built (#644).

### No `it.fails`: a bug's test ships with its fix

- **Date:** 2026-12-19
- **Decision:** Never use `it.fails`, `.todo` or any other "expected to fail" marker. A bug fix comes with a test that fails on the old code, in the same pull request, as an ordinary passing test. A pull request that only adds tests commits only passing tests; a test that shows a bug waits for its fix.
- **Why:** A failing test on main documents a bug without fixing it, and in a public repository it advertises the bug.
- **Status:** Built in [#392]: CI and the agent hook refuse it, with no exception. See [AGENTS.md], section 7.

### At least 80% of changed lines are tested

- **Date:** 2026-12-18
- **Decision:** At least 80% of the lines a pull request changes must be covered by tests, UI components included. Only Next.js route files (pages, layouts), generated code, type declarations and tests are left out. The global coverage floor may only go up.
- **Why:** No tests, no merge.
- **Status:** Built in [#384].

### The coverage floor follows the measured coverage

- **Date:** 2026-12-19
- **Decision:** The global coverage floor rises in steps. First to 55/50/45/55 (statements, branches, functions, lines). Next, local test runs start a throwaway MySQL in Docker by themselves and fail without Docker, instead of silently skipping the database tests. Then the floor rises to the full run's coverage, rounded down (73/70/67/73 when it was set). Changed lines stay held to 80%.
- **Why:** A floor far below the real coverage lets coverage drop unnoticed, and only a run with the database tests measures the real coverage (to confirm).
- **Status:** The first step is built in [#462], the local database and the floor of 73/70/67/73 in [#485]. [#488] raised the floor to 77/74/72/78, about one point below the coverage measured then.

### Local test runs include the database tests

- **Date:** 2026-12-19
- **Decision:** Local test runs always include the database tests; there's no silent skip any more. Without Docker and without a test database of your own, the run fails.
- **Why:** A local run that quietly skipped the database tests looked green while it tested less than CI (to confirm).
- **Status:** Built in [#485]: without `TEST_DATABASE_URL`, a run with database tests starts a throwaway MySQL in Docker, with the same image as CI.

### Test files run in parallel, each worker with a database of its own

- **Date:** 2026-12-21 (decided by the developer)
- **Decision:** Vitest runs the test files in parallel (`fileParallelism: false` is gone from `vitest.config.mts`). Each Vitest worker uses its own database on the test MySQL (`lebenshilfe_w<n>_test` next to `lebenshilfe_test`), which the database tests' global setup creates before the first test as a copy of the migrated test database (its tables and migration history, checked against the original), so no two test files empty the same tables.
- **Why:** Run one after another, the suite took about 5 minutes in CI, most of it in the database tests.
- **Status:** Built in [#546].

### The changed-lines gate is strict

- **Date:** 2026-12-18
- **Decision:** For each changed or deleted line, the gate counts the innermost statement or function around it, and every branch around it; a branch counts only when all its paths ran. A test must have reached the place itself; calling the function is not enough.
- **Why:** The coverage report can't always show that a test got past a check, and a visible false failure is safer than a silent false pass.
- **Status:** Built in [#384]. Its limits: it can't see a changed rule in code that a test already reaches, a deleted statement with nothing around it, a changed import, or module-level constants such as Zod schemas; only tests that check behaviour catch those. And V8 counts blocks, not statements, so code after a call that threw can count as reached (see the next entry).

### Coverage per statement with istanbul

- **Date:** 2026-12-19
- **Decision:** Switch the coverage measurement from V8 to istanbul (per statement), as its own pull request.
- **Why:** V8 counts blocks, which leaves the gap described above.
- **Status:** Planned; no issue yet.

### Mutation testing on changed files

- **Date:** 2026-12-19
- **Decision:** Add mutation testing (for example Stryker) for the changed files of a pull request, after the hardening stack. How it fails CI is proposed in the issue.
- **Why:** The coverage gate shows that a test reached the code, not that it would notice the code breaking.
- **Status:** Planned in [#450].

### Frozen CI jobs only get stricter

- **Date:** 2026-12-19 (first built 2026-12-18)
- **Decision:** The dependency audit job, the test job, the browser-test (`e2e`) job and the "All required CI passed" job must match canonical copies kept in their check scripts. A change that only makes a job stricter goes in one pull request, together with the same change to the canonical copy, and becomes the floor that later pull requests can't lower. The change to the canonical copy still needs a "yes" in the agent hook. "All required CI passed" is a required check on main.
- **Why:** The gates only work if nobody can lower them quietly.
- **Status:** Built in [#383] and [#392]; the `e2e` job in [#418]. See [AGENTS.md], section 7.

### Neutral changes to a frozen job need a recorded approval

- **Date:** 2026-12-22 (first decided 2026-12-19)
- **Decision:** A change to a frozen CI job that is neither stricter nor weaker, such as another Node or MySQL version or a renamed step, goes through a recorded approval, the same way as npm overrides and loosened action guards. It is recorded in `.github/ci-job-changes.json`, one entry per changed line of the test or e2e job, with the reason, who approved it and the day, in the pull request that makes the change; the entry stays as the record for as long as the job has that line. An approval changes the value of a line, and one key: a setup-node step's `node-version:` may become `node-version-file: .nvmrc`, and never back (see "CI tests what production runs"). The dependency audit job's check has no approvals file, so its canonical copy may make that one change on its own. A line added, removed or moved, any other key, a new line that the job has on another line too or had before the change (an entry names its line only by its text, so it must be the only one), the commands, shells, conditions and actions of the steps, a value that YAML could read as more than that line's value (no value, an alias such as `*runner`, or a quote that does not close on its line), and the "All required CI passed" job still have no route. Changed 2026-12-22: no key could change before.
- **Why:** Before, such a change had no route except changing how the check compares. The key change lets the frozen jobs read the Node version from `.nvmrc`, which an approval of a value could not allow.
- **Status:** Built in [#544]; the key change in [#595], in a pull request of its own before its first use: the base branch's copy of the check runs on every pull request that changes the check, and it allows only the routes it knows. First used in [#596], for Percona Server 8.4 and the Node version from `.nvmrc` in CI. See [AGENTS.md], section 7.

### CI tests what production runs

- **Date:** 2026-12-22 (decided by the developer; the check in the frozen audit job 2026-12-23)
- **Decision:** Every CI job runs the Node major and the database that production runs, and a check keeps them from drifting apart again. `.nvmrc` names the Node major; every `actions/setup-node` step reads it (`node-version-file: .nvmrc`), and the `Dockerfile` keeps its own pinned image with the same major. Production runs the Dockerfile's last stage, so that stage must start from a `node:` image with that major, itself or through an earlier stage; earlier stages may start from other images, which the check does not compare, and a `FROM` it cannot read (such as `FROM ${NODE}`) fails. The database is Percona Server 8.4, as in production: the CI test and e2e jobs, the local `docker-compose.yml`, the database tests' throwaway database and the browser tests' own database run the same pinned `percona/percona-server:8.4` image. `scripts/check-runtime-versions.mjs` fails when one of them has another Node major, or another database server or release series than the line in [ARCHITECTURE.md] names for production (8.0 and 8.4 count as different releases). A Dependabot update to `node:28-alpine` fails until `.nvmrc` and `@types/node` say 28 too. The check runs as the last step of the frozen `dependency-audit` job, added as a stricter change with its canonical copy, so it is part of the floor: the frozen audit, test and e2e jobs take their Node from `.nvmrc`, so the step that holds `.nvmrc` to production must not be one that a pull request can drop or weaken unnoticed, as a step of the lint job could be.
- **Why:** CI tested on Node 22 and MySQL 8.0 while production ran Node 26 and Percona Server 8.4, so a test could pass on versions that production doesn't run.
- **Status:** Built in [#596], after the key-change route of "Neutral changes to a frozen job need a recorded approval" ([#595]). See [ARCHITECTURE.md], "Runtime versions".

### `skipIf` and `runIf` stay refused

- **Date:** 2026-12-19
- **Decision:** Tests may not be skipped or focused, also not with `skipIf` or `runIf`, and also not in `tests/db/`. Database tests never skip: locally they start their own MySQL (see "Local test runs include the database tests").
- **Why:** A skipped test can't catch the bug it was written for.
- **Status:** Built in [#392], with no exception route; since [#485], `describeDb` fails instead of skipping when there is no test database.

### Fix the cause; npm overrides need an approval

- **Date:** 2026-12-11
- **Decision:** When the dependency audit fails, upgrade, replace or remove the package. An npm override is the last resort: it needs the developer's explicit yes, recorded with a reason, the advisories and a review date. The repository has no `.npmrc` and no `npm-shrinkwrap.json` at all. Replacing a library with our own code is also the developer's call, so ask first. The remaining `@prisma/config` override is approved until 2027-03-31, and should go in a separate pull request. On 2026-12-22 the developer approved a second one, until 2027-03-31: `domutils` exactly 4.1.2 under `htmlparser2`, for our email rendering (`@react-email/render`, through `html-to-text`). It goes once the `htmlparser2` that `html-to-text` uses accepts a fixed `domutils`. Each override's reason and removal condition are recorded in `.github/dependency-overrides.json`.
- **Why:** An override hides a finding instead of removing the vulnerable code.
- **Status:** Built in [#382] and [#383]; the `domutils` override in [#568]. See [AGENTS.md], section 7.

### The runtime image carries no package manager

- **Date:** 2026-12-22
- **Decision:** The Docker image the server runs in has Node and the app, and no JavaScript package manager (npm, npx, corepack, yarn, pnpm); Alpine's apk stays (see "The runner stage upgrades Alpine's packages at build time"). Its last stage removes the npm and npx that the Node base image ships (the base image has no corepack, yarn or pnpm), and the CI job "Docker Image Build" fails when the built image has one. The build stages keep npm. The container runs the Prisma CLI with `node` (`prisma migrate deploy`), then starts the server with `exec`, so the server gets Docker's stop signal itself. Rollout: the demo's start command in infra-v2 called `npx` itself, so infra-v2 drops that command first, and the demo starts with the image's own command, as production does. Only then is this change merged and deployed, to the demo and to production.
- **Why:** The app needs only Node at runtime. A package manager in the image is code the app never runs that still has to be kept patched, and npx can download and run packages.
- **Status:** Built in [#569].

### The runner stage upgrades Alpine's packages at build time

- **Date:** 2026-12-23
- **Decision:** The Dockerfile's last stage, the image the server runs in, upgrades the Alpine packages of the digest-pinned `node:26-alpine` (`apk upgrade --no-cache`), as root, before anything else. The deps and builder stages don't, since none of their OS packages reach that image. Every deploy installs Alpine's current fixes: the Deploy workflow builds this stage without its build cache (`no-cache-filters: runner`) and keeps the cache for the other stages, and CI's image build has no cache at all. So a fix reaches production with the next deploy, which is started by hand (see "Production deploys only from main"). Dependabot still bumps the digest weekly, for a new Node release or base image. The trade-off: the build is less reproducible. The digest still pins Node and the starting point, but two builds of the same commit can end up with different OS packages, depending on what Alpine had published by then, and an Alpine update arrives without a pull request of its own. apk itself stays in the image: "The runtime image carries no package manager" means npm, npx, yarn, pnpm and corepack, and removing apk is a separate decision. The Trivy scan of the running image shows what is left.
- **Why:** Alpine publishes security fixes (busybox, OpenSSL) before the official node image is rebuilt with them, and Dependabot's weekly digest bump only follows that image: a scan found busybox fixes that Alpine had published and the newest `node:26-alpine` did not have yet.
- **Status:** Built in [#613].

### The container image is scanned on every pull request and every week

- **Date:** 2026-12-23
- **Decision:** Trivy scans the image of the `Dockerfile` in the "Docker Image Build" job, so on every pull request and every push to main, and every Monday on main and by hand (`.github/workflows/image.yml`). Both run the same steps: a composite action, `.github/actions/image-check`. It is not a reusable workflow, because a job that calls one reports its check as "Docker Image Build / <called job>", and the branch rules require a check named "Docker Image Build"; with the composite action, that job keeps its name. `scripts/check-image-scan.mjs` judges each high or critical finding by where it comes from:
  - **Alpine packages.** Every build upgrades them (see "The runner stage upgrades Alpine's packages at build time"), so each is the newest that Alpine's mirror served when the image was built. One counts as the base image's when the pinned base image has the same finding in a package of that name, whatever the version. A finding with a fixed version means the build could not install that fix yet: Alpine's security database, which Trivy reads, can be some hours ahead of its mirror, and the next build installs it. That holds because the image is built without cache and the `Dockerfile` pins no Alpine package and adds no repository, which `tests/unit/dockerfile.test.ts` checks. It never fails a pull request; elsewhere it fails 14 days (high) or 3 days (critical) after the finding's publication. A finding without a fixed version is only listed, if it comes from the base image.
  - **Other files of the base image** (the same finding in the same file and version, outside Alpine's packages; none since the image has no npm): only a newer Node image fixes them, which Dependabot's digest update brings. They never fail a pull request. Elsewhere they fail when the image the tag names today no longer has the finding and our pin is still behind a week after that image was built, or 90 days (high) or 30 days (critical) after the finding's publication; then the developer decides: an acceptance with an expiry, or a fix in our `Dockerfile`. Without a fixed version they are only listed.
  - **npm packages of the lockfile:** only listed; the dependency audit judges them.
  - **Ours:** everything else, such as a copy that an npm package bundles, or an Alpine package our `Dockerfile` adds that Alpine has not fixed. It warns for 14 days (high) or 3 days (critical) from its publication, then fails, in pull requests too, and also without a fixed version, as the npm audit does. The way out is to upgrade or remove the package, or an acceptance.
  - Medium and low are counted, not judged. A finding without a publication date counts as past its deadline. A report in which Trivy did not detect the operating system stops the check (exit code 2): it would pass without having checked the Alpine packages.
  - **Where it fails:** in pull requests, the weekly run and manual runs. On a push to main it reports the same verdicts, in the job summary and as warnings, and does not fail, so that a new finding or a passing deadline cannot hold back a deploy or a hotfix (deploys wait for CI on main, see "Production deploys only from main"). The weekly run fails on them instead. One line flips that: `REPORT_ONLY_EVENTS` in the script. The build, the start test and the check for a package manager fail everywhere, and so does a scan that could not run or a report the check cannot read.
  - An accepted finding goes into `.github/accepted-advisories.json`, under `"image"`: its package, a reason, who approved it (`@login`), the day, and an expiry at most 90 days later. Without that file there are no acceptances. An entry that has expired or is no longer needed warns in a pull request and fails elsewhere.
  - When Trivy reports the image's Alpine as past its end of life, a pull request warns and the other runs fail.
  - The weekly run also checks the end of life of the Node.js and database releases that the start test ran (`scripts/check-end-of-life.mjs`, dates from endoflife.date; Percona Server counts with MySQL's release series): it warns 180 days ahead and fails after.
  - The results go into the job summary. They are not uploaded to GitHub's code scanning, which would be a second place to dismiss findings, next to the acceptances.
  - Trivy runs as its container image, pinned by digest, with no third-party action; the actions of both jobs are pinned by commit.
- **Why:** The npm audit sees only the lockfile, not the image's Alpine packages. Trivy sees no package for the Node runtime itself, so Node's own security releases arrive only with Dependabot's digest update. Since every build installs Alpine's fixes, what the scan still finds in Alpine packages is not fixed yet, or not on Alpine's mirror yet, and a pull request should never fail on a fix that cannot be installed.
- **Status:** Built in [#615]. See [AGENTS.md], sections 4 and 7.

### The image is started in CI the way production starts it

- **Date:** 2026-12-23
- **Decision:** The Docker job starts the built image with its own start command, no override, against a throwaway database of production's server and release series: the image of `docker-compose.yml`'s `db` service (Percona Server 8.4), which the runtime check holds to production's. The composite action cannot have `services:`, so it starts that database with `docker run`. The image gets the environment variables production sets (test values) and production's health probe (`GET /` answers below 500). It passes when the image applies every migration of `prisma/migrations` to the empty database, turns healthy, answers `GET /` below 500 and `GET /api/health` (built in [#590]) with 200, and ends on a stop signal within the 30 seconds production waits, with exit code 0 or 143 (Next.js's code for a clean stop on `SIGTERM`); 137 means it had to be killed. `GET /api/health` answers 200 only when the server's database query succeeds, so it proves what `GET /` and `prisma migrate deploy` don't: that the server can query the database from this image. The image is built without the deploy's build arguments, as before; they change no package. The health probe follows production's: when production's healthcheck switches to `GET /api/health`, this one does too.
- **Why:** CI should run the image as production does, so that a broken start command, a migration missing from the image, a server that cannot reach its database or one that ignores the stop signal fails before a deploy does.
- **Status:** Built in [#615].

### Every Server Action starts with its listed guard

- **Date:** 2026-12-19
- **Decision:** Every Server Action starts with the sign-in or role check that `scripts/action-guards.json` lists for it, and the table is code-owned. Loosening an entry needs the developer's explicit yes, recorded next to the entry, with no review date. Also decided: the agent hook asks before any change to `src/lib/auth-guards.ts`.
- **Why:** A browser can call every Server Action directly, and loosening one is a decision about who may do what.
- **Status:** Built in [#393]; the hook for `auth-guards.ts` is planned, no issue yet. See [AGENTS.md], section 8.

### "Today" is the date in Berlin

- **Date:** 2026-12-18
- **Decision:** "Today" and "this month" are the date in Berlin, on the server and in the browser alike. Calendar dates are read and formatted in UTC, points in time by the Berlin clock. Lint forbids device-local time in `src/`, with one documented exception: the ZIP timestamp, because a ZIP stores local time.
- **Why:** The app used the UTC date or the device's clock, so just after midnight it still thought it was yesterday.
- **Status:** Built in [#388], [#408] and [#409].

### Date formatters throw on wrong input

- **Date:** 2026-12-18
- **Decision:** The shared calendar-date formatters accept only a calendar date and throw on anything else, in production too.
- **Why:** A timestamp passed by mistake would otherwise show the wrong day without anyone noticing.
- **Status:** Built in [#408].

### The layer rules are enforced by lint

- **Date:** 2026-12-18
- **Decision:** Lint enforces the sensible layer rules of AGENTS.md for every file under `src/`. Allowed on purpose: types in a feature's `index.ts`, and Prisma types and enums in the UI. Where AGENTS.md claims an enforcement that doesn't exist, add the enforcement rather than delete the claim. Planned: a lint rule so that facades can't reach the session through `src/lib`.
- **Why:** AGENTS.md called layer violations build-breaking, but lint checked almost nothing.
- **Status:** Built in [#385]; the `src/lib` rule is planned, no issue yet. See [ARCHITECTURE.md], "What lint enforces".

### Server code stays out of the browser

- **Date:** 2026-12-18
- **Decision:** Facades, services and the server-side `src/lib` modules start with `import "server-only"`. A feature's `index.ts` exports only what the browser may load (components, schemas, types); server code imports the facade from `facade.ts`.
- **Why:** Feature indexes re-exported their facades, so database code ended up in browser JavaScript.
- **Status:** Built in [#390]. It replaces an older AGENTS.md line ("index.ts exports only the facade and components"); the developer accepted that on 2026-12-19.

### The dependency graph is generated

- **Date:** 2026-12-18
- **Decision:** The diagram of which use cases call which facades is generated from the code (`npm run docs:graph`), and CI fails when it is out of date.
- **Why:** A hand-maintained diagram goes stale.
- **Status:** Built in [#386].

### No logic in pages

- **Date:** 2026-12-18
- **Decision:** Pages under `src/app/` only assemble the screen; their logic moves into tested facades and use cases. Until then, page and layout files stay outside the coverage gate; afterwards they move into it.
- **Why:** Logic in a page is outside the coverage gate, so it can change without tests.
- **Status:** Planned in [#420].

### Browser tests where a flow changes

- **Date:** 2026-12-19 (first decided 2026-12-18)
- **Decision:** A pull request that adds or changes a core user flow adds or updates a Playwright test: recording and signing work, the hand-over, corrections, exports, user management and sign-in. Fast component tests cover everything else.
- **Why:** End-to-end tests catch broken interplay (sign-in, server, database, storage) but are slow and costly to maintain; fast component tests cover the detailed screen behaviour.
- **Status:** The first Playwright smoke tests are built in [#418].

### Browser tests are a required check, and a flaky one fails

- **Date:** 2026-12-19
- **Decision:** The browser tests are a required check. Their `e2e` CI job is frozen like the test job: it may only get stricter. New browser tests can be added freely, with no change to the job. A test that passes only on a retry is flaky, and a flaky test fails the job: fix the cause, never raise the retries or the timeouts. The retries (at most two) stay, only to tell a flaky test from a broken one. The check holds the limits too: at most 2 retries in CI, time limits in `playwright.config.ts` that only go down, a `test:e2e` script that is exactly `playwright test`, and in code below `e2e/` no `retries`, `.setTimeout(`, `.skip(`, `.slow(`, `.fixme(` or `.fail(`, and a `timeout: N` only up to the config's expect limit. Every browser test runs: no `testIgnore`, `grep`, `grepInvert`, `shard` or other `testMatch`, and a skipped test or a spec file without a test fails the job.
- **Why:** A browser test that sometimes fails is soon ignored, and then it catches nothing (to confirm).
- **Status:** Built in [#418].

### Browser tests read the app's mail from a catcher in the test run

- **Date:** 2026-12-21
- **Decision:** The browser tests read the mail the app sends, such as the link of "Passwort vergessen", from a small SMTP catcher that the Playwright global setup starts on the same machine, locally and in CI alike (`e2e/mail.ts`). The app sends to it with its own mail transport. There is no mail service in the `e2e` job, and no test reads the reset token from the database: it opens the link from the mail. The reset tests reach Have I Been Pwned through the app, as production does.
- **Why:** The frozen `e2e` job has no route for a new service, and a token read from the database would skip the mail the person actually gets.
- **Status:** Built in [#547].

### A refresh never costs typed input

- **Date:** 2026-12-23 (decided by the developer)
- **Decision:** The page keeps loading its data again by itself (`src/components/auto-refresh.tsx`: `router.refresh()` when the tab or app comes to the front again, on a restore from the browser's back/forward cache, and every 60 s while it is visible). The components make sure that a refresh never costs typed input and never changes what an action acts on:
  - A refresh gives client components every list and object anew, with the same values. So a form resets only when it opens (a closed→open change, or a `key` that changes only then), never because a prop is a new object.
  - Rows, and anything else with state, are keyed by the id of the record they show, never by their place in a list. "Vertretung eintragen" in Handlungsbedarf names the child and the day it books for.
  - Data from the server is compared by value (ids, versions, times), not by object identity.
  - A signature covers what was shown when the signature pad opened. The dialog keeps those entries with their versions and sends them; the server refuses when they are no longer exactly the entries to sign, and the dialog shows the new ones ("Änderungen bestätigen", the month's hand-over).
  - A page doesn't send the user away from a step they are still in: the 2FA setup shows the backup codes until the user confirms them with "Fertig", also after a full reload ("The 2FA set-up ends only once the backup codes are confirmed as saved").
- **Why:** The iOS home-screen app has no reload button, and iOS freezes it in the background, so the page loads its data again by itself. On a phone that happens every time the user comes back from another app (WhatsApp, the password manager) and every 60 s, also while they type or sign. Before, a refresh could reset typed times, move an open "Vertretung eintragen" to another child, let a signature cover an entry nobody had seen, and take the 2FA backup codes away before they were saved.
- **Status:** Built in [#625] for Handlungsbedarf, "Änderungen bestätigen", the hand-over and the 2FA setup. The create wizards (each opening starts afresh through a key) and the entry form's Stundenplan times are in [#621] and its follow-up, as are the pool details and the detail editors. Not covered yet: a refresh that fails (offline, a server error, or the first refresh after a deploy) makes Next.js reload the whole page, which loses every open form; the options are listed in [#625].

### Merge order and deploy for the hardening stack

- **Date:** 2026-12-18
- **Decision:** The hardening stack was merged in an agreed order: each pull request only with green CI and an independent review with no red or orange (blocking) findings left, and with CI on main green before the next merge. This covered only that stack. Deploys were paused during the merge, with one deploy at the end, so that [#380] and [#387] reach production together.
- **Why:** Each merge would otherwise have been a production deploy with migrations and visible changes.
- **Status:** The stack was merged on 2026-12-19 and has been deployed since. Deploys still happen only together with the developer; since [#570] the Deploy workflow enforces that (see "Production deploys only from main").

### Production deploys only from main

- **Date:** 2026-12-22
- **Decision:** The developer decided four rules for production deploys. They are started by hand only (Actions, Deploy, "Run workflow"): a merge into `main` never deploys by itself. They run only from `main`: started on any other branch or on a tag, the workflow's first job fails with "Production deploys run only from main." and nothing is built, pushed or deployed. They run only when CI passed on that commit: the first job waits for the CI run (`ci.yml`) that the push of that commit to `main` started, and goes on only when the whole run succeeded, in its newest attempt; a pull request's CI on the same commit doesn't count. When CI failed, was cancelled or has not passed within 30 minutes, the run stops with "CI has not passed for …". And every deploy waits for the developer's approval in the protected GitHub environment `production`, whose branch rule allows only `main` and which admins can't bypass. So the approval request appears only once CI is green and the image is built. A deploy that waits for approval holds the deploy queue: reject it in the run if it shouldn't go live, otherwise later deploys wait behind it.
- **Why:** The Deploy workflow put every push to `main` live at once and could be started by hand on any branch, so code that hadn't passed CI could reach production. So far production deploys ran only from `main`, by habit; these rules make GitHub enforce that, and add the CI check and the developer's approval.
- **Status:** Built (`.github/workflows/deploy.yml`, checked by `tests/unit/deploy-workflow.test.ts`) in [#570]. The `production` environment is set up in the repository settings: branch rule `main`, the developer as required reviewer, no bypass for admins.

### Reviews and merging

- **Date:** 2026-12-18
- **Decision:** A reviewer is any team member other than the author. The developer, as code owner, may merge their own pull requests without a second human approval: an independent review agent and the developer's own review take its place. CI has no exceptions for anyone.
- **Why:** GitHub never lets authors approve their own pull requests, and agents open pull requests under the developer's account.
- **Status:** Built (branch rules on main).

### The guards catch mistakes, not attackers

- **Date:** 2026-12-18
- **Decision:** The CI checks and the agent hooks are built against accidental mistakes and quiet shortcuts, not against a malicious insider. The hooks are a speed bump; CI is the gate.
- **Why:** Everyone working on the repository is assumed to act in good faith.
- **Status:** Built ([#383], [#392], [#393]).

### Issues and labels

- **Date:** 2026-12-11
- **Decision:** Work is tracked in GitHub issues only. Every issue gets a priority label from P0 to P3; work that isn't code also gets `legal`, `ops`, `concept` or `documentation`. Ordinary bugs are public issues; security findings are not filed publicly. Open product questions for the partner organisation are collected with them outside GitHub, not as issues.
- **Why:** The developer prefers GitHub; and a public issue about a security bug would advertise it before it is fixed.
- **Status:** Built.

### No partner names in public

- **Date:** 2026-12-11
- **Decision:** Never name a partner organisation in issues, pull requests, commits or files of this repository; write "from partner feedback" instead. The app's live URL may appear in the public user docs (decided 2026-12-19), but not here.
- **Why:** The repository is public.
- **Status:** Built.

### The docs change in the same pull request as the code

- **Date:** 2026-12-19
- **Decision:** A pull request that makes or implements a decision records it in this file, and one that changes the current state updates the matching document: [ARCHITECTURE.md], the user help in `docs/`, or the README (the dependency graph is generated). If a reader of the docs would be surprised by the change, the docs are part of the change; docs that contradict the code are a bug. Security findings and anything specific to a partner organisation stay out of the repository. The review skill checks it: a missing update is a note, docs that now say something false should be fixed before merge.
- **Why:** Docs that drift from the code mislead the next person, or agent, who reads them.
- **Status:** Built: [AGENTS.md], section 9, and `skills/review-pr`.

### The user help is German only, for now

- **Date:** 2026-12-22 (decided by the developer)
- **Decision:** The user help in `docs/` is German only. The English part of its navigation, which listed 19 pages that were never written, is gone. German stays set as the site's language, so Mintlify's own texts ("Suchen…", "Auf dieser Seite") stay German.
- **Why:** All users are German. The English navigation pointed at missing pages, so the broken-link check always failed and could not report real broken links.
- **Status:** Built in [#560].

### Dependabot updates the docs tooling monthly

- **Date:** 2026-12-22 (decided by the developer)
- **Decision:** Dependabot checks the Mintlify CLI in `docs/` for new versions once a month instead of every week. Security updates are tried right away, independent of this schedule, but they can only swap a package the CLI allows. When the CLI pins an exact version, only a new CLI release helps, and the monthly update is what picks it up.
- **Why:** Mintlify releases very often, and each update pull request runs the full CI.
- **Status:** Built in [#560].

### Dependabot never ignores a package

- **Date:** 2026-12-23 (decided by the developer)
- **Decision:** `.github/dependabot.yml` has no `ignore:` rules. An update known to break the build leaves the weekly `minor-and-patch` group through `exclude-patterns`, so Dependabot proposes it as a pull request of its own, which stays open until its issue is fixed; then its pattern goes. Today this is pino 10.4 ([#539]). Major updates such as TypeScript 7 are never in the group.
- **Why:** An ignore rule also stops security updates for the package, and the app can't afford to miss one. A separate pull request keeps the update visible without holding back the rest of the group.
- **Status:** Built in [#619], which replaces [#508]. eslint-config-next 16.5 was the second such update until [#621] fixed its lint findings ([#538]) and took it back into the group.

### Reuse existing code instead of copying it

- **Date:** 2026-12-20 (decided by the developer)
- **Decision:** Before writing new code, look for what already exists (UI components, the helpers in `src/lib`, facades and services, the test helpers in `tests/`) and reuse it. If it almost fits, extend it or move it to a shared place rather than copying it. Logic found twice gets merged; when that is outside the task, the pull request lists the copies and they become a follow-up. In a review, a copy is a note; a copy that already behaves differently from the original should be fixed before merge.
- **Why:** Copies drift apart: a bug fixed in one copy stays in the other.
- **Status:** Built: [AGENTS.md], section 2 ("Reuse before you write"), and the skills `review-pr`, `fix-bug-with-test`, `write-tests-for-area` and `update-branch`.

### AGENTS.md gets rewritten, section by section

- **Date:** 2026-12-20 (first decided 2026-12-18)
- **Decision:** AGENTS.md is rewritten section by section, each outline approved by the developer first. Skills go into `skills/`, with a table in AGENTS.md. The first section is "Working with the developer": the agent is a critical sparring partner, issues are often AI-generated and not the source of truth, and decisions are recorded in the pull request. Section 7 (the quality gates) is condensed to its rules and pointers to the check scripts, in the text the developer approved on 2026-12-20. Section 8 (the Server Action guards) stays word for word.
- **Why:** To make development hard to get wrong. Sections 7 and 8 describe what the guard scripts and hooks enforce, so a rewording could drift from them.
- **Status:** Built in [#455] and [#457]: AGENTS.md has its new sections, section 7 is condensed to its rules and pointers to the check scripts, and the skills `review-pr`, `fix-bug-with-test`, `update-branch` and `write-tests-for-area` are in `skills/`.

### AGENTS.md keeps Next.js's two managed blocks

- **Date:** 2026-12-23 (decided by the developer)
- **Decision:** AGENTS.md carries both blocks that Next.js manages, in exactly the text of the installed version: the agent rules at the top (`nextjs-agent-rules`) and the upgrade reminders at the end (`nextjs-agent-upgrade`). `next.config.ts` keeps Next's defaults for both, so the upgrade reminders use the `security` policy: they come up when the installed Next.js has a security advisory with a safe upgrade. A Next.js update that changes either text needs the same refresh in its pull request.
- **Why:** Since Next.js 16.5, `next dev` rewrites a block whose text differs from the installed version's, so an outdated block leaves an AGENTS.md change in every worktree that runs the dev server. The upgrade reminders stay on purpose: an agent working on something else is reminded when a Next.js security fix is due. While a reminder is due, it stops an agent's `next dev` or `next build` once (and so `npm run build` and `npm run test:e2e`): the agent runs the same command again, and passes the reminder on to the developer at the end of its task. CI and the Docker build don't count as an agent and are not stopped.
- **Status:** Built in [#619].

### Open: detecting copied code in CI

- **Date:** 2026-12-19
- **Decision:** Not decided yet: whether CI should detect copy-pasted code.
- **Why:** To discuss.
- **Status:** Open, in [#459].

### The unused child search goes

- **Date:** 2026-12-19
- **Decision:** Remove the unused child search: `child-search-combobox.tsx` and `searchAssignedChildrenAction`.
- **Why:** Nothing uses it, and unused code still has to be kept tested and guarded (to confirm).
- **Status:** Built in [#482].

### The unreachable calendar forms go

- **Date:** 2026-12-22 (decided by the developer)
- **Decision:** Remove the two forms of the first calendar version that nothing in the app opens: `EventFormAssignment` ("Neue Zuweisung") and `EventFormAbsence` ("Krankheitstag eintragen"), with their tests. The week calendar's drag-to-create popover (`EventCreateForm`) only ever opened its Stundenplan form, so it keeps only that. Admins add a Zuweisung, a Vertretung or a sick day through the day's "+" menu, which stays as it is.
- **Why:** Unreachable code still has to be kept tested and changed: [#566] changed and tested `EventFormAssignment` although no admin could open it.
- **Status:** Built in [#567].

## 10. Operations

### The demo keeps its own S3 server; every other deployment uses a managed bucket

- **Date:** 2026-12-23 (decided by the developer)
- **Decision:** The public demo keeps its own RustFS S3 server, which runs next to the app. Production and every organisation's deployment store signatures and files in a managed S3 bucket (today Cloudflare R2, with EU jurisdiction).
- **Why:** The demo already runs this way and holds only made-up data. A deployment with real data stores it with a managed storage service rather than on an S3 server we run ourselves.
- **Status:** Kept as is.

### The container healthcheck asks the database

- **Date:** 2026-12-23 (decided by the developer)
- **Decision:** The app answers `GET /api/health` without a login: `200` with `ok` when one trivial database query (`SELECT 1`) answers within 3 seconds, `503` with `error` otherwise. The answer says nothing else (no error text, version or timing) and is never cached. A failure is logged with the error's name and code, never its message. The container healthcheck switches from `/` to `/api/health` once this is deployed. How it works: [ARCHITECTURE.md], "Health check".
- **Why:** The container healthcheck asks only `/`, which never touches the database, so a broken database connection still counts as healthy.
- **Status:** Built in [#590]; the healthcheck's switch to `/api/health` follows in the infrastructure after the deploy.

[AGENTS.md]: ../AGENTS.md
[ARCHITECTURE.md]: ARCHITECTURE.md
[#47]: https://github.com/coding-for-change/lebenshilfe/pull/47
[#62]: https://github.com/coding-for-change/lebenshilfe/pull/62
[#74]: https://github.com/coding-for-change/lebenshilfe/issues/74
[#75]: https://github.com/coding-for-change/lebenshilfe/issues/75
[#81]: https://github.com/coding-for-change/lebenshilfe/issues/81
[#94]: https://github.com/coding-for-change/lebenshilfe/issues/94
[#341]: https://github.com/coding-for-change/lebenshilfe/pull/341
[#361]: https://github.com/coding-for-change/lebenshilfe/issues/361
[#362]: https://github.com/coding-for-change/lebenshilfe/pull/362
[#363]: https://github.com/coding-for-change/lebenshilfe/issues/363
[#368]: https://github.com/coding-for-change/lebenshilfe/issues/368
[#370]: https://github.com/coding-for-change/lebenshilfe/issues/370
[#371]: https://github.com/coding-for-change/lebenshilfe/issues/371
[#373]: https://github.com/coding-for-change/lebenshilfe/issues/373
[#374]: https://github.com/coding-for-change/lebenshilfe/issues/374
[#377]: https://github.com/coding-for-change/lebenshilfe/issues/377
[#378]: https://github.com/coding-for-change/lebenshilfe/pull/378
[#380]: https://github.com/coding-for-change/lebenshilfe/pull/380
[#381]: https://github.com/coding-for-change/lebenshilfe/pull/381
[#382]: https://github.com/coding-for-change/lebenshilfe/pull/382
[#383]: https://github.com/coding-for-change/lebenshilfe/pull/383
[#384]: https://github.com/coding-for-change/lebenshilfe/pull/384
[#385]: https://github.com/coding-for-change/lebenshilfe/pull/385
[#386]: https://github.com/coding-for-change/lebenshilfe/pull/386
[#387]: https://github.com/coding-for-change/lebenshilfe/pull/387
[#388]: https://github.com/coding-for-change/lebenshilfe/pull/388
[#390]: https://github.com/coding-for-change/lebenshilfe/pull/390
[#391]: https://github.com/coding-for-change/lebenshilfe/issues/391
[#392]: https://github.com/coding-for-change/lebenshilfe/pull/392
[#393]: https://github.com/coding-for-change/lebenshilfe/pull/393
[#396]: https://github.com/coding-for-change/lebenshilfe/issues/396
[#397]: https://github.com/coding-for-change/lebenshilfe/issues/397
[#399]: https://github.com/coding-for-change/lebenshilfe/issues/399
[#401]: https://github.com/coding-for-change/lebenshilfe/issues/401
[#408]: https://github.com/coding-for-change/lebenshilfe/pull/408
[#409]: https://github.com/coding-for-change/lebenshilfe/pull/409
[#410]: https://github.com/coding-for-change/lebenshilfe/issues/410
[#412]: https://github.com/coding-for-change/lebenshilfe/issues/412
[#413]: https://github.com/coding-for-change/lebenshilfe/issues/413
[#414]: https://github.com/coding-for-change/lebenshilfe/issues/414
[#416]: https://github.com/coding-for-change/lebenshilfe/issues/416
[#417]: https://github.com/coding-for-change/lebenshilfe/issues/417
[#418]: https://github.com/coding-for-change/lebenshilfe/pull/418
[#419]: https://github.com/coding-for-change/lebenshilfe/issues/419
[#420]: https://github.com/coding-for-change/lebenshilfe/issues/420
[#422]: https://github.com/coding-for-change/lebenshilfe/issues/422
[#423]: https://github.com/coding-for-change/lebenshilfe/issues/423
[#424]: https://github.com/coding-for-change/lebenshilfe/issues/424
[#425]: https://github.com/coding-for-change/lebenshilfe/issues/425
[#432]: https://github.com/coding-for-change/lebenshilfe/issues/432
[#434]: https://github.com/coding-for-change/lebenshilfe/issues/434
[#435]: https://github.com/coding-for-change/lebenshilfe/issues/435
[#436]: https://github.com/coding-for-change/lebenshilfe/issues/436
[#437]: https://github.com/coding-for-change/lebenshilfe/issues/437
[#439]: https://github.com/coding-for-change/lebenshilfe/issues/439
[#440]: https://github.com/coding-for-change/lebenshilfe/issues/440
[#442]: https://github.com/coding-for-change/lebenshilfe/issues/442
[#444]: https://github.com/coding-for-change/lebenshilfe/issues/444
[#445]: https://github.com/coding-for-change/lebenshilfe/issues/445
[#449]: https://github.com/coding-for-change/lebenshilfe/issues/449
[#450]: https://github.com/coding-for-change/lebenshilfe/issues/450
[#452]: https://github.com/coding-for-change/lebenshilfe/issues/452
[#453]: https://github.com/coding-for-change/lebenshilfe/issues/453
[#455]: https://github.com/coding-for-change/lebenshilfe/pull/455
[#456]: https://github.com/coding-for-change/lebenshilfe/issues/456
[#457]: https://github.com/coding-for-change/lebenshilfe/pull/457
[#459]: https://github.com/coding-for-change/lebenshilfe/issues/459
[#460]: https://github.com/coding-for-change/lebenshilfe/issues/460
[#462]: https://github.com/coding-for-change/lebenshilfe/pull/462
[#463]: https://github.com/coding-for-change/lebenshilfe/issues/463
[#465]: https://github.com/coding-for-change/lebenshilfe/issues/465
[#466]: https://github.com/coding-for-change/lebenshilfe/issues/466
[#469]: https://github.com/coding-for-change/lebenshilfe/issues/469
[#471]: https://github.com/coding-for-change/lebenshilfe/issues/471
[#472]: https://github.com/coding-for-change/lebenshilfe/pull/472
[#473]: https://github.com/coding-for-change/lebenshilfe/pull/473
[#475]: https://github.com/coding-for-change/lebenshilfe/pull/475
[#476]: https://github.com/coding-for-change/lebenshilfe/pull/476
[#477]: https://github.com/coding-for-change/lebenshilfe/pull/477
[#478]: https://github.com/coding-for-change/lebenshilfe/pull/478
[#480]: https://github.com/coding-for-change/lebenshilfe/pull/480
[#481]: https://github.com/coding-for-change/lebenshilfe/pull/481
[#482]: https://github.com/coding-for-change/lebenshilfe/pull/482
[#483]: https://github.com/coding-for-change/lebenshilfe/issues/483
[#485]: https://github.com/coding-for-change/lebenshilfe/pull/485
[#488]: https://github.com/coding-for-change/lebenshilfe/pull/488
[#490]: https://github.com/coding-for-change/lebenshilfe/issues/490
[#491]: https://github.com/coding-for-change/lebenshilfe/issues/491
[#492]: https://github.com/coding-for-change/lebenshilfe/pull/492
[#493]: https://github.com/coding-for-change/lebenshilfe/pull/493
[#494]: https://github.com/coding-for-change/lebenshilfe/pull/494
[#495]: https://github.com/coding-for-change/lebenshilfe/issues/495
[#500]: https://github.com/coding-for-change/lebenshilfe/pull/500
[#502]: https://github.com/coding-for-change/lebenshilfe/pull/502
[#503]: https://github.com/coding-for-change/lebenshilfe/pull/503
[#506]: https://github.com/coding-for-change/lebenshilfe/pull/506
[#507]: https://github.com/coding-for-change/lebenshilfe/pull/507
[#508]: https://github.com/coding-for-change/lebenshilfe/pull/508
[#509]: https://github.com/coding-for-change/lebenshilfe/pull/509
[#511]: https://github.com/coding-for-change/lebenshilfe/pull/511
[#512]: https://github.com/coding-for-change/lebenshilfe/pull/512
[#513]: https://github.com/coding-for-change/lebenshilfe/pull/513
[#514]: https://github.com/coding-for-change/lebenshilfe/pull/514
[#515]: https://github.com/coding-for-change/lebenshilfe/pull/515
[#516]: https://github.com/coding-for-change/lebenshilfe/issues/516
[#517]: https://github.com/coding-for-change/lebenshilfe/pull/517
[#519]: https://github.com/coding-for-change/lebenshilfe/pull/519
[#520]: https://github.com/coding-for-change/lebenshilfe/pull/520
[#521]: https://github.com/coding-for-change/lebenshilfe/pull/521
[#524]: https://github.com/coding-for-change/lebenshilfe/issues/524
[#526]: https://github.com/coding-for-change/lebenshilfe/issues/526
[#527]: https://github.com/coding-for-change/lebenshilfe/issues/527
[#533]: https://github.com/coding-for-change/lebenshilfe/pull/533
[#535]: https://github.com/coding-for-change/lebenshilfe/pull/535
[#538]: https://github.com/coding-for-change/lebenshilfe/issues/538
[#539]: https://github.com/coding-for-change/lebenshilfe/issues/539
[#541]: https://github.com/coding-for-change/lebenshilfe/pull/541
[#544]: https://github.com/coding-for-change/lebenshilfe/pull/544
[#546]: https://github.com/coding-for-change/lebenshilfe/pull/546
[#547]: https://github.com/coding-for-change/lebenshilfe/pull/547
[#548]: https://github.com/coding-for-change/lebenshilfe/pull/548
[#560]: https://github.com/coding-for-change/lebenshilfe/pull/560
[#563]: https://github.com/coding-for-change/lebenshilfe/pull/563
[#564]: https://github.com/coding-for-change/lebenshilfe/pull/564
[#565]: https://github.com/coding-for-change/lebenshilfe/pull/565
[#566]: https://github.com/coding-for-change/lebenshilfe/pull/566
[#567]: https://github.com/coding-for-change/lebenshilfe/pull/567
[#568]: https://github.com/coding-for-change/lebenshilfe/pull/568
[#569]: https://github.com/coding-for-change/lebenshilfe/pull/569
[#570]: https://github.com/coding-for-change/lebenshilfe/pull/570
[#572]: https://github.com/coding-for-change/lebenshilfe/pull/572
[#573]: https://github.com/coding-for-change/lebenshilfe/pull/573
[#574]: https://github.com/coding-for-change/lebenshilfe/pull/574
[#577]: https://github.com/coding-for-change/lebenshilfe/issues/577
[#578]: https://github.com/coding-for-change/lebenshilfe/pull/578
[#580]: https://github.com/coding-for-change/lebenshilfe/issues/580
[#581]: https://github.com/coding-for-change/lebenshilfe/pull/581
[#582]: https://github.com/coding-for-change/lebenshilfe/pull/582
[#583]: https://github.com/coding-for-change/lebenshilfe/pull/583
[#586]: https://github.com/coding-for-change/lebenshilfe/pull/586
[#587]: https://github.com/coding-for-change/lebenshilfe/issues/587
[#588]: https://github.com/coding-for-change/lebenshilfe/pull/588
[#589]: https://github.com/coding-for-change/lebenshilfe/issues/589
[#590]: https://github.com/coding-for-change/lebenshilfe/pull/590
[#595]: https://github.com/coding-for-change/lebenshilfe/pull/595
[#596]: https://github.com/coding-for-change/lebenshilfe/pull/596
[#599]: https://github.com/coding-for-change/lebenshilfe/pull/599
[#613]: https://github.com/coding-for-change/lebenshilfe/pull/613
[#615]: https://github.com/coding-for-change/lebenshilfe/pull/615
[#619]: https://github.com/coding-for-change/lebenshilfe/pull/619
[#621]: https://github.com/coding-for-change/lebenshilfe/pull/621
[#625]: https://github.com/coding-for-change/lebenshilfe/pull/625
