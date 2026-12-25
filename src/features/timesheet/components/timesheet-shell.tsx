"use client";

import { useMemo, useState } from "react";
import Image from "next/image";
import {
  CalendarDays,
  CalendarRange,
  ChevronRight,
  Clock,
  LifeBuoy,
  Send,
  Settings,
} from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { NavUser } from "@/components/nav-user";
import { BottomTabBar, type TabId } from "./bottom-tab-bar";
import { NewEntrySheet } from "./new-entry-sheet";
import { useOwnWeek } from "./use-own-week";
import { TabDay } from "./tab-day";
import { TabWoche } from "./tab-woche";
import { TabMonat } from "./tab-monat";
import { SettingsDialog } from "./settings-dialog";
import { ConfirmChangesDialog } from "./confirm-changes-dialog";
import { isOpenCorrection } from "@/lib/open-correction";
import { entryVersion } from "@/lib/entry-version";
import {
  addDays,
  hourInBerlin,
  isSameUtcDay,
  parseIsoDate,
  startOfWeekUtc,
  type IsoDate,
} from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";
import { useBerlinToday } from "@/hooks/use-berlin-today";
import type { ChildOption } from "./children-filter";
import type { ChildAbsence, Event } from "@/generated/prisma";
import type { DatedBlock } from "@/lib/schedule";
import type { AssignedChildIdsByDate } from "../weekday";

type EventWithChild = Event & {
  child: { firstName: string; lastName: string } | null;
};

// Date-Spalte ist `@db.Date`; serialisiert als YYYY-MM-DD über die RSC-Grenze.
export type ChildAbsenceItem = Pick<ChildAbsence, "childId" | "note"> & {
  id: string;
  date: string;
  createdByUserId: string | null;
};

// A holiday of the plan of the school of the Schulbegleiter's pool: on such a
// day the entry form takes no pool work.
export type PoolSchoolHolidayItem = {
  name: string | null;
  startDate: IsoDate;
  endDate: IsoDate;
};

// A school holiday range mapped onto an assigned child (its school is closed).
export type ChildSchoolHolidayItem = {
  childId: string;
  name: string | null;
  startDate: IsoDate;
  endDate: IsoDate;
};

export type VertretungDay = {
  id: string;
  date: string; // YYYY-MM-DD
  childId: string;
  childName: string;
  /** Both null when the time is not known (see `hasKnownTime`). */
  startTime: string | null;
  endTime: string | null;
  vorviertelstunde: boolean;
  nachviertelstunde: boolean;
  /** When set, the SB reported this Vertretung by the child's name: it is
   *  their entry, not a plan. The id is the request the entry came from, so
   *  the SB can undo it. */
  sbRequestId?: string | null;
};

export type PendingVertretungRequestItem = {
  id: string;
  date: string; // YYYY-MM-DD
  childNameText: string;
  startTime: string;
  endTime: string;
  status: "PENDING" | "RESOLVED";
};

// A free-text INDIRECT entry whose name did not match a child: it lives only as
// a pending request (no Event yet) until an admin assigns the child.
export type PendingIndirectRequestItem = {
  id: string;
  date: string; // YYYY-MM-DD
  childNameText: string;
  startTime: string;
  endTime: string;
  note: string | null;
};

