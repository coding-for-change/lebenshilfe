"use client";

import { useState } from "react";
import { defaultFilter } from "cmdk";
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
import type { ChildOption } from "../schemas";

export type { ChildOption };

// The child picker of the admin's lists in Handlungsbedarf (Vertretungs-
// Anträge, Indirekte Leistungen). Two children can share a name, so each
// child shows what tells it apart: its school, cost bearer, pool and
// regular Schulbegleiter (#400, decided 2026-12-23). The lists show a
// matched child the same way.

/**
 * What tells the child apart from one of the same name, e.g. "Schule am See ·
 * Kostenträger: Bezirk Nord · Schulbegleitung: Sam Muster". Leaves out what
 * the child doesn't have.
 */
export function childDetails(child: ChildOption): string {
  const assistants = [...new Set(child.assistantNames)].sort((a, b) =>
    a.localeCompare(b, "de"),
  );
  return [
    child.schoolName,
    child.kostentraegerName && `Kostenträger: ${child.kostentraegerName}`,
    child.poolName && `Pool: ${child.poolName}`,
    assistants.length > 0 && `Schulbegleitung: ${assistants.join(", ")}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

// Each item's value is the child's id, so two children with the same name
// stay two items; the search looks at the name only.
function searchByName(_id: string, search: string, keywords?: string[]) {
  return defaultFilter(keywords?.join(" ") ?? "", search);
}

export function ChildPicker({
  childOptions,
  value,
  onChange,
}: {
  childOptions: ChildOption[];
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = childOptions.find((c) => c.id === value);
  const selectedDetails = selected && childDetails(selected);

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          size="sm"
          className="h-8 w-full justify-between font-normal"
        >
          <span
            className={cn("truncate", !selected && "text-muted-foreground")}
          >
            {selected
              ? `${selected.firstName} ${selected.lastName}`
              : "Kind wählen…"}
            {selectedDetails && (
              <span className="text-muted-foreground">
                {" "}
                · {selectedDetails}
              </span>
            )}
          </span>
          <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-(--radix-popover-trigger-width) min-w-(--radix-popover-trigger-width) p-0"
        align="start"
      >
        <Command filter={searchByName}>
          <CommandInput placeholder="Vor- oder Nachname tippen…" />
          <CommandList>
            <CommandEmpty>Keine Treffer.</CommandEmpty>
            <CommandGroup>
              {childOptions.map((c) => {
                const details = childDetails(c);
                return (
                  <CommandItem
                    key={c.id}
                    value={c.id}
                    keywords={[c.firstName, c.lastName]}
                    onSelect={() => {
                      onChange(c.id === value ? "" : c.id);
                      setOpen(false);
                    }}
                  >
                    <Check
                      className={cn(
                        "mr-2 size-4",
                        value === c.id ? "opacity-100" : "opacity-0",
                      )}
                    />
                    <span className="min-w-0">
                      {c.firstName} {c.lastName}
                      {details && (
                        <span className="block text-xs text-muted-foreground">
                          {details}
                        </span>
                      )}
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The name the Schulbegleiter typed, with a hint when it matches two or more
 * children exactly: the request is in the queue for that reason (#400).
 */
export function TypedChildName({
  childNameText,
  matchingChildCount,
}: {
  childNameText: string;
  matchingChildCount: number;
}) {
  return (
    <>
      {childNameText}
      {matchingChildCount > 1 && (
        <span className="block text-xs text-amber-700">
          Name passt auf {matchingChildCount} Kinder.
        </span>
      )}
    </>
  );
}
