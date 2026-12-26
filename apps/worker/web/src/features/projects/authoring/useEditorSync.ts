import { summarizeWorldbookTokens } from "@workshop/domain";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AuthorProject } from "../../../api";
import { useConfirm } from "../../../components/ui/confirm-dialog";
import type { ConfirmOptions } from "../../../components/ui/confirm-queue";
import {
  authorTokenEstimateToForm,
  type ProjectForm,
  parseAuthorTokenEstimateForm,
  projectForm,
} from "../projectMetadata";
import { captureDraftFlushScope, type DraftFlushContext } from "./draftFlush";
import { confirmedDraftVersion } from "./draftWrite";
import { coverAssetUrl } from "./useCoverWrites";

// The editor remounts for a different project. Inside it, consent belongs to
// the exact If-Match version seen when the dialog opened, even on a clean form.
export function useRowConfirmation(rowVersion: number, entry: AuthorProject, onNotice: (message: string) => void) {
  // The list can render a new action (hide vs publish) before the lock catches up.
  const [target, setTarget] = useState<{ lock: number; seen: number } | null>(null);
  const open = target?.lock === rowVersion && entry.rowVersion <= target.seen;
  useEffect(() => {
    if (!target || open) return;
    setTarget(null);
    onNotice("项目已更新，请重新核对后再操作。");
  }, [target, open, onNotice]);
  const setOpen = (next: boolean) =>
    setTarget(next ? { lock: rowVersion, seen: Math.max(entry.rowVersion, rowVersion) } : null);
  return [open, setOpen] as const;
}

export type ConfirmDraftAction = (prompt: ConfirmOptions | (() => Promise<boolean>)) => Promise<boolean>;

// A queued prompt can outlive its editor or the draft it described. Check
// consent before starting a write, never invalidate a write already in flight.
export function useDraftConfirmation({
  busy,
  rowVersion,
  entry,
  assets,
  cover,
  form,
  readOnly,
}: Pick<DraftFlushContext, "entry" | "assets" | "cover" | "form"> & {
  busy: boolean;
  rowVersion: number;
  readOnly: boolean;
}): ConfirmDraftAction {
  const confirm = useConfirm();
  const current = useRef({ busy, rowVersion, form, readOnly, image: cover.pending });
  useLayoutEffect(() => {
    current.current = { busy, rowVersion, form, readOnly, image: cover.pending };
  }, [busy, rowVersion, form, readOnly, cover.pending]);

  return async (prompt) => {
    const draft = current.current;
    if (draft.busy) return false;
    const scope = captureDraftFlushScope(assets);
    const ok = await (typeof prompt === "function" ? prompt() : confirm(prompt));
    return (
      ok &&
      draft === current.current &&
      scope.isCurrent() &&
      scope.selectionVer === assets.selectionVersion.current &&
      (!cover.pending || cover.isCurrent()) &&
      confirmedDraftVersion(entry.project.id) <= Math.max(rowVersion, entry.rowVersion)
    );
  };
}

// Project identity and an explicit full reload remount the editor in MyProjects.
// A list refresh alone must not replace local input or advance its write lock.
export function useEditorProjectSync(input: {
  busy: boolean;
  entry: AuthorProject;
  workingVersionId: string | null;
  rowVersion: number;
  savedForm: string;
  draftDirty: boolean;
  verifyingCover: boolean;
  confirmedReplacement: string | null;
  resetAssets: () => void;
  discardSavedPreviews: () => void;
  clearCover: () => void;
  setCoverSource: Dispatch<SetStateAction<{ url: string | null; file?: File }>>;
  setForm: Dispatch<SetStateAction<ProjectForm>>;
  setSavedForm: Dispatch<SetStateAction<string>>;
  setWorkingVersionId: Dispatch<SetStateAction<string | null>>;
  setRowVersion: Dispatch<SetStateAction<number>>;
}) {
  const {
    busy,
    entry,
    workingVersionId,
    rowVersion,
    savedForm,
    draftDirty,
    resetAssets,
    discardSavedPreviews,
    clearCover,
    setCoverSource,
    setForm,
    setSavedForm,
    setWorkingVersionId,
    setRowVersion,
  } = input;
  const openedCoverUrl = useRef(entry.project.coverUrl);
  const openedTokenEstimate = useRef(JSON.stringify(entry.tokenEstimate ?? null));
  const [coverConflict, setCoverConflict] = useState(false);
  const switching = entry.workingVersionId !== workingVersionId;
  const authorized = switching
    ? input.confirmedReplacement && input.confirmedReplacement === entry.workingVersionId
    : input.verifyingCover;
  const conflict = coverConflict || (entry.rowVersion > rowVersion && draftDirty && !authorized);

  useEffect(() => {
    if (busy || conflict || entry.rowVersion <= rowVersion) return;
    const snapshot = projectForm(entry.project, entry);
    const saved = JSON.stringify(snapshot);
    const estimate = JSON.stringify(entry.tokenEstimate ?? null);
    // A review can freeze the same version after another editor replaced files
    // or metadata. Reload the entire clean baseline before allowing a new fork.
    const reviewed = !draftDirty && workingVersionId && entry.latestSubmission?.versionId === workingVersionId;
    if (switching || reviewed) {
      resetAssets();
      clearCover();
      openedCoverUrl.current = entry.project.coverUrl;
      openedTokenEstimate.current = estimate;
      setCoverSource({ url: entry.project.coverUrl });
      setForm(snapshot);
      setSavedForm(saved);
      setWorkingVersionId(entry.workingVersionId);
    } else if (
      draftDirty ||
      entry.project.coverUrl !== openedCoverUrl.current ||
      estimate !== openedTokenEstimate.current ||
      saved !== savedForm
    ) {
      // A local fork already adopted this version. A later cover read may
      // confirm a different row, but only explicit recovery can drop the pick.
      return;
    } else {
      discardSavedPreviews();
    }
    setRowVersion((current) => Math.max(current, entry.rowVersion));
  }, [
    busy,
    conflict,
    entry,
    switching,
    workingVersionId,
    rowVersion,
    savedForm,
    draftDirty,
    resetAssets,
    discardSavedPreviews,
    clearCover,
    setCoverSource,
    setForm,
    setSavedForm,
    setWorkingVersionId,
    setRowVersion,
  ]);
  return { openedCoverUrl, conflict, rejectCover: () => setCoverConflict(true) };
}

