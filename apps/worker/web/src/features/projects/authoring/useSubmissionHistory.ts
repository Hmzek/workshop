import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AuthorProject,
  type AuthorSubmission,
  api,
  formatUserErrorDetail,
  type UserFacingError,
} from "../../../api";
import { resolvedReview } from "../projectRefresh";

export function useSubmissionHistory(entry: AuthorProject, onRefresh: () => Promise<void>) {
  const projectId = entry.project.id;
  const [history, setHistory] = useState<{ projectId: string; items: AuthorSubmission[] }>();
  const submissions = history?.projectId === projectId ? history.items : [];
  const [submissionsLoading, setSubmissionsLoading] = useState(true);
  const [submissionError, setSubmissionError] = useState<UserFacingError | null>(null);
  const [historyNonce, setHistoryNonce] = useState(0);
  const historyRequest = useRef<{ generation: number } | null>(null);

  useEffect(() => {
    const request = { generation: historyNonce };
    historyRequest.current = request;
    setSubmissionsLoading(true);
    setSubmissionError(null);
    api
      .authorSubmissions(projectId)
      .then((response) => {
        if (historyRequest.current !== request) return;
        setHistory({ projectId, items: response.items });
        setSubmissionError(null);
        setSubmissionsLoading(false);
      })
      .catch((reason: unknown) => {
        if (historyRequest.current !== request) return;
        setSubmissionError(formatUserErrorDetail(reason));
        setSubmissionsLoading(false);
      });
    return () => {
      historyRequest.current = null;
    };
  }, [projectId, historyNonce]);

  // History has no project lock or publication data. Re-read the project before unlocking it.
  const latest = entry.latestSubmission;
  const newerReview = resolvedReview(
    latest,
    submissions.find((item) => item.id === latest?.id),
  );
  useEffect(() => {
    if (newerReview) void onRefresh();
  }, [newerReview, onRefresh]);

  const retrySubmissions = useCallback(() => {
    setHistoryNonce((n) => n + 1);
  }, []);

  return {
    reviewOutdated: Boolean(newerReview),
    submissions: submissions.map((item) => resolvedReview(item, latest) ?? item),
    submissionsLoading,
    submissionError,
    retrySubmissions,
  };
}
