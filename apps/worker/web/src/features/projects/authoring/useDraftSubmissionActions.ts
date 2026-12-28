import { type Dispatch, type SetStateAction, useState } from "react";
import {
  type AuthorProject,
  type AuthorSubmission,
  api,
  formatUserError,
  getSessionGeneration,
  type ReportRequiredError,
} from "../../../api";
import { projectState } from "../projectList";
import { resolvedReview, verifyProjectWrite } from "../projectRefresh";
import {
  captureDraftFlushScope,
  type DraftFlushOperation,
  type DraftFlushResult,
  hasPendingDraftChanges,
  markDraftUpload,
  readbackTokenNotice,
  runRecoverableDraftFlush,
  unmatchedTokenNotice,
} from "./draftFlush";
import { type DraftCommand, readDraft, runCommand, sendDraftWrite } from "./draftWrite";
import type { EditorWriteState } from "./editorState";
import { type EditableVersionTarget, type VersionOrigin, withdrawalNotice } from "./lazyVersionFork";
import { mergedRegexUpload } from "./preview";
import { regexUploadBlockReason } from "./regexSelection";
import type { ConfirmDraftAction } from "./useEditorSync";
import type { MetadataFeedback } from "./useMetadataFeedback";

export type WithdrawalAction = "history" | "only" | "reuse" | "create";
export type RecordWithdrawal = (projectId: string, receipt: Awaited<ReturnType<typeof api.withdrawSubmission>>) => void;

interface DraftSubmissionOptions extends DraftFlushOperation {
  confirmDraft: ConfirmDraftAction;
  begin: EditorWriteState["begin"];
  metadataFeedback: MetadataFeedback;
  previousEstimate: AuthorProject["authorTokenEstimate"];
  workingVersionId: string | null;
  rowVersion: number;
  busy: boolean;
  readOnly: boolean;
  offerFork: boolean;
  ensureEditableVersion: (origin?: VersionOrigin) => Promise<EditableVersionTarget | null>;
  dirty: boolean;
  onEntryDeleted: (versionId: string, rowVersion: number) => void;
  intent: Extract<DraftCommand, { kind: "submit" }> | null;
  checkPending?: boolean;
  submissions: readonly AuthorSubmission[];
  refreshSubmissions: () => void;
  setSubmittedVersionId: Dispatch<SetStateAction<string | null>>;
  setConfirm: (open: boolean) => void;
  onWithdrawn: RecordWithdrawal;
  onError: ReportRequiredError;
}

// The upload, submit or recovery entry owns the busy state until the whole chain settles.
async function runDraftWrite(
  options: DraftSubmissionOptions,
  scope: ReturnType<typeof captureDraftFlushScope>,
  target: EditableVersionTarget,
  command: DraftCommand,
  success: string,
  flushed?: DraftFlushResult,
) {
  const { entry, onRefresh, onNotice, onError } = options;
  const { versionId } = target;
  const id = entry.project.id;
  const carriedNotice = flushed?.tokenNotice ?? "";
  try {
    await runCommand(options, scope, {
      command,
      versionId,
      before: flushed?.rowVersion ?? target.rowVersion,
      saved: options.saved,
      coverUrl: options.coverUrl,
      accept: async (result, verified) => {
        const submit = command.kind === "submit";
        const tokenNotice = verified
          ? readbackTokenNotice(command.kind, options.saved.authorTokenEstimate, verified)
          : unmatchedTokenNotice(result);
        // The submission record may be newer than this editor. Only a full
        // content refresh can adopt its lock in that case.
        if (!submit || !verified) options.setRowVersion((n) => Math.max(n, result.rowVersion));
        if (submit) {
          options.setSubmittedVersionId(versionId);
          options.refreshSubmissions();
        } else markDraftUpload(options, scope.selectionVer, command.kind, result.authorTokenEstimate, tokenNotice);
        if (verified) {
          await onRefresh({ confirmed: verified });
          if (scope.isCurrent())
            onNotice(
              (submit ? "已查到本版的送审记录，无需重复提交。" : "服务器已保存相同内容，无需重新上传。") +
                carriedNotice +
                tokenNotice,
            );
          return;
        }
        const written = success + carriedNotice + tokenNotice;
        onNotice(written);
        await onRefresh({ written, id, versionId, rowVersion: result.rowVersion, isCurrent: scope.isCurrent });
      },
    });
  } catch (reason) {
    if (!scope.isCurrent()) return;
    onError(formatUserError(reason) + carriedNotice);
    if (flushed || target.forked) void onRefresh().catch(() => undefined);
  }
}

