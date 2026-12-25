"use client";

import { useMemo, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { cn } from "@/lib/utils";

/**
 * A Schulbegleiter an admin can pick. `id` is the profile's id
 * (`SchoolAssistantProfile.id`), never the account's (`User.id`): a
 * Schulbegleiter whose invitation is open has a profile but no account yet.
 * The actions take it as `profileId` (or `substituteProfileId`).
 */
export type SchoolAssistantOption = {
  id: string;
  name: string;
  /**
   * The profile has no account yet: its invitation is open. Only the
   * Historie's new entry reads it (`disableInvited`), and offers the person
   * disabled, since nobody could confirm the entry (decided 2026-12-22). The
   * Zuweisung and the Vertretung keep them selectable. Set by the children
   * page.
   */
  invitationOpen?: boolean;
  /**
   * A second line in the list, for example when they are already planned
   * elsewhere ("hat 08:00–10:00 bei Ida Winter").
   */
  hint?: string;
  /**
   * The heading the option is listed under ("Frei", "Schon eingeplant"):
   * the groups follow in the order of the options.
   */
  group?: string;
  /**
   * Listed, but can't be chosen, by pointer or keyboard: for example
   * someone reported sick that day ("Krank gemeldet").
   */
  disabled?: boolean;
};

/** The options by `group`, in the order of their first option. */
function grouped(options: SchoolAssistantOption[]) {
  const groups = new Map<string, SchoolAssistantOption[]>();
  for (const o of options) {
    const key = o.group ?? "";
    groups.set(key, [...(groups.get(key) ?? []), o]);
  }
  return [...groups.entries()];
}

type Props = {
  id?: string;
  options: SchoolAssistantOption[];
  value: string | null;
  /**
   * Called on every choice: a click on a name, or Enter on the highlighted
   * one. Closing the list without one (Escape, a click outside) calls
   * nothing.
   */
  onChange: (id: string | null) => void;
  placeholder?: string;
  /**
   * The field must name someone. A choice of the person already chosen keeps
   * them, and is still reported, instead of clearing the field; the list
   * opens on them, so Enter confirms them. Without it, choosing the person
   * already chosen clears the field.
   */
  required?: boolean;
  /**
   * Offer a Schulbegleiter whose invitation is open, as
   * "<name> (Einladung offen)", but disabled: by pointer and keyboard alike.
   */
  disableInvited?: boolean;
  /**
   * The field sits in a modal dialog. The list is modal too, as a select's
   * is: it keeps the focus and takes the scroll lock, so it scrolls by mouse
   * wheel and touch (the dialog's lock would swallow them otherwise). A
   * click outside only closes it.
   */
  modal?: boolean;
  /** Said when there is nobody to pick. */
  emptyText?: string;
  /** The search field's hint, for a list of children for example. */
  searchPlaceholder?: string;
};

export function SchoolAssistantCombobox({
  id,
  options,
  value,
  onChange,
  placeholder = "Schulbegleiter wählen…",
  required = false,
  disableInvited = false,
  modal = false,
  emptyText = "Keine Schulbegleiter.",
  searchPlaceholder,
}: Props) {
  const [open, setOpen] = useState(false);
  const selected = useMemo(
    () => options.find((o) => o.id === value) ?? null,
    [options, value],
  );

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      modal={modal}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-required={required || undefined}
          size="sm"
          className="h-8 w-full justify-between font-normal"
          disabled={options.length === 0}
        >
          <span
            title={selected?.name}
            className={cn(
              "min-w-0 truncate",
              !selected && "text-muted-foreground",
            )}
          >
            {selected
              ? selected.name
              : options.length === 0
                ? emptyText
                : placeholder}
          </span>
          <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        // As wide as the field; long names wrap in the list.
        className="w-(--radix-popover-trigger-width) min-w-60 p-0"
        align="start"
      >
        <Command defaultValue={required ? selected?.name : undefined}>
          <CommandInput placeholder={searchPlaceholder ?? "Suchen…"} />
          <CommandList>
            <CommandEmpty>Keine Treffer.</CommandEmpty>
            {grouped(options).map(([heading, list]) => (
              <CommandGroup
                key={heading}
                heading={heading || undefined}
              >
                {list.map((o) => {
                  const invited = disableInvited && o.invitationOpen;
                  return (
                    <CommandItem
                      key={o.id}
                      value={o.name}
                      keywords={o.hint ? [o.hint] : undefined}
                      disabled={invited || o.disabled}
                      onSelect={() => {
                        // The person already chosen again: a required field
                        // keeps them, another one clears.
                        const clears = !required && o.id === value;
                        onChange(clears ? null : o.id);
                        setOpen(false);
                      }}
                    >
                      <Check
                        className={cn(
                          "mr-2 size-4 shrink-0",
                          value === o.id ? "opacity-100" : "opacity-0",
                        )}
                      />
                      <span className="flex min-w-0 flex-col">
                        <span>
                          {invited ? `${o.name} (Einladung offen)` : o.name}
                        </span>
                        {o.hint ? (
                          <span className="text-[11px] text-muted-foreground">
                            {o.hint}
                          </span>
                        ) : null}
                      </span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
