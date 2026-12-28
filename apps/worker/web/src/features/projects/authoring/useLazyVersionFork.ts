import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import { type AuthorProject, api } from "../../../api";
import { metadataPayload } from "../projectMetadata";
import { captureDraftFlushScope, type DraftFlushOperation } from "./draftFlush";
import { outcomeUnknown, recoverDraftWrite, sendDraftWrite } from "./draftWrite";
import {
  createLazyVersionForker,
  type EditableVersionTarget,
  type LazyVersionForker,
  resolveEditorVersionAccess,
} from "./lazyVersionFork";

export function useLazyVersionFork(input: {
  entry: AuthorProject;
  workingVersionId: string | null;
  rowVersion: number;
  archived: boolean;
  canAuthor: boolean;
  submittedVersionId: string | null;
  setWorkingVersionId: Dispatch<SetStateAction<string | null>>;
  setRowVersion: Dispatch<SetStateAction<number>>;
}) {
  const {
    entry,
    workingVersionId,
    rowVersion,
    archived,
    canAuthor,
    submittedVersionId,
    setWorkingVersionId,
    setRowVersion,
  } = input;
  const projectId = entry.project.id;
  const [confirmedReplacement, setConfirmedReplacement] = useState<string | null>(null);
  const access = resolveEditorVersionAccess({
    workingVersionId,
    publishedVersionId: entry.project.publishedVersionId ?? null,
    visibility: entry.project.visibility,
    archived,
    canAuthor,
    latestSubmission: entry.latestSubmission,
    submittedVersionId,
  });

  const forkerRef = useRef<LazyVersionForker | null>(null);
  useEffect(() => {
    void projectId;
    forkerRef.current?.reset();
  }, [projectId]);

  function acceptVersion(versionId: string, next: number) {
    setWorkingVersionId(versionId);
    setRowVersion((current) => Math.max(current, next));
  }

  async function ensureEditableVersion(
    operation: DraftFlushOperation,
    manual = false,
  ): Promise<EditableVersionTarget | null> {
    // An explicit new version is allowed during review. The frozen source
    // itself must remain read-only for every ordinary save or upload.
    if (manual ? !access.underReview || !canAuthor || archived || access.hiddenPublished : access.readOnly) return null;
    const scope = captureDraftFlushScope(operation);
    if (!scope.isCurrent()) return null;
    const saved = workingVersionId ? operation.saved : operation.form;
    const create = async () => {
      const receipt = await sendDraftWrite(projectId, rowVersion, () =>
        api.createVersion(projectId, rowVersion, metadataPayload(saved)),
      );
      if (!receipt.versionId || receipt.versionId === workingVersionId) throw new Error();
      return receipt;
    };
    function apply({ versionId, rowVersion: next }: { versionId: string; rowVersion: number }) {
      if (!scope.isCurrent()) return;
      // Only the specific draft the author agreed to create may replace
      // unsaved input when the corresponding list snapshot is received.
      if (manual) setConfirmedReplacement(versionId);
      else acceptVersion(versionId, next);
      if (!workingVersionId) operation.setSavedForm(JSON.stringify(saved));
    }

    try {
      if (!workingVersionId || manual) {
        const first = await create();
        apply(first);
        return { ...first, forked: true };
      }
      forkerRef.current ??= createLazyVersionForker();
      return await forkerRef.current.ensureEditableVersion(
        {
          projectId,
          workingVersionId,
          rowVersion,
          workingVersionFrozen: access.workingVersionFrozen,
          lazyForkEligible: access.lazyForkEligible,
        },
        create,
        apply,
      );
    } catch (error) {
      if (!scope.isCurrent()) return null;
      if (!outcomeUnknown(error)) throw error;
      recoverDraftWrite(operation, scope, {
        command: { kind: "version" },
        versionId: workingVersionId,
        before: rowVersion,
        saved,
        coverUrl: operation.coverUrl,
        onConfirmed: async (draft) => {
          if (!draft.workingVersionId) return;
          apply({ versionId: draft.workingVersionId, rowVersion: draft.rowVersion });
          await operation.onRefresh({ confirmed: draft });
          if (scope.isCurrent())
            operation.onNotice(
              manual
                ? "已核对到新版本，可继续修改资料与上传文件。"
                : "已核对到新版本，已保留本页修改。请确认后继续操作。",
            );
        },
      });
      return null;
    }
  }

  return { ...access, ensureEditableVersion, acceptVersion, confirmedReplacement };
}