function useDraftUploadActions(options: DraftSubmissionOptions) {
  const { entry, workingVersionId, setRowVersion, busy, setBusy, readOnly, ensureEditableVersion, dirty, cover } =
    options;
  const { assets, uploadCoverFile, onCoverUploaded, onRefresh, onNotice, onError } = options;
  const { worldbookEstimateDirty, onWorldbookEstimate, onEntryDeleted } = options;
  const [savingAsset, setSavingAsset] = useState<"worldbook" | "regex" | "start" | null>(null);

  async function runAssetUpload(command: Exclude<DraftCommand, { kind: "submit" }>, success: string): Promise<void> {
    if (!workingVersionId || busy || readOnly || assets.parsingAssets > 0) return;
    const scope = captureDraftFlushScope(options);
    setSavingAsset(command.kind);
    setBusy(true);
    try {
      const target = await ensureEditableVersion();
      if (!target || !scope.isCurrent()) return;
      await runDraftWrite(options, scope, target, command, target.forked ? `已创建新版本，${success}` : success);
    } catch (reason) {
      if (!scope.isCurrent()) return;
      if (!options.metadataFeedback.reject(reason)) onError(formatUserError(reason));
    } finally {
      if (scope.session === getSessionGeneration()) {
        setSavingAsset(null);
        setBusy(false);
      }
    }
  }

  async function deleteSavedEntry(kind: "worldbook" | "regex" | "start", key: string): Promise<void> {
    if (!workingVersionId || busy || readOnly || dirty) return;
    const { session, isCurrent } = captureDraftFlushScope(options);
    setBusy(true);
    let forked = false;
    try {
      const target = await ensureEditableVersion();
      if (!target || !isCurrent()) return;
      forked = target.forked;
      const result = await sendDraftWrite(entry.project.id, target.rowVersion, () =>
        api.deleteProjectEntry(entry.project.id, target.versionId, target.rowVersion, kind, key),
      );
      if (!isCurrent()) return;
      if (result.authorTokenEstimate !== undefined) onWorldbookEstimate(result.authorTokenEstimate);
      onEntryDeleted(result.versionId, result.rowVersion);
      assets.reset();
      const refreshGeneration = assets.assetGeneration.current;
      onNotice(
        forked ? "已创建新版本草稿并移除条目；提交审核通过后生效。" : "条目已从当前草稿移除；提交审核通过后生效。",
      );
      await onRefresh().catch((reason: unknown) => {
        if (refreshGeneration === assets.assetGeneration.current && session === getSessionGeneration()) {
          onError(`条目已移除，刷新失败：${formatUserError(reason)}`);
        }
      });
    } catch (reason) {
      if (forked && isCurrent()) void onRefresh().catch(() => undefined);
      throw reason;
    } finally {
      if (session === getSessionGeneration()) setBusy(false);
    }
  }

  async function upload(kind: "worldbook" | "regex" | "start") {
    const pending = assets.pending;
    if (kind === "regex") {
      const selected = pending.regex;
      const error = regexUploadBlockReason({ regexError: assets.slots.regex.error, hasPendingRegex: !!selected });
      if (error) return onError(error);
      if (!selected) return;
      const file = mergedRegexUpload(selected);
      if (file)
        await runAssetUpload(
          { kind, file },
          selected.length > 1
            ? `已合并 ${selected.length} 个正则文件并保存到当前草稿版本。`
            : "正则已保存到当前草稿版本。",
        );
      return;
    }
    const file = pending[kind]?.file;
    if (!file) return;
    if (kind === "worldbook" && worldbookEstimateDirty) {
      const ok = await options.confirmDraft({
        title: "放弃未保存的估算并上传世界书？",
        description: "保存新世界书后将以已保存的估算和新文件为准。",
        confirmLabel: "继续上传",
        tone: "danger",
        dedupeKey: "draft-upload-worldbook-estimate",
      });
      if (!ok) return;
    }
    await runAssetUpload(
      { kind, file },
      kind === "worldbook" ? "世界书已保存到当前草稿版本。" : "开局设定包已标准化并保存到当前草稿版本。",
    );
  }

  async function uploadCover(): Promise<void> {
    const pending = cover.pending;
    if (!pending || !workingVersionId || busy || readOnly) return;
    const { session, isCurrent } = captureDraftFlushScope(options);
    setBusy(true);
    let forked = false;
    try {
      const target = await ensureEditableVersion();
      if (!target || !isCurrent() || !cover.isCurrent()) return;
      forked = target.forked;
      const result = await uploadCoverFile(
        entry.project.id,
        target.versionId,
        target.rowVersion,
        pending.file,
        cover.crop,
      );
      if (!isCurrent() || !cover.isCurrent()) return;
      setRowVersion((current) => Math.max(current, result.rowVersion));
      if (!result.coverCrop) throw new Error("封面构图未返回，请重试。");
      onCoverUploaded(pending.file, result.r2Key, result.coverCrop);
      cover.clear();
      onNotice(forked ? "已创建新版本，封面和构图已保存。" : "封面和构图已保存。");
      await onRefresh().catch(() => undefined);
    } catch (reason) {
      if (isCurrent()) {
        onError(formatUserError(reason));
        if (forked) void onRefresh().catch(() => undefined);
      }
    } finally {
      if (session === getSessionGeneration()) setBusy(false);
    }
  }

  return {
    savingAsset,
    deleteSavedEntry: (...args: Parameters<typeof deleteSavedEntry>) => options.begin(() => deleteSavedEntry(...args)),
    upload: (kind: Parameters<typeof upload>[0]) => options.begin(() => upload(kind)),
    uploadCover: () => options.begin(uploadCover),
  };
}