export function useInvalidateAssetsOnClose(assetGeneration: RefObject<number>) {
  useLayoutEffect(
    () => () => {
      assetGeneration.current += 1;
    },
    [assetGeneration],
  );
}

export function applyRecoveredCover(
  fresh: AuthorProject,
  fields: Partial<ProjectForm>,
  state: {
    openedCoverUrl: { current: string | null };
    clearCover: () => void;
    setCoverSource: Dispatch<SetStateAction<{ url: string | null; file?: File }>>;
    setForm: Dispatch<SetStateAction<ProjectForm>>;
    setSavedForm: Dispatch<SetStateAction<string>>;
    setRowVersion: Dispatch<SetStateAction<number>>;
  },
): void {
  state.openedCoverUrl.current = fresh.project.coverUrl;
  state.setCoverSource({ url: fresh.project.coverUrl });
  state.clearCover();
  state.setForm((current) => ({ ...current, ...fields }));
  state.setSavedForm((previous) => JSON.stringify({ ...JSON.parse(previous), ...fields }));
  state.setRowVersion((current) => Math.max(current, fresh.rowVersion));
}

export function applyUploadedCover({
  file,
  key,
  crop,
  openedCoverUrl,
  setCoverSource,
  setForm,
  setSavedForm,
}: {
  file: File;
  key: string;
  crop: { coverPositionX: number; coverPositionY: number; coverZoom: number };
  openedCoverUrl: { current: string | null };
  setCoverSource: Dispatch<SetStateAction<{ url: string | null; file?: File }>>;
  setForm: Dispatch<SetStateAction<ProjectForm>>;
  setSavedForm: Dispatch<SetStateAction<string>>;
}): void {
  const fields = {
    coverPositionX: String(crop.coverPositionX),
    coverPositionY: String(crop.coverPositionY),
    coverZoom: String(crop.coverZoom),
  };
  openedCoverUrl.current = coverAssetUrl(key);
  setCoverSource({ url: openedCoverUrl.current, file });
  setForm((current) => ({ ...current, ...fields }));
  setSavedForm((previous) => JSON.stringify({ ...JSON.parse(previous), ...fields }));
}

export function applyWorldbookEstimate(
  estimate: Exclude<AuthorProject["authorTokenEstimate"], undefined>,
  currentEstimate: ProjectForm["authorTokenEstimate"],
  setForm: Dispatch<SetStateAction<ProjectForm>>,
  setSavedForm: Dispatch<SetStateAction<string>>,
): void {
  const authorTokenEstimate = authorTokenEstimateToForm(estimate);
  setForm((current) =>
    current.authorTokenEstimate === currentEstimate ? { ...current, authorTokenEstimate } : current,
  );
  setSavedForm((previous) => JSON.stringify({ ...JSON.parse(previous), authorTokenEstimate }));
}

export function readSavedMetadata(savedForm: string) {
  const savedFormObj = JSON.parse(savedForm) as ProjectForm;
  const savedEstimateForm = savedFormObj.authorTokenEstimate;
  return { savedFormObj, savedEstimateForm, previousEstimate: parseAuthorTokenEstimateForm(savedEstimateForm).value };
}

export function useWorldbookTokenPreview(
  pendingRaw: unknown,
  savedWorldbookRaw: unknown,
  verifiedWorldbookRaw: unknown,
  readOnlyEstimate: AuthorProject["tokenEstimate"],
) {
  const rawForEntries = pendingRaw !== undefined ? pendingRaw : savedWorldbookRaw;
  // Never label the last submitted estimate as the mutable draft's current file.
  const rawForEstimate = pendingRaw !== undefined ? pendingRaw : verifiedWorldbookRaw;

  const entriesAnalysis = useMemo(
    () => (rawForEntries ? summarizeWorldbookTokens(rawForEntries) : null),
    [rawForEntries],
  );
  const separateEstimateAnalysis = useMemo(
    () => (rawForEstimate && rawForEstimate !== rawForEntries ? summarizeWorldbookTokens(rawForEstimate) : null),
    [rawForEstimate, rawForEntries],
  );

  return {
    liveWorldbookEntries: entriesAnalysis?.entries ?? [],
    liveTokenEstimate: rawForEstimate
      ? ((rawForEstimate === rawForEntries ? entriesAnalysis : separateEstimateAnalysis)?.estimate ?? null)
      : (readOnlyEstimate ?? null),
  };
}
