import type { ErrorInfo, ReactNode } from "react";
import { Component, lazy, Suspense } from "react";
import type { ProjectSummary, ReportError } from "../api";
import { Button } from "../components/ui/button";
import { DiagnosticDetails } from "../components/ui/diagnostic-details";
import { InstalledWorkspace } from "../features/installed/InstalledWorkspace";
import type { useInstallation } from "../features/installed/useInstallation";
import { useCoverWrites } from "../features/projects/authoring/useCoverWrites";
import type { useSubscribedProjects } from "../features/subscriptions/subscriptionUpdates";
import { formatExceptionDiagnostic } from "../lib/api-errors";
import { reportWebDiagnostic } from "../lib/web-diagnostics";
import type { useWorkshopNavigation } from "./useWorkshopNavigation";
import type { useWorkshopSession } from "./useWorkshopSession";

const CreateProject = lazy(() =>
  import("../features/projects/CreateProject").then((module) => ({ default: module.CreateProject })),
);
const MyProjects = lazy(() =>
  import("../features/projects/MyProjects").then((module) => ({ default: module.MyProjects })),
);
const ReviewWorkbench = lazy(() =>
  import("../features/review/ReviewWorkbench").then((module) => ({ default: module.ReviewWorkbench })),
);
const AdminTools = lazy(() =>
  import("../features/admin/AdminTools").then((module) => ({ default: module.AdminTools })),
);
const OfficialToolbox = lazy(() =>
  import("../features/toolbox/OfficialToolbox").then((module) => ({ default: module.OfficialToolbox })),
);
const Subscriptions = lazy(() =>
  import("../features/subscriptions/Subscriptions").then((module) => ({ default: module.Subscriptions })),
);
const CollectionsDirectory = lazy(() =>
  import("../features/collections/CollectionsDirectory").then((module) => ({ default: module.CollectionsDirectory })),
);

export class DeferredView extends Component<
  { title: string; children: ReactNode },
  { failed: boolean; detail: string | null }
