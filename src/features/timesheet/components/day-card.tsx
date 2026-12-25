import {
  DAY_CHIPS,
  FILL_CLASSES,
  type DayChipKind,
} from "@/components/calendar/plan-boxes";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const RAILS = {
  recorded: FILL_CLASSES.planEntry,
  planned: FILL_CLASSES.planAssigned,
};

/**
 * A box of the day view, in the look of the week and of the admin calendars
 * (decided by the developer 2026-12-25): a rail on the left for what was
 * recorded (filled) or planned (outlined). A day off has no rail but its
 * colour (`tint`).
 */
export function DayCard({
  rail,
  tint,
  icon,
  title,
  action,
  children,
  ...props
}: {
  rail?: keyof typeof RAILS;
  tint?: DayChipKind;
  /** The calendar's icon of this kind, before the title. */
  icon?: DayChipKind;
  title: string;
  /** A button on the right. */
  action?: React.ReactNode;
  children?: React.ReactNode;
} & Pick<React.ComponentProps<"div">, "role">) {
  const Icon = icon ? DAY_CHIPS[icon].icon : null;
  return (
    <Card
      className={cn(
        "flex-row gap-3 p-3 shadow-none",
        tint && DAY_CHIPS[tint].className,
      )}
      {...props}
    >
      {rail ? (
        <span
          aria-hidden
          data-rail={rail}
          className={cn("w-2 shrink-0 rounded-[2px]", RAILS[rail])}
        />
      ) : null}
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex min-h-8 items-center gap-1.5 font-medium">
          {Icon ? (
            <Icon
              aria-hidden
              className={cn(
                "size-4 shrink-0",
                icon === "vertretung" && "text-cal-standin",
              )}
            />
          ) : null}
          <span className="min-w-0 break-words">{title}</span>
        </p>
        {children}
      </div>
      {/* Last, so that it is read after what it is about. */}
      {action ? <div className="shrink-0">{action}</div> : null}
    </Card>
  );
}
