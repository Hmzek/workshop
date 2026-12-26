import { useRef, useState } from "react";
import { type AdminProject, api, formatUserError, type Recommendation } from "../../api";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { useSessionRequestGuard } from "../../hooks/useSessionRequestGuard";
import { useAdminLoad } from "./useAdminLoad";

type RecommendationDraft = { project: Pick<AdminProject, "id" | "title">; comment: string } & (
  | { kind: "add"; durationDays: 14 | 30 }
  | { kind: "edit"; recommendationId: string }
);
type AdminRecommendationsOptions = { onError: (message: string) => void; onNotice: (message: string) => void };
export function useAdminRecommendations({ onError, onNotice }: AdminRecommendationsOptions) {
  const [recommendations, setRecommendations] = useState<Recommendation[]>([]);
  const load = useAdminLoad(api.recommendations, (list) => setRecommendations(list.items));
  const [recSearch, setRecSearch] = useState("");
  const [recResults, setRecResults] = useState<AdminProject[]>([]);
  const [recSearched, setRecSearched] = useState(false);
  const [recSearching, setRecSearching] = useState(false);
  const [recSearchError, setRecSearchError] = useState<string | null>(null);
  const [draft, setDraft] = useState<RecommendationDraft | null>(null);
  const removedIds = useRef(new Set<string>());
  const pendingSave = useRef<Pick<Recommendation, "id" | "projectVersionId" | "comment"> | null>(null);
  const { busy: recBusy, run: runRec } = useAsyncAction();
  const [recRefreshError, setRecRefreshError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Recommendation | null>(null);
  /** Same guard for recommendation project searches, which can overlap with form resets. */
  const searchGuard = useSessionRequestGuard();
  async function searchRecommendationProjects(): Promise<void> {
    const req = searchGuard.begin();
    setRecSearching(true);
    setRecSearchError(null);
    setRecSearched(true);
    try {
      const result = await api.adminProjects(recSearch.trim() || undefined);
      if (!req.isCurrent()) return;
      setRecResults(result.items.slice(0, 12));
    } catch (value) {
      if (!req.isCurrent()) return;
      const msg = `项目搜索失败：${formatUserError(value)}`;
      onError(msg);
      setRecSearchError(msg);
    } finally {
      if (req.isCurrent()) setRecSearching(false);
    }
  }

  function changeDraft(next: RecommendationDraft | null): void {
    searchGuard.invalidate();
    setRecSearching(false);
    setRecSearchError(null);
    setDraft(next);
  }

  function pickProject(project: AdminProject): void {
    const existing = recommendations.find((item) => item.project.id === project.id);
    changeDraft({ kind: "add", project, comment: existing?.comment ?? "", durationDays: 30 });
  }

  function editRecommendation(item: Recommendation): void {
    changeDraft({ kind: "edit", project: item.project, recommendationId: item.id, comment: item.comment });
  }

  async function reloadRecommendationsList(isCurrent: () => boolean, justSaved = false): Promise<void> {
    try {
      const list = await api.recommendations();
      if (!isCurrent()) return;
      const saved = pendingSave.current;
      if (saved) {
        const row = list.items.find((item) => item.id === saved.id && item.projectVersionId === saved.projectVersionId);
        // A retry may legitimately omit a row outside the public window. A different
        // comment on the same row could be a cached read or a subsequent edit.
        let stale = justSaved && row?.comment !== saved.comment;
        if (!justSaved && row && row.comment !== saved.comment) {
          const mine = await api.myRecommendations();
          if (!isCurrent()) return;
          stale = !mine.items.some(
            (item) =>
              item.id === saved.id &&
              item.projectVersionId === saved.projectVersionId &&
              item.projectId === row.project.id &&
              item.comment === row.comment,
          );
        }
        if (stale) {
          setRecRefreshError("精选列表还没有显示这次更改，请稍后重新加载。");
          return;
        }
        pendingSave.current = null;
      }
      setRecommendations(list.items.filter((row) => !removedIds.current.has(row.id)));
      setRecRefreshError(null);
    } catch (value) {
      if (!isCurrent()) return;
      setRecRefreshError(`精选列表刷新失败：${formatUserError(value)}`);
    }
  }

  async function refreshRecommendations(): Promise<void> {
    await runRec((isCurrent) => reloadRecommendationsList(isCurrent));
  }

  async function saveRecommendation(): Promise<void> {
    if (!draft) return;
    const projectId = draft.project.id;
    await runRec(async (isCurrent) => {
      try {
        const project = await api.project(projectId);
        if (!isCurrent()) return;
        if (!project.publishedVersionId) throw new Error("项目没有公开版本");
        const saved = await api.updateRecommendation(projectId, {
          comment: draft.comment,
          projectVersionId: project.publishedVersionId,
          ...(draft.kind === "add" ? { durationDays: draft.durationDays } : {}),
        });
        if (!isCurrent()) return;
        changeDraft(null);
        setRecSearch("");
        setRecResults([]);
        setRecSearched(false);
        onNotice("编辑精选已保存。");
        pendingSave.current = saved;
        await reloadRecommendationsList(isCurrent, true);
      } catch (value) {
        if (!isCurrent()) return;
        onError(`精选保存失败：${formatUserError(value)}`);
      }
    });
  }

  async function confirmRemoveRecommendation(): Promise<void> {
    if (!removeTarget) return;
    const target = removeTarget;
    await runRec(async (isCurrent) => {
      try {
        await api.deleteRecommendation(target.project.id, target.id);
        if (!isCurrent()) return;
        setRemoveTarget(null);
        removedIds.current.add(target.id);
        setRecommendations((previous) => previous.filter((row) => row.id !== target.id));
        if (draft?.kind === "edit" && draft.recommendationId === target.id) changeDraft(null);
        onNotice("编辑精选已移除。");
      } catch (value) {
        if (!isCurrent()) return;
        onError(`精选移除失败：${formatUserError(value)}`);
        return;
      }
      await reloadRecommendationsList(isCurrent);
    });
  }
  return {
    recommendations,
    draft,
    editRecommendation,
    setRemoveTarget,
    clearRecommendationForm: () => changeDraft(null),
    recSearch,
    setRecSearch,
    searchRecommendationProjects,
    recSearching,
    recSearchError,
    recResults,
    pickProject,
    recSearched,
    setComment: (comment: string) => {
      if (draft) setDraft({ ...draft, comment });
    },
    setDurationDays: (durationDays: 14 | 30) => {
      if (draft?.kind === "add") setDraft({ ...draft, durationDays });
    },
    recBusy,
    recRefreshError,
    refreshRecommendations,
    saveRecommendation,
    removeTarget,
    confirmRemoveRecommendation,
    load,
  };
}
