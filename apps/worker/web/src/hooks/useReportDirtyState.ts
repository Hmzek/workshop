import { useLayoutEffect } from "react";

/** Propagate nested edits to navigation before the browser can leave or the host can ask to close. */
export function useReportDirtyState(dirty: boolean, onDirtyChange: (dirty: boolean) => void): void {
  useLayoutEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  // Only release the previous owner on unmount or replacement, never between edits.
  useLayoutEffect(() => () => onDirtyChange(false), [onDirtyChange]);
}
