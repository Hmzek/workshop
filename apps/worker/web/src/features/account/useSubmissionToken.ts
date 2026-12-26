import { SUBMISSION_TOKEN_DEFAULT_DAYS } from "@workshop/domain";
import { useCallback, useEffect, useState } from "react";
import { api, formatUserError, type SubmissionTokenMetadata } from "../../api";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { useSessionRequestGuard } from "../../hooks/useSessionRequestGuard";

type TokenLoadState =
  { kind: "loading" } | { kind: "ready"; token: SubmissionTokenMetadata | null } | { kind: "error"; message: string };
type TokenAction = "rotate" | "revoke";

// Mounted only while the account's dialog is open. Never persist the one-time plaintext.
export function useSubmissionToken() {
  const [loadState, setLoadState] = useState<TokenLoadState>({ kind: "loading" });
  const [actionError, setActionError] = useState<string | null>(null);
  const [expiresInDays, setExpiresInDays] = useState<number>(SUBMISSION_TOKEN_DEFAULT_DAYS);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<TokenAction | null>(null);
  const read = useSessionRequestGuard();
  const { busy, run } = useAsyncAction();

  const loadStatus = useCallback(
    async (options?: { preserveActionError?: boolean }) => {
      const request = read.begin();
      setLoadState({ kind: "loading" });
      setConfirmAction(null);
      if (!options?.preserveActionError) setActionError(null);
      try {
        const response = await api.submissionToken();
        if (request.isCurrent()) setLoadState({ kind: "ready", token: response.token });
      } catch (err) {
        if (request.isCurrent())
          setLoadState({
            kind: "error",
            message: formatUserError(err) || "读取投稿令牌状态失败，请稍后重试。",
          });
      }
    },
    [read],
  );

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const status = loadState.kind === "ready" ? loadState.token : null;
  const isReady = loadState.kind === "ready";

  function changeToken(action: TokenAction) {
    if (!isReady || busy) return;
    if (status && !status.expired && confirmAction !== action) {
      setConfirmAction(action);
      return;
    }
    return run(async (isCurrent) => {
      read.invalidate();
      setActionError(null);
      setConfirmAction(null);
      setRevealedToken(null);
      try {
        const result =
          action === "rotate" ? await api.rotateSubmissionToken(expiresInDays) : await api.revokeSubmissionToken();
        if (!isCurrent()) return;
        setLoadState({ kind: "ready", token: result ? result.status : null });
        setRevealedToken(result ? result.token : null);
      } catch (err) {
        if (!isCurrent()) return;
        const operation = action === "rotate" ? "生成或刷新" : "吊销";
        setActionError(formatUserError(err) || `${operation}投稿令牌失败，请先核对当前状态后重试。`);
        await loadStatus({ preserveActionError: true });
      }
    });
  }

  return {
    busy,
    loadState,
    isReady,
    status,
    expiresInDays,
    setExpiresInDays,
    revealedToken,
    confirmAction,
    cancelChange: () => setConfirmAction(null),
    changeToken,
    loadStatus,
    setActionError,
    bannerError: actionError ?? (loadState.kind === "error" ? loadState.message : null),
  };
}
