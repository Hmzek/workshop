import { useEffect, useRef } from "react";
import { AuthorGuildNotice } from "./authoring/AuthorGuildNotice";
import { EditorTabContent } from "./authoring/EditorTabContent";
import {
  DRAFT_TABS,
  EditorDraftGuidance,
  EditorSidebar,
  EditorTopBar,
  RecoveryFooter,
  useSyncStickyTopBarHeight,
} from "./authoring/EditorWorkspaceChrome";
import { resolvePublicStatusLabel } from "./authoring/editorState";
import { ProjectSubmissionReview } from "./authoring/ProjectSubmissionReview";
import { ProjectStatusBanner } from "./authoring/StatusBanner";
import { SubmissionReadinessDialog } from "./authoring/SubmissionReadinessDialog";
import { replacementWarning } from "./authoring/status";
import type { ReadinessAction } from "./authoring/submissionReadiness";
import {
  type ProjectEditorProps,
  type ProjectEditorState,
  useProjectEditorState,
} from "./authoring/useProjectEditorState";
import { WithdrawalDialog } from "./authoring/WithdrawalDialog";
import { findEditorMetadataIssue, type ProjectForm } from "./projectMetadata";

export function ProjectEditor(props: ProjectEditorProps) {
  const {
    canAuthor = true,
    communityInviteUrl,
    entry,
    badges,
    onBack,
    onPreview,
    onWithdrawAndEdit,
    onWithdrawOnly,
    visibilityRecovery,
    onNewVersion,
  } = props;
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const topBarRef = useSyncStickyTopBarHeight(wrapperRef);
  const state = useProjectEditorState(props);
  useEffect(() => {
    // Notifications are portaled to body; keep them clear of the editor's mobile fixed actions.
    document.documentElement.style.setProperty("--author-toast-offset", "56px");
    return () => {
      document.documentElement.style.removeProperty("--author-toast-offset");
    };
  }, []);
  const openArchiveManage = () => {
    state.setDangerOpen(true);
    state.issueFocus.focusTabField("manage", "editor-sec-danger");
  };

  function handleReadinessAction(action: ReadinessAction): void {
    if (action === "metadata") {
      if (state.metadataIssue || !state.feedback.firstField) state.issueFocus.jumpToMetadataIssue(state.metadataIssue);
      else state.feedback.locate();
    } else if (action.startsWith("metadata:")) {
      const field = action.slice("metadata:".length) as keyof ProjectForm;
      const issue = findEditorMetadataIssue(state.form, state.previousEstimate, state.liveWorldbookEntries, field);
      if (issue) state.issueFocus.jumpToMetadataIssue(issue);
      else state.feedback.locateField(field);
    } else if (action === "files") {
      const kind = state.failedFileKinds[0] ?? (state.form.projectType === "开局设定" ? "start" : "worldbook");
      state.issueFocus.focusTabField(kind, `editor-sec-${kind}`);
    } else if (action === "check") {
      state.issueFocus.focusTabField("check", "editor-sec-check");
    } else if (action === "variables") {
      state.issueFocus.focusTabField("advanced", "editor-sec-variables");
    } else if (action === "visuals") {
      state.selectTab("gallery");
    } else {
      state.refreshCheck();
    }
  }

  return (
    <div ref={wrapperRef} className="flex flex-col gap-0">
      <EditorTopBar
        headerRef={topBarRef}
        title={state.form.title.trim() || entry.project.title}
        badges={badges}
        statusTone={state.status.tone}
        statusText={state.status.text}
        hasError={state.metadataInvalid}
        onLocateError={state.feedback.locate}
        readiness={state.readiness}
        onOpenReadiness={() => state.setReadinessOpen(true)}
        subtitle={state.subtitle}
        activeTab={state.activeTab}
        dirtyTabs={state.dirtyTabs.all}
        tabBadge={state.tabBadge}
        readOnly={state.readOnly}
        anyBusy={state.anyBusy}
        actions={state.topActions}
        hasUnsavedDraftChanges={state.hasUnsavedDraftChanges}
        draftChangeCount={state.dirtyTabs.draft.size}
        showPreview={Boolean(entry.project.visibility === "public" && entry.project.publishedVersionId)}
        onBack={onBack}
        onPreview={onPreview}
        onSave={() => void state.save()}
        onNewVersion={onNewVersion}
        onCreateFirstVersion={() => void state.actions.createFirstVersion()}
        onSubmit={state.actions.submit}
        onSelectTab={state.selectTab}
        contentGroupBadge={state.contentGroupBadge}
        hasPublished={Boolean(entry.project.publishedVersionId)}
      />

      <div className="mx-auto grid w-full max-w-[1220px] grid-cols-1 items-start gap-4 pb-12 pt-3 lg:gap-8 lg:pt-6 lg:grid-cols-[218px_minmax(0,1fr)]">
        <EditorSidebar
          activeTab={state.activeTab}
          dirtyTabs={state.dirtyTabs.all}
          tabBadge={state.tabBadge}
          contentGroupBadge={state.contentGroupBadge}
          publicStatusLabel={resolvePublicStatusLabel(entry.project)}
          isPublicLive={Boolean(entry.project.publishedVersionId && entry.project.visibility === "public")}
          draftVersionLabel={state.draftVersionLabel}
          onSelectTab={state.selectTab}
        />
        <div
          ref={state.feedback.root}
          className="flex min-w-0 flex-col gap-4 pb-20 lg:gap-5 lg:border-l lg:border-border/60 lg:pl-8 lg:pb-12"
        >
          {!canAuthor ? <AuthorGuildNotice communityInviteUrl={communityInviteUrl} /> : null}
          <ProjectStatusBanner
            entry={entry}
            busy={state.anyBusy}
            canAuthor={canAuthor}
            visibilityStale={visibilityRecovery.stale}
            onPublish={() => {
              state.setActiveTab("manage");
              state.setVisibilityOpen(true);
            }}
            onOpenArchiveManage={openArchiveManage}
            onWithdrawAndEdit={onWithdrawAndEdit}
            onWithdrawOnly={onWithdrawOnly}
          />
          {state.topActions.kind === "draft" && state.readiness && !state.recovery ? (
            <EditorDraftGuidance
              readiness={state.readiness}
              activeTab={state.activeTab}
              busy={state.anyBusy}
              onAction={handleReadinessAction}
              onOpenReadiness={() => state.setReadinessOpen(true)}
            />
          ) : null}
          {entry.project.publishedVersionId &&
          state.dirtyTabs.draft.size > 0 &&
          state.activeTab !== "gallery" &&
          state.activeTab !== "manage" ? (
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted">
              <span className="flex shrink-0 items-center gap-1.5 font-medium text-warning">
                <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />
                本次未保存
              </span>
              <span>
                {DRAFT_TABS.filter((tab) => state.dirtyTabs.draft.has(tab.id))
                  .map((tab) => tab.label)
                  .join("、")}
              </span>
            </div>
          ) : null}
          <EditorTabContent state={state} inputs={props} />
        </div>
      </div>

      <EditorOverlays state={state} inputs={props} onReadinessAction={handleReadinessAction} />
    </div>
  );
}

