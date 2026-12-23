-- Vertretungen and Krankheitstage that the admin week calendar may have saved
-- one day early (issue #398, fixed by PR #409). For MySQL 8.
--
-- READ ONLY: a single SELECT, it changes nothing. The output holds ids and
-- dates, no names; join `child` yourself if you need them.
-- tests/db/find-calendar-shifted-saves.test.ts runs this file.
--
-- BEFORE RUNNING: in `params` below, replace YYYY-MM-DD hh:mm:ss with the time
-- this fix went live in production, in UTC like createdAt. Saves made after
-- that are correct. Until it is replaced, MySQL refuses the query ("Incorrect
-- DATETIME value").
-- - Any time from 2026-10-25 23:00:00 to 2027-03-28 22:00:00 UTC (26 Oct 2026
--   to 29 Mar 2027, 00:00 in Berlin) gives the same result. If the fix went
--   live in that span, the exact time does not matter.
-- - A later time also counts saves from summer 2027, up to the go-live.
-- - MySQL refuses a time before 2026-10-25 23:00:00 or after 2028-03-26
--   22:00:00 UTC ("Incorrect string value: 'fix_live_utc must be ...'"). An
--   earlier time would cut the 2026 window short and silently drop rows:
--   2026-01-15 typed for 2027-01-15 would list nothing. For a later one the
--   query lacks the 2028 window.
-- - The last column, fix_live_utc, shows the time used: check it.
--
-- DO NOT MOVE OR DELETE ANY ROW BECAUSE IT IS LISTED HERE. Confirm each one
-- with the admin who entered it first. The query only finds saves whose
-- timing fits the bug. It cannot see:
-- - Where a row came from. Only the calendar shifted dates. A Vertretung made
--   from "Handlungsbedarf", or recreated by a Stundenplan change, looks the
--   same here.
-- - What the admin meant. The shifted calendar showed the saved date's day
--   number under the next weekday: Sunday 25 Oct appeared as "Mo 25". An
--   admin who picked the column by its number saved the date they meant, and
--   that row is right as it is.
-- - Whether a row on the next day is a correction. In a shifted week every
--   column saved the day before its own date, so after a Vertretung entered
--   for Mo-Fr, each next day holds the next shifted row, not a correction.
--   Deleting rows because the meant day is taken would wipe out real
--   Vertretungen, and the Schulbegleiter could not log work on those days.
--
-- THE BUG: the calendar was opened (page load or "Heute") in a week that
-- starts in summer time, and the admin then went with "Nächste/Vorherige
-- Woche" to a week that starts in winter time. Every column of that week
-- saved the day before its own date: "Mo" saved Sunday, "Di" Monday, and so
-- on. Weeks opened in winter time were never shifted. A simulation of the old
-- code (2.49 million combinations of page-load time, navigation and column,
-- 2026-2027, device in German time) found every shifted save exactly one day
-- early and inside the windows below. The only correct saves the windows also
-- catch are on the Sunday just before a winter week (2025-10-26, 2026-10-25,
-- 2027-10-31). The windows use the time of the save, not of the page load: a
-- page opened in summer time and used after the change is missed.
--
-- COLUMNS
-- - kind, childId, substituteProfileId, times: what was saved. A Vertretung
--   is stored as one row per time block; this lists it once.
-- - saved_date, saved_weekday: the date as stored.
-- - old_column_label: what the calendar showed for that date, e.g. "Mo 25.10."
--   for Sunday 25 Oct. Ask the admin whether they went by the weekday or by
--   the day number.
-- - meant_if_by_weekday: the date the admin meant if they went by the weekday.
-- - created_at_utc: when it was saved.
-- - plan_on_saved_day, plan_on_meant_day: 1 = the child has a Stundenplan on
--   that weekday.
-- - sb_sick_on_saved_day, sb_sick_on_meant_day: Vertretungen only. 1 = a
--   Schulbegleiter assigned to the child on that weekday reported sick for
--   that date. On the saved day this hints at a correct date (for example a
--   Vertretung made from "Handlungsbedarf"); on the meant day, at a shifted one.
-- - non_candidate_on_meant_day: 1 = the meant day already has a Vertretung or
--   Krankheitstag for the child that is not itself listed here (saved later,
--   approved from a request, or a Schulbegleiter's own sick report). It may be
--   a correction, or a separate, real entry: ask. Shifted rows on the meant
--   day are listed themselves and do not count.
-- - priority, assessment: the order in which to check. Every listed row that
--   really came from the calendar was saved from a column one weekday ahead of
--   its date; only on the Sunday before a winter week can it also be a correct
--   save. So the open questions are where a row came from and which date the
--   admin meant.
--   1 Sonntag: the column said "Mo", and a Vertretung or sick day is rarely
--     meant for a Sunday: almost certainly one day early.
--   2 Sonntag vor der Winterzeit: either the "Mo" of the first winter week,
--     or a correct save for that Sunday.
--   3 Stundenplan nur am Folgetag: no Stundenplan on the saved weekday, one on
--     the next (e.g. a whole-day 00:00-23:59 Vertretung): almost certainly one
--     day early.
--   4 Mo-Sa: one day early if it was entered in the calendar, unless the
--     admin went by the day number.
-- - fix_live_utc: the go-live time filled in above.
--
-- WHAT COUNTS
-- - Vertretungen, except those made by approving or automatically matching a
--   Schulbegleiter's Vertretung request: a resolved request for the same
--   child, date and Schulbegleiter. Another Schulbegleiter's Vertretung for
--   that child and day still counts. child_vertretung does not store who
--   made a row; a Stundenplan change deletes and recreates the Vertretungen
--   of that weekday with a new createdAt, so such rows can be missing or
--   wrongly listed.
-- - Krankheitstage without a creator, as the calendar saves them. A
--   Schulbegleiter's own sick report has one, unless the account was deleted
--   later; those are listed too.
-- - Anything already deleted is not visible.
WITH
  params AS (
    SELECT filled_in.fix_live_utc
    FROM (
      -- ▶ Replace with the time this fix went live in production, in UTC.
      SELECT TIMESTAMP 'YYYY-MM-DD hh:mm:ss' AS fix_live_utc
    ) AS filled_in
    -- Refuses a time outside the range given in BEFORE RUNNING. MySQL has no
    -- assertion in a SELECT; UUID_TO_BIN fails on any text that is no UUID.
    WHERE UUID_TO_BIN(
      IF(filled_in.fix_live_utc BETWEEN TIMESTAMP '2026-10-25 23:00:00'
                                    AND TIMESTAMP '2028-03-26 22:00:00',
         '00000000-0000-0000-0000-000000000000',
         'fix_live_utc must be between 2026-10-25 23:00:00 and 2028-03-26 22:00:00 UTC')
    ) IS NOT NULL
  ),
  summer_opened AS (
    -- From Monday 00:00 CEST of the first week that starts in summer time to
    -- Monday 00:00 CET of the first week that starts in winter time, in UTC
    -- like createdAt; it ends earlier if the fix went live before.
    SELECT TIMESTAMP '2026-03-29 22:00:00' AS from_utc,
           LEAST(TIMESTAMP '2026-10-25 23:00:00', p.fix_live_utc) AS to_utc
    FROM params p
    UNION ALL
    SELECT TIMESTAMP '2027-03-28 22:00:00',
           LEAST(TIMESTAMP '2027-10-31 23:00:00', p.fix_live_utc)
    FROM params p
  ),
  winter_weeks AS (
    -- Weeks that start in winter time: from the Monday after the autumn change
    -- to the Sunday of the spring change.
    SELECT DATE '2025-10-27' AS first_day, DATE '2026-03-29' AS last_day
    UNION ALL SELECT DATE '2026-10-26', DATE '2027-03-28'
    UNION ALL SELECT DATE '2027-11-01', DATE '2028-03-26'
  ),
  saves AS (
    -- Every Vertretung (once, not per time block) and every Krankheitstag,
    -- with whether the calendar can have saved it.
    SELECT 'Vertretung' AS kind,
           v.childId,
           v.date,
           MIN(v.createdAt) AS createdAt,
           v.substituteProfileId,
           GROUP_CONCAT(CONCAT(v.startTime, '-', v.endTime)
                        ORDER BY v.startTime SEPARATOR ', ') AS times,
           -- A request matched to the child automatically keeps
           -- resolvedChildId empty; an admin's approval sets it. Either way
           -- it makes a Vertretung only for the Schulbegleiter who sent it.
           NOT EXISTS (
             SELECT 1 FROM pending_vertretung_request r
             JOIN school_assistant_profile sp ON sp.userId = r.substituteUserId
             WHERE r.kind = 'VERTRETUNG'
               AND r.status = 'RESOLVED'
               AND COALESCE(r.resolvedChildId, r.matchedChildId) = v.childId
               AND r.date = v.date
               AND sp.id = v.substituteProfileId
           ) AS from_calendar_possible
    FROM child_vertretung v
    GROUP BY v.childId, v.date, v.substituteProfileId
    UNION ALL
    SELECT 'Krankheitstag', a.childId, a.date, a.createdAt, NULL, NULL,
           a.createdByUserId IS NULL
    FROM child_absence a
  ),
  candidates AS (
    SELECT s.*
    FROM saves s
    WHERE s.from_calendar_possible = 1
      AND EXISTS (SELECT 1 FROM summer_opened w
                  WHERE s.createdAt >= w.from_utc AND s.createdAt < w.to_utc)
      AND EXISTS (SELECT 1 FROM winter_weeks ww
                  WHERE DATE_ADD(s.date, INTERVAL 1 DAY)
                        BETWEEN ww.first_day AND ww.last_day)
  ),
  facts AS (
    SELECT
      c.*,
      DATE_ADD(c.date, INTERVAL 1 DAY) AS meant,
      -- schedule.weekday and WEEKDAY() both count Mon = 0 … Sun = 6.
      -- `schedule` is the Stundenplan before it had a history (now
      -- schedule_plan). The shifted saves are from that time, and the table
      -- has kept that state.
      EXISTS (SELECT 1 FROM schedule sc
              WHERE sc.childId = c.childId
                AND sc.weekday = WEEKDAY(c.date)) AS plan_on_saved_day,
      EXISTS (SELECT 1 FROM schedule sc
              WHERE sc.childId = c.childId
                AND sc.weekday = WEEKDAY(DATE_ADD(c.date, INTERVAL 1 DAY)))
        AS plan_on_meant_day,
      CASE WHEN c.kind = 'Vertretung' THEN EXISTS (
        SELECT 1 FROM event e
        JOIN school_assistant_profile p ON p.userId = e.userId
        JOIN child_assignment ca ON ca.profileId = p.id
        WHERE e.type = 'SICK' AND e.deleted = 0
          AND e.date = c.date
          AND ca.childId = c.childId
          AND ca.weekday = WEEKDAY(c.date)) END AS sb_sick_on_saved_day,
      CASE WHEN c.kind = 'Vertretung' THEN EXISTS (
        SELECT 1 FROM event e
        JOIN school_assistant_profile p ON p.userId = e.userId
        JOIN child_assignment ca ON ca.profileId = p.id
        WHERE e.type = 'SICK' AND e.deleted = 0
          AND e.date = DATE_ADD(c.date, INTERVAL 1 DAY)
          AND ca.childId = c.childId
          AND ca.weekday = WEEKDAY(DATE_ADD(c.date, INTERVAL 1 DAY)))
      END AS sb_sick_on_meant_day,
      -- Only rows that are not candidates themselves: in a shifted week the
      -- meant day holds the next shifted row.
      EXISTS (
        SELECT 1 FROM saves o
        WHERE o.kind = c.kind
          AND o.childId = c.childId
          AND o.date = DATE_ADD(c.date, INTERVAL 1 DAY)
          AND NOT EXISTS (
            SELECT 1 FROM candidates c2
            WHERE c2.kind = o.kind
              AND c2.childId = o.childId
              AND c2.date = o.date
              AND c2.substituteProfileId <=> o.substituteProfileId)
      ) AS non_candidate_on_meant_day,
      EXISTS (SELECT 1 FROM winter_weeks ww
              WHERE ww.first_day = DATE_ADD(c.date, INTERVAL 1 DAY))
        AS before_winter_week
    FROM candidates c
  ),
  ranked AS (
    SELECT
      f.*,
      CASE
        WHEN WEEKDAY(f.date) = 6 AND f.before_winter_week = 1 THEN 2
        WHEN WEEKDAY(f.date) = 6 THEN 1
        WHEN f.plan_on_saved_day = 0 AND f.plan_on_meant_day = 1 THEN 3
        ELSE 4
      END AS priority
    FROM facts f
  )
SELECT
  r.kind,
  r.childId,
  r.substituteProfileId,
  r.times,
  r.date AS saved_date,
  ELT(WEEKDAY(r.date) + 1, 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So')
    AS saved_weekday,
  CONCAT(ELT(WEEKDAY(r.meant) + 1, 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'),
         ' ', DATE_FORMAT(r.date, '%d.%m.')) AS old_column_label,
  r.meant AS meant_if_by_weekday,
  r.createdAt AS created_at_utc,
  r.plan_on_saved_day,
  r.plan_on_meant_day,
  r.sb_sick_on_saved_day,
  r.sb_sick_on_meant_day,
  r.non_candidate_on_meant_day,
  r.priority,
  ELT(r.priority,
      'Sonntag: fast sicher einen Tag zu früh',
      'Sonntag vor der Winterzeit: zu früh oder richtig',
      'Stundenplan nur am Folgetag: fast sicher einen Tag zu früh',
      'Mo-Sa: einen Tag zu früh, falls im Kalender angelegt')
    AS assessment,
  p.fix_live_utc
FROM ranked r
-- Also makes sure the range check in params runs when nothing is listed.
CROSS JOIN params p
ORDER BY r.priority, r.date, r.childId, r.kind;
