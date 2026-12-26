import { useCallback, useEffect, useRef, useState } from "react";
import type { useWorkshopNavigation } from "./useWorkshopNavigation";
import type { useWorkshopSession } from "./useWorkshopSession";
export function useAgentToolControls(
  me: ReturnType<typeof useWorkshopSession>["me"],
  view: ReturnType<typeof useWorkshopNavigation>["view"],
  setView: ReturnType<typeof useWorkshopNavigation>["setView"],
) {
  const [initialToolSelection, setInitialToolSelection] = useState<{ id: string; nonce: number } | null>(null);
  const toolNonceRef = useRef(0);
  const [tokenDialogState, setTokenDialogState] = useState<{
    open: boolean;
    userId: string | null;
    returnFocusSelector?: string;
  }>({ open: false, userId: null });
  const currentUserId = me?.id ?? null;
  const isBanned = Boolean(me?.banned);

  useEffect(() => {
    void currentUserId;
    void isBanned;
    setTokenDialogState({ open: false, userId: null });
  }, [currentUserId, isBanned]);

  useEffect(() => {
    if (view !== "toolbox") setInitialToolSelection(null);
  }, [view]);

  const openSubmissionTokenDialog = useCallback(
    (returnFocusSelector?: string) => {
      if (!currentUserId || isBanned) return;
      setTokenDialogState({ open: true, userId: currentUserId, returnFocusSelector });
    },
    [currentUserId, isBanned],
  );
  const closeSubmissionTokenDialog = useCallback(() => {
    setTokenDialogState({ open: false, userId: null });
  }, []);
  const clearInitialToolSelection = useCallback(() => {
    setInitialToolSelection(null);
  }, []);
  const openAgentSkillTool = useCallback(() => {
    void setView("toolbox", () => {
      toolNonceRef.current += 1;
      setInitialToolSelection({ id: "agent-skill", nonce: toolNonceRef.current });
    });
  }, [setView]);

  const tokenDialogOpen =
    tokenDialogState.open && Boolean(currentUserId) && !isBanned && tokenDialogState.userId === currentUserId;

  return {
    initialToolSelection,
    clearInitialToolSelection,
    tokenDialogOpen,
    tokenDialogReturnFocusSelector: tokenDialogState.returnFocusSelector,
    openSubmissionTokenDialog,
    closeSubmissionTokenDialog,
    openAgentSkillTool,
  };
}
