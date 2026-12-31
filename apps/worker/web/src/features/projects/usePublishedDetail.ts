import { useEffect, useMemo, useState } from "react";
import { api, formatUserErrorDetail, getSessionGeneration, type ProjectDetail, type UserFacingError } from "../../api";

type DetailRequest = { projectId: string; session: number; attempt: number };
type DetailResult = { request: DetailRequest; detail: ProjectDetail | null; error: UserFacingError | null };

export type ReleaseRefresh = {
  projectId: string;
  rejectedVersion: string;
  currentProject?: ProjectDetail;
  rejectedAt: number;
};

export function recoveredRelease<T extends Pick<ProjectDetail, "id" | "publishedVersionId" | "updatedAt">>(
  snapshot: T,
  refresh?: ReleaseRefresh,
) {
  if (snapshot.id !== refresh?.projectId) return snapshot;
  const live = refresh.currentProject;
  // Once the shared cache has aged out, a temporarily hidden release may be public again with the same ID.
  if (!live && Date.now() - refresh.rejectedAt >= 60_000) return snapshot;
  if (snapshot.publishedVersionId === refresh.rejectedVersion) return live;
  // Several publications can overtake a single shared cache entry.
  return live && live.publishedVersionId !== snapshot.publishedVersionId && live.updatedAt >= snapshot.updatedAt
    ? live
    : snapshot;
}

export function usePublishedDetail(projectId: string | undefined, refresh?: ReleaseRefresh) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<DetailResult | null>(null);
  const session = getSessionGeneration();
  // Reopening the same card needs a new read, even when its cached version hasn't changed.
  const recovery = refresh?.projectId === projectId ? refresh : undefined;
  const request = useMemo(
    () => (projectId ? { projectId, session, attempt, recovery } : null),
    [projectId, session, attempt, recovery],
  );

  useEffect(() => {
    if (!request) {
      setResult(null);
      return;
    }
    let active = true;
    api
      .project(request.projectId, Boolean(request.recovery))
      .then((snapshot) => {
        if (!active) return;
        if (snapshot.id !== request.projectId || snapshot.visibility !== "public" || !snapshot.publishedVersionId) {
          throw new Error("暂时无法确认作品的公开版本，请重试。");
        }
        const detail = recoveredRelease(snapshot, request.recovery);
        if (!detail) throw new Error("作品信息尚未更新，请稍后重试。");
        setResult({ request, detail, error: null });
      })
      .catch((reason) => {
        if (active) setResult({ request, detail: null, error: formatUserErrorDetail(reason) });
      });
    return () => {
      active = false;
    };
  }, [request]);

  const current = result?.request === request ? result : null;
  return {
    detail: current?.detail ?? null,
    error: current?.error ?? null,
    retry: () => setAttempt((value) => value + 1),
  };
}

export type PublishedDetail = ReturnType<typeof usePublishedDetail>;
