"use client";

import { useId } from "react";
import { Check } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { matchesTypedConfirmation } from "@/lib/typed-confirmation";

type Props = {
  /** The sentence the admin has to type. */
  phrase: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
};

/**
 * The field of a delete dialog where the admin types a confirmation sentence
 * (#378, #397): the sentence, the input, and a note once the two match. The
 * dialog enables its delete button with `matchesTypedConfirmation`, and the
 * server checks the typed text again.
 */
export function TypedConfirmationField({
  phrase,
  value,
  onChange,
  disabled,
}: Props) {
  const inputId = useId();
  const phraseId = useId();

  return (
    <div className="grid gap-2">
      <Label htmlFor={inputId}>Zum Bestätigen diesen Satz eintippen:</Label>
      <p
        id={phraseId}
        className="rounded-md border bg-muted px-3 py-2 text-sm font-medium break-words"
      >
        {phrase}
      </p>
      <Input
        id={inputId}
        name="confirmation"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={phraseId}
        disabled={disabled}
        // Keep the phone from changing the words.
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
      />
      {matchesTypedConfirmation(value, phrase) ? (
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <Check
            className="size-4 text-primary"
            aria-hidden
          />
          Satz stimmt überein.
        </p>
      ) : null}
    </div>
  );
}
