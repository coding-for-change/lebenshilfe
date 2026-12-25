"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";

type Options<TEntity, TForm, TPatch> = {
  /** The server snapshot, or `null` when no entity is selected. */
  entity: TEntity | null;
  /** Stable id of the entity; a change means a different entity was picked. */
  entityKey: string | undefined;
  toForm: (entity: TEntity) => TForm;
  /** Returns the changed-fields patch, or `null` when nothing changed. */
  diff: (base: TForm, next: TForm) => TPatch | null;
  persist: (patch: TPatch) => Promise<void>;
};

type EditorState<TEntity, TForm> = {
  /** The server snapshot the baseline came from. */
  entity: TEntity | null;
  entityKey: string | undefined;
  /** The saved values the form is compared with. */
  baseline: TForm | null;
  form: TForm | null;
};

function isDirty<TForm, TPatch>(
  { baseline, form }: { baseline: TForm | null; form: TForm | null },
  diff: (base: TForm, next: TForm) => TPatch | null,
): boolean {
  return !!form && !!baseline && diff(baseline, form) != null;
}

/**
 * Whether two forms hold the same values. Forms are plain data (text, flags,
 * numbers, and lists and objects of them). Not `diff`: it may count values
 * as the same that look different, such as a name with a trailing space.
 */
function sameValues<TForm>(a: TForm | null, b: TForm | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export type DetailEditor<TForm> = {
  /** Editable form state, or `null` when no entity is selected. */
  form: TForm | null;
  /** `true` when the form diverges from the saved baseline. */
  dirty: boolean;
  saving: boolean;
  update: (patch: Partial<TForm>) => void;
  /** Persists changed fields. Resolves `true` on success (or nothing to save). */
  save: () => Promise<boolean>;
};

/**
 * Drives an always-editable detail panel. Fields are live immediately, but
 * nothing is written until an explicit `save()` — so a single field edit can
 * never clobber untouched fields, and the panel is free of any edit-mode
 * toggle.
 */
export function useDetailEditor<TEntity, TForm, TPatch>({
  entity,
  entityKey,
  toForm,
  diff,
  persist,
}: Options<TEntity, TForm, TPatch>): DetailEditor<TForm> {
  // The form, the snapshot it started from (the baseline) and the entity and
  // key that snapshot came from. They are state, not refs, because rendering
  // reads them: React's way to remember what a previous render saw.
  const [state, setState] = useState<EditorState<TEntity, TForm>>(() => {
    const form = entity ? toForm(entity) : null;
    return { entity, entityKey, baseline: form, form };
  });
  const [saving, setSaving] = useState(false);
  // Guards against a second submit (e.g. Enter again) while a save is in flight.
  const savingRef = useRef(false);

  // Re-sync to the server snapshot during render (React's supported pattern
  // for adjusting state when a prop changes) so the panel never flashes empty.
  // This render goes on with the adjusted state; React renders again with it
  // before anything is shown.
  let current = state;
  if (entity) {
    if (state.entity !== entity) {
      const keyChanged = state.entityKey !== entityKey;
      const wasDirty = isDirty(state, diff);
      const fresh = toForm(entity);
      const next = {
        entity,
        entityKey,
        baseline: fresh,
        // Adopt the new snapshot on a different entity, or when the form had
        // no unsaved edits. Pending edits win over a background refresh.
        form: keyChanged || !wasDirty ? fresh : state.form,
      };
      // A new snapshot with the same values changes nothing on screen, so it
      // needs no render of its own. That also keeps a caller that builds the
      // entity anew on every render from rendering without end.
      if (
        keyChanged ||
        !sameValues(state.baseline, next.baseline) ||
        !sameValues(state.form, next.form)
      ) {
        current = next;
        setState(next);
      }
    }
  } else if (state.entity !== null) {
    current = { entity: null, entityKey, baseline: null, form: null };
    setState(current);
  }

  const { form, baseline } = current;
  const dirty = isDirty(current, diff);

  function update(patch: Partial<TForm>) {
    setState((prev) =>
      prev.form ? { ...prev, form: { ...prev.form, ...patch } } : prev,
    );
  }

  async function save(): Promise<boolean> {
    if (savingRef.current || !form || !baseline) return false;
    const patch = diff(baseline, form);
    if (!patch) return true; // nothing changed — a no-op save still "succeeds"
    savingRef.current = true;
    setSaving(true);
    try {
      await persist(patch);
      toast.success("Änderungen gespeichert.");
      return true;
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return { form, dirty, saving, update, save };
}
