"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

/** The child's calendar in the admin's children page (Stundenplan there). */
export const childCalendarHref = (childId: string) =>
  `/admin/children?childId=${encodeURIComponent(childId)}&tab=calendar`;

/** "Stundenplan von Finn Sommer": to the child's calendar. */
export function ChildStundenplanLink({
  childId,
  childName,
}: {
  childId: string;
  childName: string;
}) {
  return (
    <Button
      asChild
      size="sm"
    >
      <Link href={childCalendarHref(childId)}>Stundenplan von {childName}</Link>
    </Button>
  );
}

/**
 * Says up front that a Zuweisung (or a Vertretung) needs a Stundenplan,
 * where "+" would otherwise lead to a dead end (decided by the developer
 * 2026-12-24): the words from `schemas.ts`, with the way to the Stundenplan
 * (`actions`) and "Zurück".
 */
export function StundenplanNeeded({
  title,
  text,
  hint,
  actions,
  onBack,
}: {
  title: string;
  text: string;
  hint: string;
  actions?: ReactNode;
  onBack: () => void;
}) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="text-xs font-medium">{title}</div>
      <p className="text-xs">
        {text} <span className="text-muted-foreground">{hint}</span>
      </p>
      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onBack}
        >
          Zurück
        </Button>
        {actions}
      </div>
    </div>
  );
}
