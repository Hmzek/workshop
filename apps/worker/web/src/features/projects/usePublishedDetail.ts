import { useEffect, useMemo, useState } from "react";
import { api, formatUserErrorDetail, getSessionGeneration, type ProjectDetail, type UserFacingError } from "../../api";

type DetailRequest = { projectId: string; session: number; attempt: number };
type DetailResult = { request: DetailRequest; detail: ProjectDetail | null; error: UserFacingError | null };

export async function readPublishedProject(projectId: string) {
  const session = getSessionGeneration();
  const detail = await api.project(projectId);
  if (detail.id !== projectId || detail.visibility !== "public" || !detail.publishedVersionId) {
    throw new Error("暂时无法确认作品的公开版本，请重试。");
  }
  return { detail, session };
}

export type PublishedRead = Awaited<ReturnType<typeof readPublishedProject>>;

export function usePublishedDetail(projectId: string | undefined, initial?: PublishedRead) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<DetailResult | null>(null);
  const session = getSessionGeneration();
  const verified = initial?.session === session && initial.detail.id === projectId ? initial.detail : null;
  // Reopening the same card needs a new read, even when its cached version hasn't changed.
  const request = useMemo(() => (projectId ? { projectId, session, attempt } : null), [projectId, session, attempt]);

  useEffect(() => {
    if (!request || verified) {
      setResult(null);
      return;
    }
    let active = true;
    readPublishedProject(request.projectId)
      .then(({ detail }) => {
        if (active) setResult({ request, detail, error: null });
      })
      .catch((reason) => {
        if (active) setResult({ request, detail: null, error: formatUserErrorDetail(reason) });
      });
    return () => {
      active = false;
    };
  }, [request, verified]);

  const current = result?.request === request ? result : null;
  return {
    detail: verified ?? current?.detail ?? null,
    error: current?.error ?? null,
    retry: () => setAttempt((value) => value + 1),
  };
}

export type PublishedDetail = ReturnType<typeof usePublishedDetail>;
