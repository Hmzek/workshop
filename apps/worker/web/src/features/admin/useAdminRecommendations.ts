import { useRef, useState } from "react";
import { type AdminProject, ApiError, api, formatUserError, type Recommendation } from "../../api";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { useSessionRequestGuard } from "../../hooks/useSessionRequestGuard";
import { useAdminLoad } from "./useAdminLoad";

type Project = Pick<AdminProject, "id" | "title">;
type RecommendationDraft = {
  project: Project;
  versionId: string;
  original: string | null;
  comment: string;
  unconfirmed?: boolean;
} & ({ kind: "add"; durationDays: 14 | 30 } | { kind: "edit" });
type AdminRecommendationsOptions = {
  currentUserId: string;
  accountIsCurrent: () => boolean;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
};

// Public recommendations are a limited, cached window. Only the private record can seed an edit.
async function readMine(id: string, versionId: string) {
  const { items } = await api.meState([id]);
  const item = items.find((row) => row.projectId === id);
  if (!item || (item.recommendation !== null && item.recommendation?.projectVersionId !== versionId))
    throw new Error("作品的公开版本已变化或暂时无法核对，请重新选择。");
  return item.recommendation;
}

export function useAdminRecommendations({
  currentUserId,
  accountIsCurrent,
  onError,
  onNotice,
}: AdminRecommendationsOptions) {
  const [recommendations, setRecommendations] = useState<Recommendation[]>([]);
  const load = useAdminLoad(api.recommendations, (list) => setRecommendations(list.items));
  const [recSearch, setRecSearch] = useState("");
  const [recResults, setRecResults] = useState<AdminProject[] | null>(null);
  const [recSearching, setRecSearching] = useState(false);
  const [recSearchError, setRecSearchError] = useState<string | null>(null);
  const [draft, setDraft] = useState<RecommendationDraft | null>(null);
  const removedIds = useRef(new Set<string>());
  const { busy: recBusy, run } = useAsyncAction();
  const [recRefreshError, setRecRefreshError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Recommendation | null>(null);
  /** Same guard for recommendation project searches, which can overlap with form resets. */
  const searchGuard = useSessionRequestGuard();
  async function searchRecommendationProjects(): Promise<void> {
    const req = searchGuard.begin();
    setRecSearching(true);
    setRecSearchError(null);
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

  function runRec(action: (current: () => boolean) => Promise<void>) {
    if (!accountIsCurrent()) return onError("登录状态已变化，请重新确认。");
    return run(async (active) => {
      if (!active()) return;
      const current = () => active() && accountIsCurrent();
      try {
        await action(current);
      } catch (error) {
        if (current()) onError(formatUserError(error));
      }
    });
  }

  function pickProject(project: Project, versionId: string | null) {
    if (!versionId) {
      onError("项目没有公开版本");
      return;
    }
    return runRec(async (current) => {
      const mine = await readMine(project.id, versionId);
      if (!current()) return;
      const fields = { project, versionId, original: mine?.comment ?? null, comment: mine?.comment ?? "" };
      changeDraft(mine ? { ...fields, kind: "edit" } : { ...fields, kind: "add", durationDays: 30 });
    });
  }

  async function reloadRecommendationsList(isCurrent: () => boolean): Promise<void> {
    try {
      const list = await api.recommendations();
      if (!isCurrent()) return;
      setRecommendations(list.items.filter((row) => !removedIds.current.has(row.id)));
      setRecRefreshError(null);
    } catch (value) {
      if (!isCurrent()) return;
      setRecRefreshError(`精选列表刷新失败：${formatUserError(value)}`);
    }
  }

  async function finishSave(current: () => boolean, message: string) {
    changeDraft(null);
    setRecSearch("");
    setRecResults(null);
    onNotice(message + "公开列表可能稍后更新。");
    await reloadRecommendationsList(current);
  }

  function verifyRecommendation() {
    if (!draft?.unconfirmed) return;
    return runRec(async (current) => {
      const mine = await readMine(draft.project.id, draft.versionId);
      if (!current()) return;
      if (mine?.comment !== draft.comment) {
        onError("尚未查到相同的推荐，请稍后再核对。");
        return;
      }
      await finishSave(current, "已核对，你当前的推荐与所填评语一致。");
    });
  }

  async function saveRecommendation(): Promise<void> {
    if (!draft || draft.unconfirmed || !draft.comment.trim()) return;
    const { versionId, comment, original } = draft;
    const id = draft.project.id;
    await runRec(async (current) => {
      const [project, mine] = await Promise.all([api.project(id), readMine(id, versionId)]);
      if (!current()) return;
      if (project.id !== id || project.publishedVersionId !== versionId || (mine?.comment ?? null) !== original) {
        onError("公开版本或你的推荐已变化，请重新选择后确认。");
        return;
      }
      try {
        const saved = await api.updateRecommendation(id, {
          comment,
          projectVersionId: versionId,
          ...(draft.kind === "add" ? { durationDays: draft.durationDays } : {}),
        });
        if (!current()) return;
        if (saved.projectVersionId !== versionId || saved.comment !== comment) throw new Error("推荐内容需要核对");
      } catch (error) {
        if (!current()) return;
        if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408)
          onError(`精选保存失败：${formatUserError(error)}`);
        else setDraft({ ...draft, unconfirmed: true });
        return;
      }
      await finishSave(current, `你为《${draft.project.title}》写的推荐已保存。`);
    });
  }

  async function confirmRemoveRecommendation(): Promise<void> {
    if (!removeTarget?.id.trim()) return;
    const target = removeTarget;
    await runRec(async (isCurrent) => {
      await api.deleteRecommendation(target.project.id, target.id);
      if (!isCurrent()) return;
      setRemoveTarget(null);
      removedIds.current.add(target.id);
      setRecommendations((previous) => previous.filter((row) => row.id !== target.id));
      if (
        target.curator.id === currentUserId &&
        draft?.project.id === target.project.id &&
        draft.versionId === target.projectVersionId
      )
        changeDraft(null);
      onNotice("编辑精选已移除。");
      await reloadRecommendationsList(isCurrent);
    });
  }
  return {
    recommendations,
    draft,
    currentUserId,
    setRemoveTarget,
    clearRecommendationForm: () => changeDraft(null),
    recSearch,
    setRecSearch,
    searchRecommendationProjects,
    recSearching,
    recSearchError,
    recResults,
    pickProject,
    setComment: (comment: string) => {
      if (draft) setDraft({ ...draft, comment });
    },
    setDurationDays: (durationDays: 14 | 30) => {
      if (draft?.kind === "add") setDraft({ ...draft, durationDays });
    },
    recBusy,
    recRefreshError,
    refreshRecommendations: () => runRec(reloadRecommendationsList),
    verifyRecommendation,
    saveRecommendation,
    removeTarget,
    confirmRemoveRecommendation,
    load,
  };
}
