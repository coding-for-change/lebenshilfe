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
   * Historie's new entry reads it, and offers the person disabled, since
   * nobody could confirm the entry (decided 2026-12-22). The Zuweisung and
   * the Vertretung keep them selectable. Set by the children page.
   */
  invitationOpen?: boolean;
};

type Props = {
  id?: string;
  options: SchoolAssistantOption[];
  value: string | null;
  onChange: (id: string | null) => void;
  placeholder?: string;
};

export function SchoolAssistantCombobox({
  id,
  options,
  value,
  onChange,
  placeholder = "Schulbegleiter wählen…",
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
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          size="sm"
          className="h-8 w-full justify-between font-normal"
          disabled={options.length === 0}
        >
          <span className={cn(!selected && "text-muted-foreground")}>
            {selected
              ? selected.name
              : options.length === 0
                ? "Keine Schulbegleiter."
                : placeholder}
          </span>
          <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[--radix-popover-trigger-width] p-0"
        align="start"
      >
        <Command>
          <CommandInput placeholder="Suchen…" />
          <CommandList>
            <CommandEmpty>Keine Treffer.</CommandEmpty>
            <CommandGroup>
              {options.map((o) => (
                <CommandItem
                  key={o.id}
                  value={o.name}
                  onSelect={() => {
                    onChange(o.id === value ? null : o.id);
                    setOpen(false);
                  }}
                >
                  <Check
                    className={cn(
                      "mr-2 size-4",
                      value === o.id ? "opacity-100" : "opacity-0",
                    )}
                  />
                  {o.name}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
