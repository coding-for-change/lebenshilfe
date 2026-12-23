import { useState } from "react";

export type FreshDialog = {
  open: boolean;
  /** Pass to the dialog as its `key`. */
  key: number;
  onOpenChange: (open: boolean) => void;
  /** Opens the dialog, for an "anlegen" button. */
  show: () => void;
};

/**
 * The open state of a dialog that starts afresh each time it opens, such as a
 * "Neu anlegen" wizard. Give the dialog `key` as its key: each opening brings
 * a new key, so React mounts the dialog with fresh state and nothing typed the
 * last time stays. Closing keeps the key, so the dialog keeps its content
 * while it animates out.
 */
export function useFreshDialog(): FreshDialog {
  const [dialog, setDialog] = useState({ open: false, key: 0 });
  const onOpenChange = (open: boolean) =>
    setDialog((prev) =>
      prev.open === open ? prev : { open, key: open ? prev.key + 1 : prev.key },
    );
  return {
    open: dialog.open,
    key: dialog.key,
    onOpenChange,
    show: () => onOpenChange(true),
  };
}
