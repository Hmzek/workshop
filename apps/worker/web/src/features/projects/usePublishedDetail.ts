import { useEffect, useMemo, useState } from "react";
import { api, formatUserErrorDetail, getSessionGeneration, type ProjectDetail, type UserFacingError } from "../../api";

type DetailRequest = { projectId: string; session: number; attempt: number };
type DetailResult = { request: DetailRequest; detail: ProjectDetail | null; error: UserFacingError | null };

export type ReleaseRefresh = {
  rejectedVersion: string;
  rejectedUpdatedAt: string;
  currentProject?: ProjectDetail;
  retryAt: number;
};

export function useReleaseRefresh() {
  const [releaseRefresh, setRefresh] = useState<{ session: number; byId: ReadonlyMap<string, ReleaseRefresh> }>();
  const recovery = releaseRefresh?.session === getSessionGeneration() ? releaseRefresh.byId : undefined;
  function rememberRelease(
    project: Pick<ProjectDetail, "id" | "publishedVersionId" | "updatedAt">,
    currentProject?: ProjectDetail,
    publicCacheSeconds = 180,
  ) {
    const rejectedVersion = project.publishedVersionId!;
    const live =
      currentProject?.id === project.id &&
      currentProject.visibility === "public" &&
      currentProject.publishedVersionId &&
      currentProject.publishedVersionId !== rejectedVersion
        ? currentProject
        : undefined;
    const session = getSessionGeneration();
    const retryAt = Date.now() + publicCacheSeconds * 1000;
    setRefresh((previous) => {
      const byId = new Map(previous?.session === session ? previous.byId : undefined);
      byId.set(project.id, { rejectedVersion, rejectedUpdatedAt: project.updatedAt, retryAt, currentProject: live });
      return { session, byId };
    });
    return live;
  }
  return { recovery, rememberRelease };
}

export function recoveredRelease<T extends Pick<ProjectDetail, "publishedVersionId" | "updatedAt">>(
  snapshot: T,
  refresh: ReleaseRefresh | undefined,
  readAt: number,
) {
  if (!refresh) return snapshot;
  const live = refresh.currentProject;
  // Only a new read after cache expiry can confirm that a hidden release is public again.
  if (!live) {
    if (readAt >= refresh.retryAt) return snapshot;
    return snapshot.publishedVersionId !== refresh.rejectedVersion && snapshot.updatedAt > refresh.rejectedUpdatedAt
      ? snapshot
      : undefined;
  }
  if (snapshot.publishedVersionId === refresh.rejectedVersion) return live;
  // Several publications can overtake a single shared cache entry.
  return live.publishedVersionId !== snapshot.publishedVersionId && live.updatedAt >= snapshot.updatedAt
    ? live
    : snapshot;
}

export function usePublishedDetail(projectId: string | undefined, recovery?: ReleaseRefresh) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<DetailResult | null>(null);
  const session = getSessionGeneration();
  // Reopening the same card needs a new read, even when its cached version hasn't changed.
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
    const readAt = Date.now();
    api
      .project(request.projectId, Boolean(request.recovery))
      .then((snapshot) => {
        if (!active) return;
        if (snapshot.id !== request.projectId || snapshot.visibility !== "public" || !snapshot.publishedVersionId) {
          throw new Error("暂时无法确认作品的公开版本，请重试。");
        }
        const detail = recoveredRelease(snapshot, request.recovery, readAt);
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
