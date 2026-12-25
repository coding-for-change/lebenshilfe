import { Badge } from "@/components/ui/badge";

/**
 * Shown instead of the length of an entry whose times are not a real span
 * (hasTimesToCheck): stored before #399, it ends before it starts or at an
 * impossible time such as 25:00. It counts 0 hours, as in the export.
 */
export function TimesToCheckBadge() {
  return (
    <Badge
      variant="outline"
      className="border-cal-check/30 text-cal-check-text"
    >
      Zeiten prüfen
    </Badge>
  );
}
