import type { CoverCrop } from "@workshop/contracts";
import { hasOwn } from "@workshop/domain";
import type { Dispatch, SetStateAction } from "react";
import { type AuthorProject, api, formatUserError, getSessionGeneration } from "../../../api";
import { authorTokenEstimateToForm, metadataPayload, type ProjectForm } from "../projectMetadata";
import {
  type DraftCommand,
  type EditorRefresh,
  noteWrite,
  outcomeUnknown,
  type Recovery,
  recoverDraftWrite,
} from "./draftWrite";
import { mergedRegexUpload } from "./preview";
import { coverAssetUrl, type useCoverWrites } from "./useCoverWrites";
import type { useDraftAssetSelection } from "./useDraftAssetSelection";
import type { usePendingCover } from "./usePendingImage";

export type DraftAssetKind = "worldbook" | "regex" | "start";

export interface DraftFlushContext {
  entry: AuthorProject;
  form: ProjectForm;
  saved: ProjectForm;
  coverUrl: string | null;
  savedEstimateForm: ProjectForm["authorTokenEstimate"];
  metadataDirty: boolean;
  worldbookEstimateDirty: boolean;
  cover: ReturnType<typeof usePendingCover>;
  assets: ReturnType<typeof useDraftAssetSelection>;
  uploadCoverFile: ReturnType<typeof useCoverWrites>["upload"];
  onCoverUploaded: (file: File, key: string, crop: CoverCrop) => void;
  setRowVersion: Dispatch<SetStateAction<number>>;
  setSavedForm: Dispatch<SetStateAction<string>>;
  onWorldbookEstimate: (estimate: Exclude<AuthorProject["authorTokenEstimate"], undefined>) => void;
}

export interface DraftFlushResult {
  rowVersion: number;
  savedCover: boolean;
  savedMetadata: boolean;
  savedWorldbook: boolean;
  savedRegex: boolean;
  savedStart: boolean;
  tokenNotice?: string;
}

export function unmatchedTokenNotice(receipt: { rowVersion: number; unmatchedTokenEntries?: number }): string {
  const count = receipt.unmatchedTokenEntries;
  return count ? `有 ${count} 条 Token 标注未匹配到唯一的世界书条目，未保存这些标注。` : "";
}

export function readbackTokenNotice(
  kind: DraftCommand["kind"],
  previous: ProjectForm["authorTokenEstimate"],
  confirmed: Pick<AuthorProject, "authorTokenEstimate">,
): string {
  const keys = Object.keys(previous.entries);
  if (kind !== "worldbook" || keys.length === 0) return "";
  if (confirmed.authorTokenEstimate === undefined) return "未能核对逐条 Token 标注，请查看当前草稿的逐条标注。";
  const entries = confirmed.authorTokenEstimate?.entries ?? {};
  return keys.some((key) => !hasOwn(entries, key)) ? "有些逐条 Token 标注未保留，请检查当前草稿的逐条标注。" : "";
}

export function hasPendingDraftFiles(options: Pick<DraftFlushContext, "cover" | "assets">): boolean {
  const { cover, assets } = options;
  return (
    Boolean(cover.pending) ||
    Boolean(assets.worldbook && !assets.worldbookUploaded) ||
    Boolean(assets.regexAssets.length > 0 && !assets.regexUploaded) ||
    Boolean(assets.startAsset && !assets.startUploaded)
  );
}

export function hasPendingDraftChanges(
  options: Pick<DraftFlushContext, "cover" | "metadataDirty" | "assets">,
): boolean {
  return options.metadataDirty || hasPendingDraftFiles(options);
}

function pendingAssetQueue(
  assets: ReturnType<typeof useDraftAssetSelection>,
): Array<{ kind: DraftAssetKind; file: File }> {
  const queue: Array<{ kind: DraftAssetKind; file: File }> = [];
  if (assets.worldbook && !assets.worldbookUploaded) {
    queue.push({ kind: "worldbook", file: assets.worldbook.file });
  }
  if (assets.regexAssets.length > 0 && !assets.regexUploaded) {
    const merged = mergedRegexUpload(assets.regexAssets);
    if (merged) queue.push({ kind: "regex", file: merged });
  }
  if (assets.startAsset && !assets.startUploaded) {
    queue.push({ kind: "start", file: assets.startAsset.file });
  }
  return queue;
}

