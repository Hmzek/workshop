import { describe, expect, it, vi } from "vitest";
import {
  createLazyVersionForker,
  type LazyForkState,
  resolveEditorVersionAccess,
} from "../web/src/features/projects/authoring/lazyVersionFork";

describe("resolveEditorVersionAccess", () => {
  const base = {
    workingVersionId: "ver-1",
    publishedVersionId: null as string | null,
    visibility: "public",
    archived: false,
    canAuthor: true,
    latestSubmission: null as { versionId: string; status: string } | null,
    submittedVersionId: null as string | null,
  };

  const forkable = { workingVersionFrozen: true, underReview: false, lazyForkEligible: true, readOnly: false };
  const locked = { workingVersionFrozen: true, underReview: true, lazyForkEligible: false, readOnly: true };
  const posted = { ...base, submittedVersionId: base.workingVersionId };

  it("unlocks published, rejected and withdrawn versions for lazy fork", () => {
    for (const status of ["approved", "rejected", "withdrawn"]) {
      const version = status === "approved" ? { publishedVersionId: base.workingVersionId } : { visibility: "private" };
      const latestSubmission = { versionId: base.workingVersionId, status };
      expect(resolveEditorVersionAccess({ ...base, ...version, latestSubmission })).toMatchObject(forkable);
    }
  });

  it("defers to this version's server state after a submission receipt", () => {
    const previous = { versionId: "older", status: "approved" };
    expect(resolveEditorVersionAccess({ ...posted, latestSubmission: previous })).toMatchObject(locked);
    for (const status of ["approved", "rejected", "superseded"]) {
      const latestSubmission = { versionId: base.workingVersionId, status };
      expect(resolveEditorVersionAccess({ ...posted, latestSubmission })).toMatchObject(forkable);
    }
    expect(resolveEditorVersionAccess({ ...posted, publishedVersionId: base.workingVersionId })).toMatchObject(
      forkable,
    );
  });

  it("keeps archived, hidden-published, under-review, and non-author projects strictly read-only", () => {
    // Archived
    expect(
      resolveEditorVersionAccess({
        ...base,
        publishedVersionId: "ver-1",
        archived: true,
      }),
    ).toMatchObject({ lazyForkEligible: false, readOnly: true });

    // Published but hidden (private)
    expect(
      resolveEditorVersionAccess({
        ...base,
        publishedVersionId: "ver-1",
        visibility: "private",
      }),
    ).toMatchObject({ hiddenPublished: true, lazyForkEligible: false, readOnly: true });

    expect(resolveEditorVersionAccess(posted)).toMatchObject(locked);
    for (const status of ["pending", "checking"]) {
      const latestSubmission = { versionId: base.workingVersionId, status };
      expect(resolveEditorVersionAccess({ ...base, latestSubmission })).toMatchObject(locked);
      expect(resolveEditorVersionAccess({ ...posted, latestSubmission })).toMatchObject(locked);
    }

    // Without author permission
    expect(
      resolveEditorVersionAccess({
        ...base,
        publishedVersionId: "ver-1",
        canAuthor: false,
      }),
    ).toMatchObject({ lazyForkEligible: false, readOnly: true });
  });

  it("leaves an already-editable draft unlocked without triggering lazy fork", () => {
    expect(
      resolveEditorVersionAccess({
        ...base,
        workingVersionId: "ver-2",
        publishedVersionId: "ver-1",
        latestSubmission: { versionId: "ver-1", status: "pending" },
      }),
    ).toMatchObject({
      workingVersionFrozen: false,
      underReview: false,
      lazyForkEligible: false,
      readOnly: false,
    });
  });
});

describe("createLazyVersionForker", () => {
  const frozenState: LazyForkState = {
    projectId: "proj-1",
    workingVersionId: "ver-1",
    rowVersion: 5,
    workingVersionFrozen: true,
    lazyForkEligible: true,
  };

  it("does not fork when already on an editable draft or when ineligible", async () => {
    const forker = createLazyVersionForker();
    const create = vi.fn(async () => ({ versionId: "ver-2", rowVersion: 6 }));

    const draftTarget = await forker.ensureEditableVersion(
      { ...frozenState, workingVersionFrozen: false, lazyForkEligible: false },
      create,
    );
    expect(draftTarget).toEqual({ versionId: "ver-1", rowVersion: 5, forked: false });
    expect(create).not.toHaveBeenCalled();

    const lockedTarget = await forker.ensureEditableVersion(
      { ...frozenState, workingVersionFrozen: true, lazyForkEligible: false },
      create,
    );
    expect(lockedTarget).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent fork calls and reuses the forked version before state catches up", async () => {
    const forker = createLazyVersionForker();
    let resolveCreate!: (value: { versionId: string; rowVersion: number }) => void;
    const create = vi.fn(
      () =>
        new Promise<{ versionId: string; rowVersion: number }>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const onForked = vi.fn();

    const first = forker.ensureEditableVersion(frozenState, create, onForked);
    const second = forker.ensureEditableVersion(frozenState, create, onForked);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith("proj-1", 5);

    resolveCreate({ versionId: "ver-2", rowVersion: 6 });
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult).toEqual({ versionId: "ver-2", rowVersion: 6, forked: true });
    expect(secondResult).toEqual({ versionId: "ver-2", rowVersion: 6, forked: false });
    expect(onForked).toHaveBeenCalledTimes(1);
    expect(onForked).toHaveBeenCalledWith({ versionId: "ver-2", rowVersion: 6 });

    // A follow-up call fired before React re-renders with ver-2 reuses the forked version without creating a third.
    const staleStateResult = await forker.ensureEditableVersion(frozenState, create, onForked);
    expect(staleStateResult).toEqual({ versionId: "ver-2", rowVersion: 6, forked: false });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("clears in-flight state on failure so the author can retry", async () => {
    const forker = createLazyVersionForker();
    const create = vi
      .fn<() => Promise<{ versionId: string; rowVersion: number }>>()
      .mockRejectedValueOnce(new Error("transient network error"))
      .mockResolvedValueOnce({ versionId: "ver-2", rowVersion: 6 });

    await expect(forker.ensureEditableVersion(frozenState, create)).rejects.toThrow("transient network error");

    const retryResult = await forker.ensureEditableVersion(frozenState, create);
    expect(retryResult).toEqual({ versionId: "ver-2", rowVersion: 6, forked: true });
    expect(create).toHaveBeenCalledTimes(2);
  });
});
