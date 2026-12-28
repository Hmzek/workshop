import type { CoverCrop } from "@workshop/contracts";
import { CONTENT_CARRIER_LABELS } from "@workshop/domain";
import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  type AuthorCollection,
  type AuthorProject,
  api,
  type ReportRequiredError,
  type UserFacingError,
} from "../../../api";
import { useReportDirtyState } from "../../../hooks/useReportDirtyState";
import { findEditorMetadataIssue, type ProjectForm, projectForm } from "../projectMetadata";
import { hasPendingDraftChanges } from "./draftFlush";
import { confirmedDraftVersion, type EditorRefresh, type Recovery, subscribeDraftWrites } from "./draftWrite";
import type { EditorTabId, EditorWriteState } from "./editorState";
import {
  editorActions,
  formatVersionBadge,
  hasAdvancedContent,
  resolveEditorCrop,
  resolveEditorDirtyState,
  resolveEditorLockContext,
  resolveEditorStatus,
  resolveEditorSubtitle,
  resolveReadOnlyReason,
  resolveRefreshReason,
  resolveTabBadge,
} from "./editorState";
import type { VisibilityRecovery } from "./ProjectDangerZone";
import { evaluateSubmissionReadiness } from "./submissionReadiness";
import { type useCoverWrites, useEditorCoverWrite } from "./useCoverWrites";
import { useDraftAssetSelection } from "./useDraftAssetSelection";
import { useDraftChecks } from "./useDraftChecks";
import { useDraftCoverRecovery } from "./useDraftCoverRecovery";
import { useDraftMetadataActions } from "./useDraftMetadataActions";
import { type RecordWithdrawal, useDraftSubmissionActions } from "./useDraftSubmissionActions";
import { beforeLocateEditorField, useEditorNavigation } from "./useEditorNavigation";
import {
  applyUploadedCover,
  applyWorldbookEstimate,
  readSavedMetadata,
  useDraftConfirmation,
  useEditorProjectSync,
  useInvalidateAssetsOnClose,
  useRowConfirmation,
  useWorldbookTokenPreview,
} from "./useEditorSync";
import { useLazyVersionFork } from "./useLazyVersionFork";
import { usePendingCover } from "./usePendingImage";
import { usePublishedBaseline } from "./usePublishedBaseline";
import { type SavedEntries, useSavedEntries } from "./useSavedEntries";
import { useSavedImage } from "./useSavedImage";
import { useSubmissionHistory } from "./useSubmissionHistory";