type Props = {
  /** Today's Berlin date (YYYY-MM-DD) when the server rendered the page. */
  today: string;
  /**
   * The first day whose entries `events` holds (YYYY-MM-DD): the page loads
   * the months around today (loadedRange). A month before it is not offered
   * for the hand-over, whose dialog could not show its entries (#524).
   */
  loadedFrom: string;
  /** The last day the page loaded (YYYY-MM-DD). */
  loadedUntil: string;
  currentUser: { id: string; name: string; email: string };
  assignedChildren: ChildOption[];
  events: EventWithChild[];
  /**
   * Work and indirect entries an admin created, corrected or restored on the
   * user's behalf, which await their confirming signature. Of any date, not
   * only of the range `events` covers.
   */
  awaitingConfirmation: EventWithChild[];
  schedules: DatedBlock[];
  lockedMonthKeys: string[];
  childAbsences: ChildAbsenceItem[];
  assignedChildIdsByDate: AssignedChildIdsByDate;
  childSchoolHolidays: ChildSchoolHolidayItem[];
  /** Days this user steps in as substitute Schulbegleiter. */
  substituteOn?: VertretungDay[];
  /** Own pending Vertretung requests (submitted but not yet resolved by admin). */
  pendingVertretungRequests?: PendingVertretungRequestItem[];
  /** Own pending Indirekt requests (name unmatched, awaiting admin assignment). */
  pendingIndirectRequests?: PendingIndirectRequestItem[];
  /** When true, the SB belongs to a pool: simplified entry form, no child selection. */
  inPool?: boolean;
  /** The holidays of the plan of the pool's school (only for a SB in a pool). */
  poolSchoolHolidays?: PoolSchoolHolidayItem[];
};

const NAV_ITEMS: Array<{
  id: Exclude<TabId, "mehr">;
  label: string;
  Icon: typeof Clock;
}> = [
  { id: "tag", label: "Tag", Icon: Clock },
  { id: "woche", label: "Woche", Icon: CalendarDays },
  { id: "monat", label: "Lehrer Ansicht", Icon: CalendarRange },
];

function greet(name: string): string {
  // The Berlin clock, so a device set to another time zone greets the same.
  const h = hourInBerlin();
  const firstName = name.split(" ")[0] || name;
  if (h < 5) return `Gute Nacht, ${firstName}`;
  if (h < 11) return `Guten Morgen, ${firstName}`;
  if (h < 14) return `Hallo, ${firstName}`;
  if (h < 18) return `Guten Nachmittag, ${firstName}`;
  return `Guten Abend, ${firstName}`;
}

