import type { AuthorProject, api } from "../../api";

type ProjectVersion = { project: { id: string }; workingVersionId: string | null; rowVersion: number };
type Receipt = { id: string; versionId: string; rowVersion: number };

// A successful write can be followed by a lagging read or another editor's newer version.
export function verifyProjectWrite(items: readonly ProjectVersion[], receipt: Receipt) {
  const next = items.find((item) => item.project.id === receipt.id);
  if (!next || next.rowVersion < receipt.rowVersion) return "pending";
  if (next.workingVersionId === receipt.versionId) return "confirmed";
  return next.rowVersion > receipt.rowVersion ? "superseded" : "pending";
}

export function refreshedProjects<T extends ProjectVersion>(items: T[], deletedId: string | undefined) {
  return deletedId === undefined ? items : items.filter((item) => item.project.id !== deletedId);
}

export function afterWithdrawal(
  item: AuthorProject,
  projectId: string,
  receipt: Awaited<ReturnType<typeof api.withdrawSubmission>>,
): AuthorProject {
  if (
    item.project.id !== projectId ||
    item.latestSubmission?.id !== receipt.submissionId ||
    item.rowVersion >= receipt.rowVersion
  )
    return item;
  // The history can confirm withdrawal even if an earlier edit never
  // reached the list. Keep that row stale so reopening reads the missing edit.
  return {
    ...item,
    rowVersion: item.rowVersion + 1 === receipt.rowVersion ? receipt.rowVersion : item.rowVersion,
    latestSubmission: {
      ...item.latestSubmission,
      status: receipt.status,
      withdrawnAt: receipt.withdrawnAt,
      resolvedAt: receipt.withdrawnAt,
    },
  };
}
