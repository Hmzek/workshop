import { useCallback, useLayoutEffect, useRef } from "react";
import { ApiError, formatUserErrorDetail, type ProjectSummary, type ReportError } from "../api";
import { type PublishedRead, readPublishedProject } from "../features/projects/usePublishedDetail";
import { useSessionRequestGuard } from "../hooks/useSessionRequestGuard";
import type { useWorkshopNavigation } from "./useWorkshopNavigation";

type InboxOrigin = { dismiss: () => void; unavailable: () => void };

export function useProjectNavigation({
  navigation: { detail: selected, select, leaveDetail },
  scope,
  setError,
}: {
  navigation: Pick<ReturnType<typeof useWorkshopNavigation>, "detail" | "select" | "leaveDetail">;
  scope: string;
  setError: ReportError;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const lookup = useSessionRequestGuard();

  const previous = useRef({ scope, selected, top: 0 });
  useLayoutEffect(() => {
    const last = previous.current;
    if (last.scope !== scope || last.selected !== selected) lookup.invalidate();
    const current = { scope, selected, top: last.selected ? last.top : window.scrollY };
    previous.current = current;
    // Mobile browsers can move the background while focusing a note. The
    // embedded site also needs this correction and never uses browser history.
    if (last.scope !== scope || !last.selected || last.selected.direct || selected) return;
    const frame = requestAnimationFrame(() => {
      if (Math.abs(window.scrollY - last.top) > 2) window.scrollTo({ top: last.top, behavior: "auto" });
    });
    return () => cancelAnimationFrame(frame);
  }, [lookup, scope, selected]);

  const openProject = useCallback(
    (project: ProjectSummary, trigger?: HTMLElement | null) => {
      lookup.invalidate();
      opener.current = trigger ?? null;
      select({ id: project.id, summary: project });
    },
    [lookup, select],
  );

  // These origins only have an ID. Check availability before dismissing the
  // current surface, then reuse that exact read for this opening alone.
  function openProjectById(id: string, inbox?: InboxOrigin) {
    const pending = lookup.begin();
    const reveal = (read: PublishedRead) => {
      if (!pending.isCurrent()) return;
      leaveDetail(() => {
        if (!pending.isCurrent()) return;
        opener.current = null;
        select({ id: read.detail.id, summary: read.detail, initial: read });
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
    openProject,
    openProjectById,
    cancelLookup: lookup.invalidate,
    leave: leaveDetail,
  };
}

export type ProjectNavigation = ReturnType<typeof useProjectNavigation>;