export type DraftFlushOperation = DraftFlushContext & {
  setBusy: (busy: boolean) => void;
  setRecovery: (next: Recovery | null) => void;
  onRefresh: (change?: EditorRefresh) => Promise<void>;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
};

export function captureDraftFlushScope(assets: DraftFlushContext["assets"]) {
  const session = getSessionGeneration();
  const generation = assets.assetGeneration.current;
  return {
    session,
    selectionVer: assets.selectionVersion.current,
    isCurrent: () => session === getSessionGeneration() && generation === assets.assetGeneration.current,
  };
}

export function markDraftUpload(
  options: Pick<DraftFlushContext, "assets" | "onWorldbookEstimate">,
  selection: number,
  kind: DraftAssetKind,
  estimate: AuthorProject["authorTokenEstimate"],
  tokenNotice: string,
) {
  const { assets, onWorldbookEstimate } = options;
  if (selection !== assets.selectionVersion.current) return;
  if (kind === "worldbook") {
    assets.setWorldbookUploaded(true);
    if (estimate !== undefined) onWorldbookEstimate(estimate);
    assets.setSubmitNotice(tokenNotice || null);
  } else if (kind === "regex") assets.setRegexUploaded(true);
  else assets.setStartUploaded(true);
}

/**
 * Shared ordered write/recovery path for Save Draft and Save Before Submit.
 * The caller decides UI and the next command only after the confirmed partial or full flush.
 */
