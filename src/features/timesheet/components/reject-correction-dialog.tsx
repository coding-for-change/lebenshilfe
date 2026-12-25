"use client";
import { runAction } from "@/lib/run-action";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { rejectCorrectionAction } from "../actions";
import { REJECTED, REJECT_QUESTION } from "../open-correction";

type Props = {
  /** The correction asked about; null while no question is open. */
  correctionId: string | null;
  /** Called when the question closes: cancelled, or after the rejection. */
  onClose: () => void;
  /** While the rejection runs: the correction's id, then null. */
  onBusyChange: (id: string | null) => void;
};

/**
 * The question before "Ablehnen" (#414), in the day view and in "Änderungen
 * bestätigen": an admin's correction is not deleted but rejected, so the
 * Schulbegleiter's signed entry counts again. It is the app's own dialog,
 * never the browser's box.
 *
 * The page loads the list again afterwards, without the rejected entry. A
 * refused rejection loads it again too: the correction may be gone or
 * confirmed meanwhile, and the list shows its current state. So the question
 * closes after a refusal as well, rather than ask about a correction that
 * may no longer be there.
 */
export function RejectCorrectionDialog({
  correctionId,
  onClose,
  onBusyChange,
}: Props) {
  const router = useRouter();

  if (correctionId === null) return null;

  const reject = async () => {
    onBusyChange(correctionId);
    try {
      await runAction(rejectCorrectionAction(correctionId));
      toast.success(REJECTED);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Ablehnen fehlgeschlagen.",
      );
      router.refresh();
    } finally {
      onBusyChange(null);
    }
  };

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={REJECT_QUESTION.title}
      description={REJECT_QUESTION.description}
      confirmLabel="Ablehnen"
      variant="destructive"
      onConfirm={reject}
    />
  );
}