export function useDraftSubmissionActions(options: DraftSubmissionOptions) {
  const uploads = useDraftUploadActions(options);
  const {
    entry,
    form,
    workingVersionId,
    rowVersion,
    setRowVersion,
    busy,
    setBusy,
    readOnly,
    ensureEditableVersion,
    worldbookEstimateDirty,
    cover,
    assets,
    intent,
    checkPending,
    refreshSubmissions,
    setConfirm,
    onWithdrawn,
    onRefresh,
    onNotice,
    onError,
  } = options;

  // A manual fork changes both the editable version and the review banner.
  // Do not unlock either from the old row if the follow-up read fails.
  async function openCreatedVersion(
    version: Awaited<ReturnType<typeof api.createVersion>>,
    notice: string,
    isCurrent: () => boolean,
  ) {
    const fresh = await readDraft(entry.project.id).catch(() => undefined);
    if (!isCurrent()) return;
    const status = verifyProjectWrite(fresh ? [fresh] : [], { id: entry.project.id, ...version });
    if (fresh && status === "confirmed") {
      options.setRecovery(null);
      await onRefresh({ confirmed: fresh });
      if (isCurrent()) onNotice(notice);
      return;
    }
    options.setRecovery({
      message:
        status === "superseded"
          ? "新版本已创建，项目又有更新。请返回「我的项目」重新打开核对。"
          : "新版本已创建，暂时无法读取该草稿。请核对新版本，无需重新创建。",
      verifyLabel: "核对新版本",
      resumeOnly: true,
      verify: async () => {
        if (!isCurrent()) return;
        setBusy(true);
        try {
          await openCreatedVersion(version, notice, isCurrent);
        } finally {
          if (isCurrent()) setBusy(false);
        }
      },
    });
  }

  async function createVersion(confirmNewVersion?: () => Promise<boolean>): Promise<void> {
    if (busy) return;
    const { session, isCurrent } = captureDraftFlushScope(options);
    if (workingVersionId && readOnly) {
      if (!confirmNewVersion || !(await options.confirmDraft(confirmNewVersion)) || !isCurrent()) return;
    } else {
      if (readOnly || !form.projectType || (workingVersionId && !options.offerFork)) return;
      if (assets.parsingAssets > 0 || cover.checking) return;
      if (options.metadataFeedback.first) return options.metadataFeedback.locate();
    }
    setBusy(true);
    try {
      const target = await ensureEditableVersion(readOnly ? "manual" : undefined);
      if (!target || !isCurrent()) return;
      const notice = workingVersionId
        ? "已创建新版本，现在可以修改资料与上传文件。"
        : "已创建新版本，现在可以上传文件。";
      await openCreatedVersion(target, notice, isCurrent);
    } catch (reason) {
      if (isCurrent() && !options.metadataFeedback.reject(reason)) onError(formatUserError(reason));
    } finally {
      if (session === getSessionGeneration()) setBusy(false);
    }
  }

  async function sendSubmission(): Promise<void> {
    if (busy || !intent) {
      setConfirm(false);
      return;
    }
    const scope = captureDraftFlushScope(options);
    if (assets.pending.worldbook && worldbookEstimateDirty) {
      const ok = await options.confirmDraft({
        title: "继续提交审核？",
        description: "保存新世界书后将以已保存的估算和新文件为准。",
        confirmLabel: "继续并提交",
        dedupeKey: "draft-submit-worldbook-estimate",
      });
      if (!ok || !scope.isCurrent()) return;
    }

    setConfirm(false);
    setBusy(true);
    try {
      const target = await ensureEditableVersion();
      if (!target || !scope.isCurrent()) return;
      const submit = (result?: DraftFlushResult) =>
        runDraftWrite(options, scope, target, intent, "已提交审核。", result);
      if (hasPendingDraftChanges(options)) {
        await runRecoverableDraftFlush(options, scope, target, {
          submitAfterSave: true,
          reject: options.metadataFeedback.reject,
          onComplete: submit,
        });
      } else {
        await submit();
      }
    } catch (reason) {
      if (!scope.isCurrent()) return;
      if (!options.metadataFeedback.reject(reason)) onError(formatUserError(reason));
    } finally {
      if (scope.session === getSessionGeneration()) setBusy(false);
    }
  }

  // The banner operates on saved data. Keep its controls disabled without
  // reporting a clean draft as dirty while a successor version is opening.
  const [bannerBusy, setBannerBusy] = useState(false);
  const [pendingWithdraw, setPendingWithdraw] = useState<{
    action: WithdrawalAction;
    submission: AuthorSubmission;
    rowVersion: number;
    workingVersionId: string | null;
    session: number;
  } | null>(null);

  function withdrawalExpired(submission: AuthorSubmission) {
    const first = options.submissions[0];
    const latest = entry.latestSubmission;
    const replaced = latest?.id !== submission.id || (first && first.id !== submission.id);
    if (!replaced && !resolvedReview(submission, latest) && !resolvedReview(submission, first)) return false;
    setPendingWithdraw(null);
    onNotice(replaced ? "提交记录已更新，请重新核对后再操作。" : "这次提交已处理，无需撤回。");
    return true;
  }

  function requestWithdrawal(intent: "edit" | "only" | "history", submission = entry.latestSubmission) {
    if (busy || bannerBusy || !submission || withdrawalExpired(submission)) return;
    const action = intent === "edit" ? (projectState(entry).draft ? "reuse" : "create") : intent;
    setPendingWithdraw({ action, submission, rowVersion, workingVersionId, session: getSessionGeneration() });
  }

  async function confirmWithdrawSubmission(): Promise<void> {
    if (!pendingWithdraw || busy || bannerBusy) return;
    const { action, submission } = pendingWithdraw;
    if (withdrawalExpired(submission)) return;
    const scope = captureDraftFlushScope(options);
    const { session, isCurrent } = scope;
    const id = entry.project.id;
    if (
      !isCurrent() ||
      pendingWithdraw.session !== session ||
      pendingWithdraw.rowVersion !== rowVersion ||
      pendingWithdraw.workingVersionId !== workingVersionId ||
      (action !== "history" && (entry.rowVersion !== rowVersion || entry.workingVersionId !== workingVersionId))
    ) {
      setPendingWithdraw(null);
      onNotice("项目状态已变化，请重新核对后再操作。");
      return;
    }
    const setWithdrawing = action === "history" ? setBusy : setBannerBusy;
    setWithdrawing(true);
    try {
      const result = await sendDraftWrite(id, rowVersion, async () => {
        const receipt = await api.withdrawSubmission(id, submission.id, rowVersion);
        if (receipt.submissionId !== submission.id || receipt.status !== "superseded" || !receipt.withdrawnAt)
          throw new Error();
        return receipt;
      });
      if (!isCurrent()) return;
      setRowVersion(result.rowVersion);
      setPendingWithdraw(null);
      onWithdrawn(id, result);
      if (action === "history") {
        refreshSubmissions();
        await onRefresh();
        if (isCurrent()) onNotice("提交已撤回，线上公开版本不受影响。");
        return;
      }
      if (action === "create") {
        const target = await ensureEditableVersion({ withdrawnAtRow: result.rowVersion });
        if (target && isCurrent()) await openCreatedVersion(target, withdrawalNotice, isCurrent);
        return;
      }
      onNotice(action === "reuse" ? "已撤回上次提交，可继续编辑现有草稿。" : "本次提交已撤回，线上公开版本不受影响。");
      await onRefresh();
    } finally {
      if (session === getSessionGeneration()) setWithdrawing(false);
    }
  }

  function submit(): void {
    if (busy || assets.parsingAssets > 0 || cover.checking || checkPending || !workingVersionId || readOnly) return;
    assets.setSubmitNotice(null);
    setConfirm(true);
  }

  return {
    ...uploads,
    createVersion: (confirm?: () => Promise<boolean>) => options.begin(() => createVersion(confirm)),
    sendSubmission: () => options.begin(sendSubmission),
    submit,
    requestWithdrawal,
    bannerBusy,
    pendingWithdraw,
    cancelWithdrawal: () => setPendingWithdraw(null),
    confirmWithdrawSubmission: () => options.begin(confirmWithdrawSubmission),
  };
}