export interface ProjectEditorProps {
  accountIsCurrent: () => boolean;
  canAuthor?: boolean;
  communityInviteUrl?: string | null;
  entry: AuthorProject;
  projectMissing: boolean;
  initialTab?: EditorTabId;
  initialTabNonce?: number;
  badges?: ReactNode;
  collections?: AuthorCollection[];
  collectionsError?: UserFacingError | null;
  refreshing?: boolean;
  onBack: () => void;
  onPreview?: (opener: HTMLElement) => void;
  onWithdrawn: RecordWithdrawal;
  visibilityRecovery: VisibilityRecovery;
  confirmNewVersion?: () => Promise<boolean>;
  onRefresh: (change?: EditorRefresh) => Promise<void>;
  uploadCoverFile: ReturnType<typeof useCoverWrites>["upload"];
  checkCover: boolean;
  onReloadMemberships: () => Promise<void>;
  onError: ReportRequiredError;
  onNotice: (message: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}

/** Transient authoring presentations do not own the editable draft or write receipts. */
function useEditorInteractions(rowVersion: number, { entry, onNotice }: ProjectEditorProps) {
  const [visibilityOpen, setVisibilityOpen] = useRowConfirmation(rowVersion, entry, onNotice);
  const [dangerOpen, setDangerOpen] = useState(false);
  const [confirm, setConfirm] = useRowConfirmation(rowVersion, entry, onNotice);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [membershipDirty, setMembershipDirty] = useState(false);
  const [galleryPending, setGalleryPending] = useState(false);
  return {
    visibilityOpen,
    setVisibilityOpen,
    dangerOpen,
    setDangerOpen,
    confirm,
    setConfirm,
    readinessOpen,
    setReadinessOpen,
    membershipDirty,
    setMembershipDirty,
    galleryPending,
    setGalleryPending,
  };
}

function buildEditorPresentation(input: {
  activeTab: EditorTabId;
  lock: ReturnType<typeof resolveEditorLockContext>;
  readOnly: boolean;
  allowNewVersion: boolean;
  offerFork: boolean;
  workingVersionId: string | null;
  form: ProjectForm;
  writeState: EditorWriteState;
  checkingFiles: boolean;
  recovering: boolean;
  verifyingCover: boolean;
  outdated: boolean;
  metadataDirty: boolean;
  metadataInvalid: boolean;
  metadataError: string | null;
  metadataIssue: ReturnType<typeof findEditorMetadataIssue>;
  dirtyTabs: ReturnType<typeof resolveEditorDirtyState>["dirtyTabs"];
  inventory: SavedEntries;
  assets: ReturnType<typeof useDraftAssetSelection>;
  coverPending: boolean;
  galleryPending: boolean;
  pendingFileLabels: readonly string[];
  check: ReturnType<typeof useDraftChecks>["check"];
  checkPending: boolean;
  remoteCheckerEnabled: boolean;
  baseline: ReturnType<typeof usePublishedBaseline>;
}) {
  const advancedFilled = hasAdvancedContent(input.form);
  const draftVersionLabel = formatVersionBadge(input.form.versionLabel, input.workingVersionId ? "编辑中" : "未建版本");
  const readiness =
    !input.readOnly && input.workingVersionId
      ? evaluateSubmissionReadiness({
          hasWorkingVersion: true,
          frozen: input.readOnly,
          checkingFiles: input.checkingFiles || input.checkPending,
          inventoryLoading: input.inventory.loading,
          inventoryError: input.inventory.error,
          inventoryProvenance: input.inventory.provenance,
          savedEntryCount: input.inventory.entries.length,
          pendingFileLabels: input.pendingFileLabels,
          fileError: Boolean(input.assets.worldbookError || input.assets.regexError || input.assets.startError),
          pendingCover: input.coverPending,
          pendingGallery: input.galleryPending,
          metadataDirty: input.metadataDirty,
          metadataInvalid: input.metadataInvalid,
          metadataError: input.metadataError,
          metadataIssue: input.metadataIssue,
          form: input.form,
          check: input.check,
          remoteCheckerEnabled: input.remoteCheckerEnabled,
          baselineLoading: input.baseline.loading,
          baselineError: input.baseline.error,
          baselineExemption: input.baseline.exemption,
        })
      : null;
  return {
    draftVersionLabel,
    readiness,
    topActions: editorActions({
      lock: input.lock,
      readOnly: input.readOnly,
      allowNewVersion: input.allowNewVersion,
      offerFork: input.offerFork,
      workingVersionId: input.workingVersionId,
      hasProjectType: Boolean(input.form.projectType),
      busy: input.writeState.disabled,
      checkingFiles: input.checkingFiles,
      checkPending: input.checkPending,
      metadataInvalid: input.metadataInvalid,
    }),
    status: resolveEditorStatus({
      anyBusy: input.writeState.inFlight,
      recovering: input.recovering,
      verifyingCover: input.verifyingCover,
      outdated: input.outdated,
      readOnly: input.readOnly,
      lock: input.lock,
      metadataError: input.metadataError,
      metadataInvalid: input.metadataInvalid,
      draftDirtyCount: input.dirtyTabs.draft.size,
      livePending: input.dirtyTabs.livePending,
    }),
    subtitle: resolveEditorSubtitle({ activeTab: input.activeTab, lock: input.lock, draftVersionLabel }),
    tabBadge: (id: EditorTabId) =>
      resolveTabBadge(id, input.inventory.loading, input.inventory.entries.length, advancedFilled, input.check),
  };
}

function useEditorChecksAndBaseline(
  entry: AuthorProject,
  ctx: { workingVersionId: string | null; rowVersion: number; readOnly: boolean; syncing?: boolean },
  assets: ReturnType<typeof useDraftAssetSelection>,
  inventory: SavedEntries,
  form: ProjectForm,
) {
  const { check, variablePreview } = useDraftChecks(entry, ctx, assets, inventory, form.variableUsage);
  const checkPending = variablePreview?.status === "loading";
  const publishedBaseline = inventory.publishedBaseline ?? entry.publishedBaseline ?? null;
  const remoteCheckerEnabled =
    inventory.provenance === "confirmed" ? inventory.remoteCheckerEnabled : Boolean(entry.remoteCheckerEnabled);
  const baseline = usePublishedBaseline({
    projectId: entry.project.id,
    workingVersionId: ctx.workingVersionId,
    readOnly: ctx.readOnly,
    publishedBaseline,
    remoteCheckerEnabled,
    form,
    check: checkPending ? null : check,
    hasPendingContentFiles: assets.pendingKinds.length > 0,
    pendingRegex: assets.pending.regex,
  });
  const refreshCheck = () => {
    inventory.refresh();
    baseline.retry();
  };
  return {
    check,
    variablePreview,
    checkPending,
    remoteCheckerEnabled,
    baseline,
    refreshCheck,
  };
}

function useCloseReadinessWhenLocked(locked: boolean, setReadinessOpen: (open: boolean) => void) {
  useEffect(() => {
    if (locked) setReadinessOpen(false);
  }, [locked, setReadinessOpen]);
}

function useEditorWrites(entry: AuthorProject) {
  const [writing, setBusy] = useState(false);
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const [rowVersion, setRowVersion] = useState(entry.rowVersion);
  const pending = writing || Boolean(recovery);
  // Reopening can read the old version before a previous editor's request
  // commits. Its receipt cannot replace this form or give it a newer lock.
  const staleWrite = useSyncExternalStore(
    subscribeDraftWrites,
    () => confirmedDraftVersion(entry.project.id) > Math.max(rowVersion, entry.rowVersion),
  );
  return { writing, setBusy, recovery, setRecovery, rowVersion, setRowVersion, pending, staleWrite };
}

export function useProjectEditorState(props: ProjectEditorProps) {
  const { canAuthor = true, entry, onRefresh, onError, onNotice, onDirtyChange } = props;
  const navigation = useEditorNavigation(props.initialTab, props.initialTabNonce);
  const { activeTab, setActiveTab, issueFocus } = navigation;
  const [form, setForm] = useState<ProjectForm>(() => projectForm(entry.project, entry));
  const [savedForm, setSavedForm] = useState(() => JSON.stringify(projectForm(entry.project, entry)));
  const [workingVersionId, setWorkingVersionId] = useState(entry.workingVersionId);
  const [coverSource, setCoverSource] = useState<{ url: string | null; file?: File }>({ url: entry.project.coverUrl });
  const { writing, setBusy, recovery, setRecovery, rowVersion, setRowVersion, pending, staleWrite } =
    useEditorWrites(entry);
  const interactions = useEditorInteractions(rowVersion, props);
  const [submittedVersionId, setSubmittedVersionId] = useState<string | null>(null);
  const cover = usePendingCover();
  const { verifyingCover, confirmCover, uploadCoverFile } = useEditorCoverWrite(props);
  const clearCover = cover.clear;
  const archived = Boolean(entry.project.archivedAt);
  const access = useLazyVersionFork({
    entry,
    workingVersionId,
    rowVersion,
    archived,
    canAuthor,
    submittedVersionId,
    setWorkingVersionId,
    setRowVersion,
  });
  const history = useSubmissionHistory(entry, onRefresh, props.refreshing);
  const { ensureEditableVersion } = access;
  const refreshReason = resolveRefreshReason(props.projectMissing, history.reviewOutdated);
  const readOnly = access.readOnly || !!refreshReason;
  const lock = resolveEditorLockContext(entry, workingVersionId, access, canAuthor);
  const assets = useDraftAssetSelection(readOnly || pending || staleWrite, onNotice, entry.project.id);
  const { reset: resetAssets, parsingAssets, assetGeneration } = assets;
  const coverUrl = useSavedImage(coverSource, api.authorCover);
  const inventory = useSavedEntries(entry.project.id, workingVersionId, rowVersion, !readOnly);
  const { liveWorldbookEntries, liveTokenEstimate } = useWorldbookTokenPreview(
    assets.pending.worldbook?.raw,
    inventory.rawAssets.worldbook,
    inventory.verifiedFiles?.worldbook,
    readOnly && workingVersionId === entry.workingVersionId ? entry.tokenEstimate : null,
  );
  const metadataDirty = JSON.stringify(form) !== savedForm;
  const hasUnsavedDraftChanges = hasPendingDraftChanges({ metadataDirty, cover, assets });
  const offerFork = access.lazyForkEligible && !readOnly && !hasUnsavedDraftChanges;
  const { savedFormObj, savedEstimateForm, previousEstimate } = useMemo(
    () => readSavedMetadata(savedForm),
    [savedForm],
  );
  const { check, variablePreview, checkPending, remoteCheckerEnabled, baseline, refreshCheck } =
    useEditorChecksAndBaseline(
      entry,
      { workingVersionId, rowVersion, readOnly, syncing: writing },
      assets,
      inventory,
      form,
    );
  const metadataIssue = findEditorMetadataIssue(form, previousEstimate, liveWorldbookEntries);
  const pendingFileLabels = assets.pendingKinds.map((kind) => CONTENT_CARRIER_LABELS[kind]);
  const { dirty, dirtyTabs } = resolveEditorDirtyState({
    form,
    saved: savedFormObj,
    metadataDirty,
    parsingAssets,
    coverChecking: cover.checking,
    coverPending: Boolean(cover.pending),
    galleryPending: interactions.galleryPending,
    pendingFileLabels,
    membershipDirty: interactions.membershipDirty,
  });

  useReportDirtyState(dirty || interactions.membershipDirty || pending, onDirtyChange);
  const { openedCoverUrl, conflict, rejectCover, applyRecoveredCover } = useEditorProjectSync({
    busy: pending || staleWrite || verifyingCover,
    entry,
    workingVersionId,
    rowVersion,
    savedForm,
    draftDirty: hasUnsavedDraftChanges || cover.checking || parsingAssets > 0,
    verifyingCover,
    confirmedReplacement: access.confirmedReplacement,
    setRowVersion,
    resetAssets,
    discardSavedPreviews: assets.discardSavedPreviews,
    clearCover,
    setCoverSource,
    setForm,
    setSavedForm,
    setWorkingVersionId,
  });
  const outdated = staleWrite || conflict;
  const blocked = pending || outdated || !!refreshReason;
  const writeDisabled = blocked || verifyingCover;
  useCloseReadinessWhenLocked(readOnly || !workingVersionId || Boolean(recovery), interactions.setReadinessOpen);
  useInvalidateAssetsOnClose(assetGeneration);

  const onCoverUploaded = (file: File, key: string, crop: CoverCrop) =>
    applyUploadedCover({ file, key, crop, openedCoverUrl, setCoverSource, setForm, setSavedForm });
  const worldbookEstimateDirty =
    metadataDirty && JSON.stringify(form.authorTokenEstimate) !== JSON.stringify(savedEstimateForm);
  const draftWrite = {
    accountIsCurrent: props.accountIsCurrent,
    entry,
    form,
    saved: savedFormObj,
    verifiedFiles: inventory.verifiedFiles,
    coverUrl: openedCoverUrl.current,
    metadataDirty,
    savedEstimateForm,
    previousEstimate,
    worldbookEstimateDirty,
    onWorldbookEstimate: (estimate: Exclude<AuthorProject["authorTokenEstimate"], undefined>) =>
      applyWorldbookEstimate(estimate, form.authorTokenEstimate, setForm, setSavedForm),
    workingVersionId,
    busy: writeDisabled,
    readOnly,
    setBusy,
    rowVersion,
    setRowVersion,
    setSavedForm,
    setRecovery,
    cover,
    assets,
    uploadCoverFile,
    onCoverUploaded,
    onRefresh,
    onNotice,
    onError,
  };
  const confirmDraft = useDraftConfirmation({ ...draftWrite, busy: blocked });
  const sharedDraftWrite = {
    ...draftWrite,
    confirmDraft,
    ensureEditableVersion: (manual = false) => ensureEditableVersion(draftWrite, manual),
  };
  const { save, feedback } = useDraftMetadataActions({
    ...sharedDraftWrite,
    onBeforeLocate: (field) =>
      beforeLocateEditorField(field, activeTab, metadataIssue, setActiveTab, issueFocus.jumpToMetadataIssue),
  });
  const actions = useDraftSubmissionActions({
    ...sharedDraftWrite,
    offerFork,
    metadataFeedback: feedback,
    dirty,
    galleryPending: interactions.galleryPending,
    onEntryDeleted: access.acceptVersion,
    check,
    checkPending,
    submissions: history.submissions,
    refreshSubmissions: history.retrySubmissions,
    setSubmittedVersionId,
    setConfirm: interactions.setConfirm,
    onWithdrawn: props.onWithdrawn,
  });
  const coverBlocked = blocked || actions.bannerBusy;
  const readSavedCover = useDraftCoverRecovery({
    confirmDraft,
    projectId: entry.project.id,
    workingVersionId,
    rowVersion,
    form,
    savedForm,
    busy: coverBlocked || cover.checking,
    setBusy,
    pending: Boolean(cover.pending),
    openedCoverUrl: openedCoverUrl.current,
    pendingContent: assets.pendingKinds.length > 0 || parsingAssets > 0 || interactions.galleryPending,
    onConflict: rejectCover,
    currentGeneration: () => assetGeneration.current,
    apply: (fresh, fields) => {
      // A cover read can also observe a review or a first publication. Refresh
      // the project (including the danger zone) in the same update as the lock.
      void onRefresh({ confirmed: fresh });
      confirmCover();
      applyRecoveredCover(fresh, fields);
    },
    onNotice,
    onError,
  });
  const writeState = { inFlight: writing || actions.bannerBusy, disabled: writeDisabled || actions.bannerBusy };
  const checkingFiles = parsingAssets > 0 || cover.checking;
  const metadataInvalid = Boolean(feedback.first);
  const presentation = buildEditorPresentation({
    activeTab,
    lock,
    readOnly,
    allowNewVersion: Boolean(props.confirmNewVersion),
    offerFork,
    workingVersionId,
    form,
    writeState,
    checkingFiles,
    recovering: Boolean(recovery),
    verifyingCover,
    outdated: outdated && !writeState.inFlight,
    metadataDirty,
    metadataInvalid,
    metadataError: feedback.first,
    metadataIssue,
    dirtyTabs,
    inventory,
    assets,
    coverPending: Boolean(cover.pending),
    galleryPending: interactions.galleryPending,
    pendingFileLabels,
    check,
    checkPending,
    remoteCheckerEnabled,
    baseline,
  });
  return {
    ...navigation,
    form,
    setForm,
    workingVersionId,
    writing,
    writeState,
    setBusy,
    recovery,
    ...interactions,
    cover,
    coverBlocked,
    coverUrl,
    crop: resolveEditorCrop(cover, form),
    archived,
    readOnly,
    refreshReason,
    readOnlyReason: refreshReason ? `${refreshReason.title}，请先刷新项目。` : resolveReadOnlyReason(lock),
    assets,
    parsingAssets,
    rowVersion,
    setRowVersion,
    ...history,
    inventory,
    refreshCheck,
    check,
    liveWorldbookEntries,
    liveTokenEstimate,
    metadataDirty,
    previousEstimate,
    variablePreview,
    metadataIssue,
    pendingFileLabels,
    dirty,
    dirtyTabs,
    save,
    feedback,
    actions,
    readSavedCover,
    checkPending,
    metadataInvalid,
    checkingFiles,
    hasUnsavedDraftChanges,
    ...presentation,
  };
}
export type ProjectEditorState = ReturnType<typeof useProjectEditorState>;
