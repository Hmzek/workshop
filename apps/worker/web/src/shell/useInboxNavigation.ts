import { useCallback, useEffect, useRef, useState } from "react";
import { getSessionGeneration, type ProjectSummary } from "../api";
import type { NotificationAction } from "../features/notifications/notificationModel";
import { useInboxNotifications } from "../features/notifications/useInboxNotifications";
import type { EditorTabId } from "../features/projects/authoring/editorState";
import type { DetailExitState } from "../features/projects/useDetailExitState";
import type { ProjectNavigation } from "./useProjectNavigation";
import type { useWorkshopNavigation } from "./useWorkshopNavigation";
import type { useWorkshopSession } from "./useWorkshopSession";

export function useInboxNavigation({
  me,
  unreadNotificationsCount,
  unreadNotificationsByKind,
  completePolicy,
  reviewer,
  detail,
  setView,
  setInitialProjectSelection,
  setNotice,
  readDetailExitState,
}: {
  me: ReturnType<typeof useWorkshopSession>["me"];
  unreadNotificationsCount: number;
  unreadNotificationsByKind: ReturnType<typeof useWorkshopSession>["unreadNotificationsByKind"];
  completePolicy: ReturnType<typeof useWorkshopSession>["completePolicy"];
  reviewer: boolean;
  detail: ProjectNavigation;
  setView: ReturnType<typeof useWorkshopNavigation>["setView"];
  setInitialProjectSelection: (selection: { id: string; tab: EditorTabId; nonce: number } | null) => void;
  setNotice: (message: string | null) => void;
  readDetailExitState: () => DetailExitState;
}) {
  const [inboxOpen, setInboxOpen] = useState(false);
  const [policyCompletedSeq, setPolicyCompletedSeq] = useState(0);
  const inbox = useInboxNotifications({
    me,
    initialUnreadCount: unreadNotificationsCount,
    initialUnreadByKind: unreadNotificationsByKind,
    policyCompletedSeq,
    open: inboxOpen,
  });
  const handleCompletePolicy = useCallback(
    (nextPolicy: Parameters<typeof completePolicy>[0]) => {
      completePolicy(nextPolicy);
      setPolicyCompletedSeq((count) => count + 1);
    },
    [completePolicy],
  );
  useEffect(() => {
    if (!me || me.banned) {
      setInboxOpen(false);
      setPolicyCompletedSeq(0);
    }
  }, [me]);
  const selectionNonceRef = useRef(0);
  const setInboxOpenSafe = (open: boolean) => {
    detail.cancelLookup();
    setInboxOpen(open);
  };

  const openAuthorProject = useCallback(
    async (projectId: string, tab: EditorTabId = "release"): Promise<boolean> => {
      if (!(await setView("projects"))) return false;
      selectionNonceRef.current += 1;
      setInitialProjectSelection({ id: projectId, tab, nonce: selectionNonceRef.current });
      return true;
    },
    [setInitialProjectSelection, setView],
  );

  const editProject = (project: ProjectSummary) => {
    void openAuthorProject(project.id, "profile");
  };

  const detailSaving = () => {
    if (!detail.selected || readDetailExitState() !== "saving") return false;
    setNotice("请等待当前项目详情保存完成后再跳转。");
    return true;
  };

  const handleInboxNavigate = (action: NotificationAction): void => {
    if (detailSaving()) return;
    if (action.kind === "review_workbench" && !reviewer) return;
    if (action.kind !== "author_project" && action.kind !== "author_projects" && action.kind !== "review_workbench") {
      detail.openProjectById(action.projectId, {
        dismiss: () => setInboxOpen(false),
        unavailable: () => setNotice("该项目当前未公开或已删除，可在「我的项目」中查看。"),
      });
      return;
    }

    const session = getSessionGeneration();
    const move = async () => {
      const moved =
        action.kind === "author_project"
          ? await openAuthorProject(action.projectId, action.tab)
          : await setView(action.kind === "review_workbench" ? "admin" : "projects");
      if (moved && session === getSessionGeneration()) {
        detail.reset();
        setInboxOpen(false);
      }
    };

    detail.cancelLookup();
    if (!detail.selected) {
      void move();
      return;
    }
    setInboxOpen(false);
    requestAnimationFrame(() => {
      if (session === getSessionGeneration()) detail.leave(() => void move());
    });
  };

  return {
    inboxOpen,
    setInboxOpen: setInboxOpenSafe,
    inbox,
    handleCompletePolicy,
    handleEditProject: editProject,
    handleInboxNavigate,
  };
}
