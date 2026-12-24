"use client";

import { useRef, useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";

/** A question in the app's own dialog (`ConfirmDialog`). */
export type ConfirmQuestion = {
  title: string;
  /** A string keeps its line breaks. */
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  variant?: "default" | "destructive";
};

/** Asks a question and resolves true once it is confirmed. */
export type Ask = (question: ConfirmQuestion) => Promise<boolean>;

/**
 * Asks in the app's own dialog instead of the browser's `confirm()`, where
 * the answer is awaited in the middle of a save (a plan change that empties
 * Vertretungen, a delete). Render `dialog` inside the component that asks,
 * so that a popover or dialog it sits in counts the question as its own
 * and stays open (Radix keeps a layer open while its React children are
 * used). Cancelling, closing and Escape all answer no.
 */
export function useConfirm(): { ask: Ask; dialog: ReactNode } {
  const [question, setQuestion] = useState<ConfirmQuestion | null>(null);
  const answer = useRef<((yes: boolean) => void) | null>(null);

  const settle = (yes: boolean) => {
    answer.current?.(yes);
    answer.current = null;
  };

  const ask: Ask = (next) =>
    new Promise<boolean>((resolve) => {
      // A question still open is answered no: only one at a time.
      settle(false);
      answer.current = resolve;
      setQuestion(next);
    });

  const dialog = (
    <ConfirmDialog
      open={question !== null}
      onOpenChange={(open) => {
        if (open) return;
        setQuestion(null);
        settle(false);
      }}
      title={question?.title ?? ""}
      description={
        typeof question?.description === "string" ? (
          <span className="whitespace-pre-line">{question.description}</span>
        ) : (
          question?.description
        )
      }
      confirmLabel={question?.confirmLabel}
      cancelLabel={question?.cancelLabel}
      variant={question?.variant}
      onConfirm={() => settle(true)}
    />
  );

  return { ask, dialog };
}