// The first day of a date's month (UTC midnight, like every calendar date).
function startOfMonthUtc(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

export function SchoolAssistantApp({
  today: serverToday,
  loadedFrom,
  loadedUntil,
  currentUser,
  assignedChildren,
  events,
  awaitingConfirmation,
  schedules,
  lockedMonthKeys,
  childAbsences,
  assignedChildIdsByDate,
  childSchoolHolidays,
  substituteOn = [],
  pendingVertretungRequests = [],
  pendingIndirectRequests = [],
  inPool = false,
  poolSchoolHolidays,
}: Props) {
  // The Berlin date, not the UTC one: from midnight to 1:00 (2:00 in summer
  // time) UTC still has yesterday. It moves on to the new day on a page that
  // stays open overnight (see useBerlinToday).
  const todayIso = useBerlinToday(serverToday);
  const today = useMemo(() => parseIsoDate(todayIso), [todayIso]);
  const [activeTab, setActiveTab] = useState<Exclude<TabId, "mehr">>("tag");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState(today);
  const [monthViewDate, setMonthViewDate] = useState(startOfMonthUtc(today));
  const [weekAnchor, setWeekAnchor] = useState(today);
  const [selectedChildIds, setSelectedChildIds] = useState<string[]>(
    assignedChildren.map((c) => c.id),
  );
  const [newEntryOpen, setNewEntryOpen] = useState(false);
  // The date a new entry starts with: the selected day when the form opened.
  // It stays put while the form is open, so a new day (below) doesn't reset a
  // half-filled form; the form then says at the field that the date is no
  // longer today.
  const [newEntryDate, setNewEntryDate] = useState(today);
  const [confirmDismissed, setConfirmDismissed] = useState(false);

  // A new day on a page that stayed open: the day, week and month views that
  // still show the old today move on to the new one, as on a freshly opened
  // page. "+" then starts a new entry on the new day. A view the user moved to
  // another day, week or month stays there, and an open entry form keeps what
  // was typed, its date included.
  const [shownToday, setShownToday] = useState(todayIso);
  if (shownToday !== todayIso) {
    const previous = parseIsoDate(shownToday);
    setShownToday(todayIso);
    if (isSameUtcDay(selectedDate, previous)) setSelectedDate(today);
    if (isSameUtcDay(startOfWeekUtc(weekAnchor), startOfWeekUtc(previous))) {
      setWeekAnchor(today);
    }
    if (isSameUtcDay(monthViewDate, startOfMonthUtc(previous))) {
      setMonthViewDate(startOfMonthUtc(today));
    }
  }

  // A shown week that lies partly or wholly outside what the page loaded
  // comes from the server; only its days outside are taken from it.
  const isLoaded = (iso: string) => iso >= loadedFrom && iso <= loadedUntil;
  const shownMonday = startOfWeekUtc(
    activeTab === "woche" ? weekAnchor : selectedDate,
  );
  const needsWeek =
    activeTab !== "monat" &&
    !(
      isLoaded(formatIsoDateUtc(shownMonday)) &&
      isLoaded(formatIsoDateUtc(addDays(shownMonday, 6)))
    );
  const ownWeek = useOwnWeek(
    needsWeek ? formatIsoDateUtc(shownMonday) : null,
    events,
  );
  // Until its week is here, an empty day says nothing about what is planned.
  const isKnown = (iso: string) => isLoaded(iso) || !!ownWeek;
  const moreChildren = (ownWeek?.children ?? []).filter(
    (c) => !assignedChildren.some((a) => a.id === c.id),
  );
  // The filter starts with every child selected, so one who only joins in a
  // week loaded later is selected too when they first appear.
  const [offeredChildIds, setOfferedChildIds] = useState<string[]>([]);
  const newlyOffered = moreChildren
    .map((c) => c.id)
    .filter((id) => !offeredChildIds.includes(id));
  if (newlyOffered.length > 0) {
    setOfferedChildIds([...offeredChildIds, ...newlyOffered]);
    // None selected shows everyone, the new ones included.
    if (selectedChildIds.length > 0) {
      setSelectedChildIds([...selectedChildIds, ...newlyOffered]);
    }
  }
  const shownPlan = {
    assignedChildren: [...assignedChildren, ...moreChildren],
    schedules: [
      ...schedules,
      ...(ownWeek?.schedules ?? []).filter((b) => !isLoaded(b.date)),
    ],
    childSchoolHolidays: [...childSchoolHolidays, ...(ownWeek?.holidays ?? [])],
    assignedChildIdsByDate: {
      ...ownWeek?.assignedChildIdsByDate,
      ...assignedChildIdsByDate,
    },
  };

  const withWeek = <T extends { date: string }>(loaded: T[], week?: T[]) => [
    ...loaded,
    ...(week ?? []).filter((x) => !isLoaded(x.date)),
  ];
  const shownDays = {
    events: [
      ...events,
      ...(ownWeek?.events ?? []).filter(
        (e) => !isLoaded(formatIsoDateUtc(e.date)),
      ),
    ],
    childAbsences: withWeek(childAbsences, ownWeek?.childAbsences),
    substituteOn: withWeek(substituteOn, ownWeek?.substituteOn),
    pendingVertretungRequests: withWeek(
      pendingVertretungRequests,
      ownWeek?.pendingVertretungRequests,
    ),
    pendingIndirectRequests: withWeek(
      pendingIndirectRequests,
      ownWeek?.pendingIndirectRequests,
    ),
  };

  const lockedMonths = useMemo(
    () => new Set(lockedMonthKeys),
    [lockedMonthKeys],
  );

  // The requests the admins have still to decide, of both kinds: the
  // hand-over of their month waits for them (F11).
  const openRequests = useMemo(
    () => [
      ...pendingVertretungRequests.filter((r) => r.status === "PENDING"),
      ...pendingIndirectRequests,
    ],
    [pendingVertretungRequests, pendingIndirectRequests],
  );

  const openNewEntry = () => {
    setNewEntryDate(selectedDate);
    setNewEntryOpen(true);
  };

  const jumpToDay = (d: Date) => {
    setSelectedDate(d);
    setActiveTab("tag");
  };

  const handleTabChange = (id: TabId) => {
    if (id === "mehr") {
      setSettingsOpen(true);
      return;
    }
    setActiveTab(id);
  };

  const greeting = useMemo(() => greet(currentUser.name), [currentUser.name]);

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab);

  const tabContent = (() => {
    switch (activeTab) {
      case "tag":
        return (
          <TabDay
            currentUserId={currentUser.id}
            selectedDate={selectedDate}
            today={today}
            onSelectDate={setSelectedDate}
            onRequestNewEntry={openNewEntry}
            events={shownDays.events}
            lockedMonths={lockedMonths}
            assignedChildren={shownPlan.assignedChildren}
            childAbsences={shownDays.childAbsences}
            schedules={shownPlan.schedules}
            childSchoolHolidays={shownPlan.childSchoolHolidays}
            assignedChildIdsByDate={shownPlan.assignedChildIdsByDate}
            substituteOn={shownDays.substituteOn}
            pendingVertretungRequests={shownDays.pendingVertretungRequests}
            pendingIndirectRequests={shownDays.pendingIndirectRequests}
            isKnown={isKnown}
          />
        );
      case "woche":
        return (
          <TabWoche
            anchorDate={weekAnchor}
            onAnchorDateChange={setWeekAnchor}
            today={today}
            onSelectDay={jumpToDay}
            onRequestNewEntry={openNewEntry}
            assignedChildren={shownPlan.assignedChildren}
            selectedChildIds={selectedChildIds}
            onSelectedChildIdsChange={setSelectedChildIds}
            events={shownDays.events}
            schedules={shownPlan.schedules}
            childSchoolHolidays={shownPlan.childSchoolHolidays}
            assignedChildIdsByDate={shownPlan.assignedChildIdsByDate}
            substituteOn={shownDays.substituteOn}
            pendingVertretungRequests={shownDays.pendingVertretungRequests}
            pendingIndirectRequests={shownDays.pendingIndirectRequests}
            isKnown={isKnown}
          />
        );
      case "monat":
        return (
          <TabMonat
            viewDate={monthViewDate}
            today={today}
            selectedDate={selectedDate}
            onViewDateChange={setMonthViewDate}
            onSelectDay={jumpToDay}
            events={events}
            loadedFrom={parseIsoDate(loadedFrom)}
            lockedMonths={lockedMonths}
            childSchoolHolidays={childSchoolHolidays}
            substituteOn={substituteOn}
            entriesAwaitingConfirmation={awaitingConfirmation}
            onReviewCorrections={() => setConfirmDismissed(false)}
            openRequests={openRequests}
          />
        );
    }
  })();

  return (
    <>
      <div
        aria-hidden
        className="fixed inset-0 -z-20 hidden bg-cover bg-center sm:block"
        style={{ backgroundImage: "url('/login.webp')" }}
      />
      <div
        aria-hidden
        className="fixed inset-0 -z-10 hidden bg-white/40 backdrop-blur-[2px] sm:block"
      />
      <SidebarProvider
        defaultOpen
        className="sm:bg-transparent! sm:[&_[data-slot=sidebar-inner]]:rounded-xl sm:[&_[data-slot=sidebar-inner]]:bg-sidebar/60 sm:[&_[data-slot=sidebar-inner]]:shadow-sm"
      >
        <Sidebar
          variant="inset"
          collapsible="icon"
        >
          <SidebarHeader>
            <div className="flex items-center justify-center px-2 py-3 group-data-[collapsible=icon]:p-0">
              <Image
                src="/lebenshilfe-muenchen-logo_2026.svg"
                alt="Lebenshilfe München"
                width={160}
                height={160}
                priority
                className="h-20 w-auto object-contain transition-all group-data-[collapsible=icon]:h-8"
              />
            </div>
          </SidebarHeader>
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupLabel>Übersicht</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {NAV_ITEMS.map(({ id, label, Icon }) => (
                    <SidebarMenuItem key={id}>
                      <SidebarMenuButton
                        isActive={activeTab === id}
                        onClick={() => setActiveTab(id)}
                        tooltip={label}
                      >
                        <Icon />
                        <span>{label}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
            <SidebarGroup>
              <SidebarGroupLabel>Konto</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      onClick={() => setSettingsOpen(true)}
                      tooltip="Einstellungen"
                    >
                      <Settings />
                      <span>Einstellungen</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
            <SidebarGroup className="mt-auto">
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      asChild
                      tooltip="Support"
                    >
                      <a
                        href="mailto:support@lebenshilfe-muenchen.de"
                        className="text-muted-foreground"
                      >
                        <LifeBuoy />
                        <span>Support</span>
                      </a>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      asChild
                      tooltip="Feedback"
                    >
                      <a
                        href="mailto:feedback@lebenshilfe-muenchen.de"
                        className="text-muted-foreground"
                      >
                        <Send />
                        <span>Feedback</span>
                      </a>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
          <SidebarFooter>
            <NavUser
              user={currentUser}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          </SidebarFooter>
          <SidebarRail />
        </Sidebar>

        <SidebarInset>
          <header className="hidden h-14 shrink-0 items-center gap-2 rounded-t-xl border-b border-border bg-background/60 px-4 backdrop-blur sm:flex">
            <SidebarTrigger className="-ml-1" />
            <SidebarSeparator
              orientation="vertical"
              className="mr-2 h-4"
            />
            <nav
              aria-label="Pfad"
              className="flex items-center gap-1.5 text-sm text-muted-foreground"
            >
              <span>Zeiterfassung</span>
              <ChevronRight className="size-3.5 opacity-60" />
              <span className="font-medium text-foreground">
                {activeNav?.label ?? "Tag"}
              </span>
            </nav>
          </header>
          <div className="mx-auto w-full max-w-2xl px-4 pt-4 pb-28 sm:pb-10">
            {/* On larger screens the sidebar has the logo. */}
            <div className="mb-4 flex items-center justify-between gap-4 sm:hidden">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Zeiterfassung</p>
                <p className="text-lg font-semibold break-words">{greeting}</p>
              </div>
              <Image
                src="/lebenshilfe-muenchen-logo_2026.svg"
                alt="Lebenshilfe München"
                width={200}
                height={80}
                className="h-12 w-auto shrink-0"
              />
            </div>
            {needsWeek && !ownWeek ? (
              <p
                role="status"
                className="mb-3 rounded-lg border border-border bg-muted px-3 py-2 text-sm text-muted-foreground"
              >
                {ownWeek === null
                  ? "Diese Woche konnte nicht geladen werden. Bitte laden Sie die Seite neu."
                  : "Diese Woche wird geladen…"}
              </p>
            ) : null}
            {tabContent}
          </div>
        </SidebarInset>

        <BottomTabBar
          active={activeTab}
          onChange={handleTabChange}
        />

        <NewEntrySheet
          open={newEntryOpen}
          onOpenChange={setNewEntryOpen}
          todayIso={todayIso}
          defaultDate={newEntryDate}
          loaded={{ from: loadedFrom, until: loadedUntil }}
          assignedChildren={assignedChildren}
          assignedChildIdsByDate={assignedChildIdsByDate}
          currentUserName={currentUser.name}
          schedules={schedules}
          substituteOn={shownDays.substituteOn}
          events={shownDays.events}
          inPool={inPool}
          childSchoolHolidays={childSchoolHolidays}
          poolSchoolHolidays={poolSchoolHolidays}
        />

        <SettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          name={currentUser.name}
          email={currentUser.email}
        />

        <ConfirmChangesDialog
          open={awaitingConfirmation.length > 0 && !confirmDismissed}
          onLater={() => setConfirmDismissed(true)}
          onConfirmed={() => setConfirmDismissed(true)}
          events={awaitingConfirmation.map((e) => ({
            id: e.id,
            version: entryVersion(e),
            date: e.date,
            startTime: e.startTime,
            endTime: e.endTime,
            note: e.note,
            type: e.type,
            child: e.child,
            isCorrection: isOpenCorrection(e),
          }))}
          signerLabel={currentUser.name}
        />

        <Toaster
          position="bottom-right"
          richColors
        />
      </SidebarProvider>
    </>
  );
}
