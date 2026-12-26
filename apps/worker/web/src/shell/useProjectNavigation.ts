import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ApiError, formatUserErrorDetail, type ProjectSummary, type ReportError } from "../api";
import type { DetailExitState } from "../features/projects/useDetailExitState";
import { type PublishedRead, readPublishedProject } from "../features/projects/usePublishedDetail";
import { useSessionRequestGuard } from "../hooks/useSessionRequestGuard";
import { useCatalogueDetailHistory } from "./useCatalogueDetailHistory";

type Selection = { id: string; summary?: ProjectSummary; initial?: PublishedRead };
type InboxOrigin = { dismiss: () => void; unavailable: () => void };

export function useProjectNavigation({
  standalone,
  scope,
  readDetailExitState,
  setNotice,
  setError,
}: {
  standalone: boolean;
  scope: string;
  readDetailExitState: () => DetailExitState;
  setNotice: (message: string) => void;
  setError: ReportError;
}) {
  const [selected, setSelected] = useState<Selection | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const savedScroll = useRef<number | null>(null);
  const lookup = useSessionRequestGuard();

  const previousScope = useRef(scope);
  useLayoutEffect(() => {
    if (previousScope.current !== scope) lookup.invalidate();
    previousScope.current = scope;
  }, [lookup, scope]);

  const show = useCallback(
    (summary: ProjectSummary, initial?: PublishedRead) => {
      lookup.invalidate();
      savedScroll.current ??= window.scrollY;
      setSelected({ id: summary.id, summary, initial });
    },
    [lookup],
  );

  const reset = useCallback(() => {
    lookup.invalidate();
    savedScroll.current = null;
    setSelected(null);
  }, [lookup]);

  const close = useCallback(() => {
    const top = savedScroll.current;
    reset();
    if (top !== null)
      requestAnimationFrame(() => {
        if (savedScroll.current === null && Math.abs(window.scrollY - top) > 2) {
          window.scrollTo({ top, behavior: "auto" });
        }
      });
  }, [reset]);

  const { openCatalogueDetail, leaveCatalogueDetail } = useCatalogueDetailHistory({
    standalone,
    detailId: selected?.id ?? null,
    readDetailExitState,
    onSaving: () => setNotice("正在保存评分或推荐，请稍等。"),
    scope,
    opener,
    open: show,
    close,
  });

  const openProject = useCallback(
    (project: ProjectSummary, trigger?: HTMLElement | null) => {
      opener.current = trigger ?? null;
      openCatalogueDetail(project);
    },
    [openCatalogueDetail],
  );

  // These origins only have an ID. Check availability before dismissing the
  // current surface, then reuse that exact read for this opening alone.
  function openProjectById(id: string, inbox?: InboxOrigin) {
    const pending = lookup.begin();
    const reveal = (read: PublishedRead) => {
      if (!pending.isCurrent()) return;
      leaveCatalogueDetail(() => {
        if (!pending.isCurrent()) return;
        opener.current = null;
        openCatalogueDetail(read.detail, read);
      });
    };
    void readPublishedProject(id)
      .then((read) => {
        if (!pending.isCurrent()) return;
        if (!inbox) return reveal(read);
        inbox.dismiss();
        requestAnimationFrame(() => reveal(read));
      })
      .catch((reason) => {
        if (!pending.isCurrent()) return;
        if (inbox && reason instanceof ApiError && reason.status === 404) inbox.unavailable();
        else setError(formatUserErrorDetail(reason));
      });
  }

  return {
    selected,
    opener,
    reset,
    openProject,
    openProjectById,
    cancelLookup: lookup.invalidate,
    leave: leaveCatalogueDetail,
  };
}

export type ProjectNavigation = ReturnType<typeof useProjectNavigation>;
