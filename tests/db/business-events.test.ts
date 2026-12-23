import { afterEach, beforeEach, expect, it } from "vitest";
import { createEventAction } from "@/features/timesheet/actions";
import { logger } from "@/lib/logger";
import { actAs, type TestUser } from "../session";
import { captureServerLog } from "../server-log";
import {
  SIGNATURE,
  assign,
  createChild,
  createSchoolAssistant,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// Business events go to the server log, for counting and tracing. They carry
// IDs and kinds that say nothing about a person: a new entry's event names
// whose entry it is, never its type, because "SICK" says the person was ill.

const MONDAY = "2026-11-02";

let log: ReturnType<typeof captureServerLog>;

describeDb("business events in the server log", () => {
  let sb: TestUser;
  let childId: string;

  beforeEach(async () => {
    await resetDatabase();
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    childId = (await createChild()).id;
    await assign(childId, assistant.profile.id, 0);
    log = captureServerLog(logger);
  });
  afterEach(() => {
    log.stop();
  });

  function createdEvents() {
    return log.parsed().filter((line) => line.event === "TIMESHEET_CREATED");
  }

  it("records a new sick day without its type or note", async () => {
    actAs(sb);

    ok(
      await createEventAction({
        type: "SICK",
        date: MONDAY,
        childIds: [],
        note: "Migräne",
        signaturePngBase64: SIGNATURE,
      }),
    );

    for (const line of log.lines) {
      expect(line).not.toContain("SICK");
      expect(line).not.toContain("Migräne");
    }
    expect(createdEvents()).toEqual([
      expect.objectContaining({
        msg: "Business Event: TIMESHEET_CREATED",
        isBusinessEvent: true,
        userId: sb.id,
      }),
    ]);
    expect(createdEvents()[0]).not.toHaveProperty("type");
  });

  it("records a work and an indirect entry the same way, so a line without a type tells nothing", async () => {
    actAs(sb);

    ok(
      await createEventAction({
        type: "WORK",
        date: MONDAY,
        childIds: [childId],
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
      }),
    );
    ok(
      await createEventAction({
        type: "INDIRECT",
        date: MONDAY,
        childIds: [childId],
        startTime: "13:00",
        endTime: "14:00",
        note: "Gespräch",
        signaturePngBase64: SIGNATURE,
      }),
    );

    const events = createdEvents();
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event).toMatchObject({ userId: sb.id });
      expect(event).not.toHaveProperty("type");
    }
  });
});