> {
  override state: { failed: boolean; detail: string | null } = { failed: false, detail: null };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, detail: formatExceptionDiagnostic(error) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[命定创意工坊] ${this.props.title}加载异常`, error, info.componentStack);
    reportWebDiagnostic("error", error);
  }

  override render() {
    if (this.state.failed) {
      return (
        <section
          className="grid justify-items-start gap-2.5 rounded-lg border border-border bg-surface p-4 shadow-md"
          role="alert"
        >
          <h2 className="m-0 text-base font-semibold text-ink">{this.props.title}暂时无法显示</h2>
          <p className="m-0 text-sm leading-[1.55] text-muted">
            请检查网络连接后刷新页面重试，或通过侧栏返回其他页面。
          </p>
          <DiagnosticDetails detail={this.state.detail} tone="danger" className="w-full" />
          <Button type="button" onClick={() => window.location.reload()}>
            刷新页面
          </Button>
        </section>
      );
    }
    return (
      <Suspense
        fallback={
          <section
            className="rounded-lg border border-border bg-surface p-4 text-sm text-muted shadow-md"
            role="status"
            aria-live="polite"
          >
            正在加载{this.props.title}…
          </section>
        }
      >
        {this.props.children}
      </Suspense>
    );
  }
}
export function WorkshopWorkspaces({
  view,
  onDirtyChange,
  me,
  accountIsCurrent,
  canAuthor,
  communityInviteUrl,
  editorRequest,
  openAuthorProject,
  consumeEditorRequest,
  initialToolSelection,
  onClearInitialToolSelection,
  onOpenAgentSkill,
  onOpenSubmissionToken,
  setView,
  setError,
  setNotice,
  subscriptions,
  onOpenProject,
  onOpenProjectById,
  reviewer,
  installedWorkspace,
  subscriptionInstall,
  onSearchWorkshop,
  isMobile,
  onPublication,
  onPendingSubmissionResolved,
  onOpenCollection,
  onOpenAuthor,
  children,
}: {
  view: ReturnType<typeof useWorkshopNavigation>["view"];
  onDirtyChange: (dirty: boolean) => void;
  me: ReturnType<typeof useWorkshopSession>["me"];
  accountIsCurrent: ReturnType<typeof useWorkshopSession>["accountIsCurrent"];
  canAuthor: boolean;
  communityInviteUrl?: string | null;
  editorRequest: ReturnType<typeof useWorkshopNavigation>["editorRequest"];
  openAuthorProject: ReturnType<typeof useWorkshopNavigation>["openAuthorProject"];
  consumeEditorRequest: ReturnType<typeof useWorkshopNavigation>["consumeEditorRequest"];
  initialToolSelection: { id: string; nonce: number } | null;
  onClearInitialToolSelection: () => void;
  onOpenAgentSkill: () => void;
  onOpenSubmissionToken: () => void;
  setView: ReturnType<typeof useWorkshopNavigation>["setView"];
  setError: ReportError;
  setNotice: (message: string | null) => void;
  subscriptions: ReturnType<typeof useSubscribedProjects>;
  onOpenProject: (project: ProjectSummary, opener?: HTMLElement) => void;
  onOpenProjectById: (projectId: string) => void;
  reviewer: boolean;
  installedWorkspace: ReturnType<typeof useInstallation>["workspace"];
  subscriptionInstall: ReturnType<typeof useInstallation>["subscriptions"];
  onSearchWorkshop: (query: string) => void;
  isMobile: boolean;
  onPublication: () => void;
  onPendingSubmissionResolved?: () => void;
  onOpenCollection: (collection: { id: string; title: string }) => void;
  onOpenAuthor: (author: { id: string; name: string }) => void;
  children: ReactNode;
}) {
  const coverWrites = useCoverWrites();
  function reportSuccess(message: string) {
    setNotice(message);
    setError(null);
  }

  const canManageSubmissionToken = Boolean(me && !me.banned);
  if (view === "toolbox") {
    return (
      <DeferredView title="官方工具">
        <OfficialToolbox
          initialToolId={initialToolSelection?.id ?? null}
          initialToolNonce={initialToolSelection?.nonce ?? 0}
          onInitialToolConsumed={onClearInitialToolSelection}
          canManageToken={canManageSubmissionToken}
          onOpenSubmissionToken={canManageSubmissionToken ? onOpenSubmissionToken : undefined}
        />
      </DeferredView>
    );
  }
  if (view === "collections") {
    return (
      <DeferredView key="collections" title="合集目录">
        <CollectionsDirectory onOpenCollection={onOpenCollection} onOpenAuthor={onOpenAuthor} onError={setError} />
      </DeferredView>
    );
  }
  if (view === "create" && me && accountIsCurrent) {
    return (
      <DeferredView key="create" title="新建项目">
        <CreateProject
          key={me.id}
          uploadCoverFile={coverWrites.upload}
          authorId={me.id}
          accountIsCurrent={accountIsCurrent}
          canAuthor={canAuthor}
          communityInviteUrl={communityInviteUrl}
          onDirtyChange={onDirtyChange}
          onCreated={(id) => {
            if (accountIsCurrent()) openAuthorProject(id);
          }}
          onCancel={() => void setView("projects")}
          onOpenAgentSkill={onOpenAgentSkill}
          onOpenSubmissionToken={canManageSubmissionToken ? onOpenSubmissionToken : undefined}
          onError={setError}
          onNotice={setNotice}
        />
      </DeferredView>
    );
  }
  return view === "projects" && me && accountIsCurrent ? (
    <DeferredView key="projects" title="我的项目">
      <MyProjects
        accountIsCurrent={accountIsCurrent}
        coverWrites={coverWrites}
        canAuthor={canAuthor}
        communityInviteUrl={communityInviteUrl}
        onDirtyChange={onDirtyChange}
        initialSelection={editorRequest}
        onInitialSelectionConsumed={consumeEditorRequest}
        onPublication={onPublication}
        onPendingSubmissionResolved={onPendingSubmissionResolved}
        onCreate={() => void setView("create")}
        onOpenAgentSkill={onOpenAgentSkill}
        onPreview={onOpenProject}
        onError={setError}
        onNotice={reportSuccess}
      />
    </DeferredView>
  ) : view === "subs" && me ? (
    <DeferredView key="subs" title="我的订阅">
      <Subscriptions subscriptions={subscriptions} {...subscriptionInstall} onOpen={onOpenProject} onError={setError} />
    </DeferredView>
  ) : view === "admin" && reviewer && me && accountIsCurrent ? (
    <DeferredView key="admin" title="审核面板">
      <ReviewWorkbench
        key={me.id}
        accountIsCurrent={accountIsCurrent}
        onOpenProject={onOpenProjectById}
        onDirtyChange={onDirtyChange}
        onError={setError}
        onNotice={reportSuccess}
      />
    </DeferredView>
  ) : view === "tools" && reviewer && me && accountIsCurrent ? (
    <DeferredView key="tools" title="管理工具">
      <AdminTools
        key={me.id}
        accountIsCurrent={accountIsCurrent}
        canManageRoles={me.role === "owner"}
        currentUserId={me.id}
        currentUserRole={me.role}
        onOpenProject={onOpenProjectById}
        onError={setError}
        onNotice={reportSuccess}
      />
    </DeferredView>
  ) : view === "installed" && (installedWorkspace.available || import.meta.env.DEV) ? (
    <InstalledWorkspace
      key="installed"
      state={installedWorkspace}
      onDirtyChange={onDirtyChange}
      DeferredWrapper={DeferredView}
      onOpenProject={onOpenProject}
      onSearchWorkshop={onSearchWorkshop}
      onReinstall={() => void setView("browse")}
      isMobile={isMobile}
    />
  ) : (
    children
  );
}