export async function runRecoverableDraftFlush(
  operation: DraftFlushOperation,
  scope: ReturnType<typeof captureDraftFlushScope>,
  target: { versionId: string; rowVersion: number; forked: boolean },
  {
    patchMetadataWhenIdle,
    reject,
    onComplete,
    onNoResult,
  }: {
    patchMetadataWhenIdle?: boolean;
    reject: (cause: unknown) => boolean;
    onComplete: (result: DraftFlushResult, finalReadback: AuthorProject | undefined) => Promise<void>;
    onNoResult?: () => void;
  },
): Promise<boolean> {
  const { entry, assets, form, cover, onRefresh, onError, setRowVersion, setSavedForm } = operation;
  const { selectionVer, isCurrent } = scope;
  const { versionId } = target;
  const id = entry.project.id;
  const result: DraftFlushResult = {
    rowVersion: target.rowVersion,
    savedCover: false,
    savedMetadata: false,
    savedWorldbook: false,
    savedRegex: false,
    savedStart: false,
  };
  let saved = operation.saved;
  let coverUrl = operation.coverUrl;
  let effective = form;

  function advance(rowVersion: number) {
    result.rowVersion = rowVersion;
    setRowVersion((current) => Math.max(current, rowVersion));
  }

  function failed(error: unknown) {
    if (!isCurrent()) return false;
    if (!reject(error)) onError(formatUserError(error));
    if (outcomeUnknown(error)) {
      noteWrite(id, result.rowVersion);
      void onRefresh().catch(() => undefined);
    } else if (target.forked || result.rowVersion > target.rowVersion) {
      void onRefresh().catch(() => {
        noteWrite(id, Math.max(0, result.rowVersion - 1));
      });
    }
    return false;
  }

  async function saveCover() {
    const pending = cover.pending;
    if (!pending) return true;
    const receipt = await operation.uploadCoverFile(id, versionId, result.rowVersion, pending.file, cover.crop);
    if (!isCurrent()) return false;
    advance(receipt.rowVersion);
    if (!cover.isCurrent()) {
      onNoResult?.();
      return false;
    }
    const crop = receipt.coverCrop;
    if (!crop) throw new Error("封面构图未返回，请重试。");
    operation.onCoverUploaded(pending.file, receipt.r2Key, crop);
    cover.clear();
    result.savedCover = true;
    coverUrl = coverAssetUrl(receipt.r2Key);
    const fields = {
      coverPositionX: String(crop.coverPositionX),
      coverPositionY: String(crop.coverPositionY),
      coverZoom: String(crop.coverZoom),
    };
    effective = { ...form, ...fields };
    saved = { ...saved, ...fields };
    return true;
  }

  async function saveMetadata() {
    if (!operation.metadataDirty && !(patchMetadataWhenIdle && !hasPendingDraftFiles(operation))) return true;
    const patch =
      assets.worldbook && !assets.worldbookUploaded && operation.worldbookEstimateDirty
        ? { ...effective, authorTokenEstimate: operation.savedEstimateForm }
        : effective;
    const before = result.rowVersion;
    function apply(rowVersion: number) {
      advance(rowVersion);
      setSavedForm(JSON.stringify(patch));
      saved = patch;
      result.savedMetadata = true;
    }
    try {
      const receipt = await api.patchProject(id, before, metadataPayload(patch));
      if (!isCurrent()) return false;
      if (receipt.rowVersion !== before + 1) throw new Error();
      apply(receipt.rowVersion);
      return true;
    } catch (error) {
      if (!isCurrent()) return false;
      if (!outcomeUnknown(error)) throw error;
      recoverDraftWrite(operation, scope, {
        command: { kind: "metadata" },
        versionId,
        before,
        saved: patch,
        coverUrl,
        onConfirmed: async (draft) => {
          apply(draft.rowVersion);
          await onRefresh({ confirmed: draft });
          if (isCurrent()) operation.onNotice("已核对草稿资料，服务器已保存。其余修改和送审请确认后再继续。");
        },
      });
      return false;
    }
  }

  // Hold one ordered selection. A verified or retried upload resumes at the
  // next file, never at the beginning of the save or submit workflow.
  const queue = pendingAssetQueue(assets);
  async function saveFiles(index: number, readback?: AuthorProject): Promise<boolean> {
    try {
      const command = queue[index];
      if (!command) {
        await onComplete(result, readback);
        return true;
      }
      const { kind, file } = command;
      const before = result.rowVersion;
      async function upload() {
        const receipt = await api.uploadFile(id, versionId, before, kind, file);
        if (!receipt || receipt.rowVersion !== before + 1) throw new Error();
        return receipt;
      }
      function apply(
        receipt: Pick<AuthorProject, "rowVersion" | "authorTokenEstimate"> & { unmatchedTokenEntries?: number },
        recovered = false,
      ) {
        advance(receipt.rowVersion);
        const notice =
          unmatchedTokenNotice(receipt) ||
          (recovered ? readbackTokenNotice(kind, saved.authorTokenEstimate, receipt) : "");
        markDraftUpload(operation, selectionVer, kind, receipt.authorTokenEstimate, notice);
        if (kind === "worldbook") {
          result.savedWorldbook = true;
          if (notice) result.tokenNotice = notice;
          if (receipt.authorTokenEstimate !== undefined)
            saved = { ...saved, authorTokenEstimate: authorTokenEstimateToForm(receipt.authorTokenEstimate) };
        } else if (kind === "regex") result.savedRegex = true;
        else result.savedStart = true;
      }

      let receipt: Awaited<ReturnType<typeof upload>>;
      try {
        receipt = await upload();
      } catch (error) {
        if (!isCurrent()) return false;
        if (!outcomeUnknown(error)) throw error;
        recoverDraftWrite(operation, scope, {
          command,
          versionId,
          before,
          saved,
          coverUrl,
          retry: async () => {
            const retried = await upload();
            if (!isCurrent()) return;
            operation.setRecovery(null);
            apply(retried, true);
            await saveFiles(index + 1);
          },
          onConfirmed: async (draft) => {
            apply(draft, true);
            await onRefresh({ confirmed: draft });
            if (isCurrent()) await saveFiles(index + 1, draft);
          },
        });
        return false;
      }
      if (!isCurrent()) return false;
      apply(receipt);
      return saveFiles(index + 1);
    } catch (error) {
      return failed(error);
    }
  }

  try {
    if (cover.pending && !(await saveCover())) return false;
    if (!isCurrent() || !(await saveMetadata()) || !isCurrent()) return false;
    return saveFiles(0);
  } catch (error) {
    return failed(error);
  }
}
