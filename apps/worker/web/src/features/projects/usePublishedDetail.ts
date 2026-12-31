import { useEffect, useMemo, useState } from "react";
import { api, formatUserErrorDetail, getSessionGeneration, type ProjectDetail, type UserFacingError } from "../../api";

type DetailRequest = { projectId: string; session: number; attempt: number };
type DetailResult = { request: DetailRequest; detail: ProjectDetail | null; error: UserFacingError | null };

export type ReleaseRefresh = { projectId: string; rejectedVersion: string; currentProject?: ProjectDetail };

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
        const live = request.recovery?.currentProject;
        const detail = live && snapshot.publishedVersionId === request.recovery?.rejectedVersion ? live : snapshot;
        if (detail.id !== request.projectId || detail.visibility !== "public" || !detail.publishedVersionId) {
          throw new Error("暂时无法确认作品的公开版本，请重试。");
        }
        if (detail.publishedVersionId === request.recovery?.rejectedVersion) {
          throw new Error("作品信息尚未更新，请稍后重试。");
        }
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