function EditorOverlays({
  state,
  inputs,
  onReadinessAction,
}: {
  state: ProjectEditorState;
  inputs: ProjectEditorProps;
  onReadinessAction: (action: ReadinessAction) => void;
}) {
  const { canAuthor = true, entry, visibilityRecovery } = inputs;
  const { actions, assets, feedback, form, issueFocus, selectTab } = state;

  return (
    <>
      {state.recovery ? (
        <RecoveryFooter recovery={state.recovery} writing={state.writing} retryAllowed={canAuthor && !state.readOnly} />
      ) : canAuthor ? (
        <>
          {state.readiness ? (
            <SubmissionReadinessDialog
              open={state.readinessOpen}
              readiness={state.readiness}
              busy={state.anyBusy}
              onAction={onReadinessAction}
              onRefreshCheck={() => state.refreshCheck()}
              onOpenSubmit={actions.submit}
              onClose={() => state.setReadinessOpen(false)}
            />
          ) : null}
          <ProjectSubmissionReview
            isFirstPublication={!entry.project.publishedVersionId}
            check={state.check}
            readiness={state.readiness}
            busy={state.anyBusy}
            metadataDirty={state.metadataDirty}
            metadataInvalid={state.metadataInvalid}
            metadataIssue={state.metadataIssue}
            metadataError={feedback.first}
            onLocate={feedback.locate}
            projectTypeMissing={!form.projectType}
            inventory={state.inventory}
            projectTitle={form.title}
            versionLabel={form.versionLabel}
            checking={state.checkingFiles || state.checkPending}
            pendingCover={Boolean(state.cover.pending)}
            pendingGallery={state.galleryPending}
            pendingFileLabels={state.pendingFileLabels}
            pendingEntryCounts={{
              worldbook: assets.worldbook && !assets.worldbookUploaded ? assets.worldbook.entries.length : undefined,
              regex:
                assets.regexAssets.length && !assets.regexUploaded
                  ? assets.regexAssets.reduce((n, a) => n + a.entries.length, 0)
                  : undefined,
              start: assets.startAsset && !assets.startUploaded ? assets.startAsset.entries.length : undefined,
            }}
            fileError={Boolean(assets.worldbookError || assets.regexError || assets.startError)}
            frozen={state.readOnly}
            hasWorkingVersion={Boolean(state.workingVersionId)}
            replacementWarning={state.confirm ? replacementWarning(entry, form.versionLabel) : null}
            confirm={state.confirm}
            onJumpToMetadataIssue={issueFocus.jumpToMetadataIssue}
            onJumpToFiles={() => onReadinessAction("files")}
            onJumpToCheck={() => issueFocus.focusTabField("check", "editor-sec-check")}
            onJumpToVariables={() => issueFocus.focusTabField("advanced", "editor-sec-variables")}
            onJumpToVisuals={() => selectTab("gallery")}
            onConfirm={() => void actions.sendSubmission()}
            onCancel={() => state.setConfirm(false)}
          />
        </>
      ) : null}

      <EditorWithdrawalDialog
        open={state.pendingWithdraw !== null}
        busy={state.busy}
        onReload={visibilityRecovery.reload}
        onConfirm={actions.confirmWithdrawSubmission}
        onCancel={() => state.setPendingWithdraw(null)}
      />
    </>
  );
}

function EditorWithdrawalDialog(props: {
  open: boolean;
  busy: boolean;
  onReload: () => Promise<boolean>;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) {
  return (
    <WithdrawalDialog
      {...props}
      title="撤回审核提交"
      description="确定撤回本次提交吗？撤回后该版本不会发布，线上已发布版本保持不变。"
      confirmLabel="确认撤回"
    />
  );
}
