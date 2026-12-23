"use server";

import { serverAction } from "@/lib/server-action";

import { requireAdmin } from "@/lib/auth-guards";
import { weekdayIndex } from "@/lib/dates";
import { parseValidIsoDate } from "@/lib/iso-date";
import { formatIsoDateUtc } from "@/lib/utils";
import { serializeChild } from "@/features/children";
import { ChildrenFacade } from "@/features/children/facade";
import { assistantsOnDay } from "./day-assistants";
import type { MapChild, MapPayload, MapSchool } from "./types";

export const getMapDataForDate = serverAction(
  async (date: string): Promise<MapPayload> => {
    await requireAdmin();

    const parsed = parseValidIsoDate(date);
    const day = formatIsoDateUtc(parsed);
    const weekday = weekdayIndex(parsed);

    const childrenRaw = await ChildrenFacade.list();
    const childIds = childrenRaw.map((c) => c.id);
    const absences = childIds.length
      ? await ChildrenFacade.listAbsencesForChildrenInRange(
          childIds,
          parsed,
          parsed,
        )
      : [];
    const absentIds = new Set(absences.map((a) => a.childId));

    const groups = new Map<string, MapSchool>();
    for (const raw of childrenRaw) {
      const child = serializeChild(raw);
      const school = child.school;
      // Only children assigned to a geocoded school can be placed on the map.
      if (!school || school.lat == null || school.lng == null) continue;
      if (absentIds.has(child.id)) continue;

      // Nobody on a holiday of the child's school; else who is planned that
      // day, a substitute in place of whom they replace entirely.
      const assistants = assistantsOnDay(child, day);
      if (assistants.length === 0) continue;

      const key = `school:${school.id}`;
      const mapChild: MapChild = {
        id: child.id,
        firstName: child.firstName,
        lastName: child.lastName,
        assistants,
      };

      const existing = groups.get(key);
      if (existing) {
        existing.children.push(mapChild);
      } else {
        groups.set(key, {
          key,
          name: school.name,
          address: school.address ?? "",
          lat: school.lat,
          lng: school.lng,
          children: [mapChild],
        });
      }
    }

    for (const school of groups.values()) {
      school.children.sort((a, b) =>
        `${a.lastName} ${a.firstName}`.localeCompare(
          `${b.lastName} ${b.firstName}`,
          "de",
        ),
      );
    }

    const schools = Array.from(groups.values()).sort((a, b) =>
      a.name.localeCompare(b.name, "de"),
    );

    return { date, weekday, schools };
  },
);
