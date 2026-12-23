import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useFreshDialog } from "./use-fresh-dialog";

// The open state of a create dialog that starts afresh each time it opens:
// the dialog gets a new key on each opening, so React mounts it anew.
describe("useFreshDialog", () => {
  it("starts closed", () => {
    const { result } = renderHook(() => useFreshDialog());

    expect(result.current.open).toBe(false);
  });

  it("gives each opening a new key and keeps it while the dialog closes", () => {
    const { result } = renderHook(() => useFreshDialog());
    const closedKey = result.current.key;

    act(() => result.current.show());
    const firstOpening = result.current.key;
    expect(result.current.open).toBe(true);
    expect(firstOpening).not.toBe(closedKey);

    act(() => result.current.onOpenChange(false));
    expect(result.current.open).toBe(false);
    expect(result.current.key).toBe(firstOpening);

    act(() => result.current.onOpenChange(true));
    expect(result.current.open).toBe(true);
    expect(result.current.key).not.toBe(firstOpening);
  });

  it("keeps the key of an open dialog that is asked to open again", () => {
    const { result } = renderHook(() => useFreshDialog());
    act(() => result.current.show());
    const opened = result.current.key;

    act(() => result.current.show());
    act(() => result.current.onOpenChange(true));

    expect(result.current.open).toBe(true);
    expect(result.current.key).toBe(opened);
  });
});
